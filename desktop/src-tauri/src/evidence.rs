//! User-initiated check of public candidates. No model, analysis history or query cache.
//! A quote means “mentioned”, never “supported”; keep surrounding negatives in the text.
use super::*;
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashSet},
    sync::OnceLock,
};

const LIMIT: usize = 8;
const TERMS: usize = 6;
const DICTIONARY: &[&[&str]] = &[
    &[
        "视频剪辑",
        "视频编辑",
        "video editing",
        "video editor",
        "video editors",
    ],
    &[
        "自动字幕",
        "自动生成字幕",
        "自动识别字幕",
        "automatic subtitles",
        "auto subtitles",
        "automatic captions",
        "auto captions",
        "auto-captioning",
    ],
    &["字幕", "subtitles", "subtitle", "captions"],
    &["离线", "offline", "without internet", "no internet"],
    &[
        "本地运行",
        "本地部署",
        "runs locally",
        "local deployment",
        "on-device",
    ],
    &["自托管", "self-hosted", "self-hosting", "self hosted"],
    &["macOS", "mac", "mac os", "os x", "苹果电脑"],
    &["Windows", "win32", "win64"],
    &["Linux"],
    &["Android", "安卓"],
    &["iOS", "iPhone"],
    &["中文", "简体中文", "Chinese", "zh-cn", "zh-hans"],
    &["跨平台", "cross-platform", "cross platform"],
    &["开源", "open source", "open-source"],
    &["录屏", "屏幕录制", "screen recorder", "screen recording"],
    &["文字识别", "光学字符识别", "OCR"],
    &["语音识别", "speech recognition", "speech-to-text", "ASR"],
];
#[derive(Default, Serialize, Debug)]
pub struct Constraints {
    required: Vec<String>,
    preferred: Vec<String>,
    aliases: BTreeMap<String, Vec<String>>,
}
fn term(v: &str) -> bool {
    (2..=40).contains(&v.chars().count())
        && v.chars().any(char::is_alphanumeric)
        && v.chars()
            .all(|c| c.is_alphanumeric() || " -._+#()（）".contains(c))
}
fn pattern(terms: &[&str]) -> Regex {
    let alternatives = terms
        .iter()
        .map(|s| {
            let latin = |c: Option<char>| c.is_some_and(|v| v.is_ascii_alphanumeric());
            let left = if latin(s.chars().next()) {
                r"(?-u:\b)"
            } else {
                ""
            };
            let right = if latin(s.chars().last()) {
                r"(?-u:\b)"
            } else {
                ""
            };
            format!("{left}{}{right}", regex::escape(s))
        })
        .collect::<Vec<_>>()
        .join("|");
    RegexBuilder::new(&alternatives)
        .case_insensitive(true)
        .build()
        .expect("bounded literal terms")
}
fn fallback(q: &str) -> Vec<String> {
    static GROUPS: OnceLock<Vec<Regex>> = OnceLock::new();
    let groups = GROUPS.get_or_init(|| DICTIONARY.iter().map(|g| pattern(g)).collect());
    let mut hits: Vec<_> = groups
        .iter()
        .enumerate()
        .filter_map(|(i, re)| re.find(q).map(|m| (m.start(), m.end(), i)))
        .collect();
    hits.sort_by_key(|&(start, end, _)| (start, std::cmp::Reverse(end)));
    let mut end = 0;
    let mut out = vec![];
    for (i, j, k) in hits {
        if i >= end {
            out.push(DICTIONARY[k][0].to_string());
            end = j;
        }
    }
    if out.is_empty() {
        let raw = q.trim().trim_start_matches("topic:");
        if term(raw) {
            out.push(raw.to_string());
        } else {
            out.extend(
                raw.split(|c: char| c.is_whitespace() || "，。、,;；".contains(c))
                    .filter(|s| term(s))
                    .take(TERMS)
                    .map(str::to_owned),
            );
        }
    }
    out.truncate(TERMS);
    out
}
impl Constraints {
    pub fn from_plan(query: &str, raw: &Value) -> Self {
        let mut result = Self::default();
        let mut seen = HashSet::new();
        for key in ["required", "preferred"] {
            for row in array(&raw[key]).iter().take(TERMS) {
                let label = row.as_str().unwrap_or_else(|| text(row, "label")).trim();
                if seen.len() == TERMS || !term(label) || !seen.insert(label.to_lowercase()) {
                    continue;
                }
                let mut aliases = vec![];
                for a in array(&row["aliases"])
                    .iter()
                    .chain(array(&raw["aliases"][label]))
                    .take(6)
                    .filter_map(Value::as_str)
                    .map(str::trim)
                {
                    if term(a)
                        && a.to_lowercase() != label.to_lowercase()
                        && !aliases.iter().any(|s: &String| s.eq_ignore_ascii_case(a))
                    {
                        aliases.push(a.to_owned());
                    }
                    if aliases.len() == 3 {
                        break;
                    }
                }
                if !aliases.is_empty() {
                    result.aliases.insert(label.to_owned(), aliases);
                }
                if key == "required" {
                    result.required.push(label.to_owned())
                } else {
                    result.preferred.push(label.to_owned())
                }
            }
        }
        // Without a reliable interpretation, search for mentions only, not invented must-haves.
        if seen.is_empty() {
            result.preferred = fallback(query);
        }
        result
    }
    fn rules(&self) -> Vec<Rule> {
        self.required
            .iter()
            .map(|s| (true, s))
            .chain(self.preferred.iter().map(|s| (false, s)))
            .map(|(required, label)| {
                let mut words = vec![label.as_str()];
                if let Some(group) = DICTIONARY
                    .iter()
                    .find(|g| g.iter().any(|s| s.eq_ignore_ascii_case(label)))
                {
                    words.extend_from_slice(group);
                }
                if let Some(extra) = self.aliases.get(label) {
                    words.extend(extra.iter().map(String::as_str));
                }
                Rule {
                    label: label.clone(),
                    required,
                    matcher: pattern(&words),
                }
            })
            .collect()
    }
}
struct Rule {
    label: String,
    required: bool,
    matcher: Regex,
}
fn snippet(line: &str, start: usize, end: usize) -> String {
    let from = line[..start]
        .char_indices()
        .rev()
        .nth(65)
        .map(|(i, _)| i)
        .unwrap_or(0);
    let to = line[end..]
        .char_indices()
        .nth(100)
        .map(|(i, _)| i + end)
        .unwrap_or(line.len());
    line[from..to].trim().to_owned()
}
// A clear local negation or roadmap item should not increase a project's score.
// These are conservative markers, not natural-language entailment.
fn caution(line: &str, start: usize, end: usize) -> bool {
    static BEFORE: OnceLock<Regex> = OnceLock::new();
    static AFTER: OnceLock<Regex> = OnceLock::new();
    let before=BEFORE.get_or_init(||Regex::new(r"(?i)(?:\b(?:not|no|without|unsupported|planned|todo|cannot|doesn't|can't)\b|不支持|暂不|不兼容|无法|尚未|没有|待实现|计划支持|未支持)[^.!?;。,，；！？\n]{0,32}$").unwrap());
    let after=AFTER.get_or_init(||Regex::new(r"(?i)^\s*[*_`：:()\- ]*(?:(?:is|are|support|mode|version|is currently|is still)\s+){0,3}(?:not (?:yet )?(?:available|supported|implemented|planned|compatible)|unsupported|unavailable|coming soon|planned|暂不|不支持|尚未|未支持|不兼容|不可用|待实现|计划中)").unwrap());
    before.is_match(&line[..start]) || after.is_match(&line[end..])
}
fn checks(readme: &str, rules: &[Rule]) -> Vec<Value> {
    if rules.is_empty() || readme.is_empty() {
        return rules
            .iter()
            .map(|r| json!({"label":r.label,"required":r.required,"quote":null,"negative":false}))
            .collect();
    }
    let mut quotes: Vec<Option<String>> = vec![None; rules.len()];
    let mut negative = vec![false; rules.len()];
    let mut fence = None;
    let mut comment = false;
    for line in readme.lines().take(20_000).map(str::trim) {
        if line.starts_with("```") || line.starts_with("~~~") {
            let mark = &line[..3];
            if fence == Some(mark) {
                fence = None;
            } else if fence.is_none() {
                fence = Some(mark);
            }
            continue;
        }
        if fence.is_some() || line.is_empty() || line.len() > 8192 {
            continue;
        }
        if comment || line.contains("<!--") {
            comment = !line.contains("-->");
            continue;
        }
        if line.starts_with("![") || line.starts_with("[![") {
            continue;
        }
        for (i, rule) in rules.iter().enumerate() {
            if negative[i] {
                continue;
            }
            for m in rule.matcher.find_iter(line).take(12) {
                let word = line[..m.start()]
                    .rsplit(char::is_whitespace)
                    .next()
                    .unwrap_or_default();
                if word.contains("://") || word.contains("](") || word.contains("src=") {
                    continue;
                }
                let neg = caution(line, m.start(), m.end());
                if quotes[i].is_none() || neg {
                    quotes[i] = Some(snippet(line, m.start(), m.end()));
                    negative[i] = neg;
                }
                if neg {
                    break;
                }
            }
        }
    }
    rules.iter().enumerate().map(|(i,r)|json!({"label":r.label,"required":r.required,"quote":quotes[i],"negative":negative[i]})).collect()
}
pub(super) fn upstream(name: &str, url: &str) -> Option<String> {
    let url = reqwest::Url::parse(url.trim()).ok()?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let raw = url.path().trim_start_matches('/').trim_end_matches('/');
    let slug = raw.strip_suffix(".git").unwrap_or(raw);
    let id = match url.host_str()? {
        "github.com" if github::valid(slug) => slug.to_owned(),
        "gitee.com" if gitee::valid(slug) => format!("gitee:{slug}"),
        _ => return None,
    };
    (!name.eq_ignore_ascii_case(&id)).then_some(id)
}
fn mirror(name: &str, meta: &Value, readme: &str) -> Option<String> {
    if let Ok(id) = Repo::parse(text(meta, "mirrorId")) {
        if !id.id.eq_ignore_ascii_case(name) {
            return Some(id.id.to_owned());
        }
    }
    if let Some(id) = upstream(name, text(meta, "mirror_url")) {
        return Some(id);
    }
    static EXPLICIT: OnceLock<Regex> = OnceLock::new();
    let re=EXPLICIT.get_or_init(|| Regex::new(r"(?i)(?:mirror(?:ed)? (?:of|from)|镜像自|镜像来源|同步自|上游仓库)\s*[:：]?\s*(?:\[[^\]]{1,100}\]\()?<?(https://(?:github|gitee)\.com/[a-z0-9_.-]+/[a-z0-9_.-]+/?)($|[\s)>，。])").unwrap());
    std::iter::once(text(meta, "description"))
        .chain(readme.lines().take(40))
        .find_map(|s| re.captures(s).and_then(|m| upstream(name, &m[1])))
}

// Partial results keep license and activity available even when the README is missing.
struct Candidate {
    row: Value,
    signature: Option<String>,
}
fn describe(
    name: &str,
    card: &Value,
    body: &str,
    rules: &[Rule],
    error: Option<String>,
) -> Candidate {
    let license = card["license"].as_str().map(str::trim).filter(|s| {
        !s.is_empty()
            && s.len() <= 100
            && !["NONE", "NOASSERTION", "OTHER", "UNKNOWN", "N/A"]
                .contains(&s.to_ascii_uppercase().as_str())
    });
    let pushed = card["pushed"]
        .as_str()
        .filter(|s| chrono::DateTime::parse_from_rfc3339(s).is_ok());
    let row = json!({
        "name":name, "license":license, "pushed":pushed, "archived":card["archived"].as_bool(),
        "readme":!body.trim().is_empty(), "checks":checks(body,rules), "mirrorOf":mirror(name,card,body),
        "error":if card.is_null(){error.as_deref()}else{None},
        "readmeError":if card.is_null(){None}else{error.as_deref()}
    });
    let signature = (body.trim().len() >= 1024).then(|| hash(body.trim()));
    Candidate { row, signature }
}
fn pair_matches(rows: &mut [Candidate]) {
    // Same slug alone is not enough. Identical substantial README plus matching project
    // name is only a similarity signal, not a claim that GitHub is the original.
    for i in 0..rows.len() {
        let Some(sig) = &rows[i].signature else {
            continue;
        };
        let name = text(&rows[i].row, "name");
        if !name.starts_with("gitee:") || !rows[i].row["mirrorOf"].is_null() {
            continue;
        }
        if let Some(other) = rows.iter().find(|r| {
            let id = text(&r.row, "name");
            github::valid(id)
                && r.signature.as_ref() == Some(sig)
                && name
                    .rsplit('/')
                    .next()
                    .unwrap()
                    .eq_ignore_ascii_case(id.rsplit('/').next().unwrap())
                && r.row["mirrorOf"].is_null()
        }) {
            rows[i].row["mirrorOf"] = other.row["name"].clone();
        }
    }
}
// Keep failures and credential reads scoped to a single platform and verification batch.
// Other sources and cached evidence remain usable when one platform blocks further requests.
#[derive(Default)]
struct Batch {
    github: OnceLock<Result<store::Config, String>>,
    gitee: OnceLock<Result<store::Config, String>>,
    github_block: OnceLock<String>,
    gitee_block: OnceLock<String>,
}
impl Batch {
    fn access(
        &self,
        app: &App,
        platform: Platform,
    ) -> Result<(&store::Config, &OnceLock<String>), String> {
        let (config, blocked) = match platform {
            Platform::Github => (&self.github, &self.github_block),
            Platform::Gitee => (&self.gitee, &self.gitee_block),
        };
        if let Some(e) = blocked.get() {
            return Err(e.clone());
        }
        let cfg = config
            .get_or_init(|| app.db.platform_config(platform, false))
            .as_ref()
            .map_err(Clone::clone)?;
        Ok((cfg, blocked))
    }
}
async fn fetch(app: &App, batch: &Batch, name: &str, rules: &[Rule]) -> Result<Candidate, String> {
    let repo = Repo::parse(name)?;
    if let Some(hit) = app.db.cache(&provider::snapshot_key(name, None), 1800) {
        if !text(&hit, "readme").trim().is_empty() {
            return Ok(describe(name, &hit, text(&hit, "readme"), rules, None));
        }
    }
    let (cfg, blocked) = batch.access(app, repo.platform)?;
    let stop = |error: &String| {
        if repo.platform.blocked(error) {
            let _ = blocked.set(error.clone());
        }
    };
    let meta = tokio::time::timeout(Duration::from_secs(8), repo.metadata(app, cfg))
        .await
        .map_err(|_| "读取项目资料超时")?
        .inspect_err(stop)?;
    let mut card = match repo.platform {
        Platform::Github => github::card(&meta),
        Platform::Gitee => gitee::card(&meta),
    };
    card["mirror_url"] = meta["mirror_url"].clone();
    if let Some(error) = blocked.get() {
        return Ok(describe(name, &card, "", rules, Some(error.clone())));
    }
    let (body, error) =
        match tokio::time::timeout(Duration::from_secs(9), repo.readme(app, cfg, None)).await {
            Ok(Ok((_, body))) => (body, None),
            Ok(Err(e)) => {
                stop(&e);
                (String::new(), Some(e))
            }
            Err(_) => (String::new(), Some("README 读取超时".into())),
        };
    Ok(describe(name, &card, &body, rules, error))
}
async fn one(app: &App, batch: &Batch, name: Option<&String>, rules: &[Rule]) -> Option<Candidate> {
    let name = name?;
    let _slot = app.evidence_slots.acquire().await.ok()?;
    let result = tokio::time::timeout(Duration::from_secs(18), fetch(app, batch, name, rules))
        .await
        .unwrap_or_else(|_| Err("核验超时，请稍后重试".into()));
    Some(result.unwrap_or_else(|e| describe(name, &Value::Null, "", rules, Some(e))))
}
async fn verify(
    app: &App,
    names: &[String],
    query: &str,
    constraints: &Value,
) -> Result<Value, String> {
    if names.is_empty()
        || names.len() > LIMIT
        || query.trim().is_empty()
        || query.chars().count() > 400
    {
        return Err("每次可核验 1–8 个候选项目".into());
    }
    let mut seen = HashSet::new();
    for n in names {
        Repo::parse(n)?;
        if !seen.insert(n.to_lowercase()) {
            return Err("请勿重复核验同一仓库".into());
        }
    }
    let rules = Constraints::from_plan(query, constraints).rules();
    // Poll the whole bounded batch; the semaphore fills a free slot as soon as any repo
    // finishes. A single slow host must not delay the next group of unrelated projects.
    let batch = Batch::default();
    let job = |i| one(app, &batch, names.get(i), &rules);
    let (a, b, c, d, e, f, g, h) = tokio::join!(
        job(0),
        job(1),
        job(2),
        job(3),
        job(4),
        job(5),
        job(6),
        job(7)
    );
    let mut rows: Vec<_> = [a, b, c, d, e, f, g, h].into_iter().flatten().collect();
    pair_matches(&mut rows);
    Ok(json!({"items":rows.into_iter().map(|c|c.row).collect::<Vec<_>>()}))
}
#[tauri::command]
pub async fn verify_candidates(
    app: State<'_, App>,
    names: Vec<String>,
    query: String,
    constraints: Value,
) -> Result<Value, String> {
    let start = Instant::now();
    let result = verify(&app, &names, &query, &constraints).await?;
    app.db
        .stat("verify_candidates", start.elapsed().as_millis() as u64);
    if array(&result["items"])
        .iter()
        .any(|v| v["error"].is_string() || v["readme"] != true)
    {
        app.db.stat("verify_partial", 0);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn memory() -> App {
        App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap()
    }
    #[test]
    fn plan_roundtrip_limits_and_preserves_intent() {
        let plan = json!({"required":[{"label":"合并片段","aliases":["join clips","JOIN CLIPS",".*","merge clips","/foo"]},"macOS","macos"],"preferred":["macOS","中文","离线","网页","字幕","导出"]});
        let c = Constraints::from_plan("demo", &plan);
        assert_eq!(c.required, ["合并片段", "macOS"]);
        assert_eq!(c.preferred, ["中文", "离线", "网页", "字幕"]);
        assert_eq!(c.aliases["合并片段"], ["join clips", "merge clips"]);
        let rebuilt = Constraints::from_plan("demo", &json!(c));
        let found = checks(
            "Join clips with a shortcut.\nWorks on macOS and Linux.",
            &rebuilt.rules(),
        );
        assert_eq!(found[0]["quote"], "Join clips with a shortcut.");
        assert_eq!(found[1]["required"], true);
        assert!(found[2]["quote"].is_null());
        assert_eq!(found[2]["required"], false);
    }
    #[test]
    fn literal_matching_skips_urls_code_and_negations_as_positive_evidence() {
        let c = Constraints::from_plan(
            "",
            &json!({"required":["Mac","离线","自动字幕","中文","Rust","C++"]}),
        );
        let body="Machine learning\n<!--\nChinese\n-->\n[ref](https://example.invalid/mac)\n```text\nRust\n```\n## Offline mode\nOffline mode is not supported yet.\n暂不支持自动生成字幕。\nWritten in C++.";
        let rows = checks(body, &c.rules());
        for i in [0, 3, 4] {
            assert!(rows[i]["quote"].is_null(), "{}", rows[i]);
        }
        for i in [1, 2] {
            assert_eq!(rows[i]["negative"], true);
            assert!(body.contains(text(&rows[i], "quote")));
        }
        assert_eq!(rows[5]["quote"], "Written in C++.");
        assert!(caution("Does not support Mac", 17, 20));
        assert!(!caution("Mac is supported", 0, 3));
    }
    #[test]
    fn no_model_terms_and_unicode_excerpt() {
        let c = Constraints::from_plan(
            "想找一款Mac视频剪辑工具，最好能离线自动生成字幕",
            &Value::Null,
        );
        assert!(c.required.is_empty());
        assert_eq!(c.preferred, ["macOS", "视频剪辑", "离线", "自动字幕"]);
        let line = format!(
            "{}An offline video editor on macOS with automatic captions.{}",
            "界".repeat(100),
            "呀".repeat(200)
        );
        for r in checks(&line, &c.rules()) {
            let q = r["quote"].as_str().unwrap();
            assert!(line.contains(q));
            assert!(q.chars().count() < 210);
        }
        let c = Constraints::from_plan("foo.bar", &Value::Null);
        assert!(checks("fooXbar", &c.rules())[0]["quote"].is_null());
    }
    #[test]
    fn mirror_not_inferred_from_name_links_or_short_boilerplate() {
        let mut rows = vec![
            describe("org/tool", &json!({}), "Hi", &[], None),
            describe("gitee:org/tool", &json!({}), "Hi", &[], None),
        ];
        pair_matches(&mut rows);
        assert!(rows[1].row["mirrorOf"].is_null());
        assert!(mirror(
            "gitee:org/tool",
            &json!({}),
            "[Thanks](https://github.com/org/tool)"
        )
        .is_none());
        assert!(upstream("gitee:org/tool", "https://github.com.evil.invalid/org/tool").is_none());
        assert!(upstream("org/tool", "https://github.com/ORG/Tool").is_none());
        assert_eq!(
            mirror(
                "gitee:org/tool",
                &json!({}),
                "Mirror of https://github.com/other/tool.git"
            )
            .unwrap(),
            "other/tool"
        );
        assert_eq!(
            mirror(
                "org/tool",
                &json!({"mirror_url":"https://gitee.com/abc/demo"}),
                ""
            )
            .unwrap(),
            "gitee:abc/demo"
        );
    }
    #[test]
    fn missing_readme_is_not_missing_license_or_archive() {
        let c = describe(
            "org/demo",
            &json!({"license":"MIT","archived":true}),
            "",
            &[],
            Some("missing".into()),
        );
        assert_eq!(c.row["readme"], false);
        assert_eq!(c.row["license"], "MIT");
        assert_eq!(c.row["archived"], true);
        assert!(c.row["error"].is_null());
        assert_eq!(c.row["readmeError"], "missing");
        let c = describe(
            "org/demo",
            &json!({"license":"NOASSERTION","pushed":"last week"}),
            "",
            &[],
            None,
        );
        for field in ["license", "pushed", "archived"] {
            assert!(c.row[field].is_null());
        }
    }
    #[tokio::test]
    async fn platform_limit_does_not_overwrite_cached_evidence_or_block_other_source() {
        let app = memory();
        let batch = Batch::default();
        batch
            .gitee_block
            .set("Gitee 暂时限制了访问".into())
            .unwrap();
        assert!(batch.access(&app, Platform::Github).is_ok());
        assert!(batch.access(&app, Platform::Gitee).is_err());
        let name = "gitee:example/repo".to_owned();
        let error = one(&app, &batch, Some(&name), &[]).await.unwrap();
        assert!(text(&error.row, "error").contains("限制"));
        app.db
            .put("repo:1:gitee:example/repo", &json!({"readme":"hello"}))
            .unwrap();
        let hit = one(&app, &batch, Some(&name), &[]).await.unwrap();
        assert_eq!(hit.row["readme"], true);
        assert!(hit.row["error"].is_null());
    }
    #[tokio::test]
    async fn checking_cached_pairs_preserves_order_and_does_not_create_history() {
        let app = memory();
        let names = vec!["gitee:mirror/tool".to_owned(), "other/tool".to_owned()];
        for n in &names {
            app.db.put(&provider::snapshot_key(n,None),&json!({"name":n,"license":"MIT","pushed":"2026-10-10T12:00:00Z","readme":"A modern video editor.\n".repeat(100)})).unwrap();
        }
        let result = verify(&app, &names, "视频编辑", &json!({"required":["视频编辑"]}))
            .await
            .unwrap();
        let rows = array(&result["items"]);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["mirrorOf"], names[1]);
        assert_eq!(rows[1]["name"], names[1]);
        assert_eq!(rows[0]["checks"][0]["quote"], "A modern video editor.");
        assert!(app.db.library().unwrap().is_empty());
        assert!(app.db.token_rows(1).unwrap().is_empty());
        for names in [
            vec![],
            vec!["a/b".into(); 9],
            vec!["a/b".into(), "A/B".into()],
            vec!["gitee:../file".into()],
        ] {
            assert!(verify(&app, &names, "test", &Value::Null).await.is_err());
        }
    }
    #[tokio::test]
    #[ignore = "anonymous public metadata and README only; no real credentials"]
    async fn live_candidates() {
        let app = memory();
        let result = verify(
            &app,
            &["honojs/hono".into(), "gitee:jeecg/JeecgBoot".into()],
            "web",
            &json!({"required":["Hono","JeecgBoot"]}),
        )
        .await
        .unwrap();
        for r in array(&result["items"]) {
            assert_eq!(r["readme"], true, "{r}");
            assert!(r["pushed"].is_string());
            assert!(array(&r["checks"]).iter().any(|q| q["quote"].is_string()));
        }
        assert!(app.db.library().unwrap().is_empty());
        assert!(app.db.token_rows(1).unwrap().is_empty());
    }
}
