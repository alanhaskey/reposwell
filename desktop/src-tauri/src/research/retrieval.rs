//! Repository-local retrieval: route intent into the complete path index and search
//! the bodies we actually downloaded, not just the first page of each source file.
use super::*;

pub(super) fn hints(context: &Value) -> Vec<String> {
    let question = text(context, "question");
    let mut result = terms(question);
    // Questions often contain a symbol surrounded by Han characters with no spaces.
    result.extend(
        question
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .filter(|s| s.len() > 2)
            .take(8)
            .map(str::to_lowercase),
    );
    for (cn, aliases) in [
        ("启动 入口 初始化 运行", "main bootstrap start init app"),
        (
            "安装 依赖 环境 部署 编译",
            "install setup build package cargo docker requirements",
        ),
        ("配置 设置 参数", "config settings options"),
        (
            "下载 上传 联网 离线 请求",
            "download upload http client network offline",
        ),
        ("保存 存储 缓存 数据库", "store storage cache database"),
        ("导出 视频 字幕 渲染", "export video subtitle render"),
        ("模型 推理 对话", "model inference chat llm"),
        (
            "用途 功能 作用 架构 是什么 做什么 干什么",
            "readme overview architecture",
        ),
        ("授权 许可 商用", "license copying"),
        ("翻译 多语言 中文", "translate locale i18n"),
    ] {
        if cn.split_whitespace().any(|s| question.contains(s)) {
            result.extend(aliases.split_whitespace().map(str::to_owned));
        }
    }
    if let Some(last) = array(&context["history"]).last() {
        result.extend(terms(text(last, "question")).into_iter().take(4));
    }
    result.extend(terms(text(context, "selection")).into_iter().take(6));
    result.sort();
    result.dedup();
    result
}
pub(super) fn keywords(plan: &Value) -> Vec<String> {
    array(&plan["search"])
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| s.chars().count() >= 2)
        .take(6)
        .map(|w| clip(w, 80).to_lowercase())
        .collect()
}
// Never let an invented path or a truncated tree become an authenticated URL.
fn resolve_path<'a>(paths: &'a BTreeSet<String>, input: &str) -> Option<&'a str> {
    let p = input.trim().trim_start_matches("./");
    if !allowed(p) {
        return None;
    }
    if let Some(exact) = paths.get(p) {
        return Some(exact);
    }
    let suffix = format!("/{}", p.to_lowercase());
    let mut matches = paths
        .iter()
        .filter(|path| path.eq_ignore_ascii_case(p) || path.to_lowercase().ends_with(&suffix));
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}
fn match_line(body: &str, words: &[String], excerpts: &[Value], path: &str) -> Option<usize> {
    if words.is_empty() {
        return None;
    }
    let mut best = 0;
    let mut line = None;
    for (i, s) in body.lines().enumerate() {
        if s.len() > 1600
            || s.contains("[已隐藏敏感内容]")
            || excerpts.iter().any(|e| {
                e["path"] == path
                    && e["line"].as_u64().unwrap_or(0) <= i as u64 + 1
                    && e["end"].as_u64().unwrap_or(0) > i as u64
            })
        {
            continue;
        }
        let lower = s.to_lowercase();
        let hits = words.iter().filter(|word| lower.contains(*word)).count();
        if hits == 0 {
            continue;
        }
        let definition = [
            "fn ",
            "function ",
            "def ",
            "class ",
            "func ",
            "struct ",
            "impl ",
            "# ",
            "interface ",
        ]
        .iter()
        .any(|m| lower.contains(m));
        let score = hits * 4 + usize::from(definition) * 2 + usize::from(s.len() < 160);
        if score > best {
            best = score;
            line = Some(i + 1);
        }
    }
    line
}
impl Evidence {
    pub(super) fn search_loaded(&mut self, words: &[String]) {
        let hits = self
            .bodies
            .iter()
            .filter_map(|(p, body)| {
                match_line(body, words, &self.excerpts, p).map(|n| (p.clone(), n))
            })
            .take(4)
            .collect::<Vec<_>>();
        for (p, n) in hits {
            self.extract(&p, "", n);
        }
    }
    pub(super) fn requests(
        &self,
        paths: &BTreeSet<String>,
        context: &Value,
        plan: &Value,
        round: usize,
        words: &[String],
    ) -> Vec<Value> {
        let focus = text(context, "path");
        let mut jobs = Vec::new();
        if round == 0 && paths.contains(focus) {
            let selection = text(context, "selection")
                .lines()
                .next()
                .unwrap_or("")
                .trim();
            if !selection.is_empty() {
                jobs.push(json!({"path":focus,"find":selection}));
            }
        }
        for row in array(&plan["read"]).iter().take(8) {
            let Some(path) = resolve_path(paths, row.as_str().unwrap_or(text(row, "path"))) else {
                continue;
            };
            let find = clip(text(row, "find").trim(), 180);
            let line = row["line"].as_u64().unwrap_or(1).max(1);
            if !jobs
                .iter()
                .any(|j| j["path"] == path && j["find"] == find && j["line"] == line)
            {
                jobs.push(json!({"path":path,"find":find,"line":line}));
            }
        }
        if round == 0 && paths.contains(focus) && !jobs.iter().any(|j| j["path"] == focus) {
            jobs.insert(0, json!({"path":focus}));
        }
        let ordered = ranked(paths, words, focus);
        let explicit = keywords(plan);
        let fallback = round >= 3 || (jobs.is_empty() && (round == 0 || self.excerpts.is_empty()));
        for path in &ordered {
            if jobs.len() >= 4 {
                break;
            }
            if self.bodies.contains_key(*path) || jobs.iter().any(|j| j["path"] == *path) {
                continue;
            }
            let hit = explicit.iter().any(|w| path.to_lowercase().contains(w));
            let readme = path
                .rsplit('/')
                .next()
                .is_some_and(|s| s.to_lowercase().starts_with("readme"));
            if hit || (round == 0 && readme && path.matches('/').count() < 2) || fallback {
                jobs.push(json!({"path":path}));
            }
        }
        jobs.truncate(4);
        if round == 0 && jobs.iter().all(|row| is_document(text(row, "path"))) {
            if let Some(source) = ordered.iter().find(|path| !is_document(path)) {
                jobs.truncate(3);
                jobs.push(json!({"path":source}));
            }
        }
        jobs
    }
    pub(super) fn indexed_requests(
        &self,
        reader: &Reader<'_>,
        paths: &BTreeSet<String>,
        context: &Value,
        plan: &Value,
        round: usize,
        words: &[String],
    ) -> Vec<Value> {
        let mut jobs = self.requests(paths, context, plan, round, words);
        let explicit = keywords(plan);
        let queries = if explicit.is_empty() {
            words
        } else {
            &explicit
        };
        let mut insert = usize::from(round == 0 && !text(context, "path").is_empty());
        let mut added = 0;
        for hit in reader.index.hits(queries, paths) {
            let path = text(&hit, "path");
            let line = hit["line"].as_u64().unwrap_or(1);
            if self.excerpts.iter().any(|e| {
                e["path"] == path
                    && e["line"].as_u64().unwrap_or(0) <= line
                    && e["end"].as_u64().unwrap_or(0) >= line
            }) {
                continue;
            }
            if let Some(row) = jobs.iter_mut().find(|r| r["path"] == path) {
                if text(row, "find").is_empty() && row["line"].as_u64().unwrap_or(1) <= 1 {
                    row["line"] = json!(line);
                }
            } else {
                jobs.insert(insert.min(jobs.len()), hit);
                insert += 1;
                added += 1;
                if added >= 2 {
                    break;
                }
            }
        }
        // Preserve the first actual implementation even if all top keyword
        // hits came from descriptions or manifests.
        if round == 0 && jobs.iter().take(4).all(|r| is_document(text(r, "path"))) {
            if let Some(i) = jobs.iter().position(|r| !is_document(text(r, "path"))) {
                jobs.swap(3, i);
            }
        }
        jobs.truncate(4);
        jobs
    }
    pub(super) async fn collect(
        &mut self,
        reader: &Reader<'_>,
        requests: &[Value],
        words: &[String],
        progress: &impl Fn(&str),
    ) -> Result<(), String> {
        let mut pending = BTreeSet::new();
        let files = requests
            .iter()
            .map(|r| text(r, "path"))
            .filter(|p| !self.bodies.contains_key(*p) && pending.insert(*p))
            .collect::<Vec<_>>();
        // Two independent reads at a time; never fan out across the entire tree.
        for pair in files.chunks(2) {
            for p in pair {
                progress(&format!("阅读 {p}"));
            }
            let (a, b) = tokio::join!(reader.read(pair[0]), async {
                match pair.get(1) {
                    Some(p) => Some(reader.read(p).await),
                    None => None,
                }
            });
            for (path, result) in pair.iter().zip(std::iter::once(a).chain(b)) {
                match result {
                    Ok(body) => {
                        self.bodies.insert((*path).into(), body);
                    }
                    Err(e) if reader.repo.platform.blocked(&e) => return Err(e),
                    Err(_) => continue,
                }
            }
        }
        for row in requests {
            let p = text(row, "path");
            let find = text(row, "find");
            let n = row["line"].as_u64().unwrap_or(1) as usize;
            if !self.bodies.contains_key(p) {
                continue;
            }
            let search = if find.is_empty() {
                words.to_vec()
            } else {
                vec![find.to_lowercase()]
            };
            if n > 1 || !find.is_empty() {
                // An explicit line or selected symbol takes priority over generic keywords.
                self.extract(p, find, n);
            } else if !self.excerpts.iter().any(|e| e["path"] == p) {
                self.extract(p, "", 1);
            }
            let body = &self.bodies[p];
            if let Some(line) = match_line(body, &search, &self.excerpts, p) {
                self.extract(p, "", line);
            } else {
                self.extract(p, find, n);
            }
        }
        self.search_loaded(words);
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fallback_uses_full_tree_and_searches_inside_long_source() {
        let mut paths = (0..400)
            .map(|i| format!("src/file{i}.rs"))
            .collect::<BTreeSet<_>>();
        paths.insert("core/engine/compositor.rs".into());
        let mut e = Evidence::default();
        let plan = json!({"read":[],"search":["compositor"]});
        let requests = e.requests(&paths, &json!({}), &plan, 1, &keywords(&plan));
        assert_eq!(requests[0]["path"], "core/engine/compositor.rs");
        let path = "src/file1.rs";
        e.bodies.insert(
            path.into(),
            format!("{}fn export_video() {{}}", "// filler\n".repeat(350)),
        );
        e.extract(path, "", 1);
        e.search_loaded(&hints(&json!({"question":"视频导出是怎么实现的？"})));
        assert!(e
            .excerpts
            .iter()
            .any(|s| text(s, "source").contains("351: fn export_video")));
    }
    #[test]
    fn paths_are_unambiguous_and_are_selected_from_allowed_set_only() {
        let paths = BTreeSet::from([
            "src/main.rs".into(),
            "tests/main.rs".into(),
            "src/video.rs".into(),
        ]);
        assert_eq!(resolve_path(&paths, "main.rs"), None);
        assert_eq!(resolve_path(&paths, "./VIDEO.rs"), Some("src/video.rs"));
        assert_eq!(resolve_path(&paths, "../video.rs"), None);
        assert_eq!(resolve_path(&paths, ".env"), None);
    }
}
