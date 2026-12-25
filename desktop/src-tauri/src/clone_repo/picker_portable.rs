//! Native folder picker for Windows/Linux via tauri-plugin-dialog.
//! The macOS sheet implementation stays in `picker.rs`.
use super::*;
use tauri_plugin_dialog::DialogExt;

type Selection = Result<Option<String>, String>;

#[tauri::command]
pub async fn pick_clone_dir(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, App>,
) -> Selection {
    let initial = PathBuf::from(state.db.last_clone_folder());
    let (tx, rx) = tokio::sync::oneshot::channel::<Selection>();
    let mut dialog = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("选择克隆仓库的保存位置");
    if initial.is_absolute() && initial.is_dir() {
        dialog = dialog.set_directory(&initial);
    }
    dialog.pick_folder(move |choice| {
        let selection = match choice {
            None => Ok(None),
            Some(file) => match file.into_path() {
                Ok(path) if path.is_absolute() && path.is_dir() => path
                    .into_os_string()
                    .into_string()
                    .map(Some)
                    .map_err(|_| "无法读取所选文件夹".to_string()),
                Ok(_) => Err("无法读取所选文件夹".into()),
                Err(_) => Err("无法读取所选文件夹".into()),
            },
        };
        let _ = tx.send(selection);
    });
    let selection = rx.await.map_err(|_| "文件夹选择器已关闭")??;
    if let Some(path) = &selection {
        state.db.set_last_clone_folder(path)?;
    }
    Ok(selection)
}
