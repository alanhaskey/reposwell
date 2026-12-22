//! Keep the panel and its NSURL on the AppKit thread. Only an owned Rust
//! result crosses back to the IPC task; no erased pointer or foreign free.
use super::*;
use block2::RcBlock;
use objc2_app_kit::{NSApplication, NSModalResponseCancel, NSModalResponseOK, NSOpenPanel};
use objc2_foundation::{MainThreadMarker, NSString, NSURL};
use std::cell::Cell;
use tokio::sync::oneshot;

type Selection = Result<Option<String>, String>;

fn selected_path(response: isize, url: Option<&NSURL>) -> Selection {
    if response == NSModalResponseCancel {
        return Ok(None);
    }
    if response != NSModalResponseOK {
        return Err("无法打开文件夹选择器".into());
    }
    let path = url
        .filter(|url| url.isFileURL())
        .and_then(NSURL::to_file_path)
        .filter(|p| p.is_absolute())
        .and_then(|p| p.into_os_string().into_string().ok())
        .ok_or("无法读取所选文件夹")?;
    Ok(Some(path))
}

// AppKit copies the block until the sheet finishes. The typed sender can
// be consumed only once, even if the IPC caller is gone by then.
fn completion(
    tx: oneshot::Sender<Selection>,
    read: impl Fn(isize) -> Selection + 'static,
) -> RcBlock<dyn Fn(isize)> {
    let pending = Cell::new(Some(tx));
    RcBlock::new(move |response| {
        if let Some(tx) = pending.take() {
            let _ = tx.send(read(response));
        }
    })
}

fn choose(initial: &Path, tx: oneshot::Sender<Selection>) {
    let Some(main) = MainThreadMarker::new() else {
        return;
    };
    let Some(window) = NSApplication::sharedApplication(main).mainWindow() else {
        return;
    };
    if window.attachedSheet().is_some() {
        let _ = tx.send(Err("请先关闭当前窗口的对话框".into()));
        return;
    }
    let panel = NSOpenPanel::openPanel(main);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(false);
    panel.setAllowsMultipleSelection(false);
    panel.setCanCreateDirectories(true);
    panel.setPrompt(Some(&NSString::from_str("选择文件夹")));
    panel.setMessage(Some(&NSString::from_str("选择克隆仓库的保存位置")));
    if initial.is_absolute() && initial.is_dir() {
        panel.setDirectoryURL(NSURL::from_directory_path(initial).as_deref());
    }
    let source = panel.clone();
    let done = completion(tx, move |response| {
        selected_path(response, source.URL().as_deref())
    });
    panel.beginSheetModalForWindow_completionHandler(&window, &done);
}

async fn receive(db: &Store, rx: oneshot::Receiver<Selection>) -> Selection {
    let selection = rx.await.map_err(|_| "文件夹选择器已关闭")??;
    if let Some(path) = &selection {
        db.set_last_clone_folder(path)?;
    }
    Ok(selection)
}

#[tauri::command]
pub async fn pick_clone_dir(app: tauri::AppHandle, state: State<'_, App>) -> Selection {
    let initial = PathBuf::from(state.db.last_clone_folder());
    let (tx, rx) = oneshot::channel::<Selection>();
    app.run_on_main_thread(move || {
        choose(&initial, tx);
    })
    .map_err(|_| "无法打开文件夹选择器")?;
    receive(&state.db, rx).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn native_url_survives_panel_release_and_cancel_preserves_last_folder() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        let dir = tempfile::Builder::new()
            .prefix("仓潮 进度 #")
            .tempdir()
            .unwrap();
        for _ in 0..12 {
            let (tx, rx) = oneshot::channel();
            {
                let url = NSURL::from_directory_path(dir.path()).unwrap();
                let done = completion(tx, move |response| selected_path(response, Some(&url)));
                let copied = done.clone();
                drop(done);
                copied.call((NSModalResponseOK,));
                copied.call((NSModalResponseCancel,));
            }
            let path = receive(&db, rx).await.unwrap().unwrap();
            assert_eq!(Path::new(&path), dir.path());
            let (tx, rx) = oneshot::channel();
            completion(tx, |response| selected_path(response, None)).call((NSModalResponseCancel,));
            assert_eq!(receive(&db, rx).await.unwrap(), None);
            assert_eq!(db.last_clone_folder(), path);
            assert!(!db.settings().to_string().contains(&path));
        }
        let (tx, rx) = oneshot::channel();
        drop(rx);
        completion(tx, |response| selected_path(response, None)).call((NSModalResponseCancel,));
        assert!(selected_path(NSModalResponseOK, None).is_err());
        let (tx, rx) = oneshot::channel();
        drop(tx);
        assert!(receive(&db, rx).await.is_err());
    }
}
