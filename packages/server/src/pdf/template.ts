/**
 * 报告模板：RepoView → 一份可打印的 HTML 文档。
 *
 * 纯函数，不碰网络与浏览器，方便单测。所有排版规则集中在 CSS 里，
 * 因为最终由 Chrome 的打印引擎渲染——它支持的 CSS 就是我们的能力边界。
 *
 * 三个必须做对的点（不做就会一眼显得不专业）：
 *   1. 标题不与正文分离（break-after: avoid）
 *   2. 代码块、表格行不跨页（break-inside: avoid）
 *   3. 中文用可嵌入的字体（STHeiti），不能用 PingFang——可变字体导不进 PDF
 */
import type { RepoView } from '@ga/core';
import { renderMarkdown } from './markdown.ts';

export type PdfMode = 'concise' | 'full';

export interface TemplateOptions {
  mode: PdfMode;
  imageResolver?: (src: string) => string | null;
  generatedAt?: Date;
}

export interface TocEntry {
  level: number;
  text: string;
  id: string;
}

const KIND_TEXT: Record<string, string> = {
  framework: '框架',
  library: '库',
  cli: '命令行',
  app: '应用',
  template: '模板',
  dataset: '数据集',
  spec: '规范',
  plugin: '插件',
  other: '其他',
};

const ENTRY_TEXT: Record<string, string> = { low: '低', medium: '中', high: '高' };
const DOCS_TEXT: Record<string, string> = { thin: '单薄', ok: '一般', rich: '详尽' };
const RISK_TEXT: Record<string, string> = { low: '低', medium: '中', high: '高' };
const VERDICT_TEXT: Record<string, string> = { worth: '值得用', watch: '观望', skip: '不建议' };

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 正文排版：先转义，再把 `xxx` 渲染成行内代码。
 * 模型写判断理由时常带反引号（`gh`、`lazygit`），直接 esc 会原样显示出来。
 */
function fmt(text: string): string {
  return esc(text).replace(/`([^`]+)`/g, '<code>$1</code>');
}

function num(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString('zh-CN');
}

function day(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const d = new Date(t);
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function daysAgo(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const d = Math.max(0, Math.round((Date.now() - t) / 86_400_000));
  return d === 0 ? '今天' : `${d} 天前`;
}

const CSS = `
@page { size: A4; }

:root {
  --ink: #16161a;
  --dim: #55555c;
  --faint: #8b8b93;
  --line: #e4e2dd;
  --accent: #1f5fd0;
  --worth: #0d7a4a;
  --watch: #9a5a00;
  --skip: #b42318;
  --code-bg: #f7f7f5;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  font-family: "STHeiti", "Heiti SC", "Songti SC", sans-serif;
  font-size: 10.5pt;
  line-height: 1.8;
  color: var(--ink);
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

h2, h3 { break-after: avoid; page-break-after: avoid; }

h2 {
  font-size: 15pt;
  line-height: 1.4;
  margin: 20pt 0 9pt;
  padding-bottom: 4pt;
  border-bottom: 1.5pt solid var(--ink);
}

h3 { font-size: 11.5pt; margin: 13pt 0 5pt; }

p { margin: 0 0 8pt; orphans: 3; widows: 3; text-align: justify; }

ul, ol { margin: 0 0 9pt; padding-left: 18pt; }
li { margin-bottom: 3pt; orphans: 2; widows: 2; }

strong { font-weight: bold; }
a { color: var(--accent); text-decoration: none; }

pre {
  background: var(--code-bg);
  border: 1pt solid var(--line);
  border-radius: 3pt;
  padding: 8pt 10pt;
  margin: 0 0 10pt;
  font-family: "Menlo", "SF Mono", monospace;
  font-size: 8.5pt;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
  break-inside: avoid;
  page-break-inside: avoid;
}

code {
  font-family: "Menlo", "SF Mono", monospace;
  font-size: 9pt;
  background: var(--code-bg);
  padding: 0.5pt 3pt;
  border-radius: 2pt;
}

pre code { background: none; padding: 0; font-size: inherit; }

blockquote {
  margin: 0 0 10pt;
  padding: 4pt 0 4pt 10pt;
  border-left: 2pt solid var(--line);
  color: var(--dim);
}

hr { border: 0; border-top: 1pt solid var(--line); margin: 14pt 0; }

table { width: 100%; border-collapse: collapse; margin: 0 0 12pt; font-size: 9.5pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
th, td { border-bottom: 0.75pt solid var(--line); padding: 4pt 6pt; text-align: left; vertical-align: top; }
th { font-weight: bold; border-bottom: 1pt solid var(--ink); }

.md-img { max-width: 100%; height: auto; }
.md-table { margin-top: 6pt; }

/* ── 封面 ─────────────────────────────────────────── */
.cover {
  /* 页边距由打印参数统一给（25/22/22/22mm），这里只负责撑满可打印高度 */
  min-height: 232mm;
  padding-top: 10mm;
  display: flex;
  flex-direction: column;
  break-after: page;
  page-break-after: always;
}

.cover-kicker {
  font-size: 9pt;
  letter-spacing: 0.22em;
  color: var(--faint);
  margin-bottom: 14mm;
}

.cover-title {
  font-size: 27pt;
  line-height: 1.28;
  font-weight: bold;
  margin: 0 0 7mm;
  word-break: break-word;
}

.cover-oneliner {
  font-size: 12.5pt;
  line-height: 1.75;
  color: var(--dim);
  margin: 0 0 10mm;
  max-width: 140mm;
}

.cover-verdict {
  display: inline-block;
  align-self: flex-start;
  font-size: 10pt;
  padding: 3pt 12pt;
  border-radius: 3pt;
  border: 1pt solid currentColor;
  margin-bottom: 12mm;
}

.cover-verdict.is-worth { color: var(--worth); }
.cover-verdict.is-watch { color: var(--watch); }
.cover-verdict.is-skip { color: var(--skip); }

.cover-stats {
  display: flex;
  gap: 12mm;
  padding: 6mm 0;
  border-top: 1pt solid var(--line);
  border-bottom: 1pt solid var(--line);
  margin-bottom: 10mm;
}

.cover-stat { }
.cover-stat .k { font-size: 8.5pt; color: var(--faint); display: block; margin-bottom: 1mm; }
.cover-stat .v { font-size: 13pt; font-variant-numeric: tabular-nums; }

.cover-foot { margin-top: auto; font-size: 8.5pt; line-height: 1.85; color: var(--faint); }
.cover-foot a { color: var(--faint); word-break: break-all; }

/* ── 封面内的目录 ─────────────────────────────────── */
.cover-toc {
  list-style: none;
  counter-reset: toc;
  padding: 0;
  margin: 0 0 10mm;
  column-count: 2;
  column-gap: 10mm;
}

.cover-toc li {
  counter-increment: toc;
  font-size: 9.5pt;
  line-height: 2;
  color: var(--dim);
  break-inside: avoid;
}

.cover-toc li::before {
  content: counter(toc) ". ";
  color: var(--faint);
  font-variant-numeric: tabular-nums;
}

.cover-toc a { color: var(--dim); }

/* ── 正文块 ───────────────────────────────────────── */
.summary-lead {
  font-size: 11pt;
  line-height: 1.95;
  margin-bottom: 12pt;
}

.verdict-box {
  border: 1pt solid var(--line);
  border-left: 3pt solid var(--ink);
  border-radius: 3pt;
  padding: 9pt 12pt;
  margin-bottom: 10pt;
  break-inside: avoid;
}

.verdict-box.is-worth { border-left-color: var(--worth); }
.verdict-box.is-watch { border-left-color: var(--watch); }
.verdict-box.is-skip { border-left-color: var(--skip); }

.verdict-label { font-size: 12pt; font-weight: bold; margin-bottom: 4pt; }
.verdict-reason { margin: 0; }

.kv { margin: 0 0 10pt; }
.kv-row { display: flex; gap: 10pt; padding: 3pt 0; border-bottom: 0.75pt solid var(--line); }
.kv-k { width: 24mm; flex: 0 0 auto; color: var(--faint); font-size: 9.5pt; }
.kv-v { flex: 1; }

.cap { break-inside: avoid; margin-bottom: 7pt; }
.cap-name { font-weight: bold; }
.cap-detail { color: var(--dim); }

.tag-list { margin: 0 0 8pt; }
.tag {
  display: inline-block;
  font-size: 8.5pt;
  border: 0.75pt solid var(--line);
  border-radius: 2pt;
  padding: 1pt 6pt;
  margin: 0 4pt 4pt 0;
  color: var(--dim);
}

.digest-item { break-inside: avoid; margin-bottom: 7pt; }
.digest-head { font-weight: bold; }
.digest-important::after {
  content: "重点";
  font-size: 7.5pt;
  color: var(--Accent, #1f5fd0);
  border: 0.75pt solid currentColor;
  border-radius: 2pt;
  padding: 0 3pt;
  margin-left: 5pt;
  font-weight: normal;
}

.note {
  font-size: 8.5pt;
  color: var(--faint);
  line-height: 1.8;
  border-top: 1pt solid var(--line);
  padding-top: 6pt;
  margin-top: 18pt;
}

.muted { color: var(--faint); }

/* README 原文区：英文段落左对齐（两端对齐会给英文挤出难看的词间距），
   标题降一档，避免和正文的一级章节抢层级 */
.readme-body p { text-align: left; }
.readme-body h2 {
  font-size: 12.5pt;
  border-bottom: 0;
  padding-bottom: 0;
  margin: 16pt 0 6pt;
}
.readme-body h3 { font-size: 11pt; margin: 12pt 0 5pt; }
.readme-body img { margin: 4pt 0 10pt; }
`;

function cover(view: RepoView, generatedAt: Date, toc: TocEntry[]): string {
  const { profile, brief } = view;
  const label = brief?.content.verdict.label;
  const verdictText = label ? VERDICT_TEXT[label] ?? label : null;

  const stats = [
    ['Star', num(profile.health.stars)],
    ['Fork', num(profile.health.forks)],
    ['提交/周', String(profile.health.commitPerWeek90)],
    ['许可证', profile.license?.spdx ?? '—'],
  ];

  return `<section class="cover">
  <div class="cover-kicker">项目解析报告</div>
  <h1 class="cover-title">${esc(profile.subject.fullName)}</h1>
  <p class="cover-oneliner">${esc(brief?.content.identity.oneLiner ?? profile.facts.description ?? '（暂无描述）')}</p>
  ${verdictText ? `<div class="cover-verdict is-${label}">${esc(verdictText)}</div>` : ''}
  <div class="cover-stats">
    ${stats.map(([k, v]) => `<div class="cover-stat"><span class="k">${esc(k!)}</span><span class="v">${esc(v!)}</span></div>`).join('')}
  </div>
  ${toc.length > 0
    ? `<ol class="cover-toc">${toc.filter((t) => t.level <= 2).map((t) => `<li><a href="#${t.id}">${esc(t.text)}</a></li>`).join('')}</ol>`
    : ''}
  <div class="cover-foot">
    <div>生成时间：${esc(day(generatedAt.toISOString()))}　·　基于提交 <code>${esc(profile.subject.headSha.slice(0, 10))}</code></div>
    <div>${esc(profile.subject.htmlUrl)}</div>
    <div>本报告基于该提交时的仓库内容生成，后续变化不会自动反映。客观指标由程序计算，判断结论由模型生成并经过证据校验。</div>
  </div>
</section>`;
}

export function buildReportHtml(view: RepoView, opts: TemplateOptions): { html: string; toc: TocEntry[] } {
  const generatedAt = opts.generatedAt ?? new Date();
  const { profile, brief, readme } = view;
  const toc: TocEntry[] = [];
  const body: string[] = [];

  let sectionNo = 0;
  const heading = (text: string, id: string, level = 2): string => {
    if (level === 2) sectionNo += 1;
    toc.push({ level, text, id });
    return level === 2
      ? `<h2 id="${id}"><span class="muted">${sectionNo}.</span> ${esc(text)}</h2>`
      : `<h3 id="${id}">${esc(text)}</h3>`;
  };

  // 1 项目介绍
  const summary = brief?.content.identity.summary;
  const about = brief?.content.identity.about ?? profile.facts.description;
  if (summary || about) {
    body.push(heading('项目介绍', 'sec-intro'));
    if (summary) body.push(`<p class="summary-lead">${esc(summary)}</p>`);
    if (about && about !== summary) body.push(`<p class="muted">${esc(about)}</p>`);
  }

  // 2 判断
  if (brief) {
    const v = brief.content.verdict;
    body.push(heading('判断', 'sec-verdict'));
    body.push(`<div class="verdict-box is-${v.label}">
      <div class="verdict-label">${esc(VERDICT_TEXT[v.label] ?? v.label)}</div>
      <p class="verdict-reason">${fmt(v.reason)}</p>
    </div>`);

    const rows: string[] = [];
    if (v.bestFor) rows.push(`<div class="kv-row"><div class="kv-k">最适合</div><div class="kv-v">${fmt(v.bestFor)}</div></div>`);
    if (brief.content.identity.notFor.length > 0) {
      rows.push(`<div class="kv-row"><div class="kv-k">不适合</div><div class="kv-v">${brief.content.identity.notFor.map((x) => fmt(x)).join('；')}</div></div>`);
    }
    const a = brief.content.adoption;
    rows.push(`<div class="kv-row"><div class="kv-k">上手成本</div><div class="kv-v">${esc(ENTRY_TEXT[a.entryCost] ?? a.entryCost)}${a.entryWhy ? `　${fmt(a.entryWhy)}` : ''}</div></div>`);
    rows.push(`<div class="kv-row"><div class="kv-k">文档质量</div><div class="kv-v">${esc(DOCS_TEXT[a.docsQuality] ?? a.docsQuality)}</div></div>`);
    rows.push(`<div class="kv-row"><div class="kv-k">变更风险</div><div class="kv-v">${esc(RISK_TEXT[a.breakingChangeRisk] ?? a.breakingChangeRisk)}</div></div>`);
    body.push(`<div class="kv">${rows.join('')}</div>`);

    if (brief.content.warnings.length > 0) {
      body.push(`<h3>需要注意</h3><ul>${brief.content.warnings.map((w) => `<li>${fmt(w)}</li>`).join('')}</ul>`);
    }
  }

  // 3 能力
  const caps = brief?.content.capabilities ?? [];
  if (caps.length > 0) {
    body.push(heading('能做什么', 'sec-capabilities'));
    for (const c of caps) {
      body.push(`<div class="cap"><span class="cap-name">${fmt(c.name)}</span>　<span class="cap-detail">${fmt(c.detail)}</span></div>`);
    }
  }

  // 4 同类项目
  const alts = brief?.content.alternatives ?? [];
  if (alts.length > 0) {
    body.push(heading('同类项目', 'sec-alternatives'));
    body.push(`<table><thead><tr><th style="width:30%">项目</th><th>什么情况下更合适</th></tr></thead><tbody>
      ${alts.map((x) => `<tr><td>${x.repo ? `<a href="https://github.com/${esc(x.repo)}">${esc(x.repo)}</a>` : esc(x.name)}</td><td>${fmt(x.whenBetter)}</td></tr>`).join('')}
    </tbody></table>`);
  }

  // 5 客观指标
  body.push(heading('客观指标', 'sec-facts'));
  body.push(`<table><tbody>
    <tr><td style="width:32%">Star / Fork / Watch</td><td>${num(profile.health.stars)} / ${num(profile.health.forks)} / ${num(profile.health.watchers)}</td></tr>
    <tr><td>提交频率（近 90 天）</td><td>${profile.health.commitPerWeek90} 次/周</td></tr>
    <tr><td>贡献者</td><td>${num(profile.health.contributors)}</td></tr>
    <tr><td>待处理 Issue</td><td>${num(profile.health.openIssues)}</td></tr>
    <tr><td>发版间隔</td><td>${profile.health.releaseCadenceDays === null || profile.health.releaseCadenceDays === undefined ? '—' : `${profile.health.releaseCadenceDays} 天`}</td></tr>
    <tr><td>创建 / 最近更新</td><td>${day(profile.health.createdAt)} / ${day(profile.health.pushedAt)}（${daysAgo(profile.health.pushedAt)}）</td></tr>
    <tr><td>主语言</td><td>${esc(profile.facts.language ?? '—')}</td></tr>
    <tr><td>许可证</td><td>${esc(profile.license?.spdx ?? '—')}${profile.license?.summary ? `　<span class="muted">${esc(profile.license.summary)}</span>` : ''}</td></tr>
  </tbody></table>`);

  const topics = profile.facts.topics ?? [];
  if (topics.length > 0) {
    body.push(`<div class="tag-list">${topics.slice(0, 14).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>`);
  }

  // 6 README 导读
  const sections = readme?.digest?.sections ?? [];
  if (sections.length > 0) {
    body.push(heading('README 导读', 'sec-digest'));
    body.push(`<p class="muted">按原文顺序逐节给出中文导语，正文见${opts.mode === 'full' ? '后附原文' : '仓库 README'}。</p>`);
    for (const s of sections) {
      body.push(`<div class="digest-item${s.important ? ' digest-important' : ''}">
        <div class="digest-head">${esc(s.heading)}</div>
        <div>${fmt(s.digest)}</div>
      </div>`);
    }
  }

  // 7 原文（仅完整版）
  if (opts.mode === 'full' && readme?.text) {
    body.push(heading('README 原文', 'sec-readme'));
    body.push('<div class="readme-body">');
    body.push(
      renderMarkdown(readme.text, {
        headingShift: 1,
        ...(opts.imageResolver ? { resolveImage: opts.imageResolver } : {}),
        onHeading: (level, text, id) => toc.push({ level: Math.max(3, level), text, id }),
      }),
    );
    body.push('</div>');
  }

  // 数据说明
  body.push(`<div class="note">
    数据来源：GitHub API 抓取的仓库元信息${
      brief ? `；判断由 ${esc(brief.provenance.model ?? '模型')} 生成，经证据引用校验` : ''
    }。${brief ? `模型自评置信度 ${brief.content.confidence.toFixed(2)}。` : ''}
    本报告生成于 ${esc(day(generatedAt.toISOString()))}，反映提交 <code>${esc(profile.subject.headSha.slice(0, 10))}</code> 时的仓库状态。
  </div>`);

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(profile.subject.fullName)} · 项目解析报告</title>
<style>${CSS}</style>
</head>
<body>
${cover(view, generatedAt, toc)}
<main>
${body.join('\n')}
</main>
</body>
</html>`;

  return { html, toc };
}
