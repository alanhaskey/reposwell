use super::*;
#[test]
fn public_names() {
    assert!(github::valid("owner/repo.js"));
    for n in [
        "a/..",
        "../repo",
        "a/r?q",
        "org/repo/extra",
        "a/.",
        " ",
        "x/你好",
    ] {
        assert!(!github::valid(n))
    }
}
#[test]
fn cache_library_and_metrics() {
    let db = Store::open(std::path::Path::new(":memory:")).unwrap();
    let v = json!({"name":"demo/cut","stars":3,"readme":"full","files":["abc"]});
    db.put("demo", &v).unwrap();
    assert_eq!(db.cache("demo", 60).unwrap(), v);
    db.remember(&v).unwrap();
    db.bookmark("Demo/Cut", true).unwrap();
    db.remember(&v).unwrap();
    let items = db.library().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["saved"], true);
    assert!(items[0]["readme"].is_null());
    db.stat("model", 86);
    db.set("metrics", "0").unwrap();
    db.stat("model", 500);
    assert_eq!(db.stats(7).unwrap()["model"], json!([1, 86]));
    db.clear_stats().unwrap();
    assert_eq!(db.stats(7).unwrap(), json!({}));
    assert_eq!(db.library().unwrap().len(), 1);
}
#[test]
fn collection_search_metrics_only_accept_fixed_event_names() {
    let db = Store::open(std::path::Path::new(":memory:")).unwrap();
    for key in ["saved_search", "saved_pick", "stars_search", "stars_pick"] {
        assert!(allowed_event(key));
        assert!(!allowed_event(&format!("{key}:demo/example")));
        db.stat(key, 0);
    }
    let events = db.stats(1).unwrap();
    assert_eq!(events.as_object().unwrap().len(), 4);
    db.set("metrics", "0").unwrap();
    db.stat("stars_search", 0);
    assert_eq!(db.stats(1).unwrap(), events);
}
#[test]
fn removed_comparison_event_is_rejected_and_legacy_total_is_cleaned() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("compare.sqlite3");
    {
        let db = Store::open(&path).unwrap();
        db.stat("compare", 0);
        assert_eq!(db.stats(7).unwrap()["compare"], json!([1, 0]));
    }
    let db = Store::open(&path).unwrap();
    assert!(!allowed_event("compare"));
    assert!(db.stats(7).unwrap().get("compare").is_none());
}
#[test]
fn version_matches_package_and_cannot_be_overridden_by_settings() {
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(config["productName"], "RepoSwell");
    assert!(
        config.get("version").is_none(),
        "Tauri should inherit the Cargo version"
    );
    let db = Store::open(std::path::Path::new(":memory:")).unwrap();
    assert_eq!(db.settings()["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(db.settings()["os"], platform::name());
    let saved = db
        .save(json!({"model":"test", "version":"9.9.9-fake"}))
        .unwrap();
    assert_eq!(saved["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(saved["os"], platform::name());
}
#[test]
fn settings_hide_secrets() {
    let db = Store::open(std::path::Path::new(":memory:")).unwrap();
    assert!(db
        .save(json!({"endpoint":"http://example.com","model":"test"}))
        .is_err());
    assert!(db.settings().get("key").is_none());
    assert!(db.settings().get("token").is_none());
    assert!(db.settings().get("giteeToken").is_none());
    assert_eq!(db.settings()["hasGiteeToken"], false);
    assert_eq!(db.settings()["autoRelease"], true);
    assert_eq!(db.settings()["autoIntro"], true);
    assert_eq!(db.settings()["autoMedia"], true);
    db.save(json!({"model":"test","autoIntro":false,"autoMedia":false}))
        .unwrap();
    let saved = db
        .save(json!({"model":"test","autoRelease":false}))
        .unwrap();
    assert_eq!(saved["autoRelease"], false);
    assert_eq!(saved["autoMedia"], false);
    assert_eq!(saved["autoIntro"], false);
}
#[test]
fn research_engine_settings_are_validated_and_saved() {
    let db = Store::open(std::path::Path::new(":memory:")).unwrap();
    assert_eq!(db.settings()["researchEngine"], "builtin");
    let saved = db
        .save(json!({
            "endpoint": "https://api.deepseek.com",
            "model": "test",
            "researchEngine": "dsh",
            "dshCommand": " /opt/homebrew/bin/dsh ",
        }))
        .unwrap();
    assert_eq!(saved["researchEngine"], "dsh");
    assert_eq!(saved["dshCommand"], "/opt/homebrew/bin/dsh");
    assert!(db
        .save(json!({"model": "test", "researchEngine": "other"}))
        .is_err());
    assert!(db
        .save(json!({"model": "test", "dshCommand": "bad\npath"}))
        .is_err());
    assert_eq!(db.settings()["researchEngine"], "dsh");
    assert_eq!(db.settings()["dshCommand"], "/opt/homebrew/bin/dsh");
    let saved = db
        .save(json!({
            "model": "test",
            "researchEngine": "codex",
            "codexCommand": " /opt/homebrew/bin/codex ",
        }))
        .unwrap();
    assert_eq!(saved["researchEngine"], "codex");
    assert_eq!(saved["codexCommand"], "/opt/homebrew/bin/codex");
    assert!(db
        .save(json!({"model": "test", "codexCommand": "bad\npath"}))
        .is_err());
    assert_eq!(db.settings()["researchEngine"], "codex");
    assert_eq!(db.settings()["codexCommand"], "/opt/homebrew/bin/codex");
}
#[test]
fn intro_default_upgrades_old_settings_and_respects_new_opt_out() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("test.sqlite3");
    {
        let db = Store::open(&file).unwrap();
        db.set("auto_intro", "0").unwrap();
        assert!(db.auto_intro());
        db.save(json!({"model":"test","autoIntro":false})).unwrap();
    }
    let db = Store::open(&file).unwrap();
    assert!(!db.auto_intro());
    db.save(json!({"model":"test","autoIntro":true})).unwrap();
    assert!(db.auto_intro());
}
#[test]
fn fixture_trending() {
    let html = include_str!("../../test/fixtures/trending.html");
    let rows = github::parse_trending(html);
    assert!(!rows.is_empty());
    assert!(rows[0]["stars"].as_u64().unwrap() < 1000000000);
}
#[tokio::test]
#[ignore = "live public GitHub smoke test; no secrets, no model"]
async fn live() {
    let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
    let cfg = store::Config::default();
    let info = Repo::parse("honojs/hono")
        .unwrap()
        .load_profile(&app, &cfg, |_, _| {})
        .await
        .unwrap();
    assert!(!text(&info, "readme").is_empty());
    println!(
        "profile {} files: {}",
        info["name"],
        array(&info["files"]).len()
    );
    let tr = github::trending(&app, "daily", false).await.unwrap();
    println!("trending {}", array(&tr["items"]).len());
    let result = model::search(&app, "video editor", false, Source::Github)
        .await
        .unwrap();
    println!("results {}", array(&result["items"]).len());
    assert!(!array(&result["items"]).is_empty());
}

/// Real reqwest request, deterministic loopback response. No keychain, GitHub or vendor network.
#[tokio::test]
async fn mock_chat_pipeline_and_cache() {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let cfg = store::Config {
        endpoint: format!("http://{}", listener.local_addr().unwrap()),
        key: "test-fixture".into(),
        model: "test-model".into(),
        ..Default::default()
    };
    let server = std::thread::spawn(move || {
        let (mut conn, _) = listener.accept().unwrap();
        conn.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut reader = BufReader::new(&conn);
        let mut len = 0;
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            let l = line.to_lowercase();
            if let Some(size) = l.strip_prefix("content-length:") {
                len = size.trim().parse().unwrap();
            }
            headers.push_str(&l);
        }
        assert!(headers.starts_with("post /chat/completions "));
        assert!(headers.contains("authorization: bearer test-fixture"));
        let mut bytes = vec![0; len];
        reader.read_exact(&mut bytes).unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["model"], "test-model");
        assert!(body["messages"][1]["content"]
            .as_str()
            .unwrap()
            .contains("Video editor"));
        let content = json!({"summary":"用于多轨剪辑的桌面视频工具","reason":"功能适合快速剪辑","verdict":"worth","confidence":0.94,"capabilities":[{"title":"时间线","detail":"支持剪辑","quote":"Video editor"}],"stars":800000});
        let response=json!({"choices":[{"message":{"content":content.to_string()}}],"usage":{"total_tokens":309}}).to_string();
        write!(conn,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
    });
    let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
    let v = json!({"name":"demo/editor","readme":format!("# Video editor\n{}","demo ".repeat(80)),"stars":3});
    let result = model::brief(&app, &cfg, &v, false).await.unwrap();
    server.join().unwrap();
    assert_eq!(result["capabilities"][0]["line"], 1);
    assert_eq!(result["confidence"], 0.5);
    assert!(result.get("stars").is_none());
    assert_eq!(
        model::brief(&app, &cfg, &v, false).await.unwrap()["cached"],
        true
    );
    // The same README, model and owner/repo on another platform are a different judgment.
    let mut other = v.clone();
    other["name"] = json!("gitee:demo/editor");
    let anonymous = store::Config {
        key: String::new(),
        ..cfg.clone()
    };
    assert!(model::brief(&app, &anonymous, &other, false)
        .await
        .unwrap()
        .is_null());
    assert_eq!(app.db.stats(7).unwrap()["tokens"], json!([1, 309]));
    let rows = app.db.token_rows(1).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["task"], "brief");
    assert_eq!(rows[0]["total"], 309);
    assert!(rows[0]["input"].is_null());
}

#[test]
fn daily_tokens_exclude_legacy_and_handle_partial_usage() {
    use model::Task;
    let db = Store::open(std::path::Path::new(":memory:")).unwrap();
    db.stat("tokens", 539);
    assert!(db.token_rows(30).unwrap().is_empty());
    assert!(db.stats(30).unwrap().get("tokens").is_none());
    for _ in 0..2 {
        db.record_tokens(Task::Plan,"demo",&json!({"prompt_tokens":120,"completion_tokens":13,
        "prompt_tokens_details":{"cached_tokens":70},"completion_tokens_details":{"reasoning_tokens":3}})).unwrap();
    }
    db.record_tokens(Task::Plan, "demo", &json!({"total_tokens":111}))
        .unwrap();
    db.record_tokens(
        Task::Rank,
        "demo",
        &json!({"prompt_cache_hit_tokens":0,"prompt_cache_miss_tokens":90,"completion_tokens":10}),
    )
    .unwrap();
    db.record_tokens(Task::Translate, "reader", &Value::Null)
        .unwrap();
    let rows = db.token_rows(7).unwrap();
    assert_eq!(rows.len(), 4);
    assert!(rows.iter().all(|r| r["task"] != "legacy"));
    let plan = rows.iter().find(|r| r["n"] == 2).unwrap();
    assert_eq!(plan["total"], 266);
    assert_eq!(plan["model"], "demo");
    assert_eq!(plan["hit"], 140);
    assert_eq!(plan["miss"], 100);
    assert_eq!(plan["reasoning"], 6);
    let rank = rows.iter().find(|r| r["task"] == "rank").unwrap();
    assert_eq!(rank["hit"], 0);
    assert_eq!(rank["input"], 90);
    assert!(rows.iter().find(|r| r["task"] == "translate").unwrap()["total"].is_null());
    db.set("metrics", "0").unwrap();
    db.record_tokens(Task::Brief, "off", &json!({"total_tokens":8}))
        .unwrap();
    assert_eq!(db.stats(1).unwrap()["tokens"], json!([5, 477]));
    assert_eq!(db.token_rows(1).unwrap(), rows);
    db.clear_stats().unwrap();
    assert!(db.token_rows(90).unwrap().is_empty());
}

#[test]
fn token_retention_follows_local_calendar() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("usage.db");
    let db = Store::open(&path).unwrap();
    let conn = rusqlite::Connection::open(&path).unwrap();
    for offset in [6, 7, 89, 90] {
        conn.execute_batch(&format!("INSERT INTO stats VALUES(date('now','localtime','-{offset} days'),'tokens',1,18);
            INSERT INTO token_daily VALUES(date('now','localtime','-{offset} days'),'brief','demo',32,1,18,NULL,NULL,NULL,NULL,NULL);")).unwrap();
    }
    assert_eq!(db.token_rows(7).unwrap().len(), 1);
    assert_eq!(db.token_rows(30).unwrap().len(), 2);
    assert_eq!(db.token_rows(90).unwrap().len(), 3);
    db.prune();
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM token_daily", [], |r| r
            .get::<_, u32>(0))
            .unwrap(),
        3
    );
}

#[tokio::test]
async fn release_summary_cached_and_metered_once() {
    use std::io::{BufRead, BufReader, Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let cfg = store::Config {
        endpoint: format!("http://{}", listener.local_addr().unwrap()),
        model: "demo".into(),
        key: "fixture".into(),
        ..Default::default()
    };
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(&stream);
        let mut len = 0;
        for line in reader.by_ref().lines() {
            let line = line.unwrap();
            if line.is_empty() {
                break;
            }
            if let Some(size) = line.to_lowercase().strip_prefix("content-length:") {
                len = size.trim().parse().unwrap();
            }
        }
        let mut buf = vec![0; len];
        reader.read_exact(&mut buf).unwrap();
        let body: Value = serde_json::from_slice(&buf).unwrap();
        let input: Value =
            serde_json::from_str(body["messages"][1]["content"].as_str().unwrap()).unwrap();
        assert_eq!(
            input,
            json!({"repo":"a/b","tag":"v2","notes":"Fix multi-screen selection"})
        );
        let changes =
            json!({"changes":[{"text":"修复多屏选区。","quote":"multi-screen selection"}]});
        let response=json!({"choices":[{"message":{"content":changes.to_string()}}],"usage":{"prompt_tokens":192,"completion_tokens":32}}).to_string();
        write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
    });
    let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
    let release = json!({"tag":"v2","body":"Fix multi-screen selection","assets":["not sent"]});
    let result = model::summarize(&app, &cfg, "a/b", &release).await.unwrap();
    server.join().unwrap();
    assert_eq!(result["changes"][0]["text"], "修复多屏选区。");
    assert_eq!(
        model::summarize(&app, &cfg, "a/b", &release).await.unwrap(),
        result
    );
    let rows = app.db.token_rows(1).unwrap();
    assert_eq!(rows[0]["task"], "release");
    assert_eq!(rows[0]["n"], 1);
    assert_eq!(rows[0]["total"], 224);
}
#[test]
fn platform_links_are_exact_https_origins() {
    for link in ["https://gitee.com/org/repo", "https://github.com/org/repo"] {
        assert!(external_link(link).is_ok());
    }
    for link in [
        "http://gitee.com/a/b",
        "https://gitee.com:444/a/b",
        "https://evil@gitee.com/a/b",
        "https://github.com.evil.invalid/x/y",
        "file:///tmp/a",
    ] {
        assert!(external_link(link).is_err());
    }
}

#[test]
fn windows_closes_to_tray_by_default_while_tray_exit_remains_the_quit_path() {
    assert!(hide_on_close(true, true, false, false));
    assert!(!hide_on_close(true, false, false, false));
    assert!(!hide_on_close(false, true, false, false));
    assert!(hide_on_close(false, true, true, true));
    assert!(!hide_on_close(false, true, true, false));
}
