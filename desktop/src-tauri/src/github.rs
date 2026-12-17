use super::*;
#[cfg(test)]
use base64::{engine::general_purpose::STANDARD, Engine};
use provider::{at_ref, decode};
use regex::Regex;
use reqwest::header::LINK;
use std::collections::HashSet;
use store::Config;

pub fn valid(name: &str) -> bool {
    let Some((owner, repo)) = name.split_once('/') else {
        return false;
    };
    !owner.is_empty()
        && owner.len() <= 100
        && owner
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        && !repo.is_empty()
        && repo.len() <= 160
        && repo != "."
        && repo != ".."
        && repo
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
}
pub(crate) fn auth(app: &App, cfg: &Config, path: &str) -> reqwest::RequestBuilder {
    let r = app
        .http
        .get(format!("https://api.github.com/{path}"))
        .timeout(Duration::from_secs(18));
    authenticate(r, cfg)
}
pub(super) fn authenticate(r: reqwest::RequestBuilder, cfg: &Config) -> reqwest::RequestBuilder {
    let r = r.header("Accept", "application/vnd.github+json");
    if cfg.token.is_empty() {
        r
    } else {
        r.bearer_auth(&cfg.token)
    }
}
const TOKEN_INVALID: &str = "GitHub Token 无效，请在设置里更新或清除";
const RATE_LIMIT: &str = "GitHub 暂时限制了访问，请稍后重试或配置 Token";
pub(crate) fn access_blocked(error: &str) -> bool {
    matches!(error, TOKEN_INVALID | RATE_LIMIT)
}
async fn response(req: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
    let r = req
        .send()
        .await
        .map_err(|_| "连接 GitHub 失败，请检查网络后重试")?;
    match r.status().as_u16() {
        200 => Ok(r),
        401 => Err(TOKEN_INVALID.into()),
        403 | 429 => Err(RATE_LIMIT.into()),
        404 => Err("没有找到这个公开项目或文件".into()),
        422 => Err("GitHub 无法识别搜索条件，请缩短关键词".into()),
        n => Err(format!("GitHub 暂不可用（{n}）")),
    }
}
pub(crate) async fn data(req: reqwest::RequestBuilder) -> Result<Value, String> {
    let r = response(req).await?;
    serde_json::from_slice(&limited(r, 5_000_000).await?)
        .map_err(|_| "GitHub 返回的资料格式异常".into())
}
pub(super) fn card(repo: &Value) -> Value {
    json!({"provider":"github","name":repo["full_name"],"description":repo["description"],"language":repo["language"],"topics":repo["topics"],"stars":repo["stargazers_count"],"forks":repo["forks_count"],"license":repo["license"]["spdx_id"],"pushed":repo["pushed_at"],"archived":repo["archived"]})
}
pub async fn search_page(
    app: &App,
    cfg: &Config,
    q: &str,
    best: bool,
    page: u32,
    size: u32,
) -> Result<provider::Page, String> {
    let mut r = auth(app, cfg, "search/repositories").query(&[
        ("q", format!("{q} is:public")),
        ("per_page", size.to_string()),
        ("page", page.to_string()),
    ]);
    if !best {
        r = r.query(&[("sort", "stars")]);
    }
    parse_page(&data(r).await?, page, size)
}
fn parse_page(results: &Value, page: u32, size: u32) -> Result<provider::Page, String> {
    let items = results["items"]
        .as_array()
        .ok_or("GitHub 搜索返回格式异常")?;
    let rows = items
        .iter()
        .filter(|it| it["private"] == false && valid(text(it, "full_name")))
        .map(card)
        .collect();
    let total = results["total_count"].as_u64().unwrap_or(1000);
    let offset = (page * size) as u64;
    let more = !items.is_empty() && offset < total.min(1000);
    let note = if results["incomplete_results"] == true {
        Some("GitHub 本次仅返回部分匹配，建议缩小检索范围。".into())
    } else if total > 1000 && offset >= 1000 {
        Some("已到 GitHub 单次检索上限，请增加关键词缩小范围。".into())
    } else {
        None
    };
    Ok(provider::Page { rows, more, note })
}
pub(super) async fn readme_text(
    app: &App,
    cfg: &Config,
    name: &str,
    doc: &Value,
    revision: Option<&str>,
) -> Result<String, String> {
    if let Some(body) = decode(doc) {
        return Ok(body);
    }
    // Larger READMEs can have metadata without an inline Base64 payload.
    if doc["encoding"] != "none" || doc["size"].as_u64().unwrap_or(0) == 0 {
        return Err("README 为空或无法解码".into());
    }
    const MAX: usize = 3_500_000;
    if doc["size"].as_u64().unwrap_or(0) > MAX as u64 {
        return Err("README 超过 3.5 MB，请在 GitHub 上阅读".into());
    }
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static("application/vnd.github.raw+json"),
    );
    let request = at_ref(
        auth(app, cfg, &format!("repos/{name}/readme")).headers(headers),
        revision,
    );
    let bytes = limited(response(request).await?, MAX).await?;
    if bytes.is_empty() || bytes.contains(&0) {
        return Err("README 为空或不是文本".into());
    }
    String::from_utf8(bytes).map_err(|_| "README 不是 UTF-8 文本".to_owned())
}

pub(super) async fn contributors(app: &App, cfg: &Config, name: &str) -> Option<u64> {
    let r = response(auth(
        app,
        cfg,
        &format!("repos/{name}/contributors?per_page=1&anon=1"),
    ))
    .await
    .ok()?;
    if let Some(link) = r.headers().get(LINK) {
        return Regex::new(r#"[?&]page=(\d+)>;\s*rel="last""#)
            .ok()?
            .captures(link.to_str().ok()?)?[1]
            .parse()
            .ok();
    }
    Some(r.json::<Vec<Value>>().await.ok()?.len() as u64)
}
fn decode_entities(s: &str) -> String {
    let tags = Regex::new(r"<[^>]+>").unwrap();
    tags.replace_all(s, " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
}
pub fn parse_trending(html: &str) -> Vec<Value> {
    let title = Regex::new(r#"(?s)<h2\b[^>]*>.*?href="/([\w.-]+/[\w.-]+)""#).unwrap();
    let desc = Regex::new(r#"(?s)<p\b[^>]*>(.*?)</p>"#).unwrap();
    let language = Regex::new(r#"itemprop="programmingLanguage"[^>]*>([^<]+)"#).unwrap();
    let stars = Regex::new(r#"(?s)/stargazers"[^>]*>(.*?)</a>"#).unwrap();
    let rise = Regex::new(r"([\d,]+)\s+stars\s+(?:today|this week|this month)").unwrap();
    let mut items = vec![];
    for part in html.split("<article ").skip(1) {
        let b = part.split("</article>").next().unwrap_or("");
        let Some(c) = title.captures(b) else { continue };
        let name = &c[1];
        if !valid(name) {
            continue;
        }
        let extract = |rx: &Regex| rx.captures(b).map(|m| decode_entities(&m[1]));
        let number = |rx: &Regex| extract(rx).and_then(|s| s.replace(',', "").parse::<u64>().ok());
        items.push(json!({"name":name,"description":extract(&desc),"language":extract(&language),"stars":number(&stars),"growth":number(&rise)}));
    }
    items
}
pub async fn trending(app: &App, period: &str, force: bool) -> Result<Value, String> {
    if !matches!(period, "daily" | "weekly" | "monthly") {
        return Err("无效周期".into());
    }
    let key = format!("trending:{period}");
    if !force {
        if let Some(hit) = app.db.cache(&key, 3600) {
            return Ok(hit);
        }
    }
    let fetch = async {
        let res = response(
            app.http
                .get(format!("https://github.com/trending?since={period}"))
                .timeout(Duration::from_secs(15)),
        )
        .await?;
        let html = String::from_utf8_lossy(&limited(res, 4_000_000).await?).into_owned();
        let rows = parse_trending(&html);
        if rows.is_empty() {
            return Err("未能识别 GitHub 榜单".to_string());
        }
        Ok(json!({"items":rows,"at":chrono::Utc::now().timestamp()}))
    }
    .await;
    match fetch {
        Ok(v) => {
            app.db.put(&key, &v)?;
            Ok(v)
        }
        Err(e) => {
            if let Some(mut old) = app.db.cache(&key, 30 * 86400) {
                old["note"] = json!(format!("{e}，展示上次获取的榜单"));
                Ok(old)
            } else {
                Err(e)
            }
        }
    }
}
pub async fn release_list(app: &App, name: &str, force: bool) -> Result<Value, String> {
    if !valid(name) {
        return Err("仓库名无效".into());
    }
    let key = format!("releases:2:{}", name.to_lowercase());
    if !force {
        if let Some(cached) = app.db.cache(&key, 1800) {
            return Ok(cached);
        }
    }
    // Public downloads must not depend on a token or forward it to a CDN.
    let list = data(auth(
        app,
        &Config::default(),
        &format!("repos/{name}/releases?per_page=5"),
    ))
    .await?;
    let releases = Value::Array(
        array(&list)
            .iter()
            .filter(|v| v["draft"] != true)
            .map(download::release)
            .collect(),
    );
    app.db.put(&key, &releases)?;
    Ok(releases)
}
fn star_result(write: Option<bool>, status: u16) -> Result<bool, String> {
    match (write, status) {
        (state, 204) => Ok(state.unwrap_or(true)),
        (None, 404) => Ok(false),
        (_, 401) => Err("GitHub Token 无效，请在设置中更新".into()),
        (_, 403 | 404) => {
            Err("无法更改 GitHub 标星，请检查 Token 的 Starring 读写权限及访问限制".into())
        }
        (_, n) => Err(format!("GitHub 标星请求失败（{n}）")),
    }
}
#[tauri::command]
pub async fn repo_star(
    app: State<'_, App>,
    name: String,
    desired: Option<bool>,
) -> Result<bool, String> {
    if !valid(&name) {
        return Err("仓库名无效".into());
    }
    let _guard = if desired.is_some() {
        Some(app.star_lock.lock().await)
    } else {
        None
    };
    let cfg = app.db.config(false)?;
    if cfg.token.is_empty() {
        return Err("请先在设置中填写 GitHub Token".into());
    }
    let method = match desired {
        Some(true) => reqwest::Method::PUT,
        Some(false) => reqwest::Method::DELETE,
        None => reqwest::Method::GET,
    };
    let mut req = app
        .http
        .request(
            method,
            format!("https://api.github.com/user/starred/{name}"),
        )
        .bearer_auth(&cfg.token)
        .timeout(Duration::from_secs(18));
    if desired.is_some() {
        req = req.header("Content-Length", 0);
    }
    let status = req
        .send()
        .await
        .map_err(|_| "GitHub 标星请求未完成，请重试确认状态")?
        .status()
        .as_u16();
    let starred = star_result(desired, status)?;
    if desired == Some(false) {
        let _ = app.db.unstar_watch(Some(&name));
    }
    if desired.is_some() {
        // A local cache failure must not report a failed remote mutation.
        let _ = update_star_cache(
            &app.db,
            &hash(&format!("stars:{}", cfg.token)),
            &name,
            starred,
        );
    }
    Ok(starred)
}
fn update_star_cache(db: &Store, list_key: &str, name: &str, starred: bool) -> Result<(), String> {
    let key = format!("repo:1:{}", name.to_lowercase());
    // Preserve the original cache age and README blob used for translation.
    let mut repo = db.cache(&key, 90 * 86400);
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
    let Some(mut cached) = db.cache(list_key, 90 * 86400) else {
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
            items.truncate(1000);
        }
        db.update_cached(list_key, &cached)?;
    }
    Ok(())
}
pub async fn starred(app: &App, force: bool) -> Result<Value, String> {
    let _guard = app.star_lock.lock().await;
    let cfg = app.db.config(false)?;
    if cfg.token.is_empty() {
        return Err("请在设置中填写 GitHub Token 后读取标星。不会修改 GitHub 账号。".into());
    }
    let key = hash(&format!("stars:{}", cfg.token));
    if !force {
        if let Some(hit) = app.db.cache(&key, 1800) {
            return Ok(hit);
        }
    }
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for page in 1..=10 {
        let list = data(auth(
            app,
            &cfg,
            &format!("user/starred?per_page=100&page={page}"),
        ))
        .await?;
        let repos = list.as_array().ok_or("GitHub 标星列表格式不正确")?;
        for r in repos {
            if r["private"] == false
                && valid(text(r, "full_name"))
                && seen.insert(text(r, "full_name").to_lowercase())
            {
                items.push(card(r));
            }
        }
        if repos.len() < 100 {
            break;
        }
    }
    let value = json!({"items":items,"at":chrono::Utc::now().timestamp()});
    app.db.put(&key, &value)?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn search_respects_provider_limits_and_public_visibility() {
        let response = json!({"items":[{"private":false,"full_name":"a/b"},{"private":true,"full_name":"a/c"}],"total_count":26,"incomplete_results":true});
        let page = parse_page(&response, 1, 25).unwrap();
        assert!(page.more);
        assert_eq!(page.rows.len(), 1);
        assert!(page.note.is_some());
        assert!(!parse_page(&response, 2, 25).unwrap().more);
        let mut large = response;
        large["total_count"] = json!(1300);
        large["incomplete_results"] = json!(false);
        let page = parse_page(&large, 40, 25).unwrap();
        assert!(!page.more);
        assert!(page.note.unwrap().contains("上限"));
    }
    #[test]
    fn star_cache_preserves_readme() {
        let db = Store::open(std::path::Path::new(":memory:")).unwrap();
        db.put("list", &json!({"items":[]})).unwrap();
        db.put(
            "repo:1:a/b",
            &json!({"name":"a/b","stars":10,"readme":"hello"}),
        )
        .unwrap();
        update_star_cache(&db, "list", "a/b", true).unwrap();
        let list = db.cache("list", 99).unwrap();
        assert_eq!(list["items"][0]["stars"], 11);
        assert!(list["items"][0]["readme"].is_null());
        update_star_cache(&db, "list", "a/b", false).unwrap();
        assert_eq!(db.cache("list", 99).unwrap()["items"], json!([]));
        assert_eq!(db.cache("repo:1:a/b", 99).unwrap()["readme"], "hello");
    }
    #[test]
    fn star_status() {
        assert_eq!(star_result(None, 204), Ok(true));
        assert_eq!(star_result(None, 404), Ok(false));
        assert_eq!(star_result(Some(false), 204), Ok(false));
        assert!(star_result(Some(true), 403).is_err());
        assert!(star_result(Some(false), 404).is_err());
    }
    #[tokio::test]
    async fn readme_payloads() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let cfg = Config::default();
        let doc = json!({"content":STANDARD.encode("# 你好\n\n**示例**")});
        assert_eq!(
            readme_text(&app, &cfg, "demo/repo", &doc, None)
                .await
                .unwrap(),
            "# 你好\n\n**示例**"
        );
        for bad in [
            json!({"content":""}),
            json!({"content":"AA=="}),
            json!({"encoding":"none","size":4000000}),
        ] {
            assert!(readme_text(&app, &cfg, "demo/repo", &bad, None)
                .await
                .is_err());
        }
    }
}
