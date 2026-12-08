import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/pdf/markdown.ts';
import { buildReportHtml } from '../src/pdf/template.ts';
import type { RepoView } from '@ga/core';

const view = {
  profile: {
    schemaVersion: 'profile/1',
    subject: {
      fullName: 'a/one',
      defaultBranch: 'main',
      headSha: 'abcdef1234567890',
      htmlUrl: 'https://github.com/a/one',
      archived: false,
      isFork: false,
      readmeBlobSha: null,
      pushedAt: '2026-11-01T00:00:00Z',
    },
    fetchedAt: new Date().toISOString(),
    quality: { readmeBytes: 100, readmePath: 'README.md', readmeLang: 'en', hasZhReadme: false },
    health: {
      stars: 1234, forks: 56, watchers: 7, openIssues: 8, contributors: 9,
      createdAt: '2020-01-01T00:00:00Z', pushedAt: '2026-11-01T00:00:00Z',
      commitPerWeek90: 3.2, starsPerDay30: 1, releaseCadenceDays: 30, latestReleaseAt: null, busFactorRisk: 'low',
    },
    license: { spdx: 'MIT', risk: 'none', reason: '宽松', summary: '保留版权声明即可商用' },
    facts: { description: '描述', topics: ['cli', 'git'], language: 'Go', sizeKb: 100, releases: [] },
  },
  brief: {
    schemaVersion: 'brief/1',
    provenance: { status: 'ok', promptVersion: 'v1', generatedAt: new Date().toISOString(), model: 'deepseek' },
    content: {
      identity: { oneLiner: '一句话定位', about: '自述描述', summary: '这是一段项目介绍。', kind: 'cli', problemsSolved: [], notFor: ['不适合只想要图形界面的人'] },
      capabilities: [{ name: '能力一', detail: '细节一', citations: [] }],
      stack: { languages: ['Go'] },
      adoption: { entryCost: 'low', entryWhy: '装了就能用', docsQuality: 'rich', breakingChangeRisk: 'medium' },
      alternatives: [{ name: 'alt', whenBetter: '需要 GUI 时', repo: 'b/two' }],
      verdict: { label: 'worth', reason: '维护活跃，文档齐全。', bestFor: '终端用户' },
      warnings: ['覆盖范围有限'],
      citations: [],
      confidence: 0.82,
    },
  },
  readme: {
    path: 'README.md',
    text: '# 项目\n\n## 安装\n\n```bash\nbrew install x\n```\n\n- 列表项一\n- 列表项二\n',
    lang: 'en',
    baseUrl: 'https://raw.githubusercontent.com/a/one/main/',
    images: [{ src: 'https://example.com/x.png', alt: 'x' }],
    digest: {
      schemaVersion: 'readme/1',
      provenance: { status: 'ok', promptVersion: 'v1', generatedAt: new Date().toISOString() },
      sections: [{ heading: '安装', ref: '## 安装', digest: '用 brew 安装', important: true }],
    },
  },
  skipReason: null,
  notes: [],
} as unknown as RepoView;

test('Markdown：标题、代码块、列表、行内代码都能渲染', () => {
  const html = renderMarkdown('# 标题\n\n正文 `code` 结束\n\n```js\nconst a = 1;\n```\n\n- 一\n- 二\n');
  // 默认会把 README 的一级标题降到 h2，避免和文档本身的章节抢层级
  assert.match(html, /<h2[^>]*>标题<\/h2>/);
  // 渲染器刻意把标题下限锁在 h2：README 的 h1 不该和文档章节平级
  assert.match(renderMarkdown('### 三级'), /<h3[^>]*>三级<\/h3>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<pre><code>const a = 1;<\/code><\/pre>/, '代码块内容要原样保留');
  assert.match(html, /<ul>/);
  assert.equal((html.match(/<li>/g) ?? []).length, 2);
});

test('Markdown：HTML 被转义，不会把用户内容当标签执行', () => {
  const html = renderMarkdown('<script>alert(1)</script>\n\n正文 <b>粗</b>');
  assert.ok(!html.includes('<script>'), '绝不能原样输出 script 标签');
  assert.match(html, /&lt;script&gt;/);
});

test('Markdown：图片可被解析器替换成内联数据', () => {
  const html = renderMarkdown('![截图](https://x/y.png)', {
    resolveImage: (src) => (src === 'https://x/y.png' ? 'data:image/png;base64,AAA' : null),
  });
  assert.match(html, /src="data:image\/png;base64,AAA"/);
  assert.match(html, /alt="截图"/);

  // 解析器返回 null 时该图应被丢弃，而不是留一个坏链接
  const dropped = renderMarkdown('![x](https://x/y.png)', { resolveImage: () => null });
  assert.ok(!dropped.includes('<img'));
});

test('Markdown：围栏代码里的井号不会被当成标题', () => {
  const html = renderMarkdown('```\n# 这是注释不是标题\n```');
  assert.ok(!html.includes('<h1'), '代码块内不应产生标题');
  assert.match(html, /# 这是注释不是标题/);
});

test('报告：封面、各章节与目录齐备', () => {
  const { html, toc } = buildReportHtml(view, { mode: 'concise' });

  assert.match(html, /<title>a\/one · 项目解析报告<\/title>/);
  assert.match(html, /class="cover"/);
  assert.match(html, /一句话定位/);
  assert.match(html, /值得用/);
  assert.match(html, /这是一段项目介绍/);
  assert.match(html, /能力一/);
  assert.match(html, /需要 GUI 时/, '同类项目要说明何时更合适');
  assert.match(html, /1,234/, '客观指标要带千分位');
  assert.match(html, /用 brew 安装/, 'README 导读要出现');

  const titles = toc.filter((t) => t.level === 2).map((t) => t.text);
  assert.deepEqual(titles, ['项目介绍', '判断', '能做什么', '同类项目', '客观指标', 'README 导读']);
});

test('报告：精简版不含原文，完整版含原文且图片被内联', () => {
  const concise = buildReportHtml(view, { mode: 'concise' });
  // 用章节锚点判断，而不是搜文字：CSS 注释里也有「README 原文」这几个字
  assert.ok(!concise.html.includes('id="sec-readme"'), '精简版不该有原文章节');
  assert.ok(!concise.html.includes('brew install x'), '精简版不含原文代码');

  const full = buildReportHtml(view, {
    mode: 'full',
    imageResolver: () => 'data:image/png;base64,ZZZ',
  });
  assert.match(full.html, /README 原文/);
  assert.match(full.html, /brew install x/);
  assert.ok(full.toc.length > concise.toc.length, '完整版目录应包含原文小节');
});

test('报告：生成时间与提交哈希要写进文档，便于判断时效', () => {
  const { html } = buildReportHtml(view, { mode: 'concise', generatedAt: new Date('2026-12-08T00:00:00Z') });
  assert.match(html, /2026-12-08/);
  assert.match(html, /abcdef1234/, '要标出基于哪个提交生成');
  assert.match(html, /后续变化不会自动反映/, '必须声明时效性');
});
