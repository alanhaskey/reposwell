//! Windows/Linux implementations of the small native surface used by the UI.
//! The macOS build keeps `native.rs` and its AppKit/UserNotifications code.
use super::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_notification::{NotificationExt, PermissionState};

static HANDLE: OnceLock<AppHandle> = OnceLock::new();
static PENDING: AtomicBool = AtomicBool::new(false);
static TRAY_READY: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn show_about() {
    let Some(handle) = HANDLE.get() else {
        return;
    };
    let version = handle.package_info().version.to_string();
    handle
        .dialog()
        .message(format!(
            "RepoSwell · 仓潮\n版本 {version}\n\n本地优先的 GitHub / Gitee 项目阅读与研究桌面应用。"
        ))
        .title("关于 RepoSwell")
        .kind(MessageDialogKind::Info)
        .show(|_| {});
}

fn open_inbox(handle: &AppHandle) {
    PENDING.store(true, Ordering::Release);
    reveal(handle);
    let _ = handle.emit("notice-open", ());
}

fn install_tray(handle: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(handle, "tray-open", "打开 RepoSwell", true, None::<&str>)?;
    let about = MenuItem::with_id(handle, "tray-about", "关于 RepoSwell", true, None::<&str>)?;
    let quit = MenuItem::with_id(handle, "tray-quit", "退出 RepoSwell", true, None::<&str>)?;
    let menu = Menu::with_items(handle, &[&open, &about, &quit])?;
    let mut builder = TrayIconBuilder::with_id("reposwell-tray")
        .menu(&menu)
        .tooltip("RepoSwell · 仓潮")
        .show_menu_on_left_click(false);
    if let Some(icon) = handle.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => reveal(app),
            "tray-about" => show_about(),
            "tray-quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => reveal(tray.app_handle()),
            _ => {}
        })
        .build(handle)?;
    Ok(())
}

pub fn install(handle: &tauri::AppHandle) {
    let _ = HANDLE.set(handle.clone());
    let h = handle.clone();
    let _ = handle.notification().on_action(move |action| {
        if matches!(action.action_id(), "tap" | "default") {
            open_inbox(&h);
        }
    });
    TRAY_READY.store(install_tray(handle).is_ok(), Ordering::Release);
}

/// Closing the last window can hide it only when there is another way back in
/// (the tray on Windows/Linux, the Dock on macOS).
pub fn background_window_available() -> bool {
    TRAY_READY.load(Ordering::Acquire)
}

pub fn reveal(handle: &tauri::AppHandle) {
    if let Some(w) = handle.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
pub fn take_notice_open() -> bool {
    PENDING.swap(false, Ordering::AcqRel)
}

#[tauri::command]
pub async fn notification_permission(ask: bool) -> &'static str {
    let Some(handle) = HANDLE.get() else {
        return "unavailable";
    };
    let state = if ask {
        handle.notification().request_permission()
    } else {
        handle.notification().permission_state()
    };
    match state {
        Ok(PermissionState::Granted) => "allowed",
        Ok(PermissionState::Denied) => "denied",
        Ok(PermissionState::Prompt | PermissionState::PromptWithRationale) => "undecided",
        Err(_) => "unavailable",
    }
}

pub async fn deliver(title: &str, body: &str, sound: bool) -> Result<(), String> {
    let handle = HANDLE.get().ok_or("通知服务尚未就绪")?;
    let mut builder = handle.notification().builder().title(title).body(body);
    if sound {
        builder = builder.sound("default");
    }
    builder
        .show()
        .map_err(|_| "系统未接受通知，请检查系统通知设置".to_string())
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
