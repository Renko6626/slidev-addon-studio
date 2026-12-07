use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;
#[cfg(not(windows))]
use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use tauri_plugin_opener::OpenerExt;

pub fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}
#[cfg(not(windows))]
pub fn message(window: &WebviewWindow, options: &Value) -> Result<Value, String> {
    let labels: Vec<String> = options["buttons"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    let cancel = options["cancelId"].as_u64().unwrap_or(0) as usize;
    let title = text(options, "message");
    let detail = text(options, "detail");
    let mut display = window
        .dialog()
        .message(if detail.is_empty() {
            title.to_string()
        } else {
            format!("{title}\n\n{detail}")
        })
        .title("Slidev Studio")
        .parent(window)
        .kind(match text(options, "type") {
            "error" => MessageDialogKind::Error,
            "warning" => MessageDialogKind::Warning,
            _ => MessageDialogKind::Info,
        });
    // The rfd closing button is last. Reorder so Esc/window-close always
    // corresponds to the caller's explicit cancellation choice.
    let order: Vec<usize> = (0..labels.len())
        .filter(|&i| i != cancel)
        .chain((cancel < labels.len()).then_some(cancel))
        .collect();
    let ordered: Vec<String> = order.iter().map(|&i| labels[i].clone()).collect();
    display = display.buttons(match ordered.as_slice() {
        [a] => MessageDialogButtons::OkCustom(a.clone()),
        [a, b] => MessageDialogButtons::OkCancelCustom(a.clone(), b.clone()),
        [a, b, c] => MessageDialogButtons::YesNoCancelCustom(a.clone(), b.clone(), c.clone()),
        _ => return Err("不支持的对话框选项".into()),
    });
    let result = display.blocking_show_with_result();
    let selected = match result {
        MessageDialogResult::Custom(label) => {
            labels.iter().position(|s| s == &label).unwrap_or(cancel)
        }
        MessageDialogResult::Ok | MessageDialogResult::Yes => order[0],
        MessageDialogResult::No => order.get(1).copied().unwrap_or(cancel),
        _ => cancel,
    };
    Ok(json!({"response":selected}))
}
#[cfg(windows)]
pub fn message(window: &WebviewWindow, options: &Value) -> Result<Value, String> {
    use windows_sys::Win32::UI::Controls::*;
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let labels: Vec<_> = options["buttons"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(wide)
        .collect();
    if labels.is_empty() {
        return Err("没有对话框按钮".into());
    }
    let cancel = (options["cancelId"].as_u64().unwrap_or(0) as usize).min(labels.len() - 1);
    let default = (options["defaultId"].as_u64().unwrap_or(0) as usize).min(labels.len() - 1);
    let title = wide("Slidev Studio");
    let instruction = wide(text(options, "message"));
    let detail = wide(text(options, "detail"));
    let buttons: Vec<_> = labels
        .iter()
        .enumerate()
        .map(|(i, label)| TASKDIALOG_BUTTON {
            nButtonID: 1000 + i as i32,
            pszButtonText: label.as_ptr(),
        })
        .collect();
    let dialog = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: window.hwnd().map_err(|e| e.to_string())?.0 as _,
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT,
        pszWindowTitle: title.as_ptr(),
        pszMainInstruction: instruction.as_ptr(),
        pszContent: detail.as_ptr(),
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: match text(options, "type") {
                "error" => TD_ERROR_ICON,
                "warning" => TD_WARNING_ICON,
                _ => TD_INFORMATION_ICON,
            },
        },
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: 1000 + default as i32,
        ..Default::default()
    };
    let mut selected = 0;
    let result = unsafe {
        TaskDialogIndirect(
            &dialog,
            &mut selected,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if result < 0 {
        return Err(format!("原生确认窗口失败：0x{:08x}", result as u32));
    }
    let response = if selected >= 1000 && (selected - 1000) < buttons.len() as i32 {
        (selected - 1000) as usize
    } else {
        cancel
    };
    Ok(json!({"response":response}))
}

pub fn file_dialog(window: &WebviewWindow, options: &Value, save: bool) -> Result<Value, String> {
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(window)
        .set_title(text(options, "title"));
    if let Some(default) = options["defaultPath"].as_str() {
        let default = Path::new(default);
        if default.is_dir() {
            dialog = dialog.set_directory(default);
        } else {
            if let Some(parent) = default.parent() {
                dialog = dialog.set_directory(parent);
            }
            if save {
                if let Some(name) = default.file_name() {
                    dialog = dialog.set_file_name(name.to_string_lossy());
                }
            }
        }
    }
    for filter in options["filters"].as_array().into_iter().flatten() {
        let extensions: Vec<&str> = filter["extensions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        dialog = dialog.add_filter(text(filter, "name"), &extensions);
    }
    let chosen = if save {
        dialog.blocking_save_file()
    } else if options["properties"]
        .as_array()
        .is_some_and(|p| p.iter().any(|v| v == "openDirectory"))
    {
        dialog.blocking_pick_folder()
    } else {
        dialog.blocking_pick_file()
    };
    let path = chosen
        .map(|p| p.into_path())
        .transpose()
        .map_err(|e| e.to_string())?;
    Ok(if save {
        json!({"canceled":path.is_none(),"filePath":path})
    } else {
        json!({"canceled":path.is_none(),"filePaths":path.into_iter().collect::<Vec<PathBuf>>()})
    })
}
pub fn open_external(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    let parsed = tauri::Url::parse(url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("只支持 HTTP(S) 链接".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}
pub fn open_path(app: &tauri::AppHandle, path: &str) -> Result<(), String> {
    if !Path::new(path).is_absolute() {
        return Err("需要绝对路径".into());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
pub fn clipboard(window: &WebviewWindow, text: String) -> Result<(), String> {
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::{DataExchange::*, Memory::*};
    let data: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
    unsafe {
        let owner = window.hwnd().map_err(|e| e.to_string())?.0 as _;
        if OpenClipboard(owner) == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let result = (|| {
            if EmptyClipboard() == 0 {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let mem = GlobalAlloc(GMEM_MOVEABLE, data.len() * 2);
            if mem.is_null() {
                return Err("剪贴板内存分配失败".into());
            }
            let target = GlobalLock(mem);
            if target.is_null() {
                GlobalFree(mem);
                return Err("剪贴板内存锁定失败".into());
            }
            std::ptr::copy_nonoverlapping(data.as_ptr(), target.cast::<u16>(), data.len());
            GlobalUnlock(mem);
            if SetClipboardData(13, mem).is_null() {
                GlobalFree(mem);
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(())
        })();
        CloseClipboard();
        result
    }
}
#[cfg(target_os = "linux")]
pub fn clipboard(window: &WebviewWindow, text: String) -> Result<(), String> {
    window
        .run_on_main_thread(move || {
            gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_text(&text)
        })
        .map_err(|e| e.to_string())
}
