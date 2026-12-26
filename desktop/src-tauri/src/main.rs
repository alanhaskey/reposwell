#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod account;
mod balance;
mod clone_repo;
mod download;
mod evidence;
mod gitee;
mod github;
mod intros;
mod jobs;
mod media;
#[cfg(target_os = "macos")]
mod menu;
mod model;
#[cfg(target_os = "macos")]
mod native;
#[cfg(not(target_os = "macos"))]
#[path = "native_portable.rs"]
mod native;
mod opening;
mod platform;
mod provider;
mod report;
mod research;
mod storage;
mod store;
mod taste;
mod translate;
mod update;
mod watch;
use provider::{Platform, Repo, Source};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use store::Store;
use tauri::{Emitter, Manager, State};
use tokio::sync::Semaphore;

struct App {
    db: Store,
    jobs: jobs::Jobs,
    clone_jobs: std::sync::Mutex<
        std::collections::HashMap<u64, std::sync::Arc<std::sync::atomic::AtomicU8>>,
    >,
    source_index: research::index::Cache,
    index_slots: std::sync::Arc<Semaphore>,
    samples: research::samples::Pending,
    http: reqwest::Client,
    #[cfg(test)]
    fixture_port: Option<u16>,
    model_slots: Semaphore,
    repo_slots: Semaphore,
    openings: opening::Openings,
    intro_lock: tokio::sync::Mutex<()>,
    star_lock: tokio::sync::Mutex<()>,
    media_slots: Semaphore,
    evidence_slots: Semaphore,
    monitor: watch::Monitor,
}
impl App {
    fn new(db: Store) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .user_agent(concat!("RepoSwell-Desktop/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            db,
            jobs: jobs::Jobs::default(),
            clone_jobs: Default::default(),
            source_index: Default::default(),
            index_slots: std::sync::Arc::new(Semaphore::new(2)),
            samples: Default::default(),
            http,
            #[cfg(test)]
            fixture_port: None,
            model_slots: Semaphore::new(2),
            repo_slots: Semaphore::new(3),
            openings: opening::Openings::default(),
            intro_lock: tokio::sync::Mutex::new(()),
            star_lock: tokio::sync::Mutex::new(()),
            media_slots: Semaphore::new(2),
            evidence_slots: Semaphore::new(3),
            monitor: watch::Monitor::default(),
        })
    }
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
async fn limited(mut r: reqwest::Response, max: usize) -> Result<Vec<u8>, String> {
    let mut out = vec![];
    while let Some(chunk) = r.chunk().await.map_err(|_| "接收数据失败")? {
        if out.len() + chunk.len() > max {
            return Err("资料过大，暂不支持".into());
        }
        out.extend_from_slice(&chunk)
    }
    Ok(out)
}

#[tauri::command]
async fn search(
    app: State<'_, App>,
    query: String,
    semantic: bool,
    source: Option<Source>,
) -> Result<Value, String> {
    let start = Instant::now();
    let source = source.unwrap_or_default();
    let r = model::search(&app, &query, semantic, source).await;
    let elapsed = start.elapsed().as_millis() as u64;
    match source {
        Source::Github => (),
        Source::Gitee => app.db.stat("search_gitee", elapsed),
        Source::All => app.db.stat("search_all", elapsed),
    }
    app.db
        .stat(if semantic { "semantic" } else { "keyword" }, elapsed);
    match &r {
        Err(_) => app.db.stat("search_error", 0),
        Ok(v) if array(&v["items"]).is_empty() => app.db.stat("empty", 0),
        _ => (),
    };
    r
}
#[tauri::command]
async fn trending(app: State<'_, App>, period: String, force: bool) -> Result<Value, String> {
    let mut result = github::trending(&app, &period, force).await?;
    intros::enrich(&app.db, &mut result);
    Ok(result)
}
#[tauri::command]
async fn starred(app: State<'_, App>, force: bool) -> Result<Value, String> {
    let mut result = github::starred(&app, force).await?;
    if let Some(items) = result["items"].as_array_mut() {
        intros::cached_only(&app.db, items);
    }
    Ok(result)
}
#[tauri::command]
async fn file(
    app: State<'_, App>,
    name: String,
    path: String,
    revision: Option<String>,
) -> Result<Value, String> {
    provider::file(&app, &name, &path, revision.as_deref()).await
}
#[tauri::command]
fn library(app: State<'_, App>) -> Result<Vec<Value>, String> {
    let mut rows = app.db.library()?;
    intros::cached_only(&app.db, &mut rows);
    Ok(rows)
}
#[tauri::command]
fn bookmark(app: State<'_, App>, name: String, saved: bool) -> Result<(), String> {
    app.db.bookmark(&name, saved)?;
    if saved {
        app.db.stat("bookmark", 0)
    }
    Ok(())
}
#[tauri::command]
fn settings(app: State<'_, App>) -> Value {
    app.db.settings()
}
#[tauri::command]
fn save_settings(app: State<'_, App>, values: Value) -> Result<Value, String> {
    let settings = app.db.save(values)?;
    if settings["metrics"] == false {
        app.samples.discard();
    }
    Ok(settings)
}
#[tauri::command]
fn usage(app: State<'_, App>, days: u32) -> Result<Value, String> {
    Ok(json!({"events":app.db.stats(days)?, "rows":app.db.token_rows(days)?}))
}
#[tauri::command]
fn dsh_status(app: State<'_, App>) -> Value {
    research::dsh::status(&app)
}
#[tauri::command]
fn codex_status(app: State<'_, App>) -> Value {
    research::codex::status(&app)
}
#[tauri::command]
fn clear_usage(app: State<'_, App>) -> Result<(), String> {
    app.db.clear_stats()
}
#[tauri::command]
fn track(app: State<'_, App>, key: String) {
    if allowed_event(&key) {
        app.db.stat(&key, 0)
    }
}
fn allowed_event(key: &str) -> bool {
    matches!(
        key,
        "front"
            | "background"
            | "seen"
            | "unseen"
            | "closed_pending"
            | "switch"
            | "picked"
            | "file"
            | "readme"
            | "github"
            | "gitee"
            | "retry"
            | "discover"
            | "taste"
            | "recommend_open"
            | "history"
            | "trending"
            | "saved"
            | "saved_search"
            | "saved_pick"
            | "stars_search"
            | "stars_pick"
            | "inbox"
            | "notice_open"
            | "stars"
    )
}
fn external_link(url: &str) -> Result<reqwest::Url, String> {
    let link = reqwest::Url::parse(url).map_err(|_| "链接无效")?;
    if link.scheme() != "https"
        || !matches!(link.host_str(), Some("github.com" | "gitee.com"))
        || link.port().is_some()
        || !link.username().is_empty()
        || link.password().is_some()
    {
        return Err("只允许打开 GitHub 或 Gitee 链接".into());
    }
    Ok(link)
}
fn hide_on_close(
    windows: bool,
    tray_ready: bool,
    watch_enabled: bool,
    watch_background: bool,
) -> bool {
    // Windows keeps running in the tray by default; the tray's explicit
    // "退出 RepoSwell" item is the real quit. Linux keeps the previous opt-in
    // behavior because some desktops do not provide a tray.
    tray_ready && (windows || (watch_enabled && watch_background))
}
#[tauri::command]
fn external(url: String) -> Result<(), String> {
    let link = external_link(&url)?;
    platform::open_url(link.as_str())
}
fn main() {
    if research::repo_tool::serve_if_requested() {
        return;
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build);
    #[cfg(target_os = "macos")]
    let builder = builder.on_menu_event(|app, event| {
        let action = event.id().as_ref();
        if action == "about" {
            native::show_about();
            return;
        }
        if matches!(
            action,
            "search"
                | "new"
                | "reopen-tab"
                | "sidebar"
                | "close"
                | "export"
                | "settings"
                | "previous-tab"
                | "next-tab"
        ) {
            let _ = app.emit("workspace-action", action);
        }
    });
    builder
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(app) = window.try_state::<App>() {
                    let o = app.db.options();
                    if hide_on_close(
                        cfg!(target_os = "windows"),
                        native::background_window_available(),
                        o.enabled,
                        o.background,
                    ) {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            std::fs::create_dir_all(&folder)?;
            let db = Store::open(&folder.join("desktop.sqlite3"))?;
            db.prune();
            app.manage(App::new(db)?);
            let cleanup = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(300)).await;
                    cleanup.state::<App>().source_index.expire();
                    cleanup.state::<App>().db.expire_samples();
                }
            });
            native::install(app.handle());
            watch::schedule(app.handle().clone());
            app.state::<App>().monitor.wake.notify_one();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            native::show_about,
            clone_repo::picker::pick_clone_dir,
            clone_repo::clone_repo,
            clone_repo::cancel_clone,
            provider::author_repositories,
            native::take_notice_open,
            native::notification_permission,
            native::test_notification,
            watch::notification_state,
            watch::save_notifications,
            watch::mark_notices,
            watch::check_notifications,
            taste::recommendations,
            research::ask_project,
            research::cancel_research,
            research::research_threads,
            research::save_research_thread,
            research::delete_research_thread,
            research::engines::engine_install,
            research::engines::engine_install_cancel,
            dsh_status,
            codex_status,
            research::samples::save_research_sample,
            research::samples::remove_research_sample,
            research::samples::clear_research_samples,
            update::update_check,
            update::update_download,
            update::update_open,
            translate::translation_control,
            translate::translate_selection,
            translate::translate,
            media::preview_media,
            download::download_asset,
            download::cancel_download,
            github::repo_star,
            provider::releases,
            provider::branches,
            provider::branch_snapshot,
            provider::branch_brief,
            model::release_summary,
            model::verify_model,
            report::export_pdf,
            opening::analyze,
            search,
            trending,
            starred,
            file,
            library,
            bookmark,
            settings,
            save_settings,
            balance::account_balance,
            account::verify_gitee,
            account::verify_github,
            provider::search_more,
            intros::project_intros,
            evidence::verify_candidates,
            usage,
            clear_usage,
            storage::storage_overview,
            storage::clear_cache,
            storage::clear_research_threads,
            storage::backup_now,
            storage::restore_backup,
            storage::delete_backup,
            track,
            external
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 RepoSwell")
        .run(|handle, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                native::reveal(handle);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (handle, event);
        });
}
#[cfg(test)]
mod tests;
