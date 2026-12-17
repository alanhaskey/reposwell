//! Local-only preferences. Never pass a user's library or star list to a model.
use super::*;
use std::collections::{BTreeMap, HashSet};

fn preferences(local: &[Value], stars: &[Value]) -> Vec<(String, usize)> {
    let mut topics = BTreeMap::<String, usize>::new();
    let mut names = HashSet::new();
    for card in local
        .iter()
        .filter(|c| c["saved"] == true)
        .chain(stars)
        .chain(local)
    {
        if !names.insert(text(card, "name").to_ascii_lowercase()) {
            continue;
        }
        let strong = card["saved"] == true || card["viewed"].is_null();
        if !strong && card["brief"]["verdict"] == "skip" {
            continue;
        }
        for topic in array(&card["topics"]).iter().filter_map(Value::as_str) {
            if !topic.is_empty()
                && topic.len() <= 50
                && topic
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            {
                *topics.entry(topic.to_owned()).or_default() += if strong { 3 } else { 1 };
            }
        }
    }
    let mut top = topics.into_iter().collect::<Vec<_>>();
    top.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    top.truncate(10);
    top
}
#[tauri::command]
pub async fn recommendations(app: State<'_, App>, force: bool) -> Result<Value, String> {
    let cfg = app.db.config(false)?;
    // Recommendations still use GitHub topic search. Do not send Gitee-derived topics there.
    let library: Vec<_> = app
        .db
        .library()?
        .into_iter()
        .filter(|v| github::valid(text(v, "name")))
        .collect();
    let starred = if cfg.token.is_empty() {
        Value::Null
    } else {
        app.db
            .cache(&hash(&format!("stars:{}", cfg.token)), 90 * 86400)
            .unwrap_or_default()
    };
    let stars = array(&starred["items"]);
    let weights = preferences(&library, stars);
    let known = library
        .iter()
        .chain(stars)
        .map(|v| text(v, "name").to_ascii_lowercase())
        .collect::<HashSet<_>>();
    if weights.is_empty() || known.len() < 3 {
        return Ok(
            json!({"topics":weights,"items":[],"note":"先解析或收藏至少三个有话题的项目，或打开 GitHub 标星同步公开项目。"}),
        );
    }
    let topics = weights
        .iter()
        .take(3)
        .map(|v| v.0.clone())
        .collect::<Vec<_>>();
    let mut candidates = vec![];
    let mut failures = 0;
    for topic in &topics {
        let key = format!("taste:{topic}");
        let rows = if !force {
            app.db.cache(&key, 21600)
        } else {
            None
        };
        let result = if let Some(list) = rows {
            list
        } else {
            match github::search_page(
                &app,
                &cfg,
                &format!("topic:{topic} archived:false"),
                false,
                1,
                18,
            )
            .await
            {
                Ok(list) => {
                    let data = json!(list.rows);
                    app.db.put(&key, &data)?;
                    data
                }
                Err(_) => {
                    failures += 1;
                    continue;
                }
            }
        };
        candidates.extend(array(&result).iter().cloned());
    }
    if failures == topics.len() {
        return Err("暂时无法获取推荐，请检查网络或 GitHub 搜索配额".into());
    }
    let mut seen = known;
    let mut ranked = vec![];
    for mut r in candidates {
        if !seen.insert(text(&r, "name").to_ascii_lowercase()) || r["archived"] == true {
            continue;
        }
        let matches = weights
            .iter()
            .filter(|(k, _)| array(&r["topics"]).iter().any(|t| t == k))
            .collect::<Vec<_>>();
        if matches.is_empty() {
            continue;
        }
        let score = matches.iter().map(|t| t.1).sum::<usize>();
        r["fit"] = json!(matches.iter().take(3).map(|t| &t.0).collect::<Vec<_>>());
        ranked.push((score, r));
    }
    ranked.sort_by_key(|row| std::cmp::Reverse(row.0));
    let items = ranked.into_iter().take(12).map(|r| r.1).collect::<Vec<_>>();
    let mut result = json!({"topics":weights,"items":items,"note":if failures>0{"部分话题检索失败，仅展示已取得的结果。"}else{""}});
    intros::enrich(&app.db, &mut result);
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_beats_history_and_duplicate_star() {
        let rows = json!([{"name":"a/b","saved":true,"topics":["rust"],"viewed":1},{"name":"c/d","topics":["java"],"viewed":2}]);
        let stars = json!([{"name":"A/B","topics":["rust"]}]);
        assert_eq!(
            preferences(array(&rows), array(&stars)),
            vec![("rust".to_string(), 3), ("java".to_string(), 1)]
        );
    }
}
