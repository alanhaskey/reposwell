//! Local storage maintenance: rebuildable cache and consistent SQLite snapshots.
use super::*;
use chrono::Local;
use rusqlite::{Connection, OpenFlags};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

const BACKUP_KEEP: usize = 7;
const BACKUP_PREFIX: &str = "RepoSwell-";
const BACKUP_SUFFIX: &str = ".sqlite3";

fn backup_dir(app: &App) -> PathBuf {
    app.db
        .database_path()
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
        .join("backups")
}

fn valid_backup_name(name: &str) -> bool {
    name.starts_with(BACKUP_PREFIX)
        && name.ends_with(BACKUP_SUFFIX)
        && name.len() > BACKUP_PREFIX.len() + BACKUP_SUFFIX.len()
        && !name.contains(['/', '\\'])
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn list_backups(app: &App) -> Result<Vec<Value>, String> {
    let dir = backup_dir(app);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("无法读取备份目录".into()),
    };
    let mut result = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|_| "无法读取备份目录")?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !valid_backup_name(&name)
            || !entry.file_type().map_err(|_| "无法读取备份目录")?.is_file()
        {
            continue;
        }
        let meta = entry.metadata().map_err(|_| "无法读取备份目录")?;
        let at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        result.push(json!({"name":name, "bytes":meta.len(), "at":at}));
    }
    result.sort_by(|a, b| {
        b["name"]
            .as_str()
            .unwrap_or("")
            .cmp(a["name"].as_str().unwrap_or(""))
    });
    Ok(result)
}

fn database_bytes(app: &App) -> u64 {
    let path = app.db.database_path();
    if path == Path::new(":memory:") {
        return 0;
    }
    let mut total = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let mut wal = path.as_os_str().to_os_string();
    wal.push("-wal");
    total += fs::metadata(PathBuf::from(wal))
        .map(|m| m.len())
        .unwrap_or(0);
    total
}

pub fn overview(app: &App) -> Result<Value, String> {
    let (cache_entries, cache_bytes) = app.db.cache_summary()?;
    let (thread_entries, thread_bytes) = app.db.research_thread_summary()?;
    Ok(json!({
        "databaseBytes":database_bytes(app),
        "cacheEntries":cache_entries,
        "cacheBytes":cache_bytes,
        "researchThreads":thread_entries,
        "researchThreadBytes":thread_bytes,
        "backupKeep":BACKUP_KEEP,
        "backupDir":backup_dir(app).to_string_lossy(),
        "backups":list_backups(app)?,
    }))
}

pub fn clear_cache_impl(app: &App) -> Result<Value, String> {
    app.db.clear_cache()?;
    app.source_index.clear();
    overview(app)
}

pub fn clear_research_threads_impl(app: &App) -> Result<Value, String> {
    app.db.clear_research_threads()?;
    overview(app)
}

fn write_backup(app: &App) -> Result<Value, String> {
    let dir = backup_dir(app);
    fs::create_dir_all(&dir).map_err(|_| "无法创建备份目录".to_string())?;
    let now = Local::now();
    let stamp = format!(
        "{}-{:03}",
        now.format("%Y%m%d-%H%M%S"),
        now.timestamp_subsec_millis()
    );
    let mut chosen = None;
    for i in 1..=999 {
        let name = format!("{BACKUP_PREFIX}{stamp}-{i:03}{BACKUP_SUFFIX}");
        let path = dir.join(&name);
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => {
                chosen = Some((name, path));
                break;
            }
            _ => {}
        }
    }
    let (name, target) = chosen.ok_or("同名备份过多，请清理旧备份")?;
    let temp = tempfile::Builder::new()
        .prefix(".reposwell-backup-")
        .suffix(".tmp")
        .tempfile_in(&dir)
        .map_err(|_| "无法写入备份目录".to_string())?;
    app.db.backup_to(temp.path())?;
    temp.as_file()
        .sync_all()
        .map_err(|_| "无法保存备份文件".to_string())?;
    let bytes = temp
        .as_file()
        .metadata()
        .map_err(|_| "无法读取备份文件".to_string())?
        .len();
    temp.persist_noclobber(&target)
        .map_err(|_| "无法保存备份文件".to_string())?;
    Ok(json!({"name":name, "bytes":bytes}))
}

fn prune_backups(app: &App, keep: usize) -> Result<(), String> {
    let items = list_backups(app)?;
    for item in items.iter().skip(keep) {
        let path = backup_dir(app).join(item["name"].as_str().unwrap_or(""));
        match fs::remove_file(path) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err("无法清理旧备份".into()),
        }
    }
    Ok(())
}

pub fn backup_now_impl(app: &App) -> Result<Value, String> {
    let made = write_backup(app)?;
    prune_backups(app, BACKUP_KEEP)?;
    let mut info = overview(app)?;
    info["file"] = made["name"].clone();
    Ok(info)
}

fn backup_path(app: &App, name: &str) -> Result<PathBuf, String> {
    if !valid_backup_name(name) {
        return Err("备份文件名无效".into());
    }
    let path = backup_dir(app).join(name);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_file() => Ok(path),
        _ => Err("备份文件不存在".into()),
    }
}

fn verify_backup(path: &Path) -> Result<(), String> {
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| "无法打开备份文件".to_string())?;
    let check: String = c
        .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))
        .map_err(|_| "备份文件校验失败".to_string())?;
    let tables: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('prefs','library','cache','stats')",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "备份文件校验失败".to_string())?;
    if check != "ok" || tables != 4 {
        return Err("备份文件不完整或已损坏".into());
    }
    Ok(())
}

fn active_work(app: &App) -> bool {
    app.jobs.active() || !app.clone_jobs.lock().unwrap().is_empty()
}

pub fn restore_backup_impl(app: &App, name: &str) -> Result<Value, String> {
    if active_work(app) {
        return Err("请等待进行中的任务结束后再恢复备份".into());
    }
    let path = backup_path(app, name)?;
    verify_backup(&path)?;
    write_backup(app).map_err(|_| "无法先备份当前数据，未执行恢复".to_string())?;
    if let Err(error) = app.db.restore_from(&path) {
        let _ = prune_backups(app, BACKUP_KEEP);
        return Err(error);
    }
    app.source_index.clear();
    prune_backups(app, BACKUP_KEEP)?;
    let mut info = overview(app)?;
    info["file"] = json!(name);
    Ok(info)
}

pub fn delete_backup_impl(app: &App, name: &str) -> Result<Value, String> {
    let path = backup_path(app, name)?;
    fs::remove_file(&path).map_err(|_| "无法删除备份文件".to_string())?;
    let mut info = overview(app)?;
    info["file"] = json!(name);
    Ok(info)
}

#[tauri::command]
pub fn storage_overview(app: State<'_, App>) -> Result<Value, String> {
    overview(&app)
}

#[tauri::command]
pub fn clear_cache(app: State<'_, App>) -> Result<Value, String> {
    clear_cache_impl(&app)
}

#[tauri::command]
pub fn clear_research_threads(app: State<'_, App>) -> Result<Value, String> {
    clear_research_threads_impl(&app)
}

#[tauri::command]
pub fn backup_now(app: State<'_, App>) -> Result<Value, String> {
    backup_now_impl(&app)
}

#[tauri::command]
pub fn restore_backup(app: State<'_, App>, file: String) -> Result<Value, String> {
    restore_backup_impl(&app, &file)
}

#[tauri::command]
pub fn delete_backup(app: State<'_, App>, file: String) -> Result<Value, String> {
    delete_backup_impl(&app, &file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_app(dir: &tempfile::TempDir) -> App {
        App::new(Store::open(&dir.path().join("desktop.sqlite3")).unwrap()).unwrap()
    }

    #[test]
    fn clear_cache_keeps_library_and_settings() {
        let dir = tempfile::tempdir().unwrap();
        let app = memory_app(&dir);
        app.db
            .remember(&json!({"name":"demo/cut","stars":3}))
            .unwrap();
        app.db.bookmark("demo/cut", true).unwrap();
        app.db.set("endpoint", "https://old.example").unwrap();
        app.db.put("test:cache", &json!({"ok":true})).unwrap();
        app.db
            .save_research_thread("demo", &json!({"turns":[{"question":"q"}]}))
            .unwrap();
        let before = overview(&app).unwrap();
        assert_eq!(before["cacheEntries"], 1);
        assert!(before["cacheBytes"].as_u64().unwrap() > 0);
        assert_eq!(before["researchThreads"], 1);
        assert!(before["researchThreadBytes"].as_u64().unwrap() > 0);
        let after = clear_cache_impl(&app).unwrap();
        assert_eq!(after["cacheEntries"], 0);
        assert_eq!(after["cacheBytes"], 0);
        assert_eq!(after["researchThreads"], 1);
        assert!(after["researchThreadBytes"].as_u64().unwrap() > 0);
        assert!(app.db.cache("test:cache", 60).is_none());
        assert_eq!(app.db.settings()["endpoint"], "https://old.example");
        assert_eq!(app.db.library().unwrap()[0]["saved"], true);
        let after_threads = clear_research_threads_impl(&app).unwrap();
        assert_eq!(after_threads["researchThreads"], 0);
        assert_eq!(after_threads["researchThreadBytes"], 0);
        assert_eq!(app.db.settings()["endpoint"], "https://old.example");
    }

    #[test]
    fn backups_rotate_restore_and_protect_running_work() {
        let dir = tempfile::tempdir().unwrap();
        let app = memory_app(&dir);
        app.db
            .remember(&json!({"name":"demo/cut","stars":3}))
            .unwrap();
        app.db.bookmark("demo/cut", true).unwrap();
        app.db.set("endpoint", "https://old.example").unwrap();
        app.db.put("restore:cache", &json!({"ok":true})).unwrap();
        let made = backup_now_impl(&app).unwrap();
        let file = made["file"].as_str().unwrap().to_owned();
        assert_eq!(made["backups"].as_array().unwrap().len(), 1);
        app.db.bookmark("demo/cut", false).unwrap();
        app.db.set("endpoint", "https://new.example").unwrap();
        app.db.clear_cache().unwrap();
        let job = app.jobs.start(jobs::Kind::Research, 1).unwrap();
        assert!(restore_backup_impl(&app, &file)
            .unwrap_err()
            .contains("任务"));
        drop(job);
        let restored = restore_backup_impl(&app, &file).unwrap();
        assert_eq!(app.db.library().unwrap()[0]["saved"], true);
        assert_eq!(app.db.settings()["endpoint"], "https://old.example");
        assert!(app.db.cache("restore:cache", 60).is_some());
        assert!(restored["backups"].as_array().unwrap().len() >= 2);
        assert!(restore_backup_impl(&app, "../desktop.sqlite3").is_err());
        for _ in 0..8 {
            backup_now_impl(&app).unwrap();
        }
        assert_eq!(
            overview(&app).unwrap()["backups"].as_array().unwrap().len(),
            BACKUP_KEEP
        );
        let backups = overview(&app).unwrap();
        let victim = backups["backups"][0]["name"].as_str().unwrap().to_owned();
        let removed = delete_backup_impl(&app, &victim).unwrap();
        assert_eq!(
            removed["backups"].as_array().unwrap().len(),
            BACKUP_KEEP - 1
        );
        assert!(!backup_dir(&app).join(&victim).exists());
        assert!(delete_backup_impl(&app, "../desktop.sqlite3").is_err());
    }
}
