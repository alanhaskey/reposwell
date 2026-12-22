//! Turn model claims into verifiable, source-linked points. Do not assign evidence by guessing.
use super::*;

impl Evidence {
    // Numeric excerpt handles keep the model from having to reproduce paths exactly.
    // Older path+line responses remain valid, but must also match one visible excerpt.
    fn reference(&self, repo: Repo<'_>, sha: &str, c: &Value) -> Result<Value, String> {
        let invalid = "回答引用超出已读范围";
        let number = |v: &Value| {
            v.as_u64()
                .or_else(|| v.as_str()?.parse::<u64>().ok())
                .and_then(|n| usize::try_from(n).ok())
        };
        let id = if c.is_object() { &c["id"] } else { c };
        let snippet = if id.is_null() {
            None
        } else {
            Some(
                self.excerpts
                    .get(number(id).and_then(|n| n.checked_sub(1)).ok_or(invalid)?)
                    .ok_or(invalid)?,
            )
        };
        let path = snippet.map(|r| text(r, "path")).unwrap_or(text(c, "path"));
        if !text(c, "path").is_empty() && text(c, "path") != path {
            return Err(invalid.into());
        }
        let body = self.bodies.get(path).ok_or(invalid)?;
        let line = number(&c["line"]).or_else(|| number(&c["start"]));
        let (line, end) = if let Some(line) = line {
            (
                line,
                if c["end"].is_null() {
                    line
                } else {
                    number(&c["end"]).ok_or(invalid)?
                },
            )
        } else {
            if !c["line"].is_null() || !c["start"].is_null() || !c["end"].is_null() {
                return Err(invalid.into());
            }
            // If the model supplies only an ID, present the exact excerpt, never
            // pretend an arbitrary first line substantiates the answer.
            let s = snippet.ok_or(invalid)?;
            (
                number(&s["line"]).ok_or(invalid)?,
                number(&s["end"]).ok_or(invalid)?,
            )
        };
        let covers = |r: &Value| {
            r["path"] == path
                && number(&r["line"]).is_some_and(|n| n <= line)
                && number(&r["end"]).is_some_and(|n| n >= end)
        };
        if line == 0
            || end < line
            || !snippet.map_or_else(|| self.excerpts.iter().any(covers), covers)
        {
            return Err(invalid.into());
        }
        let quote = body
            .lines()
            .skip(line - 1)
            .take(end - line + 1)
            .map(|s| clip(s, 350))
            .collect::<Vec<_>>()
            .join("\n");
        if quote.trim().is_empty()
            || quote
                .lines()
                .all(|l| l.trim().is_empty() || l == "[已隐藏敏感内容]")
        {
            return Err(invalid.into());
        }
        Ok(
            json!({"path":path,"line":line,"end":end,"quote":quote,"url":source_link(repo,sha,path,line,end)}),
        )
    }
    pub(super) fn finish(&self, repo: Repo<'_>, sha: &str, v: &Value) -> Result<Value, String> {
        let raw = text(v, "answer").trim();
        if raw.is_empty() && array(&v["points"]).is_empty() {
            return Err("模型未返回有效回答".into());
        }
        let markers = regex::Regex::new(r"\[(\d+)\]").unwrap();
        let mut citations = Vec::new();
        let mut partial = matches!(v["status"].as_str(), Some("partial" | "insufficient"));
        let mut answer = raw.to_owned();
        if let Some(points) = v["points"].as_array().filter(|a| !a.is_empty()) {
            // A malformed point must not invalidate other independently supported facts.
            let mut lines = Vec::new();
            for point in points.iter().take(12) {
                let claim = markers.replace_all(text(point, "text"), "");
                let claim = claim.trim();
                let Ok(citation) = self.reference(repo, sha, point) else {
                    partial = true;
                    continue;
                };
                if claim.is_empty() {
                    partial = true;
                    continue;
                }
                let idx = if let Some(i) = citations.iter().position(|c| *c == citation) {
                    i + 1
                } else {
                    citations.push(citation);
                    citations.len()
                };
                lines.push(format!("{claim} [{idx}]"));
            }
            answer = lines.join("\n\n");
        } else if !array(&v["citations"]).is_empty() {
            for c in array(&v["citations"]).iter().take(16) {
                citations.push(self.reference(repo, sha, c)?);
            }
        } else {
            // If no separate array was emitted, [n] explicitly identifies excerpt n.
            let mut ids = Vec::new();
            for m in markers.captures_iter(raw) {
                let n = m[1].parse::<usize>().map_err(|_| "引用编号异常")?;
                if !ids.contains(&n) {
                    ids.push(n);
                    citations.push(self.reference(repo, sha, &json!(n))?);
                }
            }
            answer = markers
                .replace_all(raw, |m: &regex::Captures<'_>| {
                    format!(
                        "[{}]",
                        ids.iter()
                            .position(|&n| Some(n) == m[1].parse().ok())
                            .unwrap()
                            + 1
                    )
                })
                .into_owned();
        }
        if citations.is_empty() || (v["status"] == "insufficient" && array(&v["points"]).is_empty())
        {
            return Ok(self.gap(repo, sha, &Value::Null));
        }
        if markers
            .captures_iter(&answer)
            .any(|m| !matches!(m[1].parse::<usize>(),Ok(n) if (1..=citations.len()).contains(&n)))
        {
            return Err("引用编号异常".into());
        }
        let missing = text(v, "missing").trim();
        if !missing.is_empty() {
            partial = true;
            answer.push_str(&format!(
                "\n\n尚未确认：{}",
                clip(&markers.replace_all(missing, ""), 240)
            ));
        }
        Ok(
            json!({"answer":answer,"status":if partial{"partial"}else{"grounded"},"citations":citations,"files":self.bodies.keys().collect::<Vec<_>>(),"revision":sha}),
        )
    }
    // Surface matching source locations even if the model could not justify a claim.
    // This is an index of exact matches, not a fabricated answer or a success event.
    pub(super) fn gap(&self, repo: Repo<'_>, sha: &str, context: &Value) -> Value {
        let mut hits = Vec::new();
        let words = retrieval::hints(context);
        for e in &self.excerpts {
            let path = text(e, "path");
            let start = e["line"].as_u64().unwrap_or(1);
            for (i, s) in text(e, "source").lines().enumerate() {
                let Some((_, code)) = s.split_once(": ") else {
                    continue;
                };
                if code.contains("[已隐藏敏感内容]") {
                    continue;
                }
                let lower = code.to_lowercase();
                let Some(term) = words
                    .iter()
                    .filter(|w| w.chars().count() >= 3 && lower.contains(*w))
                    .max_by_key(|w| w.len())
                else {
                    continue;
                };
                let n = start + i as u64;
                let rank = usize::from(!is_document(path)) * 2
                    + usize::from(
                        lower.contains("fn ")
                            || lower.contains("class ")
                            || lower.contains("function "),
                    );
                hits.push((std::cmp::Reverse(rank), path, n, term, e));
            }
        }
        hits.sort_by_key(|(rank, _, _, _, _)| *rank);
        let mut seen = BTreeSet::new();
        let mut links = Vec::new();
        let mut locations = Vec::new();
        for (_, path, line, term, e) in hits {
            if !seen.insert(path) {
                continue;
            }
            let range = json!({"id":e["id"],"line":line.saturating_sub(1).max(e["line"].as_u64().unwrap()),"end":(line+2).min(e["end"].as_u64().unwrap())});
            if let Ok(c) = self.reference(repo, sha, &range) {
                links.push(c);
                locations.push(format!(
                    "{path} 第 {line} 行出现了「{}」 [{}]",
                    clip(term, 40),
                    links.len()
                ));
                if links.len() == 2 {
                    break;
                }
            }
        }
        let files = self.bodies.keys().collect::<Vec<_>>();
        let answer = if !locations.is_empty() {
            format!(
                "还不能确认结论。可以先核对这些匹配位置：\n{}",
                locations.join("\n")
            )
        } else if files.is_empty() {
            "没有成功读取可用正文，无法判断。".into()
        } else {
            let names = files
                .iter()
                .take(3)
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join("、");
            let reason = if files.iter().all(|p| is_document(p)) {
                "只有文档或配置信息，无法核实实现。"
            } else {
                "没有找到足以支持结论的原文。"
            };
            format!(
                "查阅了 {names}{}。{reason}",
                if files.len() > 3 {
                    format!(" 等 {} 个文件", files.len())
                } else {
                    String::new()
                }
            )
        };
        json!({"answer":answer,"status":"insufficient","citations":links,"files":files,"revision":sha})
    }
}
