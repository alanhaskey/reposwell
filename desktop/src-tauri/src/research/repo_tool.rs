//! A deliberately small, read-only stdio MCP server for commit-pinned GitHub
//! repositories. The same executable runs it in a hidden mode before Tauri
//! starts. DSH can list paths and fetch one bounded file range at a time; it
//! never needs a full repository snapshot.
use super::*;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

const READ_DEFAULT_LINES: usize = 200;
const READ_MAX_LINES: usize = 400;
const READ_MAX_BYTES: usize = 96 * 1024;
const READ_MAX_LINE_CHARS: usize = 600;
const LIST_DEFAULT: usize = 80;
const LIST_MAX: usize = 300;
const SEARCH_DEFAULT: usize = 40;
const SEARCH_MAX: usize = 120;
const CODE_SEARCH_DEFAULT: usize = 20;
const CODE_SEARCH_MAX: usize = 30;
const BATCH_MAX_FILES: usize = 6;
const BATCH_MAX_BYTES: usize = 64 * 1024;
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);

pub(super) const TOOL_FLAG: &str = "--reposwell-repo-tool";

#[derive(Clone, serde::Deserialize, serde::Serialize)]
pub(super) struct RepoAccess {
    pub(super) repo: String,
    pub(super) sha: String,
    pub(super) workspace: PathBuf,
    pub(super) paths: Vec<String>,
    #[serde(default)]
    pub(super) lazy: bool,
    #[serde(default)]
    pub(super) dirs: Vec<String>,
}

fn directory(
    paths: &BTreeSet<String>,
    dirs: &BTreeSet<String>,
    raw: &str,
    offset: usize,
    limit: usize,
) -> Result<String, String> {
    let dir = normalize_directory(raw)?;
    if !dir.is_empty() && paths.contains(dir.as_str()) {
        return Err(format!("{dir} 是文件，不是目录"));
    }
    let prefix = if dir.is_empty() {
        String::new()
    } else {
        format!("{dir}/")
    };
    let mut directories = BTreeSet::new();
    let mut files = Vec::new();
    for path in paths {
        let Some(rest) = path.strip_prefix(&prefix) else {
            continue;
        };
        if rest.is_empty() {
            continue;
        }
        if let Some((name, _)) = rest.split_once('/') {
            directories.insert(format!("{prefix}{name}/"));
        } else {
            files.push(path.clone());
        }
    }
    for path in dirs {
        let Some(rest) = path.strip_prefix(&prefix) else {
            continue;
        };
        if !rest.is_empty() && !rest.contains('/') {
            directories.insert(format!("{prefix}{rest}/"));
        }
    }
    if !dir.is_empty() && directories.is_empty() && files.is_empty() && !dirs.contains(dir.as_str())
    {
        return Err(format!("目录不存在或没有可读文件：{dir}"));
    }
    let total = directories.len() + files.len();
    let entries = directories
        .into_iter()
        .map(|path| json!({"path":path,"type":"dir"}))
        .chain(
            files
                .into_iter()
                .map(|path| json!({"path":path,"type":"file"})),
        )
        .skip(offset)
        .take(limit)
        .collect::<Vec<_>>();
    let next = (offset + entries.len() < total).then_some(offset + entries.len());
    Ok(json!({
        "directory": if dir.is_empty() { "." } else { &dir },
        "total": total,
        "offset": offset,
        "limit": limit,
        "next_offset": next,
        "entries": entries,
    })
    .to_string())
}

fn normalize_directory(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let dir = if raw == "." {
        String::new()
    } else {
        raw.trim_matches('/').to_string()
    };
    if dir == ".." || dir.starts_with("../") || dir.contains("/../") || dir.contains("//") {
        return Err("目录路径无效".into());
    }
    if !dir.is_empty() && !browsable_path(&dir) {
        return Err("目录路径无效".into());
    }
    Ok(dir)
}

fn search(
    paths: &BTreeSet<String>,
    query: &str,
    offset: usize,
    limit: usize,
) -> Result<String, String> {
    let terms = query
        .split_whitespace()
        .map(str::to_lowercase)
        .filter(|term| !term.is_empty())
        .take(8)
        .collect::<Vec<_>>();
    if terms.is_empty() {
        return Err("query 不能为空；请填写要查找的路径关键词".into());
    }
    let mut matches = paths
        .iter()
        .filter_map(|path| {
            let lower = path.to_lowercase();
            terms.iter().all(|term| lower.contains(term)).then(|| {
                let name = lower.rsplit('/').next().unwrap_or(&lower);
                let score = terms.iter().filter(|term| name.contains(*term)).count();
                (score, path.len(), path.as_str())
            })
        })
        .collect::<Vec<_>>();
    matches.sort_unstable_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(b.2)));
    let total = matches.len();
    let page = matches
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(_, _, path)| path.to_string())
        .collect::<Vec<_>>();
    let next = (offset + page.len() < total).then_some(offset + page.len());
    Ok(json!({
        "query": query,
        "total": total,
        "offset": offset,
        "limit": limit,
        "next_offset": next,
        "paths": page,
        "hint": "这里只按路径名匹配，不搜索源码正文；用 read_file 读取候选文件。",
    })
    .to_string())
}

fn read_window(path: &str, text: &str, start: usize, count: usize) -> Result<String, String> {
    let lines = text.lines().collect::<Vec<_>>();
    let total = lines.len();
    if total == 0 {
        return Ok(format!("{path} 是空文件（0 行）。"));
    }
    if start == 0 || start > total {
        return Err(format!("start_line 超出范围（共 {total} 行）"));
    }
    let count = count.min(READ_MAX_LINES);
    let mut body = String::new();
    let mut end = start - 1;
    for (index, line) in lines.iter().enumerate().skip(start - 1).take(count) {
        let mut text = line.chars().take(READ_MAX_LINE_CHARS).collect::<String>();
        if line.chars().count() > READ_MAX_LINE_CHARS {
            text.push('…');
        }
        let entry = format!("{:>5} | {text}\n", index + 1);
        if end >= start && body.len() + entry.len() > READ_MAX_BYTES {
            break;
        }
        body.push_str(&entry);
        end = index + 1;
    }
    if end < start {
        return Err("没有可显示的行".into());
    }
    let mut out = format!("{path} · 第 {start}–{end} 行（共 {total} 行）\n{body}");
    if end < total {
        out.push_str(&format!(
            "\n还有 {} 行；如需继续，传 start_line={}。\n",
            total - end,
            end + 1
        ));
    }
    Ok(out)
}

fn usize_arg(args: &Value, key: &str, default: usize) -> Result<usize, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(value) => value
            .as_u64()
            .and_then(|number| usize::try_from(number).ok())
            .ok_or_else(|| format!("{key} 必须是非负整数")),
    }
}

fn raw_url(repo: &str, sha: &str, path: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse("https://raw.githubusercontent.com/")
        .map_err(|_| "源码地址无效".to_string())?;
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|_| "源码地址无效".to_string())?;
        segments.pop_if_empty();
        for part in repo
            .split('/')
            .chain(std::iter::once(sha))
            .chain(path.split('/'))
        {
            segments.push(part);
        }
    }
    Ok(url)
}

async fn fetch_text(
    client: &reqwest::Client,
    repo: &str,
    sha: &str,
    path: &str,
) -> Result<String, String> {
    let url = raw_url(repo, sha, path)?;
    let response = client
        .get(url)
        .header("Accept-Encoding", "identity")
        .send()
        .await
        .map_err(|_| format!("无法从 GitHub 获取 {path}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "无法从 GitHub 获取 {path}（HTTP {}）",
            response.status().as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_FILE as u64)
    {
        return Err(format!("{path} 超过单文件 1 MB 上限"));
    }
    let mut bytes = Vec::new();
    let mut response = response;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| format!("读取 {path} 中断"))?
    {
        if bytes.len() + chunk.len() > MAX_FILE {
            return Err(format!("{path} 超过单文件 1 MB 上限"));
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.contains(&0) {
        return Err(format!("{path} 不是可读的文本文件"));
    }
    let body = String::from_utf8(bytes).map_err(|_| format!("{path} 不是 UTF-8 文本"))?;
    if body.starts_with("version https://git-lfs.github.com/spec/") {
        return Err(format!("{path} 是 Git LFS 指针，当前无法读取"));
    }
    Ok(clean_code(&body))
}

struct Server {
    state: RepoAccess,
    allowed: BTreeSet<String>,
    dirs: BTreeSet<String>,
    lazy: bool,
    listed: HashSet<String>,
    cache: HashMap<String, String>,
    client: reqwest::Client,
    auth: Option<String>,
    state_path: Option<PathBuf>,
}

impl Server {
    fn new(state: RepoAccess) -> Result<Self, String> {
        let allowed = state
            .paths
            .iter()
            .filter(|path| allowed(path))
            .cloned()
            .collect::<BTreeSet<_>>();
        if allowed.is_empty() {
            return Err("仓库路径清单为空".into());
        }
        let client = reqwest::Client::builder()
            .user_agent(concat!("RepoSwell-Desktop/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .timeout(FETCH_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "无法初始化源码读取客户端".to_string())?;
        let dirs = state
            .dirs
            .iter()
            .filter(|path| browsable_path(path))
            .cloned()
            .collect();
        let auth = std::env::var("REPOSWELL_GITHUB_AUTH")
            .ok()
            .filter(|token| !token.trim().is_empty());
        Ok(Self {
            lazy: state.lazy,
            dirs,
            listed: HashSet::new(),
            auth,
            state_path: None,
            state,
            allowed,
            cache: HashMap::new(),
            client,
        })
    }

    fn tools() -> Value {
        json!([
            {
                "name": "list_directory",
                "description": "列出一个目录的下一层文件和子目录（固定 GitHub 提交、只读）。路径相对仓库根目录；子目录以 / 结尾。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": {"type": "string", "description": "仓库内的目录路径；留空或传 . 表示根目录。"},
                        "offset": {"type": "integer", "minimum": 0, "description": "从第几项开始，分页用；默认 0。"},
                        "limit": {"type": "integer", "minimum": 1, "maximum": LIST_MAX, "description": "最多返回多少项；默认 80。"}
                    },
                    "required": [],
                    "additionalProperties": false
                }
            },
            {
                "name": "search_paths",
                "description": "只按路径名（不搜正文）查找这个提交中的候选文件。空格分隔的多个词必须全部出现。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string", "description": "路径关键词，例如 protocol login 或 src/cli。"},
                        "offset": {"type": "integer", "minimum": 0, "description": "从第几个匹配开始；默认 0。"},
                        "limit": {"type": "integer", "minimum": 1, "maximum": SEARCH_MAX, "description": "最多返回多少条；默认 40。"}
                    },
                    "required": ["query"],
                    "additionalProperties": false
                }
            },
            {
                "name": "search_code",
                "description": "按内容查找候选源码文件（GitHub 代码搜索，需要设置 GitHub Token）。搜索针对默认分支，已保留当前提交可读取的候选；结果不是证据，需用 read_file 在固定提交中核实。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": {"type": "string", "description": "要搜索的代码关键词或符号，例如 VNRecognizeTextRequest。"},
                        "limit": {"type": "integer", "minimum": 1, "maximum": CODE_SEARCH_MAX, "description": "最多返回多少条候选路径；默认 20。"}
                    },
                    "required": ["query"],
                    "additionalProperties": false
                }
            },
            {
                "name": "read_file",
                "description": "读取这个提交中的一段纯文本源码或文档。返回真实行号；大文件用 start_line / line_count 分段读取。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "path": {"type": "string", "description": "list_directory、search_paths 或 search_code 返回的仓库相对路径。"},
                        "start_line": {"type": "integer", "minimum": 1, "description": "起始行号，1-based；默认 1。"},
                        "line_count": {"type": "integer", "minimum": 1, "maximum": READ_MAX_LINES, "description": "最多读取多少行；默认 200。"}
                    },
                    "required": ["path"],
                    "additionalProperties": false
                }
            },
            {
                "name": "read_files",
                "description": "一次批量读取 1–6 个文件的行段。适合一起查看 README、清单和相关小文件；总返回约 64 KiB，未展开的项请单独用 read_file。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "files": {
                            "type": "array",
                            "minItems": 1,
                            "maxItems": BATCH_MAX_FILES,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "path": {"type": "string", "description": "仓库相对路径。"},
                                    "start_line": {"type": "integer", "minimum": 1, "description": "起始行号，1-based；默认 1。"},
                                    "line_count": {"type": "integer", "minimum": 1, "maximum": READ_MAX_LINES, "description": "最多读取多少行；默认 200。"}
                                },
                                "required": ["path"],
                                "additionalProperties": false
                            }
                        }
                    },
                    "required": ["files"],
                    "additionalProperties": false
                }
            }
        ])
    }

    async fn list_paths(&mut self, args: &Value) -> Result<String, String> {
        let raw = args.get("path").and_then(Value::as_str).unwrap_or("");
        let dir = normalize_directory(raw)?;
        let offset = usize_arg(args, "offset", 0)?;
        let limit = usize_arg(args, "limit", LIST_DEFAULT)?.min(LIST_MAX);
        if limit == 0 {
            return Err("limit 必须大于 0".into());
        }
        if self.lazy && (dir.is_empty() || !self.allowed.contains(&dir)) {
            self.fetch_directory(&dir).await?;
        }
        directory(&self.allowed, &self.dirs, &dir, offset, limit)
    }

    fn find_paths(&self, args: &Value) -> Result<String, String> {
        let query = args
            .get("query")
            .and_then(Value::as_str)
            .ok_or_else(|| "缺少 query".to_string())?;
        let offset = usize_arg(args, "offset", 0)?;
        let limit = usize_arg(args, "limit", SEARCH_DEFAULT)?.min(SEARCH_MAX);
        if limit == 0 {
            return Err("limit 必须大于 0".into());
        }
        search(&self.allowed, query, offset, limit)
    }

    fn save_state(&self) {
        let Some(path) = &self.state_path else {
            return;
        };
        let mut state = self.state.clone();
        state.paths = self.allowed.iter().cloned().collect();
        state.dirs = self.dirs.iter().cloned().collect();
        if let Ok(encoded) = serde_json::to_vec(&state) {
            let _ = std::fs::write(path, encoded);
        }
    }

    fn contents_url(&self, dir: &str) -> Result<reqwest::Url, String> {
        let mut url = reqwest::Url::parse("https://api.github.com/repos/")
            .map_err(|_| "GitHub 地址无效".to_string())?;
        {
            let mut segments = url
                .path_segments_mut()
                .map_err(|_| "GitHub 地址无效".to_string())?;
            segments.pop_if_empty();
            segments.extend(self.state.repo.split('/'));
            segments.push("contents");
            for part in dir.split('/').filter(|part| !part.is_empty()) {
                segments.push(part);
            }
        }
        url.query_pairs_mut().append_pair("ref", &self.state.sha);
        Ok(url)
    }

    async fn github_json(&self, url: reqwest::Url) -> Result<Value, String> {
        let mut request = self
            .client
            .get(url)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
        if let Some(auth) = &self.auth {
            request = request.bearer_auth(auth);
        }
        let response = request
            .send()
            .await
            .map_err(|_| "无法连接 GitHub 目录接口".to_string())?;
        let status = response.status();
        let value = response.json::<Value>().await.unwrap_or(Value::Null);
        if !status.is_success() {
            let message = value["message"].as_str().unwrap_or("").trim();
            return Err(if message.is_empty() {
                format!("GitHub 目录接口请求失败（HTTP {}）", status.as_u16())
            } else {
                format!(
                    "GitHub 目录接口请求失败（HTTP {}）：{}",
                    status.as_u16(),
                    clip(message, 200)
                )
            });
        }
        Ok(value)
    }

    async fn fetch_directory(&mut self, dir: &str) -> Result<(), String> {
        if !self.lazy || self.listed.contains(dir) {
            return Ok(());
        }
        let url = self.contents_url(dir)?;
        let value = self.github_json(url).await?;
        let rows = value
            .as_array()
            .ok_or_else(|| format!("不是目录：{}", if dir.is_empty() { "." } else { dir }))?;
        for row in rows {
            let kind = row["type"].as_str().unwrap_or("");
            let path = row["path"].as_str().unwrap_or("");
            if kind == "dir" && browsable_path(path) {
                self.dirs.insert(path.to_owned());
            } else if kind == "file"
                && allowed(path)
                && row["size"].as_u64().unwrap_or(0) <= MAX_FILE as u64
            {
                self.allowed.insert(path.to_owned());
            }
        }
        self.listed.insert(dir.to_owned());
        if !dir.is_empty() {
            self.dirs.insert(dir.to_owned());
        }
        self.save_state();
        Ok(())
    }

    async fn allow_search_path(&mut self, path: &str) -> bool {
        if !allowed(path) {
            return false;
        }
        if self.allowed.contains(path) {
            return true;
        }
        if !self.lazy {
            return false;
        }
        let Ok(url) = raw_url(&self.state.repo, &self.state.sha, path) else {
            return false;
        };
        match self.client.head(url).send().await {
            Ok(response)
                if response.status().is_success()
                    && response
                        .content_length()
                        .is_none_or(|size| size <= MAX_FILE as u64) =>
            {
                self.allowed.insert(path.to_owned());
                self.save_state();
                true
            }
            _ => false,
        }
    }

    async fn search_code(&mut self, args: &Value) -> Result<String, String> {
        let query = args
            .get("query")
            .and_then(Value::as_str)
            .unwrap_or("")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if query.is_empty() || query.chars().count() > 240 {
            return Err("query 必须是 1–240 字的内容检索词".into());
        }
        if self.auth.is_none() {
            return Err(
                "按内容搜索需要 GitHub 授权：请在设置中填写 GitHub Token 后重试；也可先用 search_paths 按路径查找"
                    .into(),
            );
        }
        let limit = usize_arg(args, "limit", CODE_SEARCH_DEFAULT)?.min(CODE_SEARCH_MAX);
        if limit == 0 {
            return Err("limit 必须大于 0".into());
        }
        let mut url = reqwest::Url::parse("https://api.github.com/search/code")
            .map_err(|_| "GitHub 搜索地址无效".to_string())?;
        url.query_pairs_mut()
            .append_pair("q", &format!("{query} repo:{}", self.state.repo))
            .append_pair("per_page", &limit.to_string());
        let value = self.github_json(url).await.map_err(|error| {
            if error.contains("HTTP 401") {
                "GitHub 授权无效，无法进行内容搜索；请在设置中检查 GitHub Token".to_string()
            } else {
                error
            }
        })?;
        let mut paths = Vec::new();
        for item in array(&value["items"]) {
            let path = text(item, "path");
            if !allowed(&path) || paths.contains(&path) {
                continue;
            }
            if self.allow_search_path(&path).await {
                paths.push(path);
            }
        }
        Ok(json!({
            "query": query,
            "total": value["total_count"].as_u64().unwrap_or(paths.len() as u64),
            "paths": paths,
            "source": "GitHub code search · 默认分支候选",
            "incomplete": value["incomplete_results"].as_bool().unwrap_or(false),
            "hint": "这是按正文搜索的候选路径，不是证据；搜索来自默认分支，已仅保留这个提交可读取的路径。请用 read_file 读取固定提交并核对引用。"
        })
        .to_string())
    }

    async fn load_text(&mut self, path: &str) -> Result<String, String> {
        if let Some(text) = self.cache.get(path) {
            return Ok(text.clone());
        }
        let destination = self.state.workspace.join(path);
        if let Ok(text) = std::fs::read_to_string(&destination) {
            self.cache.insert(path.to_owned(), text.clone());
            return Ok(text);
        }
        let body = fetch_text(&self.client, &self.state.repo, &self.state.sha, path).await?;
        self.store_text(path, body)
    }

    fn store_text(&mut self, path: &str, body: String) -> Result<String, String> {
        let destination = self.state.workspace.join(path);
        if let Some(parent) = destination.parent() {
            std::fs::create_dir_all(parent).map_err(|_| "无法写入按需源码缓存".to_string())?;
        }
        std::fs::write(&destination, body.as_bytes())
            .map_err(|_| "无法写入按需源码缓存".to_string())?;
        self.cache.insert(path.to_owned(), body.clone());
        Ok(body)
    }

    async fn prefetch_files(&mut self, paths: &[String]) {
        let mut queued = HashSet::new();
        let mut tasks = tokio::task::JoinSet::new();
        for path in paths {
            if !self.allowed.contains(path) || !queued.insert(path.clone()) {
                continue;
            }
            if self.cache.contains_key(path) || self.state.workspace.join(path).is_file() {
                continue;
            }
            let client = self.client.clone();
            let repo = self.state.repo.clone();
            let sha = self.state.sha.clone();
            let path = path.clone();
            tasks.spawn(async move {
                let result = fetch_text(&client, &repo, &sha, &path).await;
                (path, result)
            });
        }
        while let Some(done) = tasks.join_next().await {
            if let Ok((path, Ok(body))) = done {
                let _ = self.store_text(&path, body);
            }
        }
    }

    async fn read_file(&mut self, args: &Value) -> Result<String, String> {
        let path = args
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| "缺少 path".to_string())?;
        if !self.allowed.contains(path) {
            return Err(format!("path 不在本次提交的可读文件清单中：{path}"));
        }
        let start = usize_arg(args, "start_line", 1)?;
        let count = usize_arg(args, "line_count", READ_DEFAULT_LINES)?;
        if start == 0 || count == 0 {
            return Err("start_line 和 line_count 必须大于 0".into());
        }
        let text = self.load_text(path).await?;
        read_window(path, &text, start, count)
    }

    async fn read_files(&mut self, args: &Value) -> Result<String, String> {
        let files = args
            .get("files")
            .and_then(Value::as_array)
            .ok_or_else(|| "缺少 files 数组".to_string())?;
        if files.is_empty() {
            return Err("files 不能为空".into());
        }
        if files.len() > BATCH_MAX_FILES {
            return Err(format!("一次最多批量读取 {BATCH_MAX_FILES} 个文件"));
        }
        let paths = files
            .iter()
            .filter_map(|item| item.get("path").and_then(Value::as_str))
            .map(str::to_owned)
            .collect::<Vec<_>>();
        self.prefetch_files(&paths).await;
        let mut out = String::new();
        let mut pending = Vec::new();
        let mut full = false;
        for item in files {
            let path = item
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("?")
                .to_string();
            if full {
                pending.push(path);
                continue;
            }
            match self.read_file(item).await {
                Ok(text) => {
                    if !out.is_empty() && out.len() + text.len() > BATCH_MAX_BYTES {
                        pending.push(path);
                        full = true;
                    } else {
                        out.push_str(&text);
                        out.push_str("\n\n");
                        if out.len() >= BATCH_MAX_BYTES {
                            full = true;
                        }
                    }
                }
                Err(error) => out.push_str(&format!("{path} · 读取失败：{error}\n\n")),
            }
        }
        if !pending.is_empty() {
            out.push_str(&format!(
                "批量返回已达约 64 KiB 上限，以下文件未展开：{}。请逐个用 read_file 读取。",
                pending.join("、")
            ));
        }
        Ok(out)
    }

    async fn handle(&mut self, request: &Value) -> Option<Value> {
        let id = request.get("id")?.clone();
        let method = request.get("method").and_then(Value::as_str).unwrap_or("");
        match method {
            "initialize" => Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": request["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "reposwell-repo", "version": env!("CARGO_PKG_VERSION")},
                    "instructions": "RepoSwell 只读 GitHub 仓库工具。工作区不会预载源码；请先 list_directory 查看目录、用 search_paths 找路径，或用 search_code 按内容找候选（需要 GitHub Token，默认分支候选），再用 read_file 按行段读取；相关小文件可用 read_files 并行批量读取。不要假设未读取的文件内容。"
                }
            })),
            "ping" => Some(json!({"jsonrpc": "2.0", "id": id, "result": {}})),
            "tools/list" => {
                Some(json!({"jsonrpc": "2.0", "id": id, "result": {"tools": Self::tools()}}))
            }
            "tools/call" => {
                let name = request["params"]["name"].as_str().unwrap_or("");
                let args = request
                    .get("params")
                    .and_then(|params| params.get("arguments"))
                    .cloned()
                    .unwrap_or(Value::Null);
                let result = match name {
                    "list_directory" => self.list_paths(&args).await,
                    "search_paths" => self.find_paths(&args),
                    "search_code" => self.search_code(&args).await,
                    "read_file" => self.read_file(&args).await,
                    "read_files" => self.read_files(&args).await,
                    _ => Err(format!("未知的 RepoSwell 工具：{name}")),
                };
                let (text, is_error) = match result {
                    Ok(text) => (text, false),
                    Err(error) => (format!("错误：{error}"), true),
                };
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{"type": "text", "text": text}],
                        "isError": is_error
                    }
                }))
            }
            _ => Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {"code": -32601, "message": "Method not found"}
            })),
        }
    }
}

fn serve(state: RepoAccess, state_path: PathBuf) {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(_) => return,
    };
    let mut server = match Server::new(state) {
        Ok(server) => server,
        Err(error) => {
            eprintln!("reposwell repo tool: {error}");
            return;
        }
    };
    server.state_path = Some(state_path);
    let stdin = std::io::stdin();
    let mut stdout = std::io::BufWriter::new(std::io::stdout());
    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        if line.trim().is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<Value>(&line) {
            Ok(request) => runtime.block_on(server.handle(&request)),
            Err(_) => Some(json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": {"code": -32700, "message": "Parse error"}
            })),
        };
        if let Some(response) = response {
            if writeln!(
                stdout,
                "{}",
                serde_json::to_string(&response).unwrap_or_default()
            )
            .is_err()
                || stdout.flush().is_err()
            {
                break;
            }
        }
    }
}

/// Run the hidden MCP helper when the app executable was spawned by DSH.
/// Returns true when the process should exit after this function.
pub(crate) fn serve_if_requested() -> bool {
    let args = std::env::args().collect::<Vec<_>>();
    let Some(position) = args.iter().position(|arg| arg == TOOL_FLAG) else {
        return false;
    };
    let Some(path) = args.get(position + 1) else {
        eprintln!("reposwell repo tool: missing state path");
        return true;
    };
    let state = std::fs::read(Path::new(path))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<RepoAccess>(&bytes).ok());
    match state {
        Some(state) => serve(state, Path::new(path).to_path_buf()),
        None => eprintln!("reposwell repo tool: invalid state file"),
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths() -> BTreeSet<String> {
        [
            "README.md",
            "src/main.rs",
            "src/lib.rs",
            "src/deep/parser.rs",
            "docs/guide.md",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect()
    }

    #[test]
    fn directory_listing_is_bounded_and_parent_safe() {
        let paths = paths();
        let dirs = BTreeSet::new();
        let root = directory(&paths, &dirs, "", 0, 20).unwrap();
        let root: Value = serde_json::from_str(&root).unwrap();
        assert_eq!(root["total"], 3);
        assert_eq!(root["entries"][0]["path"], "docs/");
        assert_eq!(root["entries"][1]["path"], "src/");
        assert_eq!(root["entries"][2]["path"], "README.md");
        let dotted: Value =
            serde_json::from_str(&directory(&paths, &dirs, ".", 0, 20).unwrap()).unwrap();
        assert_eq!(dotted["directory"], ".");
        assert_eq!(dotted["total"], 3);
        let src: Value =
            serde_json::from_str(&directory(&paths, &dirs, "src", 0, 1).unwrap()).unwrap();
        assert_eq!(src["total"], 3);
        assert_eq!(src["entries"][0]["path"], "src/deep/");
        assert_eq!(src["next_offset"], 1);
        assert!(directory(&paths, &dirs, "../outside", 0, 20).is_err());
        assert!(directory(&paths, &dirs, "src/main.rs", 0, 20).is_err());
    }

    #[test]
    fn lazy_directory_keeps_known_empty_directories_visible() {
        let paths = BTreeSet::new();
        let dirs = BTreeSet::from(["empty".to_string(), "empty/inner".to_string()]);
        let root: Value =
            serde_json::from_str(&directory(&paths, &dirs, "", 0, 20).unwrap()).unwrap();
        assert_eq!(root["total"], 1);
        assert_eq!(root["entries"][0]["path"], "empty/");
        let nested: Value =
            serde_json::from_str(&directory(&paths, &dirs, "empty", 0, 20).unwrap()).unwrap();
        assert_eq!(nested["total"], 1);
        assert_eq!(nested["entries"][0]["path"], "empty/inner/");
        let inner: Value =
            serde_json::from_str(&directory(&paths, &dirs, "empty/inner", 0, 20).unwrap()).unwrap();
        assert_eq!(inner["total"], 0);
    }

    #[test]
    fn path_search_only_uses_paths_and_paginates() {
        let paths = paths();
        let found: Value = serde_json::from_str(&search(&paths, "parser", 0, 20).unwrap()).unwrap();
        assert_eq!(found["total"], 1);
        assert_eq!(found["paths"][0], "src/deep/parser.rs");
        let found: Value = serde_json::from_str(&search(&paths, "src rs", 0, 1).unwrap()).unwrap();
        assert_eq!(found["total"], 3);
        assert_eq!(found["next_offset"], 1);
        assert!(search(&paths, "  ", 0, 20).is_err());
    }

    #[test]
    fn read_window_returns_real_line_numbers_and_bounds() {
        let text = "one\ntwo\nthree\nfour\n";
        let view = read_window("src/a.rs", text, 2, 2).unwrap();
        assert!(view.contains("2 | two"));
        assert!(view.contains("3 | three"));
        assert!(view.contains("共 4 行"));
        assert!(view.contains("start_line=4"));
        assert!(read_window("src/a.rs", text, 5, 2).is_err());
        let many = (0..500)
            .map(|i| format!("line {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let view = read_window("src/a.rs", &many, 1, 1000).unwrap();
        assert!(view.contains("第 1–400 行"));
    }

    #[test]
    fn mcp_handshake_lists_the_read_tools_and_reads_a_batch() {
        use tokio::runtime::Runtime;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("README.md"), "hello\nworld\n").unwrap();
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("src/main.rs"), "fn main() {}\n").unwrap();
        let state = RepoAccess {
            repo: "demo/editor".into(),
            sha: "0123456789012345678901234567890123456789".into(),
            workspace: dir.path().to_path_buf(),
            paths: paths().into_iter().collect(),
            lazy: false,
            dirs: Vec::new(),
        };
        let runtime = Runtime::new().unwrap();
        let mut server = Server::new(state).unwrap();
        server.auth = None;
        let initialize = runtime
            .block_on(server.handle(&json!({
                "jsonrpc":"2.0","id":1,"method":"initialize",
                "params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}
            })))
            .unwrap();
        assert_eq!(initialize["result"]["capabilities"]["tools"], json!({}));
        let listed = runtime
            .block_on(server.handle(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})))
            .unwrap();
        let names = listed["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            names,
            [
                "list_directory",
                "search_paths",
                "search_code",
                "read_file",
                "read_files"
            ]
        );
        let empty = runtime
            .block_on(server.handle(&json!({
                "jsonrpc":"2.0","id":3,"method":"tools/call",
                "params":{"name":"read_files","arguments":{"files":[]}}
            })))
            .unwrap();
        assert_eq!(empty["result"]["isError"], true);
        assert!(empty["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("不能为空"));
        let refused = runtime
            .block_on(server.handle(&json!({
                "jsonrpc":"2.0","id":3,"method":"tools/call",
                "params":{"name":"search_code","arguments":{"query":"fn main"}}
            })))
            .unwrap();
        assert_eq!(refused["result"]["isError"], true);
        assert!(refused["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("GitHub 授权"));
        let batched = runtime
            .block_on(server.handle(&json!({
                "jsonrpc":"2.0","id":4,"method":"tools/call",
                "params":{"name":"read_files","arguments":{"files":[{"path":"README.md"},{"path":"src/main.rs"}]}}
            })))
            .unwrap();
        assert_eq!(batched["result"]["isError"], false);
        let text = batched["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("README.md · 第 1–2 行"));
        assert!(text.contains("src/main.rs · 第 1–1 行"));
    }
}
