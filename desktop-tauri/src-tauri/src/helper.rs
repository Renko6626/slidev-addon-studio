use crate::{protocol::Message, Host};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

type Response = Result<Value, String>;

pub struct Helper {
    child: Mutex<Child>,
    stdin: Mutex<Option<ChildStdin>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Response>>>,
    sequence: AtomicU64,
    #[cfg(windows)]
    _job: Job,
}

impl Helper {
    pub fn start(app: &AppHandle, host: Arc<Host>) -> ResponseHelper {
        let resources = app.path().resource_dir().map_err(err)?.join("studio");
        let resources = if resources.join("helper/main.cjs").is_file() {
            resources
        } else if cfg!(debug_assertions) {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../resources")
                .canonicalize()
                .map_err(err)?
        } else {
            return Err("客户端资源目录不完整。".into());
        };
        let user_data = app.path().app_local_data_dir().map_err(err)?;
        fs::create_dir_all(user_data.join("logs")).map_err(err)?;
        let documents = app
            .path()
            .document_dir()
            .unwrap_or_else(|_| user_data.clone());
        let pnpm = resources.join("pnpm/bin/pnpm.cjs");
        let script = resources.join("helper/main.cjs");
        #[cfg(windows)]
        let node = resources.join("node/node.exe");
        #[cfg(not(windows))]
        let node = std::env::var_os("SLIDEV_STUDIO_NODE")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("PATH").and_then(|p| {
                    std::env::split_paths(&p)
                        .map(|p| p.join("node"))
                        .find(|p| p.is_file())
                })
            })
            .ok_or("找不到 Node.js，请设置 SLIDEV_STUDIO_NODE。")?;
        let runtime_pack = [
            user_data.join("runtime-pack"),
            resources.join("runtime-pack"),
        ]
        .into_iter()
        .find(|p| p.join("studio-package.json").is_file());
        let stderr = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(user_data.join("logs/helper.log"))
            .map_err(err)?;
        let mut command = Command::new(node);
        command
            .arg(script)
            .arg(resources.join("studio-resources"))
            .arg(&user_data)
            .arg(documents)
            .arg(pnpm)
            .arg(app.package_info().version.to_string())
            .arg(runtime_pack.as_deref().unwrap_or(Path::new("")))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr)
            .env_remove("ELECTRON_RUN_AS_NODE");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn().map_err(err)?;
        // The Helper waits for the first stdin request before starting any children.
        #[cfg(windows)]
        let job = match Job::attach(&child) {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };
        let stdin = child.stdin.take().ok_or("Helper stdin 未连接")?;
        let stdout = child.stdout.take().ok_or("Helper stdout 未连接")?;
        let helper = Arc::new(Self {
            child: Mutex::new(child),
            stdin: Mutex::new(Some(stdin)),
            pending: Mutex::new(HashMap::new()),
            sequence: AtomicU64::new(0),
            #[cfg(windows)]
            _job: job,
        });
        let reader = helper.clone();
        let app = app.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let Ok(message) = serde_json::from_str::<Message>(&line) else {
                    eprintln!("Invalid Helper message");
                    continue;
                };
                match (message.method, message.id) {
                    (Some(method), None) if method == "status" => host.status(&app, message.params),
                    (Some(method), id) => {
                        let host = host.clone();
                        let app = app.clone();
                        let helper = reader.clone();
                        tauri::async_runtime::spawn(async move {
                            let result = host.native_request(&app, &method, message.params).await;
                            if let Some(id) = id {
                                let _ = helper.send(Message::response(id, result));
                            } else if let Err(error) = result {
                                eprintln!("{error}");
                            }
                        });
                    }
                    (None, Some(id)) => {
                        if let Some(tx) = reader.pending.lock().unwrap().remove(&id) {
                            let _ = tx.send(match message.error {
                                Some(error) => Err(error),
                                None => Ok(message.result),
                            });
                        }
                    }
                    _ => {}
                }
            }
            reader.stdin.lock().unwrap().take();
            for (_, tx) in reader.pending.lock().unwrap().drain() {
                let _ = tx.send(Err("Node Helper 已退出，请重新启动客户端。".into()));
            }
            let _ = reader.child.lock().unwrap().wait();
            host.helper_exited(&app);
        });
        Ok(helper)
    }
    fn send(&self, message: Message) -> Result<(), String> {
        let mut stdin = self.stdin.lock().unwrap();
        let input = stdin.as_mut().ok_or("Node Helper 未连接")?;
        serde_json::to_writer(&mut *input, &message).map_err(err)?;
        input.write_all(b"\n").map_err(err)?;
        input.flush().map_err(err)
    }
    pub async fn request(&self, method: &str, params: Value) -> Response {
        let id = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        if let Err(error) = self.send(Message::request(id, method, params)) {
            self.pending.lock().unwrap().remove(&id);
            return Err(error);
        }
        rx.await.map_err(err)?
    }
    pub fn disconnect(&self) {
        self.stdin.lock().unwrap().take();
    }
}
type ResponseHelper = Result<Arc<Helper>, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[cfg(windows)]
struct Job(usize);
#[cfg(windows)]
impl Job {
    fn attach(child: &Child) -> Result<Self, String> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::{Foundation::CloseHandle, System::JobObjects::*};
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(err(std::io::Error::last_os_error()));
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as _,
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(handle, child.as_raw_handle() as _) == 0
            {
                let error = std::io::Error::last_os_error();
                CloseHandle(handle);
                return Err(err(error));
            }
            Ok(Self(handle as usize))
        }
    }
}
#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0 as _) };
    }
}
