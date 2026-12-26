//! A repository ID is opaque to storage and IPC. The unprefixed namespace is permanently
//! GitHub's so pre-0.5 tabs, bookmarks, model caches and watch snapshots need no migration.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{RequestBuilder, Url};
use serde::Deserialize;
use store::Config;

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum Platform {
    Github,
    Gitee,
}
impl Platform {
    pub fn key(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Gitee => "gitee",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Github => "GitHub",
            Self::Gitee => "Gitee",
        }
    }
    pub fn blocked(self, err: &str) -> bool {
        match self {
            Self::Github => github::access_blocked(err),
            Self::Gitee => gitee::access_blocked(err),
        }
    }
}
#[derive(Debug, Clone, Copy, Eq, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    #[default]
    Github,
    Gitee,
    All,
}

#[derive(Debug, Clone, Copy)]
pub struct Repo<'a> {
    pub platform: Platform,
    pub id: &'a str,
    slug: &'a str,
}
impl<'a> Repo<'a> {
    pub fn parse(id: &'a str) -> Result<Self, String> {
        if let Some(slug) = id.strip_prefix("gitee:") {
            if gitee::valid(slug) {
                return Ok(Self {
                    platform: Platform::Gitee,
                    id,
                    slug,
                });
            }
        } else if github::valid(id) {
            return Ok(Self {
                platform: Platform::Github,
                id,
                slug: id,
            });
        }
        Err("请输入有效的 GitHub 或 Gitee 仓库地址".into())
    }
    fn url(self, endpoint: &str) -> Url {
        let base = match self.platform {
            Platform::Github => "https://api.github.com/repos/",
            Platform::Gitee => "https://gitee.com/api/v5/repos/",
        };
        let mut url = Url::parse(base).unwrap();
        url.path_segments_mut()
            .unwrap()
            .pop_if_empty()
            .extend(self.slug.split('/'))
            .extend(endpoint.split('/').filter(|v| !v.is_empty()));
        url
    }
    pub(super) fn request(self, app: &App, cfg: &Config, endpoint: &str) -> RequestBuilder {
        let url = self.url(endpoint);
        #[cfg(test)]
        let url = if let Some(port) = app.fixture_port {
            Url::parse(&format!("http://127.0.0.1:{port}{}", url.path())).unwrap()
        } else {
            url
        };
        let req = app.http.get(url).timeout(Duration::from_secs(18));
        match self.platform {
            Platform::Github => github::authenticate(req, cfg),
            Platform::Gitee => gitee::authenticate(req, cfg),
        }
    }
    pub(super) async fn data(self, req: RequestBuilder) -> Result<Value, String> {
        match self.platform {
            Platform::Github => github::data(req).await,
            Platform::Gitee => gitee::data(req).await,
        }
    }
    pub async fn metadata(self, app: &App, cfg: &Config) -> Result<Value, String> {
        let meta = self.data(self.request(app, cfg, "")).await?;
        match self.platform {
            Platform::Github
                if meta["private"] == false && github::valid(text(&meta, "full_name")) =>
            {
                Ok(meta)
            }
            Platform::Gitee if gitee::public(&meta) => Ok(meta),
            _ => Err(format!(
                "仅支持 {} 公开仓库，未读取项目内容",
                self.platform.label()
            )),
        }
    }
    pub(super) async fn ensure_public(self, app: &App, cfg: &Config) -> Result<(), String> {
        // Never trust a previous public snapshot when reading authenticated content.
        if !cfg.token.is_empty()
            || !cfg.gitee_token.is_empty()
            || app.db.cache(&snapshot_key(self.id, None), 86400).is_none()
        {
            self.metadata(app, cfg).await?;
        }
        Ok(())
    }
    pub async fn release_rows(self, app: &App, cfg: &Config, limit: u32) -> Result<Value, String> {
        let mut req = self
            .request(app, cfg, "releases")
            .query(&[("per_page", limit)]);
        if self.platform == Platform::Gitee {
            req = req.query(&[("direction", "desc")]);
        }
        let mut list = self.data(req).await?;
        let rows = list.as_array_mut().ok_or("发布记录格式不正确")?;
        if self.platform == Platform::Gitee {
            gitee::normalize_releases(self.slug, rows)?;
        }
        Ok(list)
    }
    pub(super) async fn content(
        self,
        app: &App,
        cfg: &Config,
        path: &str,
        revision: Option<&str>,
    ) -> Result<Value, String> {
        self.data(at_ref(self.request(app, cfg, path), revision))
            .await
    }
    async fn commits(self, app: &App, cfg: &Config, revision: Option<&str>) -> Option<usize> {
        let since = (chrono::Utc::now() - chrono::Duration::days(90)).to_rfc3339();
        let mut req = self
            .request(app, cfg, "commits")
            .query(&[("per_page", "100"), ("since", since.as_str())]);
        if let Some(sha) = revision {
            req = req.query(&[("sha", sha)]);
        }
        self.data(req).await.ok()?.as_array().map(Vec::len)
    }
    pub(super) async fn readme(
        self,
        app: &App,
        cfg: &Config,
        revision: Option<&str>,
    ) -> Result<(Value, String), String> {
        let doc = self.content(app, cfg, "readme", revision).await?;
        let body = match self.platform {
            Platform::Github => github::readme_text(app, cfg, self.slug, &doc, revision).await?,
            Platform::Gitee => decode(&doc).ok_or("README 为空或无法解码")?,
        };
        Ok((doc, body))
    }
    async fn sources(
        self,
        app: &App,
        cfg: &Config,
        revision: Option<&str>,
    ) -> Result<Value, String> {
        let (tree, readme, count) = tokio::join!(
            self.content(app, cfg, "contents", revision),
            self.readme(app, cfg, revision),
            self.commits(app, cfg, revision)
        );
        let mut notes = vec![];
        let files = match tree.and_then(|v| {
            v.as_array()
                .map(|a| directory(a))
                .ok_or_else(|| "目录格式不正确".to_owned())
        }) {
            Ok(files) => files,
            Err(e) if revision.is_some() => return Err(e),
            Err(_) => {
                notes.push("根目录暂不可用");
                vec![]
            }
        };
        let mut view = json!({"revision":revision,"files":files,"commits90":count,"readme":"","blob":null,"readmePath":null,"readmeError":null,"brief":null,"briefError":null});
        match readme {
            Ok((doc, body)) => {
                view["readme"] = json!(body);
                view["blob"] = doc["sha"].clone();
                view["readmePath"] = doc["path"].clone();
            }
            Err(e) => {
                view["readmeError"] = json!(e);
                notes.push("未获取到可读的 README，暂不生成判断");
            }
        }
        view["notes"] = json!(notes);
        Ok(view)
    }
    pub(super) async fn load_profile(
        self,
        app: &App,
        cfg: &Config,
        preview: impl Fn(&str, &Value),
    ) -> Result<Value, String> {
        let meta = self.metadata(app, cfg).await?;
        let mut info = match self.platform {
            Platform::Github => github::card(&meta),
            Platform::Gitee => gitee::card(&meta),
        };
        info["mirrorId"] = json!(evidence::upstream(self.id, text(&meta, "mirror_url")));
        info["branch"] = meta["default_branch"].clone();
        info["created"] = meta["created_at"].clone();
        info["issues"] = meta["open_issues_count"].clone();
        info["watchers"] = meta[match self.platform {
            Platform::Github => "subscribers_count",
            Platform::Gitee => "watchers_count",
        }]
        .clone();
        info["files"] = json!([]);
        info["releases"] = json!([]);
        info["notes"] = json!([]);
        info["readme"] = json!("");
        info["fetched"] = json!(chrono::Utc::now().timestamp());
        let canonical = text(&info, "name").to_owned();
        let repo = Repo::parse(&canonical)?;
        preview("metadata", &info);
        let key = snapshot_key(&canonical, None);
        let reading = format!("reading:{key}");
        // Start the model as soon as the README is usable. The provisional snapshot
        // is only for translation; never let it pass for a completed repository.
        let read = async {
            let mut view = info;
            match repo.readme(app, cfg, None).await {
                Ok((doc, body)) => {
                    view["readme"] = Value::String(body);
                    view["blob"] = doc["sha"].clone();
                    view["readmePath"] = doc["path"].clone();
                    let _ = app.db.put(&reading, &view);
                    preview("readme", &view);
                }
                Err(e) => {
                    view["readmeError"] = json!(e);
                    view["notes"] = json!(["未获取到可读的 README，暂不生成判断"]);
                }
            }
            view
        };
        let people = async {
            match self.platform {
                Platform::Github => Ok(github::contributors(
                    repo.request(app, cfg, "contributors")
                        .query(&[("per_page", "1"), ("anon", "1")]),
                )
                .await),
                Platform::Gitee => gitee::contributor_count(repo.request(app, cfg, "contributors"))
                    .await
                    .map(Some),
            }
        };
        let (mut info, tree, count, contributors) = tokio::join!(
            read,
            repo.content(app, cfg, "contents", None),
            repo.commits(app, cfg, None),
            people
        );
        if let Some(rows) = tree.as_ref().ok().and_then(Value::as_array) {
            info["files"] = Value::Array(directory(rows));
        } else {
            info["notes"]
                .as_array_mut()
                .unwrap()
                .push(json!("根目录暂不可用"));
        }
        info["commits90"] = json!(count);
        match contributors {
            Ok(n) => info["contributors"] = json!(n),
            Err(note) => info["notes"].as_array_mut().unwrap().push(json!(note)),
        }
        // Release bodies and attachments are fetched by the existing Releases pane.
        if !text(&info, "readme").is_empty() {
            app.db.put(&key, &info)?;
            let _ = app.db.invalidate(&reading);
        }
        Ok(info)
    }
}
fn cache_releases(db: &Store, name: &str, rows: &Value) -> Result<Value, String> {
    let releases = Value::Array(
        array(rows)
            .iter()
            .filter(|v| v["draft"] != true)
            .map(download::release)
            .collect(),
    );
    db.put(&format!("releases:3:{}", name.to_lowercase()), &releases)?;
    Ok(releases)
}
pub(super) fn decode(v: &Value) -> Option<String> {
    let raw = v["content"].as_str()?.replace(['\n', '\r'], "");
    if raw.is_empty() {
        return None;
    }
    let bytes = STANDARD.decode(raw).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}
fn directory(entries: &[Value]) -> Vec<Value> {
    entries
        .iter()
        .map(|v| json!({"name":v["name"],"path":v["path"],"kind":v["type"],"size":v["size"]}))
        .collect()
}
pub(super) fn at_ref(
    request: reqwest::RequestBuilder,
    revision: Option<&str>,
) -> reqwest::RequestBuilder {
    match revision {
        Some(rev) => request.query(&[("ref", rev)]),
        None => request,
    }
}
pub(super) fn check_ref(rev: &str) -> Result<(), String> {
    if rev.is_empty()
        || rev.len() > 1024
        || rev.chars().any(char::is_control)
        || rev
            .split('/')
            .any(|v| v.is_empty() || v == "." || v == "..")
    {
        return Err("分支名称无效".into());
    }
    Ok(())
}
pub(super) fn valid_sha(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
pub fn snapshot_key(name: &str, revision: Option<&str>) -> String {
    match revision {
        Some(sha) => format!("snapshot:1:{}:{sha}", name.to_lowercase()),
        None => format!("repo:1:{}", name.to_lowercase()),
    }
}
async fn branches_page(app: &App, name: &str, page: u32) -> Result<Value, String> {
    if page == 0 {
        return Err("页码无效".into());
    }
    let repo = Repo::parse(name)?;
    let cfg = app.db.platform_config(repo.platform, false)?;
    repo.ensure_public(app, &cfg).await?;
    let list = repo
        .data(
            repo.request(app, &cfg, "branches")
                .query(&[("per_page", 100), ("page", page)]),
        )
        .await?;
    if !list.is_array() {
        return Err("分支目录格式不正确".into());
    }
    let items: Vec<_> = array(&list)
        .iter()
        .filter_map(|b| {
            let branch = text(b, "name");
            let sha = text(&b["commit"], "sha");
            if check_ref(branch).is_err() || !valid_sha(sha) {
                return None;
            }
            Some(json!({"name":branch,"sha":sha}))
        })
        .collect();
    Ok(json!({"items":items,"more":array(&list).len()==100}))
}
#[tauri::command]
pub async fn branches(app: State<'_, App>, name: String, page: u32) -> Result<Value, String> {
    branches_page(&app, &name, page).await
}
async fn pinned(app: &App, name: &str, branch: &str, sha: &str) -> Result<Value, String> {
    let repo = Repo::parse(name)?;
    check_ref(branch)?;
    if !valid_sha(sha) {
        return Err("无效的分支版本".into());
    }
    let key = snapshot_key(name, Some(sha));
    if let Some(mut view) = app.db.cache(&key, 1800) {
        view["branch"] = json!(branch);
        return Ok(view);
    }
    let cfg = app.db.platform_config(repo.platform, false)?;
    repo.ensure_public(app, &cfg).await?;
    let mut view = repo.sources(app, &cfg, Some(sha)).await?;
    view["branch"] = json!(branch);
    app.db.put(&key, &view)?;
    Ok(view)
}
// Pin all requests to the same commit so pushes cannot mix revisions in one view.
#[tauri::command]
pub async fn branch_snapshot(
    app: State<'_, App>,
    name: String,
    branch: String,
    sha: String,
) -> Result<Value, String> {
    pinned(&app, &name, &branch, &sha).await
}
#[tauri::command]
pub async fn branch_brief(
    app: State<'_, App>,
    name: String,
    sha: String,
    branch: String,
    force: bool,
) -> Result<Value, String> {
    if Repo::parse(&name).is_err() || !valid_sha(&sha) {
        return Err("分支版本无效".into());
    }
    let mut snapshot = app
        .db
        .cache(&snapshot_key(&name, Some(&sha)), 90 * 86400)
        .ok_or("请重新选择分支")?;
    let repo = app
        .db
        .cache(&snapshot_key(&name, None), 90 * 86400)
        .unwrap_or_default();
    for key in ["archived", "language", "description", "license"] {
        snapshot[key] = repo[key].clone();
    }
    check_ref(&branch)?;
    snapshot["branch"] = json!(branch);
    snapshot["name"] = json!(name);
    model::brief(&app, &app.db.model_config(true)?, &snapshot, force).await
}
pub async fn file(
    app: &App,
    name: &str,
    path: &str,
    revision: Option<&str>,
) -> Result<Value, String> {
    let repo = Repo::parse(name)?;
    if path.is_empty()
        || path.chars().any(char::is_control)
        || path.contains('\\')
        || path.len() > 1024
        || path
            .split('/')
            .any(|p| p.is_empty() || p == ".." || p == ".")
    {
        return Err("文件路径不正确".into());
    }
    if let Some(rev) = revision {
        check_ref(rev)?;
    }
    let cfg = app.db.platform_config(repo.platform, false)?;
    repo.ensure_public(app, &cfg).await?;
    let value = repo
        .content(app, &cfg, &format!("contents/{path}"), revision)
        .await?;
    if let Some(entries) = value.as_array() {
        return Ok(json!({"files":directory(entries)}));
    }
    let content = decode(&value).ok_or("该文件为空、过大或不是文本文件")?;
    Ok(
        json!({"text":content.chars().take(120000).collect::<String>(),"cut":content.chars().count()>120000}),
    )
}
#[tauri::command]
pub async fn releases(app: State<'_, App>, name: String, force: bool) -> Result<Value, String> {
    let repo = Repo::parse(&name)?;
    if repo.platform == Platform::Github {
        return github::release_list(&app, &name, force).await;
    }
    let key = format!("releases:3:{}", name.to_lowercase());
    if !force {
        if let Some(hit) = app.db.cache(&key, 1800) {
            return Ok(hit);
        }
    }
    let cfg = app.db.platform_config(repo.platform, false)?;
    repo.ensure_public(&app, &cfg).await?;
    let rows = repo.release_rows(&app, &cfg, 30).await?;
    cache_releases(&app.db, &name, &rows)
}

// A search trail is window-local. Its cursor contains only the original search terms
// and page numbers, never third-party URLs or credentials. Advance one term per click.
#[derive(Debug, Clone, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Cursor {
    term: String,
    best: bool,
    github: Option<u32>,
    gitee: Option<u32>,
}
impl Cursor {
    pub(super) fn first(source: Source, term: &str, best: bool) -> Self {
        Self {
            term: term.into(),
            best,
            github: (source != Source::Gitee).then_some(1),
            gitee: (source != Source::Github).then_some(1),
        }
    }
    fn valid(&self) -> bool {
        !self.term.trim().is_empty()
            && self.term.chars().count() <= 400
            && (self.github.is_some() || self.gitee.is_some())
            && [self.github, self.gitee]
                .into_iter()
                .flatten()
                .all(|p| p > 0 && p <= 1000 / self.size())
    }
    fn size(&self) -> u32 {
        if self.best {
            10
        } else {
            25
        }
    }
    async fn fetch(self, app: &App) -> Result<Matches, String> {
        let size = self.size();
        let gh = async {
            let page = self.github?;
            Some(match app.db.config(false) {
                Ok(cfg) => github::search_page(app, &cfg, &self.term, self.best, page, size).await,
                Err(e) => Err(e),
            })
        };
        let ge = async { Some(gitee::search_page(app, &self.term, self.gitee?, size).await) };
        let (gh, ge) = tokio::join!(gh, ge);
        self.combine(gh, ge)
    }
    fn combine(
        mut self,
        github: Option<Result<Page, String>>,
        gitee: Option<Result<Page, String>>,
    ) -> Result<Matches, String> {
        let mut notes = vec![];
        let mut count = 0;
        let mut unpack =
            |result: Option<Result<Page, String>>, position: &mut Option<u32>, label: &str| {
                match result {
                    Some(Ok(page)) => {
                        count += 1;
                        *position = position.and_then(|p| page.more.then_some(p + 1));
                        if let Some(note) = page.note {
                            notes.push(note);
                        }
                        page.rows
                    }
                    Some(Err(e)) => {
                        notes.push(format!("{label} 检索失败：{e}"));
                        vec![]
                    }
                    None => vec![],
                }
            };
        let mut a = unpack(github, &mut self.github, "GitHub").into_iter();
        let mut b = unpack(gitee, &mut self.gitee, "Gitee").into_iter();
        if count == 0 {
            return Err(notes.join(" · "));
        }
        let mut rows = vec![];
        while a.len() + b.len() > 0 {
            rows.extend(a.next());
            rows.extend(b.next());
        }
        let next = self.valid().then_some(self);
        Ok(Matches {
            rows,
            next,
            warning: (!notes.is_empty()).then(|| notes.join(" · ")),
        })
    }
}
#[derive(Default)]
pub struct Page {
    pub rows: Vec<Value>,
    pub more: bool,
    pub note: Option<String>,
}
pub struct Matches {
    pub rows: Vec<Value>,
    pub warning: Option<String>,
    pub next: Option<Cursor>,
}
impl Source {
    pub async fn search(self, app: &App, term: &str, best: bool) -> Result<Matches, String> {
        Cursor::first(self, term, best).fetch(app).await
    }
}
pub fn cursor_value(next: Vec<Cursor>) -> Value {
    if next.is_empty() {
        Value::Null
    } else {
        json!(next)
    }
}
async fn more(app: &App, mut cursor: Vec<Cursor>) -> Result<Value, String> {
    if !(1..=3).contains(&cursor.len()) || !cursor.iter().all(Cursor::valid) {
        return Err("搜索页码无效，请重新检索".into());
    }
    // Round-robin across expansion terms; failed providers keep their previous position.
    let mut failures = vec![];
    for _ in 0..cursor.len() {
        let current = cursor.remove(0);
        match current.clone().fetch(app).await {
            Ok(result) => {
                cursor.extend(result.next);
                failures.extend(result.warning);
                return Ok(
                    json!({"items":result.rows,"next":cursor_value(cursor),"note":failures.join(" · ")}),
                );
            }
            Err(e) => {
                failures.push(e);
                cursor.push(current);
            }
        }
    }
    Err(failures.join(" · "))
}
#[tauri::command]
pub async fn search_more(app: State<'_, App>, cursor: Vec<Cursor>) -> Result<Value, String> {
    let start = Instant::now();
    let result = more(&app, cursor).await;
    app.db
        .stat("search_more", start.elapsed().as_millis() as u64);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn branch_query_is_encoded_and_cache_is_scoped() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let name = "demo/editor";
        let sha = "a".repeat(40);
        assert!(valid_sha(&sha));
        assert!(!valid_sha("main"));
        assert!(check_ref("feature/文字&docs").is_ok());
        assert!(check_ref("../../file").is_err());
        let request = at_ref(
            Repo::parse(name)
                .unwrap()
                .request(&app, &Config::default(), "contents"),
            Some("feature/文字&docs"),
        )
        .build()
        .unwrap();
        assert_eq!(request.url().query_pairs().count(), 1);
        assert_eq!(
            request.url().query_pairs().next().unwrap().1,
            "feature/文字&docs"
        );
        assert_ne!(snapshot_key(name, None), snapshot_key(name, Some(&sha)));
        assert_ne!(
            snapshot_key(name, Some(&sha)),
            snapshot_key("other/repo", Some(&sha))
        );
        assert_eq!(
            directory(&[json!({"type":"dir","name":"src","path":"lib/src"})])[0]["kind"],
            "dir"
        );
    }

    #[test]
    fn source_and_credential_boundaries() {
        assert_eq!(Source::default(), Source::Github);
        assert_eq!(
            serde_json::from_str::<Source>(r#""all""#).unwrap(),
            Source::All
        );
        assert!(serde_json::from_str::<Source>(r#""unknown""#).is_err());
        for id in [
            "gitee:a/b/c",
            "gitee:../b",
            "gitee:a/b?x",
            "gitee:org/%2e%2e",
            "gitlab:a/b",
            "gitee:gitee:a/b",
        ] {
            assert!(Repo::parse(id).is_err());
        }
        let cfg = Config {
            token: "example-gh".into(),
            gitee_token: "example-ge".into(),
            ..Default::default()
        };
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        for (id, base, token) in [
            (
                "org/repo",
                "https://api.github.com/repos/org/repo",
                "example-gh",
            ),
            (
                "gitee:org/repo",
                "https://gitee.com/api/v5/repos/org/repo",
                "example-ge",
            ),
        ] {
            let repo = Repo::parse(id).unwrap();
            let r = repo
                .request(&app, &cfg, "contents/doc#a?.md")
                .build()
                .unwrap();
            assert_eq!(r.url().as_str(), format!("{base}/contents/doc%23a%3F.md"));
            assert_eq!(r.headers()["authorization"], format!("Bearer {token}"));
        }
    }
    fn merge(
        gh: Result<Vec<Value>, String>,
        ge: Result<Vec<Value>, String>,
    ) -> Result<Matches, String> {
        let page = |rows| Page {
            rows,
            ..Default::default()
        };
        Cursor::first(Source::All, "video", true).combine(Some(gh.map(page)), Some(ge.map(page)))
    }
    #[test]
    fn independent_cursors_stop_and_retry_only_failed_source() {
        let cur = Cursor::first(Source::All, "video", false);
        let first = cur
            .combine(
                Some(Ok(Page {
                    more: true,
                    ..Default::default()
                })),
                Some(Err("timeout".into())),
            )
            .unwrap()
            .next
            .unwrap();
        assert_eq!((first.github, first.gitee), (Some(2), Some(1)));
        let second = first
            .combine(
                Some(Ok(Page::default())),
                Some(Ok(Page {
                    more: true,
                    ..Default::default()
                })),
            )
            .unwrap()
            .next
            .unwrap();
        assert_eq!((second.github, second.gitee), (None, Some(2)));
        assert!(second
            .combine(None, Some(Ok(Page::default())))
            .unwrap()
            .next
            .is_none());
        let mut cur = Cursor::first(Source::Github, "x", false);
        cur.github = Some(41);
        assert!(!cur.valid());
        assert!(cursor_value(vec![]).is_null());
    }
    #[test]
    fn joint_search_degrades_independently_and_preserves_both_origins() {
        let a = json!({"name":"a/b"});
        let b = json!({"name":"gitee:a/b"});
        let all = merge(
            Ok(vec![a.clone(), json!({"name":"c/d"})]),
            Ok(vec![b.clone()]),
        )
        .unwrap();
        assert_eq!(all.rows[0], a);
        assert_eq!(all.rows[1], b);
        assert_eq!(all.rows.len(), 3);
        let part = merge(Err("quota".into()), Ok(vec![b.clone()])).unwrap();
        assert_eq!(part.rows, [b]);
        assert!(part.warning.unwrap().contains("GitHub"));
        assert_eq!(
            merge(Ok(vec![a.clone()]), Err("timeout".into()))
                .unwrap()
                .rows,
            [a]
        );
        assert!(merge(Err("quota".into()), Err("timeout".into())).is_err());
    }
    #[tokio::test]
    async fn old_profile_and_new_snapshots_coexist() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        app.db
            .put(
                "repo:1:org/repo",
                &json!({"name":"org/repo","readme":"legacy"}),
            )
            .unwrap();
        app.db
            .put(
                "repo:1:gitee:org/repo",
                &json!({"name":"gitee:org/repo","readme":"other"}),
            )
            .unwrap();
        for (id, body) in [("org/repo", "legacy"), ("gitee:org/repo", "other")] {
            let repo = Repo::parse(id).unwrap();
            let hit = crate::opening::cached(&app.db, repo, 1800).unwrap();
            assert_eq!(hit["readme"], body);
            assert_eq!(hit["cached"], true);
            app.db.remember(&hit).unwrap();
        }
        app.db.bookmark("gitee:org/repo", true).unwrap();
        assert_eq!(app.db.library().unwrap().len(), 2);
        assert_eq!(app.db.saved_names().unwrap(), ["gitee:org/repo"]);
        assert_ne!(
            snapshot_key("org/repo", Some("sha")),
            snapshot_key("gitee:org/repo", Some("sha"))
        );
        assert!(file(&app, "gitee:org/repo", "../private", None)
            .await
            .is_err());
    }
}

#[cfg(test)]
mod integration {
    use super::*;
    #[tokio::test]
    #[ignore = "anonymous dual-platform search, in-memory store and no model credentials"]
    async fn public_all() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let result = model::search(&app, "video editor", true, Source::All)
            .await
            .unwrap();
        let items = array(&result["items"]);
        for platform in [Platform::Github, Platform::Gitee] {
            let count = items
                .iter()
                .filter(|v| Repo::parse(text(v, "name")).unwrap().platform == platform)
                .count();
            println!("{} public candidates: {count}", platform.label());
            assert!(count > 0, "{}", result["note"]);
        }
        assert!(app.db.token_rows(1).unwrap().is_empty());
    }
    #[tokio::test]
    #[ignore = "public search pagination only; no saved account or model"]
    async fn public_search_more() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let first = model::search(&app, "rust", false, Source::All)
            .await
            .unwrap();
        let cursor: Vec<Cursor> = serde_json::from_value(first["next"].clone()).unwrap();
        let second = more(&app, cursor).await.unwrap();
        for platform in [Platform::Github, Platform::Gitee] {
            let count = |page: &Value| {
                array(&page["items"])
                    .iter()
                    .filter(|r| r["provider"] == platform.key())
                    .count()
            };
            println!(
                "{}: page1 {}, page2 {}",
                platform.label(),
                count(&first),
                count(&second)
            );
            assert!(
                count(&first) > 0 && count(&second) > 0,
                "{} {}",
                first["note"],
                second["note"]
            );
            assert!(array(&second["items"])
                .iter()
                .any(|r| r["provider"] == platform.key()
                    && !array(&first["items"])
                        .iter()
                        .any(|p| p["name"] == r["name"])));
        }
        assert!(app.db.token_rows(1).unwrap().is_empty());
    }
    #[tokio::test]
    #[ignore = "anonymous Gitee search and public project; ephemeral store, no user settings"]
    async fn public_gitee() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let found = model::search(&app, "rust", false, Source::Gitee)
            .await
            .unwrap();
        let hits = array(&found["items"]);
        assert!(!hits.is_empty());
        assert!(hits
            .iter()
            .all(|v| Repo::parse(text(v, "name")).unwrap().platform == Platform::Gitee));
        println!("Gitee search: {}", hits.len());
        let id = "gitee:jeecg/JeecgBoot";
        let repo = Repo::parse(id).unwrap();
        let view = repo
            .load_profile(&app, &Config::default(), |_, _| {})
            .await
            .unwrap();
        let releases = cache_releases(
            &app.db,
            id,
            &repo
                .release_rows(&app, &Config::default(), 5)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(view["name"], id);
        if view["contributors"].is_null() {
            let note = array(&view["notes"])
                .iter()
                .filter_map(Value::as_str)
                .find(|s| s.contains("贡献者"))
                .expect("missing contributor count must be explained");
            println!("Optional Gitee field: {note}");
        } else {
            assert!(view["contributors"].is_u64());
        }
        assert!(text(&releases[0], "url")
            .starts_with("https://gitee.com/jeecg/JeecgBoot/releases/tag/"));
        assert!(!text(&view, "readme").is_empty(), "{}", view["readmeError"]);
        assert!(!array(&view["files"]).is_empty());
        assert!(!array(&releases).is_empty());
        println!(
            "Gitee: {} entries, {} releases",
            array(&view["files"]).len(),
            array(&view["releases"]).len()
        );
        let branches = branches_page(&app, id, 1).await.unwrap();
        let main = array(&branches["items"])
            .iter()
            .find(|v| v["name"] == view["branch"])
            .unwrap();
        let sha = text(main, "sha");
        let branch = pinned(&app, id, text(main, "name"), sha).await.unwrap();
        assert!(!text(&branch, "readme").is_empty());
        let doc = file(&app, id, text(&branch, "readmePath"), Some(sha))
            .await
            .unwrap();
        assert_eq!(text(&doc, "text").len(), text(&branch, "readme").len());
        app.db.remember(&view).unwrap();
        app.db.bookmark(id, true).unwrap();
        assert_eq!(app.db.saved_names().unwrap(), [id]);
    }
}

/// Public repositories for a platform author. Requests are paginated and never expose private cards.
#[tauri::command]
pub async fn author_repositories(
    app: State<'_, App>,
    owner: String,
    platform: String,
    page: u32,
) -> Result<Value, String> {
    let platform = match platform.as_str() {
        "github" => Platform::Github,
        "gitee" => Platform::Gitee,
        _ => return Err("平台无效".into()),
    };
    let owner = owner.trim();
    if owner.is_empty()
        || owner.len() > 160
        || !owner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    {
        return Err("作者名称无效".into());
    }
    if page == 0 || page > 1000 {
        return Err("页码超出范围".into());
    }
    let cfg = app.db.platform_config(platform, false)?;
    let base = match platform {
        Platform::Github => format!("https://api.github.com/users/{owner}/repos"),
        Platform::Gitee => format!("https://gitee.com/api/v5/users/{owner}/repos"),
    };
    let url = Url::parse(&base).map_err(|_| "作者地址无效")?;
    #[cfg(test)]
    let url = if let Some(port) = app.fixture_port {
        Url::parse(&format!("http://127.0.0.1:{port}{}", url.path())).unwrap()
    } else {
        url
    };
    let mut req = app
        .http
        .get(url)
        .query(&[
            ("type", "public"),
            ("sort", "updated"),
            ("per_page", "30"),
            ("page", &page.to_string()),
        ])
        .timeout(Duration::from_secs(18));
    req = match platform {
        Platform::Github => github::authenticate(req, &cfg),
        Platform::Gitee => gitee::authenticate(req, &cfg),
    };
    let data = match platform {
        Platform::Github => github::data(req).await?,
        Platform::Gitee => gitee::data(req).await?,
    };
    let values = data.as_array().ok_or("作者仓库列表格式不正确")?;
    let items = author_cards(platform, values);
    let more = values.len() == 30 && page < 1000;
    Ok(json!({"owner":owner,"platform":platform.key(),"items":items,"page":page,"more":more}))
}

fn author_cards(platform: Platform, values: &[Value]) -> Vec<Value> {
    values
        .iter()
        .filter(|v| match platform {
            Platform::Github => v["private"] == false && github::valid(text(v, "full_name")),
            Platform::Gitee => gitee::public(v),
        })
        .map(|v| match platform {
            Platform::Github => github::card(v),
            Platform::Gitee => gitee::card(v),
        })
        .collect()
}

#[cfg(test)]
mod author_tests {
    use super::*;
    #[test]
    fn author_cards_are_public_and_platform_scoped() {
        let github_rows = vec![
            json!({"full_name":"author/tool","private":false,"stargazers_count":5}),
            json!({"full_name":"author/secret","private":true}),
            json!({"full_name":"../bad","private":false}),
        ];
        let cards = author_cards(Platform::Github, &github_rows);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0]["name"], "author/tool");
        let gitee_rows = vec![
            json!({"full_name":"author/tool","public":true,"private":false}),
            json!({"full_name":"author/secret","public":true,"private":true}),
            json!({"full_name":"author/uncertain","private":false}),
        ];
        let cards = author_cards(Platform::Gitee, &gitee_rows);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0]["name"], "gitee:author/tool");
    }
}
