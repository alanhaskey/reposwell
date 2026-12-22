//! Keep the interactive search index separate from the bounded notification and
//! recommendation snapshot. A background refresh must never truncate search.
use super::*;
use std::collections::HashSet;

const RECENT_PAGES: usize = 10;
const RETENTION: i64 = 90 * 86400;

fn full_key(token: &str) -> String {
    hash(&format!("stars:all:{token}"))
}
pub(crate) fn recent_key(token: &str) -> String {
    hash(&format!("stars:{token}"))
}

pub(super) fn update_star_cache(
    db: &Store,
    token: &str,
    name: &str,
    starred: bool,
) -> Result<(), String> {
    let key = format!("repo:1:{}", name.to_lowercase());
    // Preserve the original cache age and README blob used for translation.
    let mut repo = db.cache(&key, RETENTION);
    if let Some(v) = &mut repo {
        if let Some(n) = v["stars"].as_u64() {
            v["stars"] = json!(if starred {
                n.saturating_add(1)
            } else {
                n.saturating_sub(1)
            });
            db.update_cached(&key, v)?;
        }
    }
    for (list_key, recent) in [(full_key(token), false), (recent_key(token), true)] {
        if amend_list(db, &list_key, name, starred, repo.as_ref(), recent).is_err() {
            db.invalidate(&list_key)?;
        }
    }
    Ok(())
}
fn amend_list(
    db: &Store,
    list_key: &str,
    name: &str,
    starred: bool,
    repo: Option<&Value>,
    recent: bool,
) -> Result<(), String> {
    let Some(mut cached) = db.cache(list_key, RETENTION) else {
        return Ok(());
    };
    if let Some(items) = cached["items"].as_array_mut() {
        items.retain(|c| !text(c, "name").eq_ignore_ascii_case(name));
        if starred {
            let Some(v) = repo else {
                return db.invalidate(list_key);
            };
            let mut entry = json!({});
            for field in [
                "name",
                "description",
                "language",
                "topics",
                "stars",
                "license",
                "pushed",
                "archived",
            ] {
                entry[field] = v[field].clone()
            }
            items.insert(0, entry);
            if recent {
                items.truncate(RECENT_PAGES * 100);
            }
        }
        db.update_cached(list_key, &cached)?;
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq)]
enum Scope {
    Search,
    Recent,
}

pub async fn starred(app: &App, force: bool) -> Result<Value, String> {
    let _guard = app.star_lock.lock().await;
    let cfg = app.db.config(false)?;
    if cfg.token.is_empty() {
        return Err("请在设置中填写 GitHub Token 后读取标星。不会修改 GitHub 账号。".into());
    }
    if !force {
        if let Some(hit) = app.db.cache(&full_key(&cfg.token), 1800) {
            return Ok(hit);
        }
    }
    fetch(app, &cfg, Scope::Search).await
}

pub async fn recent_stars(app: &App, cfg: &Config) -> Result<Value, String> {
    let _guard = app.star_lock.lock().await;
    fetch(app, cfg, Scope::Recent).await
}

async fn fetch(app: &App, cfg: &Config, scope: Scope) -> Result<Value, String> {
    sync(&app.db, cfg, scope, |page| {
        // Treat Link only as a pagination signal, never as an authenticated destination.
        auth(
            app,
            cfg,
            &format!("user/starred?per_page=100&sort=created&direction=desc&page={page}"),
        )
    })
    .await
}

async fn read_page(req: reqwest::RequestBuilder) -> Result<(Vec<Value>, bool), String> {
    let r = response(req).await?;
    let more = r.headers().get_all(LINK).iter().any(|v| {
        v.to_str().is_ok_and(|s| {
            s.split(';')
                .any(|part| part.trim().starts_with("rel=\"next\""))
        })
    });
    let repos: Vec<Value> = serde_json::from_slice(&limited(r, 5_000_000).await?)
        .map_err(|_| "GitHub 标星列表格式不正确")?;
    Ok((repos, more))
}

// A failed refresh must not erase the last successful search snapshot. Watch
// reconciliation, unlike the interactive list, must see the error, not stale data.
fn incomplete(
    db: &Store,
    token: &str,
    scope: Scope,
    items: Vec<Value>,
    error: String,
) -> Result<Value, String> {
    if scope == Scope::Recent || error == TOKEN_INVALID {
        return Err(error);
    }
    if let Some(mut previous) = db.cache(&full_key(token), RETENTION) {
        previous["note"] = json!(format!("同步失败，正在搜索上次同步的标星。{error}"));
        return Ok(previous);
    }
    let mut partial = db.cache(&recent_key(token), RETENTION).unwrap_or_default();
    if items.len() > array(&partial["items"]).len() {
        partial = snapshot(items);
    }
    if array(&partial["items"]).is_empty() {
        return Err(error);
    }
    partial["note"] = json!(format!("标星未同步完，仅能搜索部分项目。{error}"));
    Ok(partial)
}
fn snapshot(items: Vec<Value>) -> Value {
    let mut value = json!({"at":chrono::Utc::now().timestamp()});
    value["items"] = Value::Array(items);
    value
}
async fn sync(
    db: &Store,
    cfg: &Config,
    scope: Scope,
    request: impl Fn(usize) -> reqwest::RequestBuilder,
) -> Result<Value, String> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let mut page = 1;
    loop {
        if !db.github_current(cfg) {
            return Err("GitHub 账号已更换，请重新同步".into());
        }
        let result = read_page(request(page)).await;
        if !db.github_current(cfg) {
            return Err("GitHub 账号已更换，请重新同步".into());
        }
        let (repos, more) = match result {
            Ok(v) => v,
            Err(error) => return incomplete(db, &cfg.token, scope, items, error),
        };
        let before = seen.len();
        for r in &repos {
            let name = text(r, "full_name");
            // Private rows count towards pagination progress, never towards visible results.
            if valid(name) && seen.insert(name.to_ascii_lowercase()) && r["private"] == false {
                items.push(card(r));
            }
        }
        if more && seen.len() == before {
            return incomplete(
                db,
                &cfg.token,
                scope,
                items,
                "GitHub 返回了重复或空白的标星页，请稍后刷新".into(),
            );
        }
        if !more || (scope == Scope::Recent && page == RECENT_PAGES) {
            let value = snapshot(items);
            if page <= RECENT_PAGES {
                db.put(&recent_key(&cfg.token), &value)?;
            }
            if scope == Scope::Search {
                db.put(&full_key(&cfg.token), &value)?;
            }
            return Ok(value);
        }
        if page == RECENT_PAGES {
            db.put(&recent_key(&cfg.token), &snapshot(items.clone()))?;
        }
        page += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn star_cache_preserves_readme() {
        let db = Store::open(std::path::Path::new(":memory:")).unwrap();
        let key = full_key("fixture");
        db.put(&key, &json!({"items":[]})).unwrap();
        db.put(
            "repo:1:a/b",
            &json!({"name":"a/b","stars":10,"readme":"hello"}),
        )
        .unwrap();
        update_star_cache(&db, "fixture", "a/b", true).unwrap();
        let list = db.cache(&key, 99).unwrap();
        assert_eq!(list["items"][0]["stars"], 11);
        assert!(list["items"][0]["readme"].is_null());
        update_star_cache(&db, "fixture", "a/b", false).unwrap();
        assert_eq!(db.cache(&key, 99).unwrap()["items"], json!([]));
        assert_eq!(db.cache("repo:1:a/b", 99).unwrap()["readme"], "hello");
    }

    // Use a fresh loopback connection per request. No saved credentials, accounts or vendor calls.
    fn mock_page(status: u16, repos: Value, more: bool) -> reqwest::RequestBuilder {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            let _ = BufReader::new(&client)
                .lines()
                .map(Result::unwrap)
                .take_while(|line| !line.is_empty())
                .count();
            let body = repos.to_string();
            let link = if more {
                "Link: <https://example.invalid/unused>; rel=\"next\", <https://example.invalid/last>; rel=\"last\"\r\n"
            } else {
                ""
            };
            write!(client, "HTTP/1.1 {status} Mock\r\n{link}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://{addr}/"))
            .timeout(Duration::from_secs(3))
    }
    fn fixture() -> (Store, Config) {
        (
            Store::open(std::path::Path::new(":memory:")).unwrap(),
            Config {
                token: "local-fixture".into(),
                ..Default::default()
            },
        )
    }

    #[tokio::test]
    async fn search_includes_older_pages_even_after_poll_and_star_changes() {
        let (db, cfg) = fixture();
        let request = |page: usize| {
            assert!(page <= 11);
            let rows = if page <= 10 {
                (0..100)
                    .map(|i| json!({"private":false,"full_name":format!("demo/repo{page}-{i}")}))
                    .collect()
            } else {
                vec![
                    json!({"private":true,"full_name":"demo/not-public"}),
                    json!({"private":false,"full_name":"DEMO/Repo1-0"}),
                    json!({"private":false,"full_name":"demo/old","topics":["video-editor"],"description":"Edit clips"}),
                ]
            };
            mock_page(200, Value::Array(rows), page < 11)
        };
        let result = sync(&db, &cfg, Scope::Search, request).await.unwrap();
        assert_eq!(array(&result["items"]).len(), 1001);
        assert_eq!(result["items"][1000]["topics"][0], "video-editor");
        assert!(!result.to_string().contains("not-public"));
        assert_eq!(
            array(&sync(&db, &cfg, Scope::Recent, request).await.unwrap()["items"]).len(),
            1000
        );
        db.put("repo:1:demo/new", &json!({"name":"demo/new","stars":42}))
            .unwrap();
        update_star_cache(&db, &cfg.token, "demo/new", true).unwrap();
        let full = db.cache(&full_key(&cfg.token), 90).unwrap();
        assert_eq!(full["items"][1001]["name"], "demo/old");
        let recent = db.cache(&recent_key(&cfg.token), 90).unwrap();
        assert_eq!(array(&recent["items"]).len(), 1000);
        assert_eq!(recent["items"][0]["name"], "demo/new");
        assert_eq!(full["items"][0]["stars"], 43);
        update_star_cache(&db, &cfg.token, "DEMO/OLD", false).unwrap();
        assert_eq!(
            array(&db.cache(&full_key(&cfg.token), 90).unwrap()["items"]).len(),
            1001
        );
    }

    #[tokio::test]
    async fn partial_sync_is_not_a_complete_snapshot_or_a_watch_baseline() {
        let (db, cfg) = fixture();
        let fail = |page| match page {
            1 => mock_page(
                200,
                json!([{"private":false,"full_name":"demo/fresh"}]),
                true,
            ),
            2 => mock_page(503, json!({}), false),
            _ => unreachable!(),
        };
        let key = full_key(&cfg.token);
        let partial = sync(&db, &cfg, Scope::Search, fail).await.unwrap();
        assert_eq!(partial["items"][0]["name"], "demo/fresh");
        assert!(text(&partial, "note").contains("部分"));
        assert!(db.cache(&key, 90).is_none());
        let old = json!({"items":[{"name":"demo/cached"}],"at":10});
        db.put(&key, &old).unwrap();
        let stale = sync(&db, &cfg, Scope::Search, fail).await.unwrap();
        assert_eq!(stale["items"], old["items"]);
        assert_eq!(stale["at"], 10);
        assert!(text(&stale, "note").contains("上次"));
        assert_eq!(db.cache(&key, 90), Some(old));
        assert!(sync(&db, &cfg, Scope::Recent, fail).await.is_err());
        assert_eq!(
            sync(&db, &cfg, Scope::Search, |_| mock_page(
                401,
                json!({}),
                false
            ))
            .await
            .unwrap_err(),
            TOKEN_INVALID
        );
        let other = Config {
            token: "other".into(),
            ..Default::default()
        };
        assert!(sync(&db, &other, Scope::Search, |_| mock_page(
            503,
            json!({}),
            false
        ))
        .await
        .is_err());
    }

    #[tokio::test]
    async fn skips_private_pages_and_stops_if_pagination_stalls_or_account_changes() {
        let (db, mut cfg) = fixture();
        let result = sync(&db, &cfg, Scope::Search, |page| {
            assert!(page <= 3);
            let row = if page == 1 {
                json!({"private":true,"full_name":"private/project"})
            } else {
                json!({"private":false,"full_name":"org/project"})
            };
            mock_page(200, json!([row]), true)
        })
        .await
        .unwrap();
        assert_eq!(array(&result["items"]).len(), 1);
        assert_eq!(result["items"][0]["name"], "org/project");
        assert!(text(&result, "note").contains("重复"));
        assert!(db.cache(&full_key(&cfg.token), 90).is_none());
        cfg.github_epoch += 1;
        let result = sync(&db, &cfg, Scope::Search, |_| {
            panic!("stale account made a request")
        })
        .await;
        assert!(result.unwrap_err().contains("更换"));
    }
}
