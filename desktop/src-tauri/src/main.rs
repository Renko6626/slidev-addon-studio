#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod helper;
mod native;
mod protocol;

use helper::Helper;
use protocol::{editor_capability, editor_origin, project_action, same_origin};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, Url, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tokio::sync::oneshot;
type Answer = Result<Value, String>;

#[derive(Debug, PartialEq, Eq)]
struct WindowBounds {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
}

// Work-area bounds are physical screen coordinates, not CSS/logical pixels.
// In particular, 1440 logical pixels at 150% DPI exceeds a 1920px monitor.
fn fit_work_area(
    area_position: PhysicalPosition<i32>,
    area_size: PhysicalSize<u32>,
    size: PhysicalSize<u32>,
    preferred: Option<PhysicalPosition<i32>>,
) -> WindowBounds {
    let width = size.width.min(area_size.width);
    let height = size.height.min(area_size.height);
    let max_x = area_position.x + (area_size.width - width) as i32;
    let max_y = area_position.y + (area_size.height - height) as i32;
    let position = preferred.unwrap_or_else(|| {
        PhysicalPosition::new(
            area_position.x + (area_size.width - width) as i32 / 2,
            area_position.y + (area_size.height - height) as i32 / 2,
        )
    });
    WindowBounds {
        position: PhysicalPosition::new(
            position.x.clamp(area_position.x, max_x),
            position.y.clamp(area_position.y, max_y),
        ),
        size: PhysicalSize::new(width, height),
    }
}

fn append_view_log(app: &AppHandle, line: &str) {
    use std::io::Write;
    if let Ok(directory) = app.path().app_local_data_dir() {
        let path = directory.join("logs");
        if std::fs::create_dir_all(&path).is_ok() {
            if let Ok(mut file) = std::fs::OpenOptions::new()
                .append(true)
                .create(true)
                .open(path.join("current-project.log"))
            {
                let _ = writeln!(file, "[WebView] {}", line);
            }
        }
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
#[derive(Clone)]
struct Session {
    label: String,
    origin: Option<Url>,
}
#[derive(Default)]
struct CloseGate(AtomicBool);
impl CloseGate {
    fn begin(&self) -> bool {
        !self.0.swap(true, Ordering::AcqRel)
    }
    fn reset(&self) {
        self.0.store(false, Ordering::Release);
    }
}

struct Host {
    helper: Mutex<Option<Arc<Helper>>>,
    session: Mutex<Option<Session>>,
    status: Mutex<Value>,
    sequence: AtomicU64,
    saving: Mutex<Option<(String, u64, oneshot::Sender<Value>)>>,
    closing: CloseGate,
    exiting: AtomicBool,
}
impl Host {
    fn new() -> Self {
        Self {
            helper: Mutex::new(None),
            session: Mutex::new(None),
            status: Mutex::new(json!({"message":"","logPath":"","working":false})),
            sequence: AtomicU64::new(0),
            saving: Mutex::new(None),
            closing: CloseGate::default(),
            exiting: AtomicBool::new(false),
        }
    }
    fn window(&self, app: &AppHandle) -> Result<WebviewWindow, String> {
        let label = self
            .session
            .lock()
            .unwrap()
            .as_ref()
            .ok_or("窗口尚未准备好")?
            .label
            .clone();
        app.get_webview_window(&label).ok_or("窗口已关闭".into())
    }
    fn check_window(&self, webview: &tauri::Webview) -> Result<(), String> {
        let session = self.session.lock().unwrap().clone().ok_or("无活动会话")?;
        if webview.label() != session.label {
            return Err("工程会话已切换".into());
        }
        let url = webview.url().map_err(err)?;
        if session
            .origin
            .as_ref()
            .map_or_else(|| local_page(&url), |origin| same_origin(origin, &url))
        {
            Ok(())
        } else {
            Err("当前页面没有桌面操作权限".into())
        }
    }
    async fn request(&self, method: &str, params: Value) -> Answer {
        let helper = self
            .helper
            .lock()
            .unwrap()
            .clone()
            .ok_or("Node Helper 未启动，请重新打开客户端。")?;
        helper.request(method, params).await
    }
    fn status(&self, app: &AppHandle, value: Value) {
        *self.status.lock().unwrap() = value.clone();
        if let Ok(window) = self.window(app) {
            let _ = app.emit_to(window.label(), "studio:status", value);
        }
    }
    fn helper_exited(&self, app: &AppHandle) {
        self.helper.lock().unwrap().take();
        if !self.exiting.load(Ordering::Acquire) {
            self.status(app,json!({"message":"Node Helper 已退出，请重新启动客户端。","working":false,"logPath":""}));
        }
    }
    async fn native_request(
        self: &Arc<Self>,
        app: &AppHandle,
        method: &str,
        params: Value,
    ) -> Answer {
        match method {
            "status" => {
                self.status(app, params);
                Ok(Value::Null)
            }
            "welcome" => {
                self.status(app, params);
                self.switch_window(app, None, "Slidev Studio")
                    .map(|_| Value::Null)
            }
            "editor" => {
                let origin = editor_origin(native::text(&params, "origin"))?;
                self.switch_window(app, Some(origin), native::text(&params, "title"))
                    .map(|_| Value::Null)
            }
            "save" => self.save(app).await,
            "message" | "openDialog" | "saveDialog" => {
                let window = self.window(app)?;
                let method = method.to_owned();
                tauri::async_runtime::spawn_blocking(move || {
                    if method == "message" {
                        native::message(&window, &params)
                    } else {
                        native::file_dialog(&window, &params, method == "saveDialog")
                    }
                })
                .await
                .map_err(err)?
            }
            "openPath" => Ok(json!(native::open_path(app, native::text(&params, "path"))
                .err()
                .unwrap_or_default())),
            "openExternal" => {
                native::open_external(app, native::text(&params, "url")).map(|_| Value::Null)
            }
            "clipboard" => {
                native::clipboard(&self.window(app)?, native::text(&params, "text").into())
                    .map(|_| Value::Null)
            }
            _ => Err("不支持的原生宿主请求。".into()),
        }
    }
    fn switch_window(
        self: &Arc<Self>,
        app: &AppHandle,
        origin: Option<Url>,
        title: &str,
    ) -> Result<(), String> {
        if self.exiting.load(Ordering::Acquire) {
            return Err("客户端正在退出".into());
        }
        let old = self.window(app).ok();
        // Welcome-to-welcome transitions only update status.
        if origin.is_none()
            && self
                .session
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|s| s.origin.is_none())
            && old.is_some()
        {
            return Ok(());
        }
        let id = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        let label = format!(
            "{}-{id}",
            if origin.is_some() {
                "editor"
            } else {
                "welcome"
            }
        );
        let url = if let Some(origin) = &origin {
            app.add_capability(editor_capability(&label, origin))
                .map_err(err)?;
            WebviewUrl::External(origin.join("1?studio=1").map_err(err)?)
        } else {
            WebviewUrl::App("index.html".into())
        };
        let expected = origin
            .as_ref()
            .map(|url| url.origin().ascii_serialization())
            .unwrap_or_else(local_origin);
        let script = include_str!("../../bridge/studio-desktop.js").replace(
            "__STUDIO_ORIGIN__",
            &serde_json::to_string(&expected).map_err(err)?,
        );
        let navigation_origin = origin.clone();
        let navigation_app = app.clone();
        let new_window_app = app.clone();
        let mut builder = WebviewWindowBuilder::new(app, &label, url)
            .title(title)
            .inner_size(1440., 920.)
            .min_inner_size(800., 600.)
            .decorations(false)
            .visible(false)
            .initialization_script(script)
            .on_navigation(move |url| {
                let allowed = navigation_origin
                    .as_ref()
                    .map_or_else(|| local_page(url), |o| same_origin(o, url));
                if !allowed {
                    let _ = native::open_external(&navigation_app, url.as_str());
                }
                allowed
            })
            .on_new_window(move |url, _| {
                let _ = native::open_external(&new_window_app, url.as_str());
                NewWindowResponse::Deny
            });
        let monitor = old
            .as_ref()
            .and_then(|w| w.current_monitor().ok().flatten())
            .or_else(|| app.primary_monitor().ok().flatten());
        let maximized = old
            .as_ref()
            .is_some_and(|w| w.is_maximized().unwrap_or(false));
        let fitted = monitor.as_ref().map(|monitor| {
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            let requested = old
                .as_ref()
                .filter(|_| !maximized)
                .and_then(|w| w.outer_size().ok())
                .unwrap_or_else(|| {
                    PhysicalSize::new(
                        (1440. * scale).round() as u32,
                        (920. * scale).round() as u32,
                    )
                });
            let preferred = old
                .as_ref()
                .filter(|_| !maximized)
                .and_then(|w| w.outer_position().ok());
            fit_work_area(area.position, area.size, requested, preferred)
        });
        if let (Some(monitor), Some(bounds)) = (&monitor, &fitted) {
            let scale = monitor.scale_factor();
            let area = monitor.work_area().size;
            builder = builder
                .inner_size(
                    bounds.size.width as f64 / scale,
                    bounds.size.height as f64 / scale,
                )
                .min_inner_size(
                    800f64.min(area.width as f64 / scale),
                    600f64.min(area.height as f64 / scale),
                );
        } else {
            builder = builder.center();
        }
        let window = builder.build().map_err(err)?;
        if let Some(bounds) = fitted {
            // Setting physical position and size after construction avoids
            // interpreting another monitor's position with the old DPI scale.
            window.set_position(bounds.position).map_err(err)?;
            let outer = window.outer_size().map_err(err)?;
            let inner = window.inner_size().map_err(err)?;
            window
                .set_size(PhysicalSize::new(
                    bounds
                        .size
                        .width
                        .saturating_sub(outer.width.saturating_sub(inner.width))
                        .max(1),
                    bounds
                        .size
                        .height
                        .saturating_sub(outer.height.saturating_sub(inner.height))
                        .max(1),
                ))
                .map_err(err)?;
        }
        let menu = application_menu(app)?;
        window.set_menu(menu).map_err(err)?;
        // Retain native accelerators; the titlebar also provides a management menu.
        let _ = window.hide_menu();
        let host = self.clone();
        let handle = app.clone();
        let close_label = label.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if host.exiting.load(Ordering::Acquire) {
                    return;
                }
                api.prevent_close();
                if host
                    .session
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|s| s.label == close_label)
                {
                    request_close(host.clone(), handle.clone());
                }
            }
        });
        *self.session.lock().unwrap() = Some(Session { label, origin });
        if maximized {
            let _ = window.maximize();
        }
        window.show().map_err(err)?;
        append_view_log(
            app,
            &format!(
                "session={} position={:?} inner={:?} outer={:?} dpi={:?} work_area={:?}",
                window.label(),
                window.outer_position(),
                window.inner_size(),
                window.outer_size(),
                window.scale_factor(),
                window
                    .current_monitor()
                    .ok()
                    .flatten()
                    .map(|m| *m.work_area())
            ),
        );
        let _ = window.set_focus();
        if let Some(old) = old {
            let _ = old.destroy();
        }
        Ok(())
    }
    async fn save(&self, app: &AppHandle) -> Answer {
        let window = self.window(app)?;
        let id = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = oneshot::channel();
        {
            let mut saving = self.saving.lock().unwrap();
            if saving.is_some() {
                return Err("保存正在进行".into());
            }
            *saving = Some((window.label().into(), id, tx));
        }
        let script = format!(
            r#"(async () => {{
            let result = null;
            try {{
                if (typeof window.__studioProject?.save === 'function') result = await window.__studioProject.save() === true;
            }} catch {{ result = false; }}
            await window.__TAURI__.core.invoke('studio_save_result', {{id:{id},result}});
        }})()"#
        );
        let result = match window.eval(&script) {
            Ok(()) => tokio::time::timeout(Duration::from_secs(30), rx)
                .await
                .map_err(|_| "保存超时".to_string())
                .and_then(|result| result.map_err(err)),
            Err(error) => Err(err(error)),
        };
        self.saving.lock().unwrap().take();
        result
    }
}
fn local_origin() -> String {
    if cfg!(windows) {
        "http://tauri.localhost".into()
    } else {
        "tauri://localhost".into()
    }
}
fn local_page(url: &Url) -> bool {
    let is_origin = if cfg!(windows) {
        url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none()
    } else {
        url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
    };
    is_origin
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.path(), "/" | "/index.html")
}

fn request_close(host: Arc<Host>, app: AppHandle) {
    if !host.closing.begin() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let accepted = if host.helper.lock().unwrap().is_none() {
            true
        } else {
            match host.request("quit", json!({})).await {
                Ok(value) => value.as_bool() == Some(true),
                Err(error) => {
                    host.status(&app, json!({"message":error,"working":false}));
                    false
                }
            }
        };
        if accepted {
            host.exiting.store(true, Ordering::Release);
            if let Some(helper) = host.helper.lock().unwrap().as_ref() {
                helper.disconnect();
            }
            app.exit(0);
        } else {
            host.closing.reset();
        }
    });
}

fn application_menu(app: &AppHandle) -> Result<Menu<tauri::Wry>, String> {
    let item = |id, title, accelerator| {
        MenuItemBuilder::with_id(id, title)
            .accelerator(accelerator)
            .build(app)
            .map_err(err)
    };
    let new = item("new", "新建工程", "CmdOrCtrl+N")?;
    let open = item("open", "打开工程", "CmdOrCtrl+O")?;
    let save_as = item("saveAs", "工程另存为", "CmdOrCtrl+Shift+S")?;
    let manage = item("management", "工程管理菜单", "CmdOrCtrl+Shift+M")?;
    let devtools = item("devtools", "开发者工具", "CmdOrCtrl+Shift+I")?;
    let project = SubmenuBuilder::new(app, "工程管理(&M)")
        .items(&[&new, &open, &save_as, &manage])
        .separator()
        .text("folder", "打开工程目录")
        .text("logs", "查看运行日志")
        .text("diagnostics", "复制工程诊断")
        .text("openBrowser", "在系统浏览器中打开编辑器")
        .separator()
        .text("reload", "从磁盘重新加载工程…")
        .text("home", "返回主页…")
        .build()
        .map_err(err)?;
    let help = SubmenuBuilder::new(app, "帮助(&H)")
        .text("clientInfo", "版本信息")
        .text("clientUpdate", "检查客户端更新")
        .item(&devtools)
        .build()
        .map_err(err)?;
    MenuBuilder::new(app)
        .items(&[&project, &help])
        .build()
        .map_err(err)
}
fn management_menu(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let menu = MenuBuilder::new(app)
        .text("folder", "打开工程目录")
        .text("logs", "查看运行日志")
        .text("diagnostics", "复制工程诊断")
        .text("openBrowser", "在系统浏览器中打开编辑器")
        .separator()
        .text("reload", "从磁盘重新加载工程…")
        .text("home", "返回主页…")
        .text("devtools", "开发者工具 (Ctrl+Shift+I)")
        .build()
        .map_err(err)?;
    window.popup_menu(&menu).map_err(err)
}
async fn window_action(host: Arc<Host>, app: AppHandle, action: &str) -> Answer {
    let window = host.window(&app)?;
    match action {
        "new" | "open" | "saveAs" => {
            return host.request("perform", json!({"action":action})).await
        }
        "minimize" => window.minimize().map_err(err)?,
        "maximize" => {
            if window.is_maximized().map_err(err)? {
                window.unmaximize().map_err(err)?
            } else {
                window.maximize().map_err(err)?
            }
        }
        "drag" => window.start_dragging().map_err(err)?,
        "close" => request_close(host, app),
        "management" => management_menu(&app, &window)?,
        "menu" => {
            if window.is_menu_visible().map_err(err)? {
                window.hide_menu().map_err(err)?
            } else {
                window.show_menu().map_err(err)?
            }
        }
        "openBrowser" => {
            let origin = host
                .session
                .lock()
                .unwrap()
                .as_ref()
                .and_then(|s| s.origin.clone())
                .ok_or("请先打开工程")?;
            let url = window
                .url()
                .ok()
                .filter(|url| same_origin(&origin, url))
                .unwrap_or(origin.join("1?studio=1").map_err(err)?);
            native::open_external(&app, url.as_str())?;
        }
        "devtools" => {
            if window.is_devtools_open() {
                window.close_devtools()
            } else {
                window.open_devtools()
            }
        }
        _ => return Err("不支持的窗口操作".into()),
    }
    Ok(Value::Null)
}

#[tauri::command]
async fn studio_project(
    webview: tauri::Webview,
    host: State<'_, Arc<Host>>,
    action: String,
) -> Answer {
    host.check_window(&webview)?;
    if !project_action(&action) {
        return Err("不支持的工程操作".into());
    }
    host.request("perform", json!({"action":action})).await
}
#[tauri::command]
async fn studio_updates(webview: tauri::Webview, host: State<'_, Arc<Host>>) -> Answer {
    host.check_window(&webview)?;
    host.request("update", json!({})).await
}
#[tauri::command]
async fn studio_web_playback(webview: tauri::Webview, host: State<'_, Arc<Host>>) -> Answer {
    host.check_window(&webview)?;
    host.request("playback", json!({})).await
}
#[tauri::command]
fn studio_status(webview: tauri::Webview, host: State<'_, Arc<Host>>) -> Answer {
    host.check_window(&webview)?;
    Ok(host.status.lock().unwrap().clone())
}
#[tauri::command]
fn studio_save_result(
    webview: tauri::Webview,
    host: State<'_, Arc<Host>>,
    id: u64,
    result: Value,
) -> Answer {
    host.check_window(&webview)?;
    let mut saving = host.saving.lock().unwrap();
    if saving
        .as_ref()
        .is_some_and(|(label, request, _)| label == webview.label() && *request == id)
    {
        if let Some((_, _, tx)) = saving.take() {
            let _ = tx.send(result);
        }
        Ok(Value::Null)
    } else {
        Err("保存请求已失效".into())
    }
}
#[tauri::command]
fn studio_diagnostic(
    webview: tauri::Webview,
    host: State<'_, Arc<Host>>,
    app: AppHandle,
    kind: String,
    message: String,
) -> Answer {
    host.check_window(&webview)?;
    if !matches!(kind.as_str(), "viewport" | "error") {
        return Err("不支持的诊断类型".into());
    }
    let message: String = message.chars().take(2048).collect();
    append_view_log(
        &app,
        &format!(
            "{} {} {}",
            webview.label(),
            kind,
            message.replace(['\r', '\n'], " ")
        ),
    );
    Ok(Value::Null)
}

#[tauri::command]
async fn studio_window(
    webview: tauri::Webview,
    host: State<'_, Arc<Host>>,
    app: AppHandle,
    action: String,
) -> Answer {
    host.check_window(&webview)?;
    window_action(host.inner().clone(), app, &action).await
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            studio_project,
            studio_updates,
            studio_web_playback,
            studio_status,
            studio_save_result,
            studio_diagnostic,
            studio_window
        ])
        .setup(|app| {
            let host = Arc::new(Host::new());
            app.manage(host.clone());
            let handle = app.handle().clone();
            // Initial window creation runs on Tauri's setup/main thread.
            // Runtime switches are dispatched from the asynchronous Helper reader.
            let helper_error = match Helper::start(&handle, host.clone()) {
                Ok(helper) => {
                    *host.helper.lock().unwrap() = Some(helper);
                    None
                }
                Err(error) => Some(error),
            };
            host.switch_window(&handle, None, "Slidev Studio")?;
            if let Some(error) = helper_error {
                host.status(&handle, json!({"message":error,"working":false}));
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let host = app.state::<Arc<Host>>().inner().clone();
            let app = app.clone();
            let action = event.id().as_ref().to_string();
            tauri::async_runtime::spawn(async move {
                let result = match action.as_str() {
                    "folder" | "logs" | "diagnostics" | "reload" | "home" => {
                        host.request("manage", json!({"action":action})).await
                    }
                    "clientInfo" | "clientUpdate" => {
                        host.request("perform", json!({"action":action})).await
                    }
                    _ => window_action(host.clone(), app.clone(), &action).await,
                };
                if let Err(error) = result {
                    host.status(&app, json!({"message":error,"working":false}));
                }
            });
        })
        .build(tauri::generate_context!())
        .expect("无法启动 Slidev Studio")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(host) = app.try_state::<Arc<Host>>() {
                    host.exiting.store(true, Ordering::Release);
                    if let Some(helper) = host.helper.lock().unwrap().as_ref() {
                        helper.disconnect();
                    }
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn close_gate_prevents_overlapping_save_and_can_retry() {
        let gate = CloseGate::default();
        assert!(gate.begin());
        assert!(!gate.begin());
        gate.reset();
        assert!(gate.begin());
    }
    #[test]
    fn fits_logical_large_window_into_physical_work_area_at_high_dpi() {
        let result = fit_work_area(
            (0, 0).into(),
            (1920, 1040).into(),
            (2160, 1380).into(),
            None,
        );
        assert_eq!(
            result,
            WindowBounds {
                position: (0, 0).into(),
                size: (1920, 1040).into()
            }
        );
        let secondary = fit_work_area(
            (-1600, 40).into(),
            (1600, 860).into(),
            (1200, 780).into(),
            Some((-1700, 700).into()),
        );
        assert_eq!(
            secondary,
            WindowBounds {
                position: (-1600, 120).into(),
                size: (1200, 780).into()
            }
        );
    }
    #[test]
    fn welcome_is_local_only() {
        assert!(local_page(
            &Url::parse(&format!("{}/index.html", local_origin())).unwrap()
        ));
        assert!(!local_page(&Url::parse("http://127.0.0.1:51739/").unwrap()));
    }
}
