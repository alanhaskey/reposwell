//! Gitee V5 uses a different visibility model and release schema. Its public search
//! index has a separate host and must never receive API credentials.
use super::*;
use reqwest::RequestBuilder;
use std::collections::HashSet;
use store::Config;

pub fn valid(slug: &str) -> bool {
    let Some((owner, repo)) = slug.split_once('/') else {
        return false;
    };
    [owner, repo].iter().all(|s| {
        !s.is_empty()
            && s.len() <= 160
            && *s != "."
            && *s != ".."
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
    })
}
pub fn public(m: &Value) -> bool {
    m["private"] == false
        && m["public"] == true
        && m["internal"] != true
        && valid(text(m, "full_name"))
}
pub fn card(m: &Value) -> Value {
    let topics: Vec<_> = array(&m["project_labels"])
        .iter()
        .filter_map(|v| v["name"].as_str())
        .take(30)
        .collect();
    json!({
        "provider":"gitee", "name":format!("gitee:{}",text(m,"full_name")),
        "language":m["language"], "description":m["description"], "topics":topics,
        "stars":m["stargazers_count"], "forks":m["forks_count"], "license":m["license"].as_str(),
        "pushed":m["pushed_at"], "archived":m["archived"].as_bool()
    })
}
const TOKEN_INVALID: &str = "Gitee Token 无效，请更新或清除";
const RATE_LIMIT: &str = "Gitee 请求过于频繁（429），请稍后再试";
const DENIED: &str = "Gitee 拒绝访问此资源（403），请稍后重试或检查权限";
pub fn access_blocked(err: &str) -> bool {
    matches!(err, TOKEN_INVALID | RATE_LIMIT | DENIED)
}
pub fn authenticate(req: RequestBuilder, cfg: &Config) -> RequestBuilder {
    if cfg.gitee_token.is_empty() {
        req
    } else {
        req.bearer_auth(&cfg.gitee_token)
    }
}
pub async fn data(req: RequestBuilder) -> Result<Value, String> {
    let r = req.send().await.map_err(|_| "无法连接 Gitee，请检查网络")?;
    match r.status().as_u16() {
        200 => serde_json::from_slice(&limited(r, 5_000_000).await?)
            .map_err(|_| "Gitee 返回的资料格式异常".into()),
        401 => Err(TOKEN_INVALID.into()),
        403 => Err(DENIED.into()),
        429 => Err(RATE_LIMIT.into()),
        404 => Err("没有找到这个 Gitee 公开项目或文件".into()),
        n => Err(format!("Gitee 暂不可用（{n}）")),
    }
}
pub fn normalize_releases(slug: &str, rows: &mut [Value]) -> Result<(), String> {
    for v in rows {
        if text(v, "tag_name").is_empty()
            || !v["prerelease"].is_boolean()
            || chrono::DateTime::parse_from_rfc3339(text(v, "created_at")).is_err()
        {
            return Err("Gitee 发布记录格式异常".into());
        }
        let mut url =
            reqwest::Url::parse(&format!("https://gitee.com/{slug}/releases/tag")).unwrap();
        url.path_segments_mut().unwrap().push(text(v, "tag_name"));
        v["html_url"] = json!(url.as_str());
        v["published_at"] = v["created_at"].clone();
        v["draft"] = json!(false);
        v["assets"] = json!([]);
    }
    Ok(())
}
const SEARCH: &str = "https://so.gitee.com/v1/search/widget/wong1slagnlmzwvsu5ya";
fn parse_hits(v: &Value) -> Result<Vec<Value>, String> {
    let hits = v["hits"]["hits"].as_array().ok_or("Gitee 搜索格式已变化")?;
    let mut seen = HashSet::new();
    let mut rows = vec![];
    for hit in hits {
        let f = &hit["fields"];
        let Some(slug) = f["url"][0]
            .as_str()
            .and_then(|s| s.strip_prefix("https://gitee.com/"))
        else {
            continue;
        };
        if !valid(slug) || !seen.insert(slug.to_ascii_lowercase()) {
            continue;
        }
        rows.push(json!({
            "name":format!("gitee:{slug}"), "provider":"gitee", "description":f["description"][0].as_str(),
            "language":f["langs"][0].as_str(), "topics":[], "stars":f["count.star"][0].as_u64(),
            "forks":f["count.fork"][0].as_u64(), "license":f["license"][0].as_str(),
            "pushed":f["last_push_at"][0].as_str()
        }));
    }
    if rows.is_empty() && !hits.is_empty() {
        return Err("未能识别 Gitee 搜索结果".into());
    }
    Ok(rows)
}
fn index_page(v: &Value, page: u32, size: u32) -> Result<provider::Page, String> {
    let rows = parse_hits(v)?;
    let total = &v["hits"]["total"];
    // 'gte' is a lower bound, not the final number of results.
    let exact = if total["relation"] == "gte" {
        None
    } else {
        total["value"].as_u64().or_else(|| total.as_u64())
    };
    let count = array(&v["hits"]["hits"]).len();
    let more = count > 0
        && page * size < 1000
        && exact.map_or(count == size as usize, |n| u64::from(page * size) < n);
    Ok(provider::Page {
        rows,
        more,
        note: None,
    })
}
pub async fn search_page(
    app: &App,
    q: &str,
    page: u32,
    size: u32,
) -> Result<provider::Page, String> {
    let term = q.strip_prefix("topic:").unwrap_or(q);
    let offset = ((page - 1) * size).to_string();
    let length = size.to_string();
    let index = app
        .http
        .get(SEARCH)
        .query(&[
            ("q", term),
            ("from", offset.as_str()),
            ("size", length.as_str()),
        ])
        .timeout(Duration::from_secs(9));
    let result = data(index).await.and_then(|v| index_page(&v, page, size));
    if result.is_ok() || result.as_ref().is_err_and(|e| access_blocked(e)) {
        return result;
    }
    let page_number = page.to_string();
    let fallback = app
        .http
        .get("https://gitee.com/api/v5/search/repositories")
        .query(&[
            ("q", term),
            ("per_page", length.as_str()),
            ("page", page_number.as_str()),
        ])
        .timeout(Duration::from_secs(6));
    if let Ok(v) = data(fallback).await {
        let rows: Vec<_> = array(&v).iter().filter(|v| public(v)).map(card).collect();
        if !rows.is_empty() {
            return Ok(provider::Page {
                rows,
                more: array(&v).len() == size as usize && page * size < 1000,
                note: Some("Gitee 搜索索引暂不可用，已使用公开 API，排序可能不同。".into()),
            });
        }
    }
    result
}

// The contributors list can be blocked independently of repository metadata. Do not
// download or retain its contents, nor conflate its status with account verification.
pub(super) async fn contributor_count(req: RequestBuilder) -> Result<u64, String> {
    let response = req
        .query(&[("per_page", 1)])
        .send()
        .await
        .map_err(|_| "Gitee 贡献者统计暂不可用")?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Gitee 贡献者统计暂不可用（{}）", status.as_u16()));
    }
    response
        .headers()
        .get("total_count")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| "Gitee 暂未提供贡献者总数".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_requires_unambiguous_visibility() {
        let mut m = json!({"full_name":"my_org/Editor","public":true,"private":false,"internal":false,"license":"MIT","project_labels":[{"name":"视频"}]});
        assert!(public(&m));
        let c = card(&m);
        assert_eq!(c["name"], "gitee:my_org/Editor");
        assert_eq!(c["license"], "MIT");
        assert_eq!(c["topics"][0], "视频");
        for (k, value) in [
            ("public", Value::Null),
            ("private", json!(true)),
            ("internal", json!(true)),
            ("full_name", json!("../test")),
        ] {
            let old = m[k].take();
            m[k] = value;
            assert!(!public(&m));
            m[k] = old;
        }
    }
    #[test]
    fn index_total_lower_bound_is_not_a_final_page() {
        let mut response = json!({"hits":{"total":{"value":1,"relation":"gte"},"hits":[{"fields":{"url":["https://gitee.com/example/tool"]}}]}});
        assert!(index_page(&response, 1, 1).unwrap().more);
        response["hits"]["total"]["relation"] = json!("eq");
        assert!(!index_page(&response, 1, 1).unwrap().more);
    }
    #[test]
    fn search_uses_public_url_not_display_title() {
        let hit = |s: &str| json!({"fields":{"url":[s],"title":["nickname/fake"],"langs":["Rust"],"count.star":[91]}});
        let rows=parse_hits(&json!({"hits":{"hits":[hit("https://gitee.com/org/editor"),hit("https://gitee.com/Org/Editor"),hit("https://gitee.com.evil.invalid/a/b"),hit("https://gitee.com/../bad"),hit("https://gitee.com/x/y?a=b")]}})).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["name"], "gitee:org/editor");
        assert_eq!(rows[0]["stars"], 91);
        assert!(parse_hits(&json!({"hits":{}})).is_err());
        assert!(parse_hits(&json!({"hits":{"hits":[]}})).unwrap().is_empty());
    }
    #[test]
    fn release_links_encode_a_single_tag_and_never_copy_remote_downloads() {
        let mut rows = [
            json!({"tag_name":"v1/docs#2","prerelease":false,"created_at":"2026-01-01T00:00:00+08:00","assets":[{"id":1,"state":"uploaded"}]}),
        ];
        normalize_releases("org/demo", &mut rows).unwrap();
        let v = download::release(&rows[0]);
        assert_eq!(
            v["url"],
            "https://gitee.com/org/demo/releases/tag/v1%2Fdocs%232"
        );
        assert_eq!(v["date"], rows[0]["created_at"]);
        assert!(array(&v["assets"]).is_empty());
        assert!(normalize_releases("org/demo", &mut [json!({"tag_name":"x"})]).is_err());
    }
}

#[cfg(test)]
mod auth_tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    #[tokio::test]
    async fn contributor_count_distinguishes_zero_missing_and_restricted() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        for (status, header, want) in [
            (200, "Total_Count: 0\r\n", Ok(0)),
            (200, "Total_Count: 12\r\n", Ok(12)),
            (200, "", Err("Gitee 暂未提供贡献者总数".to_owned())),
            (403, "", Err("Gitee 贡献者统计暂不可用（403）".to_owned())),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/contributors", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut c, _) = listener.accept().unwrap();
                let mut lines = BufReader::new(&c).lines().map(Result::unwrap);
                assert!(lines
                    .next()
                    .unwrap()
                    .starts_with("GET /contributors?per_page=1 "));
                for l in lines {
                    if l.is_empty() {
                        break;
                    }
                }
                write!(c,"HTTP/1.1 {status} Mock\r\n{header}Content-Length: 2\r\nConnection: close\r\n\r\n[]").unwrap();
            });
            assert_eq!(contributor_count(app.http.get(url)).await, want);
            server.join().unwrap();
        }
    }
}
