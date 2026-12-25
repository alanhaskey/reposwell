//! A typed text snapshot is the only input. AppKit selects the destination;
//! neither the IPC caller nor repository content can supply a filesystem path.
use super::*;
#[cfg(target_os = "macos")]
use std::ffi::c_void;
#[cfg(target_os = "macos")]
use tokio::sync::oneshot;

#[cfg(target_os = "macos")]
type Reply = oneshot::Sender<i32>;
#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn ga_export(
        window: *mut c_void,
        bytes: *const u8,
        len: usize,
        context: *mut c_void,
        done: extern "C" fn(*mut c_void, i32),
    );
}
#[cfg(target_os = "macos")]
extern "C" fn complete(context: *mut c_void, status: i32) {
    // ga_export completes exactly once, including cancellation and setup errors.
    let reply = unsafe { Box::from_raw(context.cast::<Reply>()) };
    let _ = reply.send(status);
}
fn encode(report: &Value) -> Result<Vec<u8>, String> {
    let blocks = array(&report["blocks"]);
    if Repo::parse(text(report, "name")).is_err()
        || !matches!(
            text(report, "pane"),
            "项目解读" | "README" | "版本发布" | "文件"
        )
        || blocks.is_empty()
        || blocks.len() > 20000
        || blocks.iter().any(|b| {
            !matches!(
                b[0].as_str(),
                Some("title" | "meta" | "heading" | "label" | "lead" | "body" | "quote" | "code")
            ) || !b[1].is_string()
        })
    {
        return Err("无法导出此内容".into());
    }
    let data = serde_json::to_vec(report).map_err(|_| "无法生成报告")?;
    if data.len() > 4_000_000 {
        return Err("内容过长，无法导出 PDF".into());
    }
    Ok(data)
}
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn export_pdf(window: tauri::WebviewWindow, report: Value) -> Result<bool, String> {
    let bytes = encode(&report)?;
    let (tx, rx) = oneshot::channel();
    window
        .with_webview(move |view| {
            // Tauri runs this callback on the AppKit thread. Native code copies all
            // text before returning, and owns only the boxed completion sender.
            unsafe {
                ga_export(
                    view.ns_window(),
                    bytes.as_ptr(),
                    bytes.len(),
                    Box::into_raw(Box::new(tx)).cast(),
                    complete,
                )
            }
        })
        .map_err(|_| "无法打开保存面板")?;
    match rx.await {
        Ok(1) => Ok(true),
        Ok(0) => Ok(false),
        Ok(-2) => Err("请先关闭当前窗口的对话框".into()),
        _ => Err("无法导出 PDF，请检查保存位置与可用空间".into()),
    }
}

/// Windows/Linux export through the system print dialog from the WebView. The
/// macOS build keeps the native CoreText + NSSavePanel path above.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn export_pdf(_window: tauri::WebviewWindow, _report: Value) -> Result<bool, String> {
    Err("当前平台通过系统打印对话框导出 PDF".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn export_accepts_only_text_and_project_names() {
        let mut v = json!({"name":"example/project","pane":"项目解读","blocks":[["title","示例"]]});
        assert!(encode(&v).is_ok());
        v["name"] = json!("gitee:example/project");
        assert!(encode(&v).is_ok());
        v["name"] = json!("../file");
        assert!(encode(&v).is_err());
        v["name"] = json!("a/b");
        v["blocks"][0][1] = json!({"path":"file"});
        assert!(encode(&v).is_err());
    }
}
