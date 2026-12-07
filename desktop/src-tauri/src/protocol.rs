use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Url;

#[derive(Debug, Deserialize, Serialize)]
pub struct Message {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub params: Value,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub result: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
impl Message {
    pub fn request(id: u64, method: &str, params: Value) -> Self {
        Self {
            id: Some(id),
            method: Some(method.into()),
            params,
            result: Value::Null,
            error: None,
        }
    }
    pub fn response(id: u64, result: Result<Value, String>) -> Self {
        let (result, error) = match result {
            Ok(value) => (value, None),
            Err(e) => (Value::Null, Some(e)),
        };
        Self {
            id: Some(id),
            method: None,
            params: Value::Null,
            result,
            error,
        }
    }
}

pub const EDITOR_PERMISSIONS: &[&str] = &[
    "allow-studio-project",
    "allow-studio-updates",
    "allow-studio-web-playback",
    "allow-studio-status",
    "allow-studio-save-result",
    "allow-studio-window",
    "allow-studio-diagnostic",
    "core:event:allow-listen",
    "core:event:allow-unlisten",
];

pub fn editor_origin(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|e| e.to_string())?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("无效的 Slidev 本地服务地址。".into());
    }
    Ok(url)
}
pub fn same_origin(expected: &Url, actual: &Url) -> bool {
    expected.origin() == actual.origin()
        && actual.username().is_empty()
        && actual.password().is_none()
}

pub fn editor_capability(label: &str, origin: &Url) -> String {
    serde_json::json!({
        "identifier": label, "local": false, "webviews": [label],
        "remote": { "urls": [format!("{}/*", origin.origin().ascii_serialization())] },
        "permissions": EDITOR_PERMISSIONS
    })
    .to_string()
}

pub fn project_action(action: &str) -> bool {
    matches!(
        action,
        "new"
            | "open"
            | "import"
            | "save"
            | "saveAs"
            | "close"
            | "openFolder"
            | "logs"
            | "clientInfo"
            | "clientUpdate"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn line_protocol_roundtrips() {
        let value = serde_json::json!({"action":"open","path":"D:\\演示\n文件"});
        let msg = Message::request(1, "perform", value.clone());
        let line = serde_json::to_string(&msg).unwrap();
        assert!(!line.contains('\n'));
        let decoded: Message = serde_json::from_str(&line).unwrap();
        assert_eq!(decoded.params, value);
        let error = Message::response(1, Err("错误".into()));
        assert_eq!(
            serde_json::from_str::<Message>(&serde_json::to_string(&error).unwrap())
                .unwrap()
                .error
                .as_deref(),
            Some("错误")
        );
    }
    #[test]
    fn exact_origin_and_capability() {
        let origin = editor_origin("http://127.0.0.1:53721/").unwrap();
        let cap: Value = serde_json::from_str(&editor_capability("editor-5", &origin)).unwrap();
        assert_eq!(cap["remote"]["urls"][0], "http://127.0.0.1:53721/*");
        assert_eq!(cap["webviews"][0], "editor-5");
        assert_eq!(cap["local"], false);
        for invalid in [
            "https://127.0.0.1:53721/",
            "http://localhost:53721/",
            "http://127.0.0.1/",
            "http://127.0.0.1:53721/a",
            "http://user@127.0.0.1:53721/",
        ] {
            assert!(editor_origin(invalid).is_err(), "{invalid}");
        }
        assert!(same_origin(&origin, &origin.join("1?studio=1").unwrap()));
        assert!(!same_origin(
            &origin,
            &Url::parse("http://127.0.0.1:53722/").unwrap()
        ));
    }
    #[test]
    fn no_arbitrary_project_action() {
        for action in [
            "new",
            "open",
            "import",
            "save",
            "saveAs",
            "close",
            "openFolder",
            "logs",
            "clientInfo",
            "clientUpdate",
        ] {
            assert!(project_action(action))
        }
        assert!(!project_action("shell"));
    }
}
