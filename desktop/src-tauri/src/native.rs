//! Only the explicit settings action asks macOS for permission. Notification clicks open the inbox,
//! never a paid analysis or an external URL. Latch clicks arriving before the webview is ready.
use super::*;
use std::ffi::{c_char, c_void, CString};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tokio::sync::oneshot;
static HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
static PENDING: AtomicBool = AtomicBool::new(false);
type Reply = extern "C" fn(*mut c_void, i32);
unsafe extern "C" {
    fn rs_show_about();
    fn rs_install(open: extern "C" fn());
    fn rs_permission(ask: bool, ctx: *mut c_void, reply: Reply);
    fn rs_deliver(
        title: *const c_char,
        body: *const c_char,
        sound: bool,
        ctx: *mut c_void,
        reply: Reply,
    );
}
#[tauri::command]
pub fn show_about() {
    // Both the system menu and the settings tab use the same AppKit panel.
    unsafe { rs_show_about() }
}
pub fn install(handle: &tauri::AppHandle) {
    let _ = HANDLE.set(handle.clone());
    unsafe { rs_install(open_inbox) }
}
/// macOS keeps the app in the Dock, so hiding the only window is recoverable.
pub fn background_window_available() -> bool {
    true
}
pub fn reveal(handle: &tauri::AppHandle) {
    if let Some(w) = handle.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}
extern "C" fn open_inbox() {
    PENDING.store(true, Ordering::Release);
    if let Some(handle) = HANDLE.get() {
        reveal(handle);
        let _ = handle.emit("notice-open", ());
    }
}
#[tauri::command]
pub fn take_notice_open() -> bool {
    PENDING.swap(false, Ordering::AcqRel)
}
extern "C" fn finish(ctx: *mut c_void, code: i32) {
    // Each native completion takes ownership of one boxed sender, even if the caller timed out.
    let tx = unsafe { Box::from_raw(ctx.cast::<oneshot::Sender<i32>>()) };
    let _ = tx.send(code);
}
fn request(start: impl FnOnce(*mut c_void, Reply)) -> oneshot::Receiver<i32> {
    let (tx, rx) = oneshot::channel();
    start(Box::into_raw(Box::new(tx)).cast(), finish);
    rx
}
async fn wait(rx: oneshot::Receiver<i32>) -> i32 {
    tokio::time::timeout(Duration::from_secs(90), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(-1)
}
#[tauri::command]
pub async fn notification_permission(ask: bool) -> &'static str {
    match wait(request(|ctx, cb| unsafe { rs_permission(ask, ctx, cb) })).await {
        2 => "allowed",
        1 => "denied",
        0 => "undecided",
        _ => "unavailable",
    }
}
pub async fn deliver(title: &str, body: &str, sound: bool) -> Result<(), String> {
    if notification_permission(false).await != "allowed" {
        return Err("未获得 macOS 通知权限，请在系统设置中允许 RepoSwell 发送通知".into());
    }
    let clean = |s: &str| CString::new(s.replace('\0', "")).unwrap();
    let (title, body) = (clean(title), clean(body));
    let code = wait(request(|ctx, cb| unsafe {
        rs_deliver(title.as_ptr(), body.as_ptr(), sound, ctx, cb)
    }))
    .await;
    if code != 0 {
        return Err("系统未接受通知，请检查通知权限".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn test_notification(sound: bool) -> Result<(), String> {
    deliver(
        "仓潮 · 通知测试",
        "系统通知已接通。点击此处打开消息中心。",
        sound,
    )
    .await
}
