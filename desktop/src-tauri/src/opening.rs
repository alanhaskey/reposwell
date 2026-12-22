//! Share concurrent opens, but never let model latency consume a repository slot.
use super::*;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

type Flight = AsyncMutex<Option<Result<Value, String>>>;
pub struct Openings {
    loading: Mutex<HashMap<String, Weak<Flight>>>,
    background: Semaphore,
    background_brief: Semaphore,
}
impl Default for Openings {
    fn default() -> Self {
        Self {
            loading: Mutex::default(),
            background: Semaphore::new(2),
            background_brief: Semaphore::new(1),
        }
    }
}
impl Openings {
    fn flight(&self, key: String) -> Arc<Flight> {
        let mut map = self.loading.lock().unwrap();
        map.retain(|_, v| v.strong_count() != 0);
        if let Some(r) = map.get(&key).and_then(Weak::upgrade) {
            return r;
        }
        let f = Arc::new(Flight::default());
        map.insert(key, Arc::downgrade(&f));
        f
    }
}
pub(super) fn cached(db: &Store, repo: Repo<'_>, ttl: i64) -> Option<Value> {
    let mut v = db.cache(&provider::snapshot_key(repo.id, None), ttl)?;
    v["cached"] = json!(true);
    Some(v)
}
#[tauri::command]
pub async fn analyze(
    app: State<'_, App>,
    window: tauri::WebviewWindow,
    name: String,
    force: bool,
    id: u32,
    background: Option<bool>,
    regenerate: Option<bool>,
) -> Result<Value, String> {
    let repo = Repo::parse(&name)?;
    let start = Instant::now();
    let regenerate = regenerate.unwrap_or(false);
    let background = background.unwrap_or(false);
    let emit = |stage: &str, v: &Value| {
        if stage == "profile" {
            let _ = window.emit("repo-profile", json!({"id":id,"view":v}));
        } else {
            let _ = window.emit("repo-preview", json!({"id":id,"stage":stage,"view":v}));
        }
    };
    let flight = app.openings.flight(format!(
        "{}:{force}:{regenerate}",
        name.to_ascii_lowercase()
    ));
    let mut shared = flight.lock().await;
    if let Some(result) = shared.as_ref() {
        return result.clone();
    }
    let result = open(&app, repo, force, regenerate, background, start, emit).await;
    if result.is_err() {
        app.db.stat("repo_error", 0);
    }
    // Weak references keep no snapshot alive once the last caller exits.
    *shared = Some(result.clone());
    result
}
async fn open(
    app: &App,
    repo: Repo<'_>,
    force: bool,
    regenerate: bool,
    background: bool,
    start: Instant,
    emit: impl Fn(&str, &Value) + Sync,
) -> Result<Value, String> {
    let fresh = if force {
        None
    } else {
        cached(&app.db, repo, 1800)
    };
    let fallback = if fresh.is_none() {
        cached(&app.db, repo, 90 * 86400)
    } else {
        None
    };
    if let Some(old) = &fallback {
        emit("cached", old);
        app.db
            .stat("preview_cached", start.elapsed().as_millis() as u64);
    }
    let (tx, rx) = oneshot::channel::<Value>();
    let send = std::sync::Mutex::new(Some(tx));
    let read = async {
        let result = if let Some(v) = fresh {
            Ok(v)
        } else {
            let _bg = if background {
                Some(
                    app.openings
                        .background
                        .acquire()
                        .await
                        .map_err(|_| "项目已取消")?,
                )
            } else {
                None
            };
            let _permit = app.repo_slots.acquire().await.map_err(|_| "项目已取消")?;
            let loading = async {
                let cfg = app.db.platform_config(repo.platform, false)?;
                repo.load_profile(app, &cfg, |stage, v| {
                    if stage == "metadata" && fallback.is_some() {
                        return;
                    }
                    if stage == "readme" {
                        // Readers can stay on the document they were already looking at.
                        if let Some(old) = fallback.as_ref().filter(|old| old["blob"] != v["blob"])
                        {
                            let key = provider::snapshot_key(repo.id, None);
                            let _ = app.db.put(
                                &format!("previous:{key}"),
                                &json!({"blob":old["blob"],"readme":old["readme"]}),
                            );
                        }
                        if let Some(tx) = send.lock().unwrap().take() {
                            let _ = tx.send(v.clone());
                        }
                        app.db
                            .stat("preview_readme", start.elapsed().as_millis() as u64);
                    }
                    emit(stage, v);
                })
                .await
            };
            loading.await
        };
        let view = match (result, fallback) {
            (Ok(v), Some(old))
                if text(&v, "readme").is_empty() && !text(&old, "readme").is_empty() =>
            {
                offline(old)
            }
            (Ok(v), _) => v,
            (Err(_), Some(old)) => offline(old),
            (Err(e), None) => return Err(e),
        };
        app.db.stat("profile", start.elapsed().as_millis() as u64);
        app.db.ensure_card(&view)?;
        emit("profile", &view);
        if let Some(tx) = send.lock().unwrap().take() {
            let _ = tx.send(view.clone());
        }
        Ok::<_, String>(view)
    };
    let interpret = async {
        let v = rx.await.map_err(|_| "没有可用的项目资料")?;
        if text(&v, "readme").is_empty() {
            return Ok(Value::Null);
        }
        let cfg = app.db.model_config(false)?;
        if !regenerate || v["offline"] == true {
            if let Some(b) = model::cached_brief(&app.db, &cfg, &v) {
                return Ok(b);
            }
        }
        if v["offline"] == true {
            return Ok(Value::Null);
        }
        let _bg = if background {
            Some(
                app.openings
                    .background_brief
                    .acquire()
                    .await
                    .map_err(|_| "解读已取消")?,
            )
        } else {
            None
        };
        let cfg = app.db.model_config(true)?;
        model::brief(app, &cfg, &v, regenerate).await
    };
    // A failed read must close its channel, even when it failed before preview.
    let read = async {
        let r = read.await;
        send.lock().unwrap().take();
        r
    };
    let (view, brief) = tokio::join!(read, interpret);
    let mut view = view?;
    match brief {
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
    if view["offline"] != true {
        app.db.remember(&view)?;
    }
    Ok(view)
}
fn offline(mut view: Value) -> Value {
    view["offline"] = json!(true);
    if !view["notes"].is_array() {
        view["notes"] = json!([]);
    }
    view["notes"]
        .as_array_mut()
        .unwrap()
        .push(json!("无法更新，正在显示上次保存的项目快照"));
    view
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        sync::atomic::{AtomicBool, Ordering},
    };
    #[test]
    fn identical_opens_share_only_live_work() {
        let o = Openings::default();
        let f = o.flight("a/b".into());
        assert!(Arc::ptr_eq(&f, &o.flight("a/b".into())));
        assert!(!Arc::ptr_eq(&f, &o.flight("gitee:a/b".into())));
        let weak = Arc::downgrade(&f);
        drop(f);
        assert!(weak.upgrade().is_none());
    }
    #[tokio::test]
    async fn cached_open_does_not_queue_or_need_credentials() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let _busy = app.repo_slots.acquire_many(3).await.unwrap();
        let repo = Repo::parse("test/project").unwrap();
        app.db
            .put(
                &provider::snapshot_key(repo.id, None),
                &json!({"name":repo.id,"readme":"# Hello","blob":"abc"}),
            )
            .unwrap();
        let result = tokio::time::timeout(
            Duration::from_secs(2),
            open(
                &app,
                repo,
                false,
                false,
                false,
                Instant::now(),
                |stage, _| assert_eq!(stage, "profile"),
            ),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(result["cached"], true);
        assert!(app.db.token_rows(1).unwrap().is_empty());
    }
    #[tokio::test]
    async fn metadata_and_readme_precede_slow_statistics_and_release_is_lazy() {
        let mut app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        app.fixture_port = Some(listener.local_addr().unwrap().port());
        let ready = Arc::new(AtomicBool::new(false));
        let signal = ready.clone();
        let server = std::thread::spawn(move || {
            let mut handlers = vec![];
            for _ in 0..5 {
                let (mut stream, _) = listener.accept().unwrap();
                let signal = signal.clone();
                handlers.push(std::thread::spawn(move || {
                    let mut lines = BufReader::new(&stream).lines().map(Result::unwrap);
                    let first = lines.next().unwrap();
                    let _ = lines.take_while(|l| !l.is_empty()).count();
                    let path = first
                        .split_whitespace()
                        .nth(1)
                        .unwrap()
                        .split('?')
                        .next()
                        .unwrap();
                    let body = match path {
                        "/repos/test/tool" => {
                            json!({"full_name":"test/tool","private":false,"default_branch":"main"})
                        }
                        "/repos/test/tool/readme" => {
                            json!({"content":"SGVsbG8=","sha":"doc","path":"README.md"})
                        }
                        "/repos/test/tool/contents" => json!([{"path":"src","type":"dir"}]),
                        "/repos/test/tool/contributors" => json!([]),
                        "/repos/test/tool/commits" => {
                            for _ in 0..400 {
                                if signal.load(Ordering::SeqCst) {
                                    break;
                                }
                                std::thread::sleep(Duration::from_millis(5));
                            }
                            assert!(signal.load(Ordering::SeqCst));
                            json!([{}])
                        }
                        _ => panic!("unexpected endpoint {path}"),
                    }
                    .to_string();
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                    .unwrap();
                }));
            }
            for handler in handlers {
                handler.join().unwrap();
            }
        });
        let stages = Mutex::new(vec![]);
        let repo = Repo::parse("test/tool").unwrap();
        let view = open(
            &app,
            repo,
            false,
            false,
            false,
            Instant::now(),
            |stage, v| {
                stages.lock().unwrap().push(stage.to_string());
                if stage == "readme" {
                    assert_eq!(v["readme"], "Hello");
                    assert!(app.db.cache("reading:repo:1:test/tool", 60).is_some());
                    ready.store(true, Ordering::SeqCst);
                }
            },
        )
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(*stages.lock().unwrap(), ["metadata", "readme", "profile"]);
        assert_eq!(view["commits90"], 1);
        assert!(app.db.cache("reading:repo:1:test/tool", 60).is_none());
        let offline = open(&app, repo, true, false, false, Instant::now(), |_, _| {})
            .await
            .unwrap();
        assert_eq!(offline["offline"], true);
        assert_eq!(offline["readme"], "Hello");
        assert!(app.db.token_rows(1).unwrap().is_empty());
    }
}
