import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * 前端冒烟测试：用最小 DOM 垫片把 app.js 真跑一遍。
 *
 * 存在理由很具体——「页面空白」的根因通常是渲染期抛错，而这类错误只有真跑才看得见。
 * 静态资源全 200 并不能证明页面有内容。
 */

class FakeNode {
  readonly nodeType = 1;
  tagName: string;
  children: unknown[] = [];
  className = '';
  attrs: Record<string, string> = {};
  listeners: Record<string, ((e: unknown) => void)[]> = {};
  href = '';

  constructor(tag: string) {
    this.tagName = tag;
  }

  append(...kids: unknown[]): void {
    for (const kid of kids) {
      if (kid === null || kid === undefined || kid === false) continue;
      this.children.push(typeof kid === 'string' ? { text: kid } : kid);
    }
  }

  replaceChildren(...kids: unknown[]): void {
    this.children = [];
    this.append(...kids);
  }

  set textContent(v: string) {
    this.children = [{ text: String(v) }];
  }

  get textContent(): string {
    return this.children.map((c) => (c as { text?: string }).text ?? '').join('');
  }

  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }

  addEventListener(type: string, fn: (e: unknown) => void): void {
    (this.listeners[type] ??= []).push(fn);
  }

  /** 递归取出全部文本，用于断言「页面上确实有字」。 */
  collectText(): string {
    return this.children
      .map((c) => {
        const node = c as FakeNode & { text?: string };
        return node.text !== undefined && node.tagName === undefined ? node.text : node.collectText?.() ?? '';
      })
      .join(' ');
  }
}

const nodes: Record<string, FakeNode> = {
  '#stage': new FakeNode('main'),
  '#meta': new FakeNode('footer'),
  '#dot': new FakeNode('span'),
  '#search': new FakeNode('form'),
  '#q': new FakeNode('input'),
};
(nodes['#q'] as FakeNode & { value: string }).value = '';

const gallery: FakeNode[] = [];

const fakeDocument = {
  querySelector: (sel: string) => nodes[sel] ?? null,
  createElement: (tag: string) => {
    const n = new FakeNode(tag);
    gallery.push(n);
    return n;
  },
  createTextNode: (text: string) => ({ text }),
};

const RECENT = {
  items: [
    { fullName: 'honojs/hono', oneLiner: '面向边缘的极简 Web 框架', verdict: 'worth', confidence: 0.8, at: new Date().toISOString() },
    { fullName: 'tj/co', oneLiner: '旧式异步流程控制', verdict: 'skip', confidence: 0.85, at: new Date().toISOString() },
  ],
};

const VIEW = {
  profile: {
    schemaVersion: 'profile/1',
    subject: {
      fullName: 'honojs/hono',
      defaultBranch: 'main',
      headSha: 'abcdef1234567',
      htmlUrl: 'https://github.com/honojs/hono',
    },
    fetchedAt: new Date().toISOString(),
    quality: { readmeBytes: 3600, readmePath: 'README.md', readmeLang: 'en', hasZhReadme: false },
    health: {
      stars: 33002,
      forks: 1492,
      openIssues: 92,
      contributors: 387,
      commitPerWeek90: 12.7,
      starsPerDay30: 4.1,
      releaseCadenceDays: 4.7,
    },
    license: { spdx: 'MIT', risk: 'none', reason: 'MIT 宽松许可证。' },
    facts: { description: 'Web framework', topics: ['typescript'], language: 'TypeScript', sizeKb: 900 },
  },
  brief: {
    schemaVersion: 'brief/1',
    provenance: { status: 'ok', promptVersion: 'p', model: 'deepseek', generatedAt: new Date().toISOString(), cacheHit: false, latencyMs: 1234 },
    content: {
      identity: { oneLiner: '面向边缘运行时的极简 Web 框架', kind: 'framework', problemsSolved: ['a'], notFor: ['需要全栈脚手架'] },
      capabilities: [{ name: '多运行时', detail: '跑遍 Workers/Deno/Bun', citations: [0] }],
      stack: { languages: ['TypeScript'] },
      adoption: { entryCost: 'low', docsQuality: 'rich', breakingChangeRisk: 'medium' },
      alternatives: [{ name: 'Express', whenBetter: '需要成熟中间件生态时' }],
      verdict: { label: 'worth', reason: '部署验证充分', bestFor: '要上边缘函数的团队' },
      warnings: ['中间件生态较小'],
      citations: [{ id: 0, kind: 'readme', ref: 'README.md#L12-L40', quote: 'works on Workers' }],
      confidence: 0.8,
    },
  },
  readme: { path: 'README.md', text: '# hono', lang: 'en' },
  skipReason: null,
  notes: [],
};

const calls: string[] = [];
(globalThis as Record<string, unknown>)['document'] = fakeDocument;
(globalThis as Record<string, unknown>)['location'] = { href: 'http://127.0.0.1:8787/' };
(globalThis as Record<string, unknown>)['history'] = { replaceState: () => {} };
(globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
  calls.push(url);
  const body = url.includes('/recent') ? RECENT : VIEW;
  return { ok: true, status: 200, json: async () => body };
};

const flush = () => new Promise((r) => setTimeout(r, 10));

test('前端：首屏空态必须有内容，不许是一张白纸', async () => {
  // 用 URL 形式动态导入：app.js 是浏览器脚本、无类型声明，字面量导入会让 tsc 要求 .d.ts
  await import(new URL('../public/app.js', import.meta.url).href);
  await flush();
  await flush();

  const stage = nodes['#stage']!;
  assert.ok(stage.children.length > 0, '首屏 stage 为空——用户看到的就是空白页');
  assert.ok(calls.some((u) => u.includes('/api/v1/recent')), '首屏应当拉取最近解析记录');
  assert.match(stage.collectText(), /honojs\/hono/, '空态应展示真实仓库，而不是提示文案');
});

test('前端：输入非法目标时不发请求，直接给出可读提示', async () => {
  const form = nodes['#search']!;
  const input = nodes['#q']! as FakeNode & { value: string };
  input.value = 'mac';
  const before = calls.length;

  for (const fn of form.listeners['submit'] ?? []) fn({ preventDefault: () => {} });
  await flush();

  assert.equal(calls.length, before, '输入不含 owner/repo 时不应发起网络请求');
  assert.match(nodes['#stage']!.collectText(), /owner\/repo/);
});
