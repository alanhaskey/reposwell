mod account;
mod balance;
mod download;
mod evidence;
mod gitee;
mod github;
mod intros;
mod media;
mod menu;
mod model;
mod native;
mod provider;
mod report;
mod store;
mod taste;
mod translate;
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
    http: reqwest::Client,
    model_slots: Semaphore,
    repo_slots: Semaphore,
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
            http,
            model_slots: Semaphore::new(2),
            repo_slots: Semaphore::new(3),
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
async fn analyze(
    app: State<'_, App>,
    window: tauri::WebviewWindow,
    name: String,
    force: bool,
    id: u32,
) -> Result<Value, String> {
    let _permit = app.repo_slots.acquire().await.map_err(|_| "任务已取消")?;
    let start = Instant::now();
    let repo = Repo::parse(&name)?;
    let cfg = app.db.platform_config(repo.platform, true)?;
    let mut view = repo
        .profile(&app, &cfg, force)
        .await
        .inspect_err(|_| app.db.stat("repo_error", 0))?;
    app.db.stat("profile", start.elapsed().as_millis() as u64);
    app.db.ensure_card(&view)?;
    let _ = window.emit("repo-profile", json!({"id":id,"view":view}));
    match model::brief(&app, &cfg, &view, force).await {
        Ok(b) => {
            if b["cached"] == true {
                app.db.stat("brief_hit", 0);
            }
            view["brief"] = b;
        }
        Err(e) => {
            app.db.stat("brief_error", 0);
            view["briefError"] = json!(e);
        }
    }
    app.db.remember(&view)?;
    Ok(view)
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
    github::starred(&app, force).await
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
    app.db.library()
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
    app.db.save(values)
}
#[tauri::command]
fn usage(app: State<'_, App>, days: u32) -> Result<Value, String> {
    Ok(json!({"events":app.db.stats(days)?, "rows":app.db.token_rows(days)?}))
}
#[tauri::command]
fn clear_usage(app: State<'_, App>) -> Result<(), String> {
    app.db.clear_stats()
}
#[tauri::command]
fn track(app: State<'_, App>, key: String) {
    if matches!(
        key.as_str(),
        "front"
            | "background"
            | "seen"
            | "unseen"
            | "closed_pending"
            | "switch"
            | "picked"
            | "compare"
            | "file"
            | "download"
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
            | "inbox"
            | "notice_open"
            | "stars"
    ) {
        app.db.stat(&key, 0)
    }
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
#[tauri::command]
fn external(url: String) -> Result<(), String> {
    let link = external_link(&url)?;
    std::process::Command::new("/usr/bin/open")
        .arg(link.as_str())
        .spawn()
        .map_err(|_| "无法打开链接")?;
    Ok(())
}
fn main() {
    tauri::Builder::default()
        .menu(menu::build)
        .on_menu_event(|app, event| {
            let action = event.id().as_ref();
            if action == "about" {
                native::show_about();
                return;
            }
            if matches!(
                action,
                "search"
                    | "new"
                    | "sidebar"
                    | "close"
                    | "export"
                    | "settings"
                    | "previous-tab"
                    | "next-tab"
            ) {
                let _ = app.emit("workspace-action", action);
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(app) = window.try_state::<App>() {
                    let o = app.db.options();
                    if o.enabled && o.background {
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
            native::install(app.handle());
            watch::schedule(app.handle().clone());
            app.state::<App>().monitor.wake.notify_one();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            native::show_about,
            native::take_notice_open,
            native::notification_permission,
            native::test_notification,
            watch::notification_state,
            watch::save_notifications,
            watch::mark_notices,
            watch::check_notifications,
            taste::recommendations,
            translate::translate,
            media::preview_media,
            download::download_asset,
            github::repo_star,
            provider::releases,
            provider::branches,
            provider::branch_snapshot,
            provider::branch_brief,
            model::release_summary,
            report::export_pdf,
            analyze,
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
            track,
            external
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 RepoSwell")
        .run(|handle, event| {
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                native::reveal(handle);
            }
        });
}
#[cfg(test)]
mod tests;
