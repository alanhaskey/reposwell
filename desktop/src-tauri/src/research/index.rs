//! In-memory symbol/line index scoped to a verified public commit. The optional
//! DSH engine may materialize the filtered corpus into a temporary workspace;
//! no source text or executable hook is persisted in SQLite.
use super::*;
use std::{
    collections::{HashMap, VecDeque},
    io::Read,
    sync::{Arc, Mutex, Weak},
};

const MAX_ARCHIVE: usize = 12 * 1024 * 1024;
const MAX_EXPANDED: u64 = 80 * 1024 * 1024;
// DSH needs a working tree, not just candidate excerpts for its own code search.
// It gets a wider download budget and its own cache key; the built-in engine's
// interactive fallback path stays unchanged.
const DSH_MAX_ARCHIVE: usize = 64 * 1024 * 1024;
const DSH_MAX_EXPANDED: u64 = 128 * 1024 * 1024;
const DSH_FETCH_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_SOURCE: usize = 16 * 1024 * 1024;
const MAX_POSTINGS: usize = 650_000;
const MAX_TERMS: usize = 120_000;
const MAX_FILES: usize = 5000;
const CACHE_SIZE: usize = 2;
const TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Default)]
pub(crate) struct Cache {
    entries: Mutex<VecDeque<(String, Instant, Arc<Index>)>>,
    builds: Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>,
}
impl Cache {
    // Coalesce only builds for the same commit; a slow repository must not
    // block unrelated follow-ups or Gitee's on-demand path.
    fn build_lock(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.builds.lock().unwrap();
        locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = locks.get(key).and_then(Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        locks.insert(key.to_owned(), Arc::downgrade(&lock));
        lock
    }
    pub(crate) fn expire(&self) {
        self.entries
            .lock()
            .unwrap()
            .retain(|(_, at, _)| at.elapsed() < TTL);
    }
    pub(crate) fn clear(&self) {
        self.entries.lock().unwrap().clear();
    }
    fn get(&self, key: &str) -> Option<Arc<Index>> {
        let mut entries = self.entries.lock().unwrap();
        entries.retain(|(_, at, _)| at.elapsed() < TTL);
        let i = entries.iter().position(|(k, _, _)| k == key)?;
        let hit = entries.remove(i)?;
        let result = hit.2.clone();
        entries.push_front(hit);
        Some(result)
    }
    fn put(&self, key: String, index: Arc<Index>) {
        let mut entries = self.entries.lock().unwrap();
        entries.retain(|(k, _, _)| k != &key);
        entries.push_front((key, Instant::now(), index));
        entries.truncate(CACHE_SIZE);
    }
}
#[derive(Default)]
pub(super) struct Index(Mutex<Corpus>);
#[derive(Default)]
struct Corpus {
    docs: Vec<(String, Arc<str>)>,
    ids: HashMap<String, usize>,
    terms: HashMap<String, Vec<(u32, u32, u8)>>,
    bytes: usize,
    postings: usize,
}
fn tokens(line: &str) -> impl Iterator<Item = String> + '_ {
    line.split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|t| (2..=100).contains(&t.len()))
        .flat_map(|t| {
            let mut result = vec![t.to_lowercase()];
            let mut start = 0;
            for (i, c) in t.char_indices() {
                if c == '_'
                    || (i > 0 && c.is_uppercase() && t.as_bytes()[i - 1].is_ascii_lowercase())
                {
                    if i > start + 1 {
                        result.push(t[start..i].to_lowercase());
                    }
                    start = i + usize::from(c == '_');
                }
            }
            if start > 0 && t.len() > start + 1 {
                result.push(t[start..].to_lowercase());
            }
            result
        })
        .filter(|t| {
            !matches!(
                t.as_str(),
                "the"
                    | "this"
                    | "that"
                    | "import"
                    | "use"
                    | "and"
                    | "from"
                    | "return"
                    | "self"
                    | "new"
                    | "pub"
                    | "fn"
                    | "let"
                    | "var"
                    | "for"
                    | "const"
                    | "void"
                    | "false"
                    | "true"
                    | "null"
                    | "string"
                    | "function"
            )
        })
}
impl Corpus {
    fn add(&mut self, path: &str, body: String) {
        if body.is_empty()
            || body.len() > MAX_FILE
            || self.bytes + body.len() > MAX_SOURCE
            || self.docs.len() >= MAX_FILES
            || self.ids.contains_key(path)
        {
            return;
        }
        let id = self.docs.len();
        self.bytes += body.len();
        self.ids.insert(path.into(), id);
        for (i, line) in body.lines().enumerate() {
            if self.postings >= MAX_POSTINGS {
                break;
            }
            if line.len() > 1600 || line.contains("[已隐藏敏感内容]") {
                continue;
            }
            let definition = [
                "fn ",
                "def ",
                "func ",
                "function ",
                "struct ",
                "enum ",
                "class ",
                "interface ",
                "impl ",
                "# ",
            ]
            .iter()
            .any(|s| line.contains(s));
            let weight = if definition {
                5
            } else if is_document(path) {
                1
            } else {
                2
            };
            for term in tokens(line) {
                if self.postings >= MAX_POSTINGS {
                    break;
                }
                if self.terms.len() >= MAX_TERMS && !self.terms.contains_key(&term) {
                    continue;
                }
                let rows = self.terms.entry(term).or_default();
                if rows.len() >= 512
                    || rows
                        .last()
                        .is_some_and(|&(d, n, _)| d == id as u32 && n == i as u32 + 1)
                {
                    continue;
                }
                rows.push((id as u32, i as u32 + 1, weight));
                self.postings += 1;
            }
        }
        self.docs.push((path.into(), Arc::from(body)));
    }
}
impl Index {
    pub(super) fn body(&self, path: &str) -> Option<String> {
        let c = self.0.lock().unwrap();
        c.ids.get(path).map(|&id| c.docs[id].1.to_string())
    }
    pub(super) fn is_empty(&self) -> bool {
        self.0.lock().unwrap().docs.is_empty()
    }
    pub(super) fn write_snapshot(&self, root: &std::path::Path) -> Result<usize, String> {
        let docs = {
            let c = self.0.lock().unwrap();
            c.docs
                .iter()
                .map(|(path, body)| (path.clone(), body.clone()))
                .collect::<Vec<_>>()
        };
        for (path, body) in &docs {
            let rel = std::path::Path::new(path);
            if rel.is_absolute()
                || rel
                    .components()
                    .any(|part| !matches!(part, std::path::Component::Normal(_)))
            {
                return Err("源码快照包含无效路径".into());
            }
            let target = root.join(rel);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).map_err(|_| "无法写入 DSH 源码快照".to_string())?;
            }
            std::fs::write(&target, body.as_bytes())
                .map_err(|_| "无法写入 DSH 源码快照".to_string())?;
        }
        Ok(docs.len())
    }
    pub(super) fn learn(&self, path: &str, body: &str) {
        if allowed(path) {
            self.0.lock().unwrap().add(path, body.to_owned());
        }
    }
    pub(super) fn hits(&self, words: &[String], paths: &BTreeSet<String>) -> Vec<Value> {
        let c = self.0.lock().unwrap();
        let mut scores = HashMap::<(u32, u32), usize>::new();
        let mut unique = BTreeSet::new();
        for token in words.iter().flat_map(|s| tokens(s)).take(100) {
            if !unique.insert(token.clone()) {
                continue;
            }
            let Some(rows) = c.terms.get(&token) else {
                continue;
            };
            let rarity = if rows.len() < 12 {
                4
            } else if rows.len() < 100 {
                2
            } else {
                1
            };
            for &(doc, line, weight) in rows {
                *scores.entry((doc, line)).or_default() += weight as usize * rarity;
            }
        }
        let mut ranked = scores
            .into_iter()
            .map(|((doc, line), score)| (std::cmp::Reverse(score), doc, line))
            .collect::<Vec<_>>();
        ranked.sort_unstable();
        let mut seen = BTreeSet::new();
        ranked
            .into_iter()
            .filter_map(|(_, doc, line)| {
                let path = &c.docs[doc as usize].0;
                (paths.contains(path) && seen.insert(doc)).then(|| json!({"path":path,"line":line}))
            })
            .take(10)
            .collect()
    }
}
fn archive_with_limit(
    bytes: &[u8],
    paths: &BTreeSet<String>,
    max_expanded: u64,
) -> std::io::Result<Index> {
    let gzip = flate2::read::GzDecoder::new(bytes);
    let mut tar = tar::Archive::new(gzip.take(max_expanded));
    let mut corpus = Corpus::default();
    for entry in tar.entries()?.take(40000) {
        let mut entry = entry?;
        if corpus.docs.len() >= MAX_FILES
            || corpus.bytes >= MAX_SOURCE
            || corpus.postings >= MAX_POSTINGS
        {
            break;
        }
        if !entry.header().entry_type().is_file() || entry.size() > MAX_FILE as u64 {
            continue;
        }
        let raw = entry.path_bytes();
        let Ok(name) = std::str::from_utf8(&raw) else {
            continue;
        };
        let Some((root, path)) = name.split_once('/') else {
            continue;
        };
        if root.is_empty()
            || root.starts_with('.')
            || root.contains('\\')
            || !allowed(path)
            || !paths.contains(path)
        {
            continue;
        }
        let path = path.to_owned();
        let mut data = Vec::new();
        entry.read_to_end(&mut data)?;
        if data.len() as u64 != entry.size() || data.contains(&0) {
            continue;
        }
        let Ok(body) = String::from_utf8(data) else {
            continue;
        };
        if !body.starts_with("version https://git-lfs.github.com/spec/") {
            corpus.add(&path, clean_code(&body));
        }
    }
    Ok(Index(Mutex::new(corpus)))
}
#[cfg(test)]
fn archive(bytes: &[u8], paths: &BTreeSet<String>) -> std::io::Result<Index> {
    archive_with_limit(bytes, paths, MAX_EXPANDED)
}
fn archive_url(repo: Repo<'_>, sha: &str) -> Option<reqwest::Url> {
    if repo.platform != Platform::Github || !provider::valid_sha(sha) {
        return None;
    }
    format!("https://codeload.github.com/{}/tar.gz/{sha}", repo.id)
        .parse()
        .ok()
}
async fn fetch(reader: &Reader<'_>, paths: &BTreeSet<String>, for_dsh: bool) -> Option<Index> {
    let url = archive_url(reader.repo, &reader.sha)?;
    let slot = reader.app.index_slots.clone().try_acquire_owned().ok()?;
    let archive_limit = if for_dsh {
        DSH_MAX_ARCHIVE
    } else {
        MAX_ARCHIVE
    };
    let timeout = if for_dsh {
        DSH_FETCH_TIMEOUT
    } else {
        Duration::from_secs(8)
    };
    // An anonymous, non-redirecting client. The API token is never sent to codeload.
    let response = reader
        .app
        .http
        .get(url)
        .header("Accept-Encoding", "identity")
        .timeout(timeout)
        .send()
        .await
        .ok()?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|n| n > archive_limit as u64)
    {
        return None;
    }
    let bytes = limited(response, archive_limit).await.ok()?;
    let paths = paths.clone();
    let index = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        archive_with_limit(
            &bytes,
            &paths,
            if for_dsh {
                DSH_MAX_EXPANDED
            } else {
                MAX_EXPANDED
            },
        )
    })
    .await
    .ok()?
    .ok()?;
    let valid = !index.0.lock().unwrap().docs.is_empty();
    valid.then_some(index)
}
pub(super) async fn prepare(
    reader: &Reader<'_>,
    paths: &BTreeSet<String>,
    size_kb: Option<u64>,
    progress: &impl Fn(&str),
) -> Arc<Index> {
    prepare_with(reader, paths, size_kb, progress, false).await
}
pub(super) async fn prepare_dsh(
    reader: &Reader<'_>,
    paths: &BTreeSet<String>,
    progress: &impl Fn(&str),
) -> Arc<Index> {
    prepare_with(reader, paths, None, progress, true).await
}
async fn prepare_with(
    reader: &Reader<'_>,
    paths: &BTreeSet<String>,
    size_kb: Option<u64>,
    progress: &impl Fn(&str),
    for_dsh: bool,
) -> Arc<Index> {
    let cache = &reader.app.source_index;
    let key = format!(
        "{}:{}{}",
        reader.repo.id.to_ascii_lowercase(),
        reader.sha,
        if for_dsh { ":dsh" } else { "" }
    );
    let start = Instant::now();
    if let Some(index) = cache.get(&key) {
        reader.app.db.stat("source_index_hit", 0);
        return index;
    }
    let build = cache.build_lock(&key);
    let _lock = build.lock().await;
    if let Some(index) = cache.get(&key) {
        reader
            .app
            .db
            .stat("source_index_hit", start.elapsed().as_millis() as u64);
        return index;
    }
    let index = if reader.repo.platform == Platform::Github
        && (for_dsh || size_kb.is_none_or(|n| n <= 48 * 1024))
    {
        progress("建立源码索引…");
        fetch(reader, paths, for_dsh).await
    } else {
        None
    };
    let metric = if index.is_some() {
        "source_index_build"
    } else {
        "source_index_fallback"
    };
    let index = Arc::new(index.unwrap_or_default());
    cache.put(key, index.clone());
    reader
        .app
        .db
        .stat(metric, start.elapsed().as_millis() as u64);
    index
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    const SHA: &str = "0123456789012345678901234567890123456789";
    fn fixture() -> (Vec<u8>, BTreeSet<String>) {
        let gzip = GzEncoder::new(Vec::new(), Compression::fast());
        let mut tar = tar::Builder::new(gzip);
        let mut paths = BTreeSet::new();
        for (name, bytes) in [
            (
                "src/unrelated.rs",
                "// setup\nfn exportVideo() {}\napi_key = 'redact-this'\n",
            ),
            ("README.md", "We call exportVideo in this program."),
            ("src/hidden.rs", "fn never_index() {}"),
            (".env.json", "private-data"),
            ("src/data.rs", "bin\0ary"),
            ("src/link.rs", ""),
            ("src/lfs.rs", "version https://git-lfs.github.com/spec/v1"),
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_size(bytes.len() as u64);
            header.set_mode(0o644);
            if name == "src/link.rs" {
                header.set_entry_type(tar::EntryType::Symlink);
                header.set_link_name("src/unrelated.rs").unwrap();
            }
            header.set_cksum();
            tar.append_data(&mut header, format!("tool-{SHA}/{name}"), bytes.as_bytes())
                .unwrap();
            if name != "src/hidden.rs" {
                paths.insert(name.to_owned());
            }
        }
        (tar.into_inner().unwrap().finish().unwrap(), paths)
    }
    #[test]
    fn concurrent_builds_and_ttl_are_scoped() {
        let cache = Cache::default();
        let a = cache.build_lock("a");
        assert!(Arc::ptr_eq(&a, &cache.build_lock("a")));
        assert!(!Arc::ptr_eq(&a, &cache.build_lock("b")));
        cache.put("a".into(), Arc::default());
        cache.entries.lock().unwrap().front_mut().unwrap().1 = Instant::now() - TTL;
        cache.expire();
        assert!(cache.entries.lock().unwrap().is_empty());
    }
    #[test]
    fn finds_implementation_by_body_without_model_path_and_never_indexes_hidden_content() {
        let (data, paths) = fixture();
        let index = archive(&data, &paths).unwrap();
        assert_eq!(index.0.lock().unwrap().docs.len(), 2);
        let hits = index.hits(&["video".into(), "export".into()], &paths);
        assert_eq!(hits[0], json!({"path":"src/unrelated.rs","line":2}));
        assert!(!index
            .body("src/unrelated.rs")
            .unwrap()
            .contains("redact-this"));
        assert!(index
            .hits(&["exportVideo".into()], &BTreeSet::new())
            .is_empty());
        assert!(archive(b"invalid", &paths).is_err());
        assert!(archive_url(Repo::parse("gitee:a/b").unwrap(), SHA).is_none());
        assert!(archive_url(Repo::parse("a/b").unwrap(), "main").is_none());
    }
    #[tokio::test]
    async fn hits_guide_reads_and_evidence_at_exact_original_lines() {
        let (data, paths) = fixture();
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let cfg = Config::default();
        let reader = Reader {
            app: &app,
            cfg: &cfg,
            repo: Repo::parse("demo/tool").unwrap(),
            sha: SHA.to_string(),
            index: Arc::new(archive(&data, &paths).unwrap()),
        };
        let mut e = Evidence::default();
        let plan = json!({"search":["exportVideo"]});
        let words = retrieval::keywords(&plan);
        // The fixture index is local; keep the test off the network even when
        // fallback path selection includes files that were not indexed.
        let requests: Vec<_> = e
            .indexed_requests(&reader, &paths, &json!({}), &plan, 1, &words)
            .into_iter()
            .filter(|request| reader.index.body(&text(request, "path")).is_some())
            .collect();
        assert!(!requests.is_empty());
        assert_eq!(requests[0]["path"], "src/unrelated.rs");
        e.collect(&reader, &requests, &words, &|_| {})
            .await
            .unwrap();
        let answer = e
            .finish(
                reader.repo,
                SHA,
                &json!({"points":[{"text":"视频导出函数。","id":1,"line":2}]}),
            )
            .unwrap();
        assert_eq!(answer["status"], "grounded");
        assert_eq!(answer["citations"][0]["quote"], "fn exportVideo() {}");
        assert!(text(&answer["citations"][0], "url").ends_with("src/unrelated.rs#L2"));
    }
    #[tokio::test]
    async fn fallback_cache_follows_platform_commit_and_eviction() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let paths = BTreeSet::from(["src/module.py".into()]);
        let cfg = Config::default();
        let mut reader = Reader {
            app: &app,
            cfg: &cfg,
            repo: Repo::parse("gitee:a/b").unwrap(),
            sha: SHA.to_string(),
            index: Default::default(),
        };
        let source = prepare(&reader, &paths, None, &|_| {}).await;
        source.learn("src/module.py", "def render_video(): pass");
        let hit = prepare(&reader, &paths, None, &|_| {}).await;
        assert_eq!(hit.hits(&["video".into()], &paths).len(), 1);
        reader.repo = Repo::parse("a/b").unwrap();
        let other = prepare(&reader, &paths, Some(999999), &|_| {}).await;
        assert!(other.body("src/module.py").is_none());
        reader.sha = "1".repeat(40);
        let newer = prepare(&reader, &paths, Some(999999), &|_| {}).await;
        assert!(!Arc::ptr_eq(&other, &newer));
        assert!(app.source_index.get(&format!("gitee:a/b:{SHA}")).is_none());
        assert_eq!(app.db.stats(1).unwrap()["source_index_hit"][0], 1);
        assert!(app.db.token_rows(1).unwrap().is_empty());
    }
    #[tokio::test]
    #[ignore = "anonymous public source snapshot, no local data or model"]
    async fn anonymous_project_index() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let cfg = Config::default();
        let repo = Repo::parse("rust-lang/regex").unwrap();
        let m = repo.metadata(&app, &cfg).await.unwrap();
        let sha = resolve(&app, repo, &cfg, text(&m, "default_branch"), None)
            .await
            .unwrap();
        let reader = Reader {
            app: &app,
            cfg: &cfg,
            repo,
            sha,
            index: Default::default(),
        };
        let paths = reader.paths().await.unwrap();
        let idx = prepare(&reader, &paths, m["size"].as_u64(), &|_| {}).await;
        assert!(idx.body("src/lib.rs").is_some());
        let hits = idx.hits(&["RegexBuilder".into()], &paths);
        assert!(!hits.is_empty());
        let hit = prepare(&reader, &paths, None, &|_| {}).await;
        assert!(Arc::ptr_eq(&idx, &hit));
        let c = idx.0.lock().unwrap();
        println!(
            "anonymous index: {} texts, {} symbol terms, {} distinct file hits",
            c.docs.len(),
            c.terms.len(),
            hits.len()
        );
        assert!(app.db.token_rows(1).unwrap().is_empty());
    }
    #[tokio::test]
    #[ignore = "anonymous large public source snapshot, no local data or model"]
    async fn dsh_snapshot_uses_the_larger_archive_budget() {
        let app = App::new(Store::open(std::path::Path::new(":memory:")).unwrap()).unwrap();
        let cfg = Config::default();
        let repo = Repo::parse("lightorigins/LightNav-0.5").unwrap();
        let sha = resolve(&app, repo, &cfg, "main", None).await.unwrap();
        let reader = Reader {
            app: &app,
            cfg: &cfg,
            repo,
            sha,
            index: Default::default(),
        };
        let paths = reader.paths().await.unwrap();
        let idx = prepare_dsh(&reader, &paths, &|_| {}).await;
        assert!(!idx.is_empty());
        assert!(idx.body("README.md").is_some());
        let workspace = tempfile::tempdir().unwrap();
        assert_eq!(
            idx.write_snapshot(workspace.path()).unwrap(),
            idx.0.lock().unwrap().docs.len()
        );
    }
}
