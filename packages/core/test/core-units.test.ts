import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectReadmeLang, normalizeReadme, splitSections, stripNoise } from '../src/normalize/readme.ts';
import { commitPerWeek90, releaseCadenceDays, starsPerDay30 } from '../src/health/compute.ts';
import { assessBusFactor, assessLicense, licenseSummary } from '../src/rules/license.ts';
import { lintChinese } from '../src/rules/chinese.ts';
import { resolveTarget } from '../src/github/resolve.ts';

const README = `# Widget

[![build](https://img.shields.io/badge/build-pass-green)](https://ci.example.com)

一个组件工具箱，提供表单与布局组件。

## Install

\`\`\`bash
npm i widget
\`\`\`

## Limitations

不支持 IE11；SSR 需自行处理水合。

## Contributing

提交 PR 前请跑 make test。
`;

test('normalize：段落与原文逐行一一对应（引用可核的前提）', () => {
  const lines = README.split('\n');
  for (const section of splitSections(README)) {
    // 不变式是「行数对齐、每行内容取自同一行原文」，不是文本相等——正文会被清洗。
    const expected = lines.slice(section.startLine - 1, section.endLine).map(stripNoise).join('\n');
    assert.equal(
      section.text,
      expected,
      `L${section.startLine}-L${section.endLine} 与原文行不对齐，行号已漂移`,
    );
  }
});

test('normalize：行号在清洗后不发生偏移', () => {
  const nav = normalizeReadme('README.md', README);
  const lines = README.split('\n');
  for (const e of nav.evidence) {
    const m = /#L(\d+)-L(\d+)$/.exec(e.ref);
    assert.ok(m, `ref 格式异常：${e.ref}`);
    const [start, end] = [Number(m![1]), Number(m![2])];
    assert.ok(start >= 1 && end <= lines.length && start <= end, `行号越界：${e.ref}`);
  }
});

test('normalize：徽章与图片被抹掉，正文文字保留', () => {
  assert.equal(stripNoise('[![build](https://img.shields.io/x.svg)](https://ci)').trim(), '');
  assert.equal(stripNoise('见 [文档](https://example.com/docs) 了解'), '见 文档 了解');
  assert.equal(stripNoise('普通文本  '), '普通文本');
});

test('normalize：超长 README 截断时优先保住「局限」，先丢贡献指南', () => {
  const filler = 'Lorem ipsum dolor sit amet. '.repeat(400); // 每段约 11k 字符
  const long = [
    '# Big',
    '简介段落。',
    '## Install',
    filler,
    '## 局限',
    '仅支持现代浏览器。',
    '## Contributing',
    filler,
    '## Changelog',
    filler,
  ].join('\n');

  const nav = normalizeReadme('README.md', long, { charBudget: 5000, sectionChars: 5000 });
  assert.equal(nav.truncated, true, '超过预算应当触发截断');
  const keptHeadings = nav.sections.filter((s) => s.kept).map((s) => s.heading);
  assert.ok(keptHeadings.includes('局限'), `高价值段被丢弃：${keptHeadings.join(',')}`);
  assert.ok(!keptHeadings.includes('Contributing'), '低价值段不应优先保留');
});

test('normalize：中文识别', () => {
  assert.equal(detectReadmeLang('README.md', '这是一个中文项目，提供组件工具箱。'), 'zh');
  assert.equal(detectReadmeLang('README.md', 'A tiny toolkit for building widgets.'), 'en');
  assert.equal(detectReadmeLang('README.zh-CN.md', 'English text'), 'zh', '文件名带 zh 应以文件名为准');
});

test('health：提交频率取最后 13 周', () => {
  const weeks = [...Array(52)].map((_, i) => (i >= 39 ? 10 : 0));
  assert.equal(commitPerWeek90(weeks), 10);
  assert.equal(commitPerWeek90(null), null);
  assert.equal(commitPerWeek90([]), null);
});

test('health：发版间隔取中位数，不足两个版本返回 null', () => {
  const days = 86_400_000;
  const base = Date.parse('2026-01-01T00:00:00Z');
  const releases = [0, 10, 20].map((d) => ({ publishedAt: new Date(base + d * days).toISOString() }));
  assert.equal(releaseCadenceDays(releases), 10);
  assert.equal(releaseCadenceDays([releases[0]!]), null);
  assert.equal(releaseCadenceDays([]), null);
});

test('health：星标增速没有历史快照时必须为 null，不许估算', () => {
  assert.equal(starsPerDay30(1000, null), null);
  const now = Date.parse('2026-02-01T00:00:00Z');
  const recent = { stars: 900, takenAt: new Date(now - 2 * 86_400_000).toISOString() };
  assert.equal(starsPerDay30(1000, recent, now), null, '间隔不足 7 天噪声太大，应拒绝');
  const month = { stars: 900, takenAt: new Date(now - 30 * 86_400_000).toISOString() };
  assert.equal(starsPerDay30(1000, month, now), 3.33);
});

test('license：宽松/传染/未声明三档判定', () => {
  assert.equal(assessLicense('MIT').risk, 'none');
  assert.equal(assessLicense('AGPL-3.0').risk, 'caution');
  assert.equal(assessLicense(null).risk, 'high');
  assert.equal(assessLicense('NOASSERTION').risk, 'high');
});

test('license：贡献者缺失时巴士系数为 unknown，不硬凑', () => {
  assert.equal(assessBusFactor(null, 5).busFactorRisk, 'unknown');
  assert.equal(assessBusFactor(1, 5).busFactorRisk, 'high');
  assert.equal(assessBusFactor(5, 5).busFactorRisk, 'medium');
  assert.equal(assessBusFactor(50, 5).busFactorRisk, 'low');
});

test('resolve：接受 owner/repo 与 URL 变体，拒绝模糊输入', () => {
  assert.deepEqual(resolveTarget('honojs/hono'), { owner: 'honojs', name: 'hono' });
  assert.deepEqual(resolveTarget('https://github.com/honojs/hono'), { owner: 'honojs', name: 'hono' });
  assert.deepEqual(resolveTarget('https://github.com/honojs/hono/tree/main/src'), {
    owner: 'honojs',
    name: 'hono',
  });
  assert.deepEqual(resolveTarget('github.com/honojs/hono.git'), { owner: 'honojs', name: 'hono' });
  assert.throws(() => resolveTarget('react 状态管理'), /无法识别目标/);
  assert.throws(() => resolveTarget(''), /目标为空/);
});

test('中文纯度：通用名词混英文会被指出，专有名词与缩写放过', () => {
  const bad = lintChinese('基于 Web Standards 的轻量 Web framework，可在任何 JS runtime 运行');
  const terms = bad.map((h) => h.term.toLowerCase());
  assert.ok(terms.includes('framework'), 'framework 应被指出');
  assert.ok(terms.includes('runtime'), 'runtime 应被指出');

  const good = lintChinese('基于网页标准的轻量框架，可运行在任意 JavaScript 运行时上');
  assert.deepEqual(good, [], '全中文句子不应误报');

  // API / CLI / LLM 这类缩写是中文技术写作的常用词，不报
  assert.deepEqual(lintChinese('提供 API 与 CLI，支持 LLM 接入'), []);
});

test('许可说明：覆盖常见协议，未知协议不瞎编', () => {
  assert.match(licenseSummary('MIT'), /保留版权声明/);
  assert.match(licenseSummary('AGPL-3.0'), /网络服务/);
  assert.match(licenseSummary('Apache-2.0'), /专利/);
  assert.match(licenseSummary(null), /保留所有权利/);
  assert.match(licenseSummary('NOASSERTION'), /保留所有权利/);
  assert.match(licenseSummary('WTFPL-9.9'), /人工确认/);
});
