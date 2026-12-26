//! Desktop-local polling. Providers return observations, never invoke a model or send a notification.
use super::*;
use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tokio::sync::Mutex;

#[derive(Default)]
pub struct Monitor {
    run: Mutex<()>,
    pub wake: tokio::sync::Notify,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Options {
    pub enabled: bool,
    pub system: bool,
    pub sound: bool,
    pub saved: bool,
    pub stars: bool,
    pub releases: bool,
    pub pushes: bool,
    pub archived: bool,
    pub hot: bool,
    pub threshold: u64,
    pub hours: u32,
    pub keep_running: bool,
    // Pre-1.4 saved files used "background" for "关闭窗口后继续检查".
    // Accept it so older prefs still deserialize, but new saves use only
    // `keep_running` (default true for everyone).
    #[serde(default, rename = "background", skip_serializing)]
    legacy_background: bool,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            enabled: false,
            system: false,
            sound: false,
            saved: true,
            stars: true,
            releases: true,
            pushes: false,
            archived: true,
            hot: true,
            threshold: 500,
            hours: 6,
            keep_running: true,
            legacy_background: false,
        }
    }
}
impl Options {
    pub fn validate(&self) -> Result<(), String> {
        if !matches!(self.hours, 1 | 3 | 6 | 12 | 24) || !(10..=1000000).contains(&self.threshold) {
            return Err("请检查巡检频率和新增星数阈值".into());
        }
        if self.enabled && !self.hot && !self.watches() {
            return Err("请至少选择一种关注来源和动态，或开启热门项目提醒".into());
        }
        Ok(())
    }
    fn watches(&self) -> bool {
        (self.saved || self.stars) && (self.releases || self.pushes || self.archived)
    }
}
#[derive(Default, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Report {
    pub at: i64,
    pub total: usize,
    pub checked: usize,
    pub failed: usize,
    pub added: usize,
    pub notes: Vec<String>,
}
#[derive(Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(default)]
pub struct Activity {
    pub pushed: String,
    pub archived: Option<bool>,
    pub tag: String,
    pub published: Option<i64>,
}
#[derive(Debug)]
pub struct Notice {
    pub provider: &'static str,
    pub name: String,
    pub kind: &'static str,
    pub detail: String,
    pub fingerprint: String,
}
impl Notice {
    pub fn project(name: &str, kind: &'static str, detail: String, fingerprint: String) -> Self {
        Self {
            provider: Repo::parse(name).expect("validated repo").platform.key(),
            name: name.to_owned(),
            kind,
            detail,
            fingerprint,
        }
    }
}
impl Activity {
    pub fn changes(&self, name: &str, old: &Self, o: &Options) -> Vec<Notice> {
        let mut changes = vec![];
        if o.archived && self.archived == Some(true) && old.archived == Some(false) {
            changes.push(Notice::project(
                name,
                "archive",
                "项目已归档，后续可能不再维护".into(),
                "archived".into(),
            ));
        }
        if o.releases
            && !self.tag.is_empty()
            && self.tag != old.tag
            && old.published.is_some()
            && self.published > old.published
        {
            changes.push(Notice::project(
                name,
                "release",
                format!("发布正式版 {}", self.tag),
                self.tag.clone(),
            ));
        }
        if o.pushes && changes.is_empty() && !old.pushed.is_empty() && self.pushed > old.pushed {
            changes.push(Notice::project(
                name,
                "push",
                "仓库有新的代码推送".into(),
                self.pushed.clone(),
            ));
        }
        changes
    }
}
fn targets(platform: Platform, saved: &[String], stars: &[Value]) -> BTreeMap<String, u8> {
    let mut names = BTreeMap::new();
    for (n, mask) in saved
        .iter()
        .map(|s| (s.as_str(), 1))
        .chain(stars.iter().map(|r| (text(r, "name"), 2)))
    {
        if Repo::parse(n).is_ok_and(|r| r.platform == platform) {
            *names.entry(n.to_lowercase()).or_default() |= mask;
        }
    }
    names
}
// Newest public stable release. An empty list is a successful observation, not an error.
fn snapshot(platform: Platform, meta: &Value, list: &Value) -> Result<Activity, String> {
    // V5 does not declare an archive flag, and project status is not archival.
    let archived = meta["archived"].as_bool();
    if platform == Platform::Github && archived.is_none() {
        return Err("仓库状态缺失".into());
    }
    let releases = list.as_array().ok_or("发布记录格式不正确")?;
    let newest = releases
        .iter()
        .filter(|r| {
            r["prerelease"] == false && r["draft"] == false && !text(r, "tag_name").is_empty()
        })
        .filter_map(|r| {
            let date = chrono::DateTime::parse_from_rfc3339(text(r, "published_at")).ok()?;
            Some((date.timestamp(), text(r, "tag_name").to_string()))
        })
        .max()
        .unwrap_or_default();
    Ok(Activity {
        pushed: text(meta, "pushed_at").into(),
        archived,
        tag: newest.1,
        published: Some(newest.0),
    })
}
async fn observe(
    app: &App,
    cfg: &store::Config,
    name: &str,
    star: Option<&Value>,
    o: &Options,
) -> Result<Activity, String> {
    let repo = Repo::parse(name)?;
    let meta = if let Some(s) = star {
        json!({"pushed_at":s["pushed"],"archived":s["archived"]})
    } else {
        repo.metadata(app, cfg).await?
    };
    let list = if o.releases {
        repo.release_rows(app, cfg, 10).await?
    } else {
        json!([])
    };
    snapshot(repo.platform, &meta, &list)
}
async fn check_projects(
    app: &App,
    platform: Platform,
    o: &Options,
    report: &mut Report,
    events: &mut Vec<Notice>,
) -> Result<(), String> {
    let saved = if o.saved {
        app.db.saved_names()?
    } else {
        vec![]
    };
    if platform == Platform::Gitee
        && (!o.saved || !(o.releases || o.pushes) || !saved.iter().any(|n| n.starts_with("gitee:")))
    {
        return Ok(());
    }
    let cfg = app.db.platform_config(platform, false)?;
    let mut complete = true;
    let starred = if platform == Platform::Github && o.stars && !cfg.token.is_empty() {
        match github::recent_stars(app, &cfg).await {
            Ok(v) => v,
            Err(e) => {
                if github::access_blocked(&e) {
                    return Err(e);
                }
                complete = false;
                report.notes.push(format!("标星同步失败：{e}"));
                Value::Null
            }
        }
    } else {
        if o.stars && platform == Platform::Github {
            report.notes.push("未配置 GitHub Token，已跳过标星".into())
        }
        Value::Null
    };
    let changed =
        || app.db.options() != *o || (platform == Platform::Github && !app.db.github_current(&cfg));
    let stars = array(&starred["items"]);
    let names = targets(platform, &saved, stars);
    let meta = stars
        .iter()
        .map(|v| (text(v, "name").to_lowercase(), v))
        .collect::<BTreeMap<_, _>>();
    if changed() {
        return Ok(());
    }
    let order = app.db.reconcile(platform, &names, complete)?;
    report.total += order.len();
    // Leave anonymous quota for interactive use. Least recently checked projects go first next time.
    let limit = if cfg.token.is_empty() && cfg.gitee_token.is_empty() {
        10
    } else {
        order.len()
    };
    if order.len() > limit {
        report.notes.push(format!(
            "{} 匿名巡检每轮最多 10 个项目，剩余项目轮转检查",
            platform.label()
        ))
    }
    let previous_failed = report.failed;
    let mut consecutive = 0;
    for name in order.into_iter().take(limit) {
        if changed() {
            break;
        }
        let data = observe(app, &cfg, &name, meta.get(&name).copied(), o).await;
        if changed() {
            break;
        }
        match data {
            Ok(snapshot) => {
                events.extend(app.db.observe(&name, &snapshot, o)?);
                report.checked += 1;
                consecutive = 0;
            }
            Err(e) => {
                app.db.failed_attempt(&name)?;
                report.failed += 1;
                consecutive += 1;
                if report.failed == previous_failed + 1 {
                    report.notes.push(format!("部分项目未检查成功：{e}"));
                }
                if consecutive >= 4 || platform.blocked(&e) {
                    report
                        .notes
                        .push(format!("{} 本轮已暂停，稍后重试", platform.label()));
                    break;
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Ok(())
}
async fn poll(app: &App, handle: &tauri::AppHandle, force: bool) -> Result<(), String> {
    let _guard = app.monitor.run.try_lock().map_err(|_| "正在检查，请稍候")?;
    let opts = app.db.options();
    let now = Utc::now().timestamp();
    if !opts.enabled {
        return if force {
            Err("请先在设置中开启动态提醒".into())
        } else {
            Ok(())
        };
    }
    if !force && app.db.due() > now {
        return Ok(());
    }
    let _ = handle.emit("notice-change", true);
    let mut events = vec![];
    let mut report = Report::default();
    if opts.hot {
        let fresh = github::trending(app, "daily", force).await.and_then(|v| {
            if v["note"].is_string() {
                return Err("日榜刷新失败，不使用过期榜单推送".into());
            }
            if app.db.options() != opts {
                return Ok(vec![]);
            }
            app.db.observe_hot(
                array(&v["items"]),
                opts.threshold,
                &Local::now().format("%F").to_string(),
            )
        });
        match fresh {
            Ok(items) => events.extend(items),
            Err(e) => report.notes.push(e),
        }
    }
    if opts.watches() {
        for platform in [Platform::Gitee, Platform::Github] {
            if app.db.options() != opts {
                return Ok(());
            }
            if let Err(e) = check_projects(app, platform, &opts, &mut report, &mut events).await {
                report.notes.push(e);
            }
        }
    }
    if app.db.options() != opts {
        return Ok(());
    }
    report.added = events.len();
    if let Some(first) = events.first().filter(|_| opts.system) {
        let (title, body) = if events.len() == 1 {
            (
                if let Some(id) = first.name.strip_prefix("gitee:") {
                    format!("Gitee · {id}")
                } else {
                    first.name.clone()
                },
                first.detail.clone(),
            )
        } else {
            let n = events.iter().filter(|r| r.kind == "hot").count();
            (
                format!("仓潮 · {} 条新动态", events.len()),
                format!(
                    "关注项目更新 {} 条，热门项目 {} 条。点击查看详情。",
                    events.len() - n,
                    n
                ),
            )
        };
        if let Err(e) = native::deliver(&title, &body, opts.sound).await {
            report.notes.push(e)
        }
    }
    if app.db.options() != opts {
        return Ok(());
    }
    report.at = Utc::now().timestamp();
    app.db.set("watch_report", &json!(report).to_string())?;
    let seconds = opts.hours as i64 * 3600;
    app.db
        .set("watch_due", &(report.at + seconds).to_string())?;
    Ok(())
}
pub fn schedule(handle: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let app = handle.state::<App>();
        loop {
            // No timer when disabled. Recheck the wall clock after sleep or a settings change.
            if !app.db.options().enabled {
                app.monitor.wake.notified().await;
            } else {
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_secs(60)) => {},
                    _ = app.monitor.wake.notified() => {},
                }
            }
            if app.db.options().enabled && app.db.due() <= Utc::now().timestamp() {
                let result = poll(&app, &handle, false).await;
                if result.is_err() {
                    tokio::time::sleep(Duration::from_secs(10)).await;
                }
                let _ = handle.emit("notice-change", false);
            }
        }
    });
}
#[tauri::command]
pub fn notification_state(app: State<'_, App>) -> Result<Value, String> {
    let mut state = app.db.inbox()?;
    state["options"] = json!(app.db.options());
    state["report"] = json!(app.db.report());
    state["busy"] = json!(app.monitor.run.try_lock().is_err());
    Ok(state)
}
#[tauri::command]
pub fn save_notifications(app: State<'_, App>, options: Options) -> Result<(), String> {
    app.db.save_options(&options)?;
    app.monitor.wake.notify_one();
    Ok(())
}
#[tauri::command]
pub fn mark_notices(app: State<'_, App>, id: Option<i64>) -> Result<(), String> {
    app.db.read_notices(id)
}
#[tauri::command]
pub async fn check_notifications(
    app: State<'_, App>,
    handle: tauri::AppHandle,
) -> Result<(), String> {
    let result = poll(&app, &handle, true).await;
    let _ = handle.emit("notice-change", false);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory() -> Store {
        Store::open(std::path::Path::new(":memory:")).unwrap()
    }
    fn enabled() -> Options {
        Options {
            enabled: true,
            pushes: true,
            ..Default::default()
        }
    }
    fn version(n: i64) -> Activity {
        Activity {
            pushed: format!("2026-01-{n:02}"),
            archived: Some(false),
            tag: format!("v{n}"),
            published: Some(n),
        }
    }
    #[test]
    fn watches_default_to_off_and_reject_bad_settings() {
        let db = memory();
        assert!(!db.options().enabled && !db.options().system);
        assert!(db.options().keep_running);
        for opts in [
            Options {
                hours: 0,
                ..enabled()
            },
            Options {
                threshold: 9,
                ..enabled()
            },
            Options {
                saved: false,
                stars: false,
                hot: false,
                ..enabled()
            },
        ] {
            assert!(db.save_options(&opts).is_err());
        }
        assert_eq!(db.options(), Options::default());
    }
    #[test]
    fn legacy_background_option_still_loads_and_new_default_is_on() {
        let db = memory();
        let mut old = serde_json::to_value(enabled()).unwrap();
        let fields = old.as_object_mut().unwrap();
        fields.remove("keep_running");
        fields.insert("background".into(), json!(false));
        db.set("watch_options", &old.to_string()).unwrap();
        let loaded = db.options();
        assert!(loaded.enabled && loaded.pushes);
        assert!(
            loaded.keep_running,
            "old false must not disable the new default"
        );
        assert!(!loaded.legacy_background);
        let saved = serde_json::to_value(&loaded).unwrap();
        assert!(!saved.as_object().unwrap().contains_key("background"));
    }
    #[test]
    fn first_release_and_archive_take_priority_over_push() {
        let meta = json!({"archived":false,"pushed_at":"2026-01-01"});
        let old = snapshot(Platform::Github, &meta, &json!([])).unwrap();
        let releases = json!([
            {"tag_name":"draft","published_at":"2026-01-09T00:00:00Z","prerelease":false,"draft":true},
            {"tag_name":"beta","published_at":"2026-01-04T00:00:00Z","prerelease":true,"draft":false},
            {"tag_name":"v1","published_at":"2026-01-02T00:00:00Z","prerelease":false,"draft":false},
            {"tag_name":"v2","published_at":"2026-01-03T00:00:00Z","prerelease":false,"draft":false}
        ]);
        let mut now = snapshot(
            Platform::Github,
            &json!({"archived":true,"pushed_at":"2026-01-05"}),
            &releases,
        )
        .unwrap();
        assert_eq!(now.tag, "v2");
        assert_eq!(
            now.changes("a/b", &old, &enabled())
                .iter()
                .map(|v| v.kind)
                .collect::<Vec<_>>(),
            ["archive", "release"]
        );
        now.tag.clear();
        now.archived = Some(false);
        assert_eq!(now.changes("a/b", &old, &enabled())[0].kind, "push");
        assert!(now.changes("a/b", &old, &Options::default()).is_empty());
        assert!(snapshot(Platform::Github, &meta, &json!({})).is_err());
        assert!(snapshot(Platform::Github, &Value::Null, &releases).is_err());
    }
    #[test]
    fn persisted_baseline_rotation_cache_and_read_state() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("test.sqlite3");
        let names = targets(
            Platform::Github,
            &["A/B".into(), "c/d".into()],
            &[json!({"name":"a/b"}), json!({"name":"invalid"})],
        );
        assert_eq!(names.len(), 2);
        assert_eq!(names["a/b"], 3);
        let o = enabled();
        {
            let db = Store::open(&path).unwrap();
            db.save_options(&o).unwrap();
            db.reconcile(Platform::Github, &names, true).unwrap();
            assert!(db.observe("a/b", &version(1), &o).unwrap().is_empty());
            db.failed_attempt("a/b").unwrap();
            assert_eq!(
                db.reconcile(Platform::Github, &names, true).unwrap()[0],
                "c/d"
            );
        }
        let db = Store::open(&path).unwrap();
        assert_eq!(db.options(), o);
        db.put("repo:1:a/b", &json!({"readme":"keep"})).unwrap();
        assert_eq!(db.observe("a/b", &version(2), &o).unwrap().len(), 1);
        assert!(db.cache("repo:1:a/b", 1800).is_none());
        assert_eq!(db.cache("repo:1:a/b", 86400).unwrap()["readme"], "keep");
        assert!(db.observe("a/b", &version(2), &o).unwrap().is_empty());
        assert!(db.observe("a/b", &version(1), &o).unwrap().is_empty());
        assert!(db.observe("a/b", &version(2), &o).unwrap().is_empty());
        db.observe("a/b", &version(3), &o).unwrap();
        let inbox = db.inbox().unwrap();
        assert_eq!(inbox["unread"], 2);
        assert_eq!(inbox["items"][0]["tag"], "v3");
        db.read_notices(Some(inbox["items"][0]["id"].as_i64().unwrap()))
            .unwrap();
        assert_eq!(db.inbox().unwrap()["unread"], 1);
        db.read_notices(None).unwrap();
        assert_eq!(db.inbox().unwrap()["unread"], 0);
    }
    #[test]
    fn unsubscribing_and_failed_sync_do_not_confuse_sources() {
        let db = memory();
        let o = enabled();
        db.save_options(&o).unwrap();
        let names = targets(Platform::Github, &["a/b".into()], &[json!({"name":"a/b"})]);
        db.ensure_card(&json!({"name":"A/B"})).unwrap();
        db.bookmark("a/b", true).unwrap();
        db.reconcile(Platform::Github, &names, true).unwrap();
        db.observe("a/b", &version(1), &o).unwrap();
        db.bookmark("a/b", false).unwrap();
        db.reconcile(Platform::Github, &BTreeMap::new(), false)
            .unwrap();
        let stars = targets(Platform::Github, &[], &[json!({"name":"a/b"})]);
        db.reconcile(Platform::Github, &stars, true).unwrap();
        assert_eq!(db.observe("a/b", &version(2), &o).unwrap().len(), 1);
        db.unstar_watch(None).unwrap();
        assert!(db.observe("a/b", &version(3), &o).unwrap().is_empty());
        db.reconcile(Platform::Github, &stars, true).unwrap();
        assert!(db.observe("a/b", &version(4), &o).unwrap().is_empty());
        db.save_options(&Options::default()).unwrap();
        db.save_options(&o).unwrap();
        db.reconcile(Platform::Github, &stars, true).unwrap();
        assert!(db.observe("a/b", &version(5), &o).unwrap().is_empty());
    }
    #[test]
    fn reenable_only_rebaselines_the_muted_signal() {
        let db = memory();
        let mut o = enabled();
        db.save_options(&o).unwrap();
        db.reconcile(
            Platform::Github,
            &targets(Platform::Github, &["a/b".into()], &[]),
            true,
        )
        .unwrap();
        db.observe("a/b", &version(1), &o).unwrap();
        o.releases = false;
        db.save_options(&o).unwrap();
        o.releases = true;
        db.save_options(&o).unwrap();
        let changes = db.observe("a/b", &version(2), &o).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].kind, "push");
        assert_eq!(
            db.observe("a/b", &version(3), &o).unwrap()[0].kind,
            "release"
        );
    }
    #[test]
    fn hot_requires_a_crossing_or_entry_and_is_capped_and_deduplicated() {
        let db = memory();
        let day = "2026-12-17";
        let row = |name: &str, n: i32| json!({"name":name,"growth":n});
        let baseline = [row("a/b", 499), row("c/d", 990)];
        assert!(db.observe_hot(&baseline, 500, day).unwrap().is_empty());
        assert!(db.observe_hot(&[], 500, day).is_err());
        let top = [
            row("a/b", 600),
            row("c/d", 999),
            row("e/f", 800),
            row("g/h", 500),
            row("i/j", 900),
        ];
        let hot = db.observe_hot(&top, 500, day).unwrap();
        assert_eq!(
            hot.iter().map(|v| v.name.as_str()).collect::<Vec<_>>(),
            ["i/j", "e/f", "a/b"]
        );
        assert!(db.observe_hot(&top, 500, day).unwrap().is_empty());
        db.observe_hot(&baseline, 500, day).unwrap();
        assert!(db.observe_hot(&top[..3], 500, day).unwrap().is_empty());
        assert!(db
            .observe_hot(&top[..3], 500, "2026-12-18")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn independent_same_name_release_baselines_and_unsubscribe() {
        let db = memory();
        let o = enabled();
        db.save_options(&o).unwrap();
        for id in ["org/project", "gitee:org/project"] {
            db.remember(&json!({"name":id})).unwrap();
            db.bookmark(id, true).unwrap();
        }
        for platform in [Platform::Github, Platform::Gitee] {
            let names = targets(platform, &db.saved_names().unwrap(), &[]);
            let order = db.reconcile(platform, &names, true).unwrap();
            assert_eq!(order.len(), 1);
            assert!(db.observe(&order[0], &version(1), &o).unwrap().is_empty());
        }
        let mut rows =
            [json!({"tag_name":"v2","created_at":"2026-12-01T08:00:00+08:00","prerelease":false})];
        gitee::normalize_releases("org/project", &mut rows).unwrap();
        let current = snapshot(Platform::Gitee, &json!({"status":"开始"}), &json!(rows)).unwrap();
        assert_eq!(current.archived, None);
        db.observe("gitee:org/project", &current, &o).unwrap();
        db.observe("org/project", &version(2), &o).unwrap();
        let inbox = db.inbox().unwrap();
        assert_eq!(inbox["unread"], 2);
        assert_eq!(inbox["items"][1]["provider"], "gitee");
        assert_eq!(inbox["items"][1]["name"], "gitee:org/project");
        db.bookmark("gitee:org/project", false).unwrap();
        assert!(db
            .observe(
                "gitee:org/project",
                &Activity {
                    published: Some(i64::MAX),
                    ..version(3)
                },
                &o
            )
            .unwrap()
            .is_empty());
        assert_eq!(db.observe("org/project", &version(3), &o).unwrap().len(), 1);
    }
}
