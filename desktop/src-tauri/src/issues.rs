//! Read-only issue lists. This module never posts comments or changes issue
//! state: it only GETs the public issue feed for the currently open project.
use super::*;
use crate::provider::Repo;
use crate::store::Config;

const ISSUES_LIMIT: usize = 30;
const ISSUES_PER_PAGE: u32 = 50;
const MAX_BODY_CHARS: usize = 24_000;

fn issue_number(raw: &Value) -> Option<String> {
    let number = match &raw["number"] {
        Value::String(value) => value.trim().to_owned(),
        Value::Number(value) => value.to_string(),
        _ => return None,
    };
    (!number.is_empty()
        && number.len() <= 32
        && number
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')))
    .then_some(number)
}

fn issue_labels(raw: &Value) -> Vec<Value> {
    array(&raw["labels"])
        .iter()
        .filter_map(|label| {
            label["name"]
                .as_str()
                .or_else(|| label.as_str())
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(|name| json!(name.chars().take(60).collect::<String>()))
        })
        .take(8)
        .collect()
}

fn normalize_issue(platform: Platform, slug: &str, raw: &Value) -> Option<Value> {
    // The GitHub issues endpoint also returns pull requests. Issues/PRs are
    // intentionally separate here; the Issues tab shows issues only.
    if raw.get("pull_request").is_some_and(Value::is_object) {
        return None;
    }
    let number = issue_number(raw)?;
    let title: String = raw["title"].as_str()?.trim().chars().take(500).collect();
    if title.is_empty() {
        return None;
    }
    let raw_state = text(raw, "state").to_ascii_lowercase();
    let state = if matches!(raw_state.as_str(), "closed" | "rejected") {
        "closed"
    } else {
        "open"
    };
    let author: String = raw["user"]["login"]
        .as_str()
        .or_else(|| raw["user"]["name"].as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(80)
        .collect();
    let created: String = text(raw, "created_at").chars().take(40).collect();
    let updated_raw = text(raw, "updated_at");
    let updated: String = if updated_raw.is_empty() {
        created.clone()
    } else {
        updated_raw.chars().take(40).collect()
    };
    let body: String = text(raw, "body")
        .trim()
        .chars()
        .take(MAX_BODY_CHARS)
        .collect();
    let truncated = text(raw, "body").trim().chars().count() > MAX_BODY_CHARS;
    let url = match platform {
        Platform::Github => format!("https://github.com/{slug}/issues/{number}"),
        Platform::Gitee => format!("https://gitee.com/{slug}/issues/{number}"),
    };
    Some(json!({
        "number": number,
        "title": title,
        "state": state,
        "author": author,
        "labels": issue_labels(raw),
        "comments": raw["comments"].as_u64().unwrap_or(0).min(1_000_000),
        "created": created,
        "updated": updated,
        "body": body,
        "truncated": truncated,
        "url": url,
    }))
}

async fn issue_rows(app: &App, repo: Repo<'_>, cfg: &Config) -> Result<Value, String> {
    let request = repo.request(app, cfg, "issues").query(&[
        ("state", "all"),
        ("sort", "updated"),
        ("direction", "desc"),
        ("per_page", &ISSUES_PER_PAGE.to_string()),
    ]);
    let raw = repo.data(request).await?;
    let rows = raw.as_array().ok_or("问题列表格式异常")?;
    let slug = repo.id.strip_prefix("gitee:").unwrap_or(repo.id);
    let mut items: Vec<Value> = rows
        .iter()
        .filter_map(|value| normalize_issue(repo.platform, slug, value))
        .collect();
    items.sort_by(|a, b| text(b, "updated").cmp(text(a, "updated")));
    items.truncate(ISSUES_LIMIT);
    Ok(Value::Array(items))
}

#[tauri::command]
pub async fn issues(app: State<'_, App>, name: String, force: bool) -> Result<Value, String> {
    let repo = Repo::parse(&name)?;
    let key = format!("issues:1:{}", name.to_ascii_lowercase());
    if !force {
        if let Some(hit) = app.db.cache(&key, 1800) {
            return Ok(hit);
        }
    }
    let cfg = app.db.platform_config(repo.platform, false)?;
    repo.ensure_public(&app, &cfg).await?;
    let items = issue_rows(&app, repo, &cfg).await?;
    app.db.put(&key, &items)?;
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_issues_and_drops_pull_requests() {
        let github = json!({
            "number": 42,
            "title": "  Clipboard loses focus  ",
            "state": "open",
            "user": {"login": "alice"},
            "labels": [{"name": "bug"}, {"name": "help wanted"}, "triage"],
            "comments": 3,
            "created_at": "2026-12-20T10:00:00Z",
            "updated_at": "2026-12-21T10:00:00Z",
            "body": "# Steps\n\n1. Copy text",
            "html_url": "https://github.com/org/repo/issues/42"
        });
        let issue = normalize_issue(Platform::Github, "org/repo", &github).unwrap();
        assert_eq!(issue["number"], "42");
        assert_eq!(issue["title"], "Clipboard loses focus");
        assert_eq!(issue["state"], "open");
        assert_eq!(issue["author"], "alice");
        assert_eq!(issue["labels"], json!(["bug", "help wanted", "triage"]));
        assert_eq!(issue["comments"], 3);
        assert_eq!(issue["url"], "https://github.com/org/repo/issues/42");
        assert_eq!(issue["body"], "# Steps\n\n1. Copy text");
        assert_eq!(issue["truncated"], false);

        let pull = json!({
            "number": 7,
            "title": "A pull request",
            "state": "open",
            "pull_request": {"url": "https://api.github.com/repos/org/repo/pulls/7"}
        });
        assert!(normalize_issue(Platform::Github, "org/repo", &pull).is_none());

        let gitee = json!({
            "number": "IL67YF",
            "title": "导入失败",
            "state": "rejected",
            "user": {"login": "bob"},
            "labels": [{"name": "缺陷"}],
            "comments": 0,
            "created_at": "2026-12-26T12:58:29+08:00",
            "updated_at": "2026-12-26T13:00:28+08:00",
            "body": null,
            "pull_request": null
        });
        let issue = normalize_issue(Platform::Gitee, "oschina/git-osc", &gitee).unwrap();
        assert_eq!(issue["number"], "IL67YF");
        assert_eq!(issue["state"], "closed");
        assert_eq!(issue["body"], "");
        assert_eq!(
            issue["url"],
            "https://gitee.com/oschina/git-osc/issues/IL67YF"
        );
    }

    #[test]
    fn issue_numbers_must_be_safe_path_segments() {
        assert!(issue_number(&json!({"number": 12})).is_some());
        assert!(issue_number(&json!({"number": "IL67YF"})).is_some());
        assert!(issue_number(&json!({"number": "../admin"})).is_none());
        assert!(issue_number(&json!({"number": "a/b"})).is_none());
        assert!(issue_number(&json!({"number": ""})).is_none());
        assert!(issue_number(&json!({"number": null})).is_none());
    }
    #[tokio::test]
    #[ignore = "live public issue lists; no credentials"]
    async fn live_public_issues_for_github_and_gitee() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        for (name, prefix) in [
            ("cli/cli", "https://github.com/cli/cli/issues/"),
            (
                "gitee:oschina/git-osc",
                "https://gitee.com/oschina/git-osc/issues/",
            ),
        ] {
            let repo = Repo::parse(name).unwrap();
            let cfg = app.db.platform_config(repo.platform, false).unwrap();
            repo.ensure_public(&app, &cfg).await.unwrap();
            let rows = issue_rows(&app, repo, &cfg).await.unwrap();
            let items = array(&rows);
            assert!(!items.is_empty(), "{name}");
            assert!(items.iter().all(|v| {
                text(v, "url").starts_with(prefix) && matches!(text(v, "state"), "open" | "closed")
            }));
            println!("{name}: {} issues", items.len());
        }
    }
}
