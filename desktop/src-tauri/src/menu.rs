use tauri::menu::{Menu, MenuItem, SubmenuBuilder, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Wry};

// The stock macOS File and Window menus both claim ⌘W before WKWebView sees it.
// Route that shortcut to the document, not to the only application window.
pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let application = SubmenuBuilder::new(app, &app.package_info().name)
        .item(&MenuItem::with_id(
            app,
            "about",
            "关于 RepoSwell",
            true,
            None::<&str>,
        )?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    let mut work = SubmenuBuilder::new(app, "工作区");
    for (id, label, accel) in [
        ("search", "搜索项目", "CmdOrCtrl+K"),
        ("new", "新搜索", "CmdOrCtrl+T"),
        ("reopen-tab", "恢复关闭的页签", "CmdOrCtrl+Shift+T"),
        ("sidebar", "切换搜索栏", "CmdOrCtrl+B"),
        ("close", "关闭当前页签", "CmdOrCtrl+W"),
        ("export", "导出 PDF…", "CmdOrCtrl+Shift+E"),
        ("previous-tab", "上一个页签", "CmdOrCtrl+Shift+BracketLeft"),
        ("next-tab", "下一个页签", "CmdOrCtrl+Shift+BracketRight"),
        ("settings", "设置…", "CmdOrCtrl+Comma"),
    ] {
        work = work.item(&MenuItem::with_id(app, id, label, true, Some(accel))?);
    }
    let edit = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "窗口")
        .minimize()
        .maximize()
        .fullscreen()
        .build()?;
    Menu::with_items(app, &[&application, &work.build()?, &edit, &window])
}
