import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * 前端冒烟测试：用最小 DOM 垫片把 app.js 真跑一遍。
 *
 * 存在理由很具体——「页面空白」的根因通常是渲染期抛错，而这类错误只有真跑才看得见。
 * 静态资源全 200 并不能证明页面上有字。
 */

class FakeNode {
  readonly nodeType = 1;
  tagName: string;
  children: unknown[] = [];
  className = '';
  attrs: Record<string, string> = {};
  listeners: Record<string, ((e: unknown) => void)[]> = {};
  href = '';
  hidden = false;
  value = '';
  dataset: Record<string, string> = {};
  /** 假 DOM 也要支持 classList，否则 nav 高亮这类纯样式状态永远测不到 */
  private classes = new Set<string>();

  constructor(tag: string) {
    this.tagName = tag;
  }

  get classList() {
    const set = this.classes;
    return {
      add: (...cs: string[]) => cs.forEach((c) => set.add(c)),
      remove: (...cs: string[]) => cs.forEach((c) => set.delete(c)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (set.has(c)) set.delete(c);
          else set.add(c);
          return;
        }
        if (force) set.add(c);
        else set.delete(c);
      },
      contains: (c: string) => set.has(c),
    };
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

  focus(): void {}
  select(): void {}
  blur(): void {}

  collectText(): string {
    return this.children
      .map((c) => {
        const node = c as { text?: string; collectText?: () => string; tagName?: string };
        if (node.tagName === undefined) return node.text ?? '';
        return node.collectText?.() ?? '';
      })
      .join(' ');
  }
}

// 每次 import app.js 的测试模拟独立浏览器标签页，不共享 Node 的会话存储。
Object.defineProperty(globalThis, 'sessionStorage', {
  configurable: true, value: { getItem: () => null, setItem: () => {} },
});

const nodes = new Map<string, FakeNode>();
function node(sel: string): FakeNode {
  let n = nodes.get(sel);
  if (!n) {
    n = new FakeNode(sel.replace(/[#.]/g, '') || 'div');
    nodes.set(sel, n);
  }
  return n;
}

/** 顶部页签：真实页面里由 index.html 静态渲染，这里按同样结构造出来，
 *  否则 updateNav 在测试里永远是空转，页签高亮类 bug 永远测不到。 */
const NAV_MODES = ['taste', 'repo', 'trending', 'radar', 'stars', 'bookmarks'];
const navNodes: FakeNode[] = NAV_MODES.map((mode) => {
  const n = new FakeNode('button');
  n.className = mode === 'repo' ? 'nav-item active' : 'nav-item';
  n.dataset['mode'] = mode;
  if (mode === 'repo') n.classList.add('active');
  return n;
});

const fakeDocument = {
  // 未声明的选择器也返回节点，避免 DOM 改版就把测试打挂
  querySelector: (sel: string) => node(sel),
  querySelectorAll: (sel: string) => (sel === '.nav-item' ? navNodes : []),
  createElement: (tag: string) => new FakeNode(tag),
  createTextNode: (text: string) => ({ text }),
  createDocumentFragment: () => new FakeNode('#fragment'),
  body: new FakeNode('body'),
  activeElement: null,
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
      archived: false,
      isFork: false,
    },
    fetchedAt: new Date().toISOString(),
    quality: { readmeBytes: 3600, readmePath: 'README.md', readmeLang: 'en', hasZhReadme: false },
    health: {
      stars: 33002,
      forks: 1492,
      openIssues: 92,
      contributors: 387,
      createdAt: '2024-01-01T00:00:00Z',
      pushedAt: '2026-11-01T00:00:00Z',
      commitPerWeek90: 12.7,
      starsPerDay30: 4.1,
      releaseCadenceDays: 4.7,
    },
    license: { spdx: 'MIT', risk: 'none', reason: 'MIT 宽松许可证。' },
    facts: {
      description: 'Web framework',
      topics: ['typescript'],
      language: 'TypeScript',
      sizeKb: 900,
      releases: [
        {
          tag: 'v4.13.19',
          publishedAt: new Date().toISOString(),
          assets: [
            { name: 'LiteStats-1.4.0.dmg', sizeKb: 3096, downloadUrl: 'https://example.com/a.dmg' },
            { name: 'SHA256SUMS.txt', sizeKb: 1, downloadUrl: 'https://example.com/b.txt' },
          ],
        },
      ],
    },
  },
  brief: {
    schemaVersion: 'brief/1',
    provenance: {
      status: 'ok',
      promptVersion: 'p',
      model: 'deepseek',
      generatedAt: new Date().toISOString(),
      cacheHit: false,
      latencyMs: 1234,
      tokensIn: 3000,
      tokensOut: 1200,
    },
    content: {
      identity: {
        oneLiner: '面向边缘运行时的极简网页框架',
        about: '构建于网页标准之上的轻量框架',
        summary: 'Hono 是面向边缘运行时的轻量网页框架，一套代码可跑在 Cloudflare Workers、Deno、Bun 与 Node 上。'
          + '它提供快速路由与内置中间件，安装后即可开始写接口，不需要额外构建步骤。',
        kind: 'framework',
        problemsSolved: ['a'],
        notFor: ['需要全栈脚手架'],
      },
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
  readme: {
    path: 'README.md',
    lang: 'en',
    baseUrl: 'https://raw.githubusercontent.com/honojs/hono/abc/',
    images: [{ src: 'https://raw.githubusercontent.com/honojs/hono/abc/docs/a.png', alt: '路由示意' }],
    text: '# hono\n\n## Quick Start\n\n```bash\nnpm create hono\n```\n',
    digest: {
      schemaVersion: 'readme/1',
      provenance: { status: 'ok', promptVersion: 'r2', generatedAt: new Date().toISOString(), tokensIn: 800, tokensOut: 200, cacheHit: false },
      sections: [
        { heading: 'Quick Start', ref: 'README.md#L40-L47', digest: '仅给出一条脚手架命令。', important: true },
        { heading: 'Features', ref: 'README.md#L1-L33', digest: '列出路由、轻量、多运行时等特性。', important: false },
      ],
    },
  },
  skipReason: null,
  notes: [],
};

const seen: string[] = [];

/** 下一次 SSE 完成时返回哪份数据。不同用例要能换，否则会串数据。 */
let nextView: unknown = VIEW;

class FakeEventSource {
  static all: FakeEventSource[] = [];
  listeners: Record<string, ((e: { data: string }) => void)[]> = {};
  closed = false;
  onerror: ((e: unknown) => void) | null = null;
  url: string;

  constructor(url: string, auto = true) {
    this.url = url;
    if (!auto) return;
    FakeEventSource.all.push(this);
    setTimeout(() => {
      this.emit('stage', { stage: 'fetch' });
      this.emit('stage', { stage: 'analyze' });
      this.emit('done', nextView);
    }, 0);
  }

  addEventListener(type: string, fn: (e: { data: string }) => void): void {
    (this.listeners[type] ??= []).push(fn);
  }

  emit(type: string, data: unknown): void {
    for (const fn of this.listeners[type] ?? []) fn({ data: JSON.stringify(data) });
  }

  close(): void {
    this.closed = true;
  }
}

(globalThis as Record<string, unknown>)['document'] = fakeDocument;
(globalThis as Record<string, unknown>)['location'] = { href: 'http://127.0.0.1:8787/' };
(globalThis as Record<string, unknown>)['history'] = {
  pushState: (_s: unknown, _t: string, _u: unknown) => {},
  replaceState: () => {},
};
(globalThis as Record<string, unknown>)['EventSource'] = FakeEventSource;
(globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
  seen.push(String(url));
  const body = String(url).includes('/recent') ? RECENT : VIEW;
  return { ok: true, status: 200, json: async () => body };
};

const flush = () => new Promise((r) => setTimeout(r, 20));

test('前端：首屏为空态，不擅自打开任何仓库', async () => {
  await import(new URL('../public/app.js', import.meta.url).href);
  await flush();
  await flush();

  const stageText = node('#stage').collectText();
  assert.ok(stageText.length > 0, '首屏为空态，但必须有提示文字而不是白纸');
  assert.match(stageText, /owner\/repo/, '空态应提示可输入 owner/repo');
  assert.equal(
    FakeEventSource.all.length,
    0,
    '没有指定仓库时不应自动解析任何仓库（用户没选，就不替他选）',
  );
  assert.ok(seen.some((u) => u.includes('/recent')), '仍应预取最近查看，供搜索框聚焦时使用');
});

test('前端：仅有关键词时，回车检索但不擅自解析仓库', async () => {
  const before = FakeEventSource.all.length;
  const input = node('#q');
  input.value = 'mac';

  for (const fn of node('#search').listeners['submit'] ?? []) fn({ preventDefault: () => {} });
  await flush();

  assert.equal(FakeEventSource.all.length, before, '输入不含 owner/repo 时不应发起解析');
  assert.ok(seen.some((url) => url.includes('/search?q=mac')));
  assert.match(node('#stage').collectText(), /owner\/repo/);
});


const TRENDING = {
  period: 'daily',
  language: '',
  batchAt: new Date().toISOString(),
  previousAt: new Date(Date.now() - 86400000).toISOString(),
  items: [
    {
      rank: 1,
      fullName: 'elementalsouls/Claude-BugHunter',
      description: 'A skill bundle',
      tagline: 'Claude Code 漏洞挖掘技能包，供安全测试者',
      primaryLanguage: 'Python',
      stars: 14505,
      forks: 1710,
      starsPeriod: 1622,
      change: 'new',
      prevRank: null,
    },
    {
      rank: 2,
      fullName: 'obra/superpowers',
      description: 'agent skills',
      tagline: '智能体技能框架与开发方法论',
      primaryLanguage: 'TypeScript',
      stars: 9000,
      forks: 700,
      starsPeriod: 890,
      change: 'up',
      prevRank: 5,
    },
  ],
  dropped: [{ fullName: 'gone/repo', prevRank: 7 }],
  notes: [],
};

test('前端：趋势视图渲染名次、中文一句话与差分摘要', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?view=trending';

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const body = String(url).includes('/trending') ? TRENDING : RECENT;
    return { ok: true, status: 200, json: async () => body };
  };

  // 用不同的 specifier 重新执行模块（模块缓存按 URL 命中）
  await import(`${new URL('../public/app.js', import.meta.url).href}?trending=1`);
  await flush();
  await flush();

  const text = node('#stage').collectText();
  assert.match(text, /Claude-BugHunter/, '趋势行必须渲染');
  assert.match(text, /漏洞挖掘技能包/, '中文一句话必须渲染');
  assert.match(text, /新进 1/, '差分摘要应统计新进数');
  assert.match(text, /掉出 1/, '掉出条目应被统计');
});


const VIEW_ZH = {
  profile: {
    ...VIEW.profile,
    subject: { ...VIEW.profile.subject, fullName: 'tj/commander.js', htmlUrl: 'https://github.com/tj/commander.js' },
    quality: { readmeBytes: 27832, readmePath: 'Readme.zh-CN.md', readmeLang: 'zh', hasZhReadme: true },
    license: { spdx: 'MIT', risk: 'none', reason: 'MIT 宽松许可证。', summary: '最宽松：保留版权声明即可商用。' },
  },
  brief: VIEW.brief,
  readme: {
    path: 'Readme.zh-CN.md',
    lang: 'zh',
    baseUrl: 'https://raw.githubusercontent.com/tj/commander.js/abc/',
    images: [],
    text: '# Commander.js 中文文档\n\n一个命令行接口的完整解决方案。\n',
    digest: {
      schemaVersion: 'readme/1',
      provenance: { status: 'ok', promptVersion: 'r2', generatedAt: new Date().toISOString(), tokensIn: 800, tokensOut: 200, cacheHit: false },
      sections: [{ heading: '安装', ref: null, digest: '一行 npm 安装命令。', important: true }],
    },
  },
  skipReason: null,
  notes: ['另有中文译本 Readme_zh-CN.md，可能滞后于主 README'],
};

test('前端：中文 README 也要被导读（不再因为语言而跳过）', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=tj/commander.js';

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const body = String(url).includes('/recent') ? RECENT : VIEW_ZH;
    return { ok: true, status: 200, json: async () => body };
  };
  nextView = VIEW_ZH;

  await import(`${new URL('../public/app.js', import.meta.url).href}?zh=1`);
  await flush();
  await flush();

  const text = node('#stage').collectText();
  assert.match(text, /一行 npm 安装命令/, '中文 README 同样要生成章节目录');
  assert.match(text, /必看/, '关键章节应标注');
  assert.match(text, /一个命令行接口的完整解决方案/, '原文仍可展开查看');
});


const INBOX = {
  unread: 3,
  items: [
    {
      id: 1,
      created_at: new Date().toISOString(),
      kind: 'new_entrant',
      period: 'daily',
      full_name: 'elementalsouls/Claude-BugHunter',
      rank: 2,
      stars_period: 500,
      tagline: '漏洞挖掘技能包，供安全测试者',
      score: 700,
      read_at: null,
    },
  ],
};

test('前端：有未读提醒时铃铛显示角标，展开后能看到条目', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/inbox/read')) return { ok: true, status: 200, json: async () => ({ marked: 3 }) };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => INBOX };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?inbox=1`);
  await flush();
  await flush();

  const count = node('#bell-count');
  assert.equal(count.hidden, false, '有未读时角标必须可见');
  assert.equal(count.textContent, '3', `角标应显示未读数，实际「${count.textContent}」`);

  const bell = node('#bell');
  for (const fn of bell.listeners['click'] ?? []) fn({ stopPropagation: () => {} });
  await flush();

  const inboxText = node('#inbox').collectText();
  assert.match(inboxText, /Claude-BugHunter/, '展开后应列出提醒条目');
  assert.match(inboxText, /新进榜/, '提醒类型应中文化');
  assert.match(inboxText, /漏洞挖掘技能包/, '应带中文一句话');
});


test('前端：聚焦空输入显示最近查看，输入后转为搜索结果', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  const SEARCH = {
    items: [
      { fullName: 'imgproxy/imgproxy', description: 'Fast image proxy', language: 'Go', stars: 9000, topics: [] },
    ],
  };

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/search')) return { ok: true, status: 200, json: async () => SEARCH };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?focus=1`);
  await flush();
  await flush();

  const input = node('#q');
  input.value = '';

  // 聚焦空输入 → 最近查看
  for (const fn of input.listeners['focus'] ?? []) fn({});
  const suggest = node('#suggest');
  assert.equal(suggest.hidden, false, '聚焦空输入时应弹出候选');
  assert.match(suggest.collectText(), /最近查看/, '应标明这是最近查看');
  assert.match(suggest.collectText(), /honojs\/hono/, '应列出最近解析过的仓库');

  // 输入文字 → 转为搜索结果
  input.value = 'imgproxy';
  for (const fn of input.listeners['input'] ?? []) fn({});
  await new Promise((r) => setTimeout(r, 400));

  const after = node('#suggest').collectText();
  assert.match(after, /搜索结果/, '输入后应切换为搜索结果');
  assert.match(after, /imgproxy\/imgproxy/, '应展示搜索候选');

  // 清空 → 回到最近查看
  input.value = '';
  for (const fn of input.listeners['input'] ?? []) fn({});
  assert.match(node('#suggest').collectText(), /最近查看/, '清空后应回到最近查看');
});


test('前端：当前仓库放进占位符，输入框保持为空', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?placeholder=1`);
  await flush();
  await flush();

  const input = node('#q');
  assert.equal(input.value, '', '打开仓库后输入框应为空，否则想搜别的得先删除');
  assert.match(
    String((input as unknown as { placeholder?: string }).placeholder ?? ''),
    /honojs\/hono/,
    '当前仓库应显示为占位符',
  );
});


test('前端：输入后立刻显示加载态，结果回来才替换', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  // 用对象持有回调：直接声明 let 会被 TS 的控制流分析判定为永远为 null
  const gate: { release?: () => void } = {};
  const pending = new Promise<void>((r) => { gate.release = r; });

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/search')) {
      await pending; // 故意挂着，模拟慢网络
      return { ok: true, status: 200, json: async () => ({ items: [
        { fullName: 'imgproxy/imgproxy', description: 'Fast image proxy', language: 'Go', stars: 9000, topics: [] },
      ] }) };
    }
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?loading=1`);
  await flush();
  await flush();

  const input = node('#q');
  input.value = 'imgproxy';
  for (const fn of input.listeners['input'] ?? []) fn({});

  // 防抖 260ms 后应已进入加载态，而结果还没回来
  await new Promise((r) => setTimeout(r, 420));
  const loadingText = node('#suggest').collectText();
  assert.equal(node('#suggest').hidden, false, '请求进行中就必须有下拉，不能一片空白');
  assert.match(loadingText, /搜索中/, `应显示加载态，实际：${loadingText.slice(0, 60)}`);

  // 放行请求 → 结果替换加载态
  gate.release?.();
  await new Promise((r) => setTimeout(r, 60));
  const doneText = node('#suggest').collectText();
  assert.match(doneText, /搜索结果/, '结果回来后应切换为结果列表');
  assert.match(doneText, /imgproxy\/imgproxy/);
});


test('前端：标星切换后星数当场 ±1，不靠重新加载', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';

  // 用个位数星数，才能看出 ±1 到底有没有生效（33k +1 依然是 33.0k，证明不了什么）
  const smallView = {
    ...VIEW,
    starred: false,
    profile: { ...VIEW.profile, health: { ...VIEW.profile.health, stars: 5 } },
  };
  nextView = smallView;

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string, init?: { method?: string }) => {
    const u = String(url);
    if (u.includes('/api/v1/stars/') && init?.method === 'PUT') {
      return { ok: true, status: 200, json: async () => ({ ok: true, starred: true }) };
    }
    if (u.includes('/api/v1/stars')) {
      return { ok: true, status: 200, json: async () => ({ writeEnabled: true, items: [] }) };
    }
    if (u.includes('/health')) return { ok: true, status: 200, json: async () => ({ starWriteEnabled: true }) };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => smallView };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?star=1`);
  await flush();
  await flush();

  const before = node('#stage').collectText();
  assert.match(before, /\b5\b/, `初始应显示 5 星，实际片段：${before.slice(0, 90)}`);

  // 点 Star 按钮
  const clickable = (function find(n: unknown): ((e: unknown) => void) | null {
    const node = n as { className?: string; children?: unknown[]; listeners?: Record<string, ((e: unknown) => void)[]> };
    if (String(node.className ?? '').includes('star-btn')) return node.listeners?.['click']?.[0] ?? null;
    for (const child of node.children ?? []) {
      const hit = find(child);
      if (hit) return hit;
    }
    return null;
  })(node('#stage'));

  assert.ok(clickable, '应当能定位到 Star 按钮');
  clickable({});
  await new Promise((r) => setTimeout(r, 60));

  const after = node('#stage').collectText();
  assert.match(after, /\b6\b/, `标星成功后星数应立刻变成 6，实际：${after.slice(0, 90)}`);
  assert.match(after, /★/, '按钮状态应切换为已标星');
});


test('前端：文件区按目录层级展开，而不是一把平铺', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  const TREE = {
    ref: 'main',
    truncated: false,
    total: 5,
    entries: [
      { path: 'src', type: 'dir', size: null },
      { path: 'src/index.ts', type: 'file', size: 2048 },
      { path: 'src/router', type: 'dir', size: null },
      { path: 'src/router/trie.ts', type: 'file', size: 4096 },
      { path: 'README.md', type: 'file', size: 3600 },
    ],
  };

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/tree')) return { ok: true, status: 200, json: async () => TREE };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?tree=1`);
  await flush();
  await flush();

  const treeText = node('#stage').collectText();
  // 顶层目录默认展开，二级目录默认折叠——仓库大时全展开会瞬间刷出上千行
  assert.match(treeText, /▾ ?src/, '顶层目录默认展开（带 ▾）');
  assert.match(treeText, /\bindex\.ts\b/, '已展开目录下的文件应可见（树里只显示文件名）');
  assert.match(treeText, /▸ ?router/, '二级目录默认折叠（带 ▸，只显示目录名）');
  assert.ok(!/trie\.ts/.test(treeText), '折叠目录里的文件不应直接出现');
  assert.match(treeText, /README\.md/, '顶层文件应可见');
});


test('前端：发布产物的体积会进位到 MB/GB，而不是一律显示 KB', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?size=1`);
  await flush();
  await flush();

  const text = node('#stage').collectText();
  assert.match(text, /3 MB/, `3096KB 应显示为 3 MB，实际：${text.slice(0, 200)}`);
  assert.match(text, /1 KB/, '1KB 应显示为 1 KB');
  assert.doesNotMatch(text, /3096KB/, '不应再出现未进位的 KB 原值');
});


test('前端：译文模式下标题仍保留原文锚点，目录照样能跳', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  // 译文把 Quick Start 翻成了「快速开始」，但锚点必须还原成原文标题
  const TRANSLATED = '# hono\n\n## 快速开始\n\n```bash\nnpm create hono\n```\n';

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string, init?: { method?: string }) => {
    const u = String(url);
    if (u.includes('/translate')) return { ok: true, status: 200, json: async () => ({ text: TRANSLATED, cached: false }) };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?alias=1`);
  await flush();
  await flush();

  const headings = collectHeadings(node('#stage'));
  assert.ok(headings.includes('Quick Start'), `原文标题应作为锚点保留，实际：${JSON.stringify(headings)}`);

  // 点击「译成中文」
  const translateBtn = findButtonByClass(node('#stage'), 'translate-btn');
  assert.ok(translateBtn, '应存在翻译按钮');
  translateBtn({ preventDefault() {}, stopPropagation() {} });
  await flush();
  await flush();

  const after = node('#stage').collectText();
  assert.match(after, /快速开始/, '应显示译文标题');

  const headingsAfter = collectHeadings(node('#stage'));
  assert.ok(
    headingsAfter.includes('Quick Start'),
    `译文模式下锚点仍应是原文标题，否则目录跳不动。实际：${JSON.stringify(headingsAfter)}`,
  );
});

function walk(node: unknown, visit: (n: any) => void): void {
  const n = node as { children?: unknown[] };
  visit(n);
  for (const child of n.children ?? []) walk(child, visit);
}

function collectInputValues(root: unknown): string[] {
  const out: string[] = [];
  walk(root, (n) => {
    const v = n?.attrs?.value;
    if (typeof v === 'string' && v !== '') out.push(v);
  });
  return out;
}

function collectHeadings(root: unknown): string[] {
  const out: string[] = [];
  walk(root, (n) => {
    const h = n?.dataset?.heading;
    if (typeof h === 'string') out.push(h);
  });
  return out;
}

function findButtonByClass(root: unknown, cls: string): ((e: unknown) => void) | null {
  let hit: ((e: unknown) => void) | null = null;
  walk(root, (n) => {
    if (hit) return;
    if (String(n?.className ?? '').includes(cls)) hit = n.listeners?.['click']?.[0] ?? null;
  });
  return hit;
}


test('前端：底栏显示本次消耗的 token，且不再显示模型/prompt 版本', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?tokens=1`);
  await flush();
  await flush();

  const metaText = node('#meta').collectText();
  assert.match(metaText, /5,200 tokens/, `底栏应显示 3000+1200+800+200=5200 tokens，实际：${metaText}`);
  assert.doesNotMatch(metaText, /brief-v/, '不应再显示 prompt 版本');
  assert.doesNotMatch(metaText, /deepseek/, '不应再显示模型名');
});

test('前端：设置页渲染模型、GitHub、用量三块，密钥不回显明文', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?view=settings';

  const SETTINGS = {
    llm: {
      model: 'deepseek-chat',
      modelFast: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
      keyConfigured: true,
      keyMasked: 'sk-1…abcd',
      origins: { apiKey: 'env', model: 'env', baseUrl: 'env' },
    },
    github: { tokenConfigured: true, tokenMasked: 'ghp_…wxyz', origin: 'env' },
    allowWrite: true,
  };
  const USAGE = {
    total: { calls: 12, tokensIn: 9000, tokensOut: 3000, tokens: 12000 },
    today: { calls: 3, tokens: 2000 },
    byTask: [{ task: 'analysis', calls: 2, tokens: 8000 }],
    byModel: [{ model: 'deepseek-chat', calls: 12, tokens: 12000 }],
    byDay: [{ day: '2026-11-20', tokens: 1000 }, { day: '2026-11-21', tokens: 2000 }],
  };

  const STORAGE = {
    tables: [
      { table: 'briefs', rows: 31 },
      { table: 'trend_snapshots', rows: 264 },
    ],
    lastMaintenanceAt: new Date().toISOString(),
  };

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/settings')) return { ok: true, status: 200, json: async () => SETTINGS };
    if (u.includes('/usage')) return { ok: true, status: 200, json: async () => USAGE };
    if (u.includes('/storage')) return { ok: true, status: 200, json: async () => STORAGE };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?settings=1`);
  await flush();
  await flush();

  const text = node('#stage').collectText();
  assert.match(text, /模型/, `应有模型配置块，实际：${text.slice(0, 300)}`);
  assert.match(text, /GitHub/, '应有 GitHub 配置块');
  assert.match(text, /用量/, '应有用量块');
  // 模型名在 <input value> 里，不在文本节点中，所以要读属性而不是 collectText
  const values = collectInputValues(node('#stage'));
  assert.ok(values.includes('deepseek-chat'), `应回填主模型，实际：${JSON.stringify(values)}`);
  assert.ok(values.includes('deepseek-flash'), '应回填快模型');
  assert.match(text, /12,000/, '应显示累计 token');
  assert.match(text, /解析/, '应按任务归类');
  assert.match(text, /trend_snapshots/, '应显示数据表行数');
  assert.doesNotMatch(text, /sk-[a-zA-Z0-9]{20,}/, '绝不能把完整密钥渲染出来');
});


test('前端：档案生成后仓库有新提交时给出过期提示', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';

  const old = new Date(Date.now() - 10 * 86400000).toISOString();
  const fresh = {
    ...VIEW,
    profile: {
      ...VIEW.profile,
      subject: { ...VIEW.profile.subject, pushedAt: new Date().toISOString() },
    },
    brief: {
      ...VIEW.brief,
      provenance: { ...VIEW.brief.provenance, generatedAt: old },
    },
  };
  nextView = fresh;

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => fresh };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?stale=1`);
  await flush();
  await flush();

  const text = node('#stage').collectText();
  assert.match(text, /档案生成于 10 天前/, `应提示档案过期，实际：${text.slice(0, 160)}`);
  assert.match(text, /重新解析/, '应给出重新解析入口');
});

test('前端：档案比提交更新时不显示过期提示（避免误报）', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';

  const current = {
    ...VIEW,
    profile: {
      ...VIEW.profile,
      subject: { ...VIEW.profile.subject, pushedAt: new Date(Date.now() - 5 * 86400000).toISOString() },
    },
    brief: {
      ...VIEW.brief,
      provenance: { ...VIEW.brief.provenance, generatedAt: new Date().toISOString() },
    },
  };
  nextView = current;

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => current };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?stale=0`);
  await flush();
  await flush();

  assert.doesNotMatch(node('#stage').collectText(), /档案生成于/, '刚解析过不该误报过期');
});


test('前端：点开集合立即出现加载态，而不是原样留在网格上', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?view=trending';

  const COLLECTIONS = {
    source: 'cache',
    fetchedAt: new Date().toISOString(),
    items: [
      { slug: 'game-engines', name: 'Game Engines', description: '引擎合集', avatar: null },
      { slug: 'learn-to-code', name: 'Learn to Code', description: '入门资源', avatar: null },
    ],
  };

  // 集合详情故意挂起，模拟慢网络
  const gate: { release?: () => void } = {};
  const pending = new Promise<void>((r) => { gate.release = r; });

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/collections/game-engines')) {
      await pending;
      return { ok: true, status: 200, json: async () => ({ slug: 'game-engines', source: 'fresh', items: [
        { fullName: 'godotengine/godot', description: '游戏引擎', language: 'C++', stars: 120504, tagline: '跨平台游戏引擎' },
      ] }) };
    }
    if (u.includes('/collections')) return { ok: true, status: 200, json: async () => COLLECTIONS };
    if (u.includes('/trending')) return { ok: true, status: 200, json: async () => ({ ...TRENDING, items: [] }) };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?coll=1`);
  await flush();

  // 切到「探索」
  const seg = findButtonByText(node('#stage'), '探索');
  assert.ok(seg, '应有「探索」模式按钮');
  seg({});
  await flush();
  await flush();

  const gridText = node('#stage').collectText();
  assert.match(gridText, /Game Engines/, '应先显示集合网格');

  // 点第一个集合
  const item = findButtonByClass(node('#stage'), 'grid-item');
  assert.ok(item, '应有集合卡片');
  item({});
  await flush();

  const loadingText = node('#stage').collectText();
  assert.match(loadingText, /加载 game-engines/, `点开后应立刻显示加载态，实际：${loadingText.slice(0, 120)}`);
  assert.doesNotMatch(loadingText, /Learn to Code/, '加载中不应继续展示集合网格');

  // 放行 → 展示仓库
  gate.release?.();
  await flush();
  await flush();

  const doneText = node('#stage').collectText();
  assert.match(doneText, /godotengine\/godot/, '结果应替换加载态');
  assert.match(doneText, /跨平台游戏引擎/);
});

function navButtons(): any[] {
  return navNodes;
}

function findButtonByText(root: unknown, text: string): ((e: unknown) => void) | null {
  let hit: ((e: unknown) => void) | null = null;
  walk(root, (n) => {
    if (hit) return;
    if (String(n?.className ?? '').includes('nav-item') || String(n?.className ?? '').includes('seg')) {
      /* noop */
    }
    const inner = typeof n?.collectText === 'function' ? n.collectText() : '';
    if (inner.trim() === text && n?.listeners?.['click']) hit = n.listeners['click'][0];
  });
  return hit;
}


test('前端：首屏展示创建日期与最近更新日期', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?repo=honojs/hono';
  nextView = VIEW;

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?dates=1`);
  await flush();
  await flush();

  const text = node('#stage').collectText();
  assert.match(text, /创建于 2024-01-01/, `应展示创建日期，实际：${text.slice(0, 200)}`);
  assert.match(text, /最近更新 2026-11-01/, '应展示最近更新日期');
});


test('前端：懂我页展示可追溯的口味画像与推荐理由', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?view=taste';

  const TASTE = {
    schemaVersion: 'taste/1',
    generatedAt: new Date().toISOString(),
    confidence: 'ok',
    sample: { starred: 40, bookmarked: 11, analyzed: 35, opened: 5, dismissed: 1 },
    topics: [
      { topic: 'dsh-plugin', score: 15, repos: 5 },
      { topic: 'ai', score: 15, repos: 5 },
    ],
    languages: [{ language: 'Python', score: 39, repos: 13 }],
    kinds: [{ kind: 'app', score: 39, repos: 13 }],
    avoid: { topics: [], note: null },
  };
  const RECS = {
    taste: TASTE,
    searched: ['dsh-plugin', 'ai'],
    candidateCount: 14,
    source: 'llm',
    notes: [],
    picks: [
      {
        fullName: 'a/candidate',
        why: '你长期关注 dsh 生态，这个插件正好补上缺失的一环',
        fit: 'high',
        candidate: {
          fullName: 'a/candidate',
          description: '一个插件',
          language: 'TypeScript',
          stars: 1234,
          topics: ['dsh-plugin'],
          score: 24.8,
          reasons: ['话题 dsh-plugin', '语言 TypeScript'],
        },
      },
    ],
  };

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/taste')) return { ok: true, status: 200, json: async () => TASTE };
    if (u.includes('/recommend')) return { ok: true, status: 200, json: async () => RECS };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?taste=1`);
  await flush();
  await flush();
  await flush();

  const text = node('#stage').collectText();
  assert.match(text, /你的口味/, '应展示口味画像');
  assert.match(text, /dsh-plugin/, '应展示话题偏好');
  assert.match(text, /样本充足/, '应展示置信度');
  assert.match(text, /a\/candidate/, '应展示推荐项');
  assert.match(text, /你长期关注 dsh 生态/, '应展示模型给的推荐理由');
  assert.match(text, /匹配：话题 dsh-plugin/, '应展示可复算的匹配依据');
});


test('前端：雷达页可多选并生成对比表', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?view=radar';

  const RADAR = {
    total: 2,
    labels: { worth: 2 },
    items: [
      { fullName: 'a/one', oneLiner: '第一个', summary: null, kind: 'library', label: 'worth', reason: 'r1', analyzedAt: new Date().toISOString(), promptVersion: 'v', confidence: 0.8, tokens: 100 },
      { fullName: 'a/two', oneLiner: '第二个', summary: null, kind: 'cli', label: 'worth', reason: 'r2', analyzedAt: new Date().toISOString(), promptVersion: 'v', confidence: 0.8, tokens: 100 },
    ],
  };

  const COMPARE = {
    columns: [
      { fullName: 'a/one', htmlUrl: 'https://github.com/a/one', analyzedAt: null, degraded: false, hasAnalysis: true },
      { fullName: 'a/two', htmlUrl: 'https://github.com/a/two', analyzedAt: null, degraded: false, hasAnalysis: true },
    ],
    rows: [
      { key: 'verdict', label: '判断', group: 'judgement', values: ['值得用', '值得用'] },
      { key: 'stars', label: 'Star', group: 'facts', values: [1000, 5000], best: 'high' },
    ],
    warnings: [],
    summary: '两者都能用，选 star 更多那个。',
  };

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string, init?: { method?: string }) => {
    const u = String(url);
    if (u.includes('/compare')) return { ok: true, status: 200, json: async () => COMPARE };
    if (u.includes('/radar')) return { ok: true, status: 200, json: async () => RADAR };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?cmp=1`);
  await flush();
  await flush();

  // 勾选两行
  const checks: any[] = [];
  walk(node('#stage'), (n) => { if (n?.attrs?.type === 'checkbox') checks.push(n); });
  assert.equal(checks.length, 2, '每行应有勾选框');
  for (const c of checks) {
    for (const fn of c.listeners?.['change'] ?? []) fn({ target: { checked: true } });
  }
  await flush();

  assert.match(node('#stage').collectText(), /已选 2 个/, '应出现对比工具条');

  const btn = findButtonByText(node('#stage'), '对比');
  assert.ok(btn, '应有对比按钮');
  btn!({});
  await flush();
  await flush();

  const text = node('#stage').collectText();
  assert.match(text, /客观指标（程序计算）/, '应有客观指标分组');
  assert.match(text, /判断结论（模型生成，已过闸门）/, '应有判断分组');
  assert.match(text, /两者都能用，选 star 更多那个。/, '应展示选型建议');
});


test('前端：从懂我点开推荐，必须切到解析页并显示骨架屏', async () => {
  const loc = (globalThis as Record<string, unknown>)['location'] as { href: string };
  loc.href = 'http://127.0.0.1:8787/?view=taste';

  const TASTE = {
    schemaVersion: 'taste/1',
    generatedAt: new Date().toISOString(),
    confidence: 'ok',
    sample: { starred: 40, bookmarked: 11, analyzed: 35, opened: 5, dismissed: 1 },
    topics: [{ topic: 'ai', score: 15, repos: 5 }],
    languages: [{ language: 'Python', score: 39, repos: 13 }],
    kinds: [{ kind: 'app', score: 39, repos: 13 }],
    avoid: { topics: [], note: null },
  };
  const RECS = {
    taste: TASTE,
    searched: ['ai'],
    candidateCount: 1,
    source: 'rules',
    notes: [],
    picks: [
      {
        fullName: 'a/candidate',
        why: '契合你的 ai 偏好，值得一看',
        fit: 'high',
        candidate: { fullName: 'a/candidate', description: null, language: 'Python', stars: 100, topics: ['ai'], score: 10, reasons: ['话题 ai'] },
      },
    ],
  };

  (globalThis as Record<string, unknown>)['fetch'] = async (url: string) => {
    const u = String(url);
    if (u.includes('/taste')) return { ok: true, status: 200, json: async () => TASTE };
    if (u.includes('/recommend')) return { ok: true, status: 200, json: async () => RECS };
    if (u.includes('/inbox')) return { ok: true, status: 200, json: async () => ({ unread: 0, items: [] }) };
    if (u.includes('/recent')) return { ok: true, status: 200, json: async () => RECENT };
    return { ok: true, status: 200, json: async () => VIEW };
  };

  await import(`${new URL('../public/app.js', import.meta.url).href}?tasteopen=1`);
  await flush();
  await flush();
  await flush();

  assert.match(node('#stage').collectText(), /你的口味/, '先在懂我页');

  const open = findButtonByText(node('#stage'), '打开');
  assert.ok(open, '推荐卡片应有「打开」');

  // 同步断言：load() 会在第一个 await 之前切模式并渲染骨架，
  // 一旦让出事件循环，假 SSE 就会把结果灌进来，看不到加载态了。
  open!({});

  const text = node('#stage').collectText();
  assert.doesNotMatch(text, /你的口味/, '点开后必须离开懂我页');
  const hasSkeleton = (() => {
    let found = false;
    walk(node('#stage'), (n) => { if (String(n?.className ?? '').includes('skeleton')) found = true; });
    return found;
  })();
  assert.ok(hasSkeleton, `应显示解析骨架屏，而不是原地不动。实际：${text.slice(0, 160)}`);

  // 顶部页签必须跟着切到「解析」
  const navs = navButtons();
  const active = navs.filter((b) => b.classList.contains('active')).map((b) => b.dataset['mode']);
  assert.deepEqual(active, ['repo'], `页签应只高亮解析，实际高亮：${JSON.stringify(active)}`);

  await flush();
  await flush();
  assert.match(node('#stage').collectText(), /构建于网页标准之上的轻量框架/, '解析完成后应展示仓库内容');
});

test('前端：描述按提交搜索，候选可核对、可返回；输入法与旧请求不误触发', async () => {
  nodes.clear();
  (globalThis as Record<string, unknown>)['location'] = { href: 'http://127.0.0.1:8787/' };
  const requests: string[] = [];
  let unblock: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { unblock = resolve; });
  (globalThis as Record<string, unknown>)['fetch'] = async (url: string, options?: { body: string }) => {
    if (url.includes('/search')) {
      const q = options ? JSON.parse(options.body).q : url;
      requests.push(q);
      if (q === '旧查询') await pending;
      return { ok: true, json: async () => ({ source: 'semantic', queries: ['video editor'], items: [{
        fullName: 'example/cut', quote: 'desktop video editor', reason: `适合剪视频：${q}`, license: 'MIT', stars: 73,
      }] }) };
    }
    return { ok: true, json: async () => RECENT };
  };
  await import(`${new URL('../public/app.js', import.meta.url).href}?semantic=1`);
  await flush();
  const input = node('#q');
  const suggest = node('#suggest');
  const emit = (el: FakeNode, event: string, key = '') => {
    for (const fn of el.listeners[event] ?? []) fn({ key, preventDefault() {}, stopPropagation() {} });
  };
  const submit = () => emit(node('#search'), 'submit');
  const before = FakeEventSource.all.length;
  input.value = '旧查询';
  emit(input, 'compositionstart');
  submit();
  emit(input, 'compositionend');
  assert.equal(requests.length, 0);
  submit();
  assert.match(suggest.collectText(), /语义搜索中/);
  input.value = '希望能剪视频/加字幕';
  emit(input, 'input');
  await new Promise((resolve) => setTimeout(resolve, 310));
  assert.equal(requests.length, 1);
  submit();
  await flush();
  unblock?.();
  await flush();
  assert.match(suggest.collectText(), /语义匹配.*video editor.*example\/cut.*MIT.*加字幕.*desktop video editor/);
  assert.doesNotMatch(suggest.collectText(), /旧查询/);
  assert.equal(FakeEventSource.all.length, before);
  emit(input, 'keydown', 'ArrowDown');
  submit();
  assert.match(FakeEventSource.all.at(-1)!.url, /example%2Fcut/);
  await flush();
  emit(input, 'focus');
  assert.match(suggest.collectText(), /返回上次搜索/);
  emit(suggest.children[0] as FakeNode, 'click');
  assert.match(suggest.collectText(), /example\/cut/);
  assert.equal(requests.length, 2);
  input.value = 'https://github.com/acme/widget';
  emit(input, 'input');
  submit();
  assert.equal(requests.length, 2);
  assert.match(FakeEventSource.all.at(-1)!.url, /acme%2Fwidget/);
  await flush();
});

/** 手动推进每条 SSE，确保不同项目可按任意顺序返回，不靠延时模拟竞态。 */
async function tabHarness(id: string) {
  nodes.clear();
  const streams: FakeEventSource[] = [];
  class ManualStream extends FakeEventSource {
    constructor(url: string) {
      super(url, false);
      streams.push(this);
    }
  }
  const loc = { href: 'http://127.0.0.1:8787/' };
  const changeUrl = (_state: unknown, _title: string, url: URL) => { loc.href = url.href; };
  const trees: string[] = [];
  const shown: string[] = [];
  const events: { key: string; ms?: number }[] = [];
  const names = ['demo/one', 'demo/two', 'demo/three'];
  Object.assign(globalThis, {
    location: loc,
    history: { pushState: changeUrl, replaceState: changeUrl },
    EventSource: ManualStream,
    fetch: async (url: string, opts: { body?: string } = {}) => {
      if (url.endsWith('/interactions')) shown.push(JSON.parse(opts.body!).fullName);
      if (url.endsWith('/track')) events.push(...JSON.parse(opts.body!).events);
      if (url.includes('/tree?')) trees.push(url);
      const body = url.includes('/search/')
        ? { source: 'semantic', items: names.map(fullName => ({ fullName })) }
        : { items: [], entries: [], unread: 0 };
      return { ok: true, json: async () => body };
    },
  });
  await import(`${new URL('../public/app.js', import.meta.url).href}?tabs=${id}`);
  const input = node('#q');
  function submit(q: string) {
    input.value = q;
    for (const fn of node('#search').listeners['submit'] ?? []) fn({ preventDefault() {} });
  }
  const bar = node('#repo-tabs');
  const buttons = (root: FakeNode, cls: string) => {
    const hits: FakeNode[] = [];
    walk(root, n => { if (n?.className?.split(' ').includes(cls)) hits.push(n); });
    return hits;
  };
  const click = (root: FakeNode, cls: string, i: number) => {
    const fn = buttons(root, cls)[i]?.listeners['click']?.[0];
    assert.ok(fn, `${cls}[${i}]`);
    fn({ stopPropagation() {}, preventDefault() {} });
  };
  const view = (i: number) => {
    const data = structuredClone(VIEW);
    data.profile.subject.fullName = names[i]!;
    return data;
  };
  return { bar, input, streams, trees, loc, names, view, submit, click, events, shown };
}

test('多页签：后台连开保留搜索结果，乱序进度、半成品和完成事件不抢占当前仓库', async () => {
  const { bar, input, streams, trees, loc, names, view, submit, click } = await tabHarness('background');
  const list = node('#suggest');
  submit('找开源视频编辑器');
  await flush();
  click(list, 'sug-open', 0);
  click(list, 'sug-open', 1);
  assert.equal(list.hidden, false);
  assert.equal(input.value, '找开源视频编辑器');
  assert.equal(bar.children.length, 2);
  assert.equal(new URL(loc.href).searchParams.get('repo'), null);
  click(list, 'sug', 2);
  assert.equal(list.hidden, true);
  assert.equal(bar.children.length, 3);
  assert.equal(streams.length, 3);
  streams[2]!.emit('done', view(2));
  await flush();
  streams[1]!.emit('stage', { stage: 'analyze' });
  streams[0]!.emit('profile', view(0));
  streams[1]!.emit('done', view(1));
  await flush();
  assert.equal(node('#status').textContent, '');
  assert.match(node('#stage').collectText(), /demo\/three/);
  assert.equal(new URL(loc.href).searchParams.get('repo'), names[2]);
  assert.equal(trees.length, 1, '后台页签不提前加载文件树');
  submit('https://github.com/Demo/One/tree/main');
  assert.match(node('#stage').collectText(), /demo\/one/);
  assert.equal(streams.length, 3, '链接、大小写和进行中的请求都复用原页签');
  streams[0]!.emit('done', view(0));
  await flush();
  findButtonByText(node('#meta'), 'JSON')!({});
  click(bar, 'repo-tab-select', 1);
  assert.doesNotMatch(node('#stage').collectText(), /schemaVersion/);
  click(bar, 'repo-tab-select', 0);
  assert.match(node('#stage').collectText(), /schemaVersion/);
  assert.equal(streams.length, 3);
  assert.equal(trees.length, 3, '每个仓库的文件树只加载一次');
});

test('多页签：关闭在途页签后迟到的事件无效；失败只能在自己的页签中重试', async () => {
  const { bar, streams, loc, names, view, submit, click } = await tabHarness('close');
  names.forEach(submit);
  click(bar, 'repo-tab-close', 1);
  assert.ok(streams[1]!.closed);
  streams[1]!.emit('done', view(1));
  streams[0]!.emit('failed', { message: '项目一暂不可用' });
  streams[2]!.emit('done', view(2));
  await flush();
  assert.equal(bar.children.length, 2);
  assert.doesNotMatch(bar.collectText(), /demo\/two/);
  assert.match(node('#stage').collectText(), /demo\/three/);
  click(bar, 'repo-tab-close', 1);
  assert.equal(new URL(loc.href).searchParams.get('repo'), names[0]);
  assert.match(node('#stage').collectText(), /项目一暂不可用/);
  findButtonByText(node('#stage'), '重试')!({});
  assert.equal(streams.length, 4);
  assert.match(streams[3]!.url, /demo%2Fone/);
  streams[3]!.emit('done', view(0));
  await flush();
  assert.match(node('#stage').collectText(), /demo\/one/);
  click(bar, 'repo-tab-close', 0);
  assert.equal(bar.hidden, true);
  assert.equal(new URL(loc.href).searchParams.get('repo'), null);
  assert.match(node('#stage').collectText(), /owner\/repo/);
});

test('使用统计：同批多选只记一次，有档案且切到前台才算看过，统计载荷不含业务数据', async () => {
  // 让前面模拟页面中待发送的批次先完成。
  await new Promise(resolve => setTimeout(resolve, 500));
  const { bar, streams, events, shown, view, submit, click } = await tabHarness('insights');
  submit('一个不应写到统计里的搜索词');
  await flush();
  click(node('#suggest'), 'sug-open', 0);
  click(node('#suggest'), 'sug-open', 1);
  streams[0]!.emit('done', view(0));
  streams[1]!.emit('done', view(1));
  await flush();
  assert.deepEqual(shown, []);
  click(bar, 'repo-tab-select', 0);
  click(bar, 'repo-tab-select', 0);
  click(bar, 'repo-tab-close', 1);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual(shown, ['demo/one']);
  const count = (key: string) => events.filter(e => e.key === key).length;
  assert.equal(count('semantic.results'), 1);
  assert.equal(count('semantic.selected'), 1);
  assert.equal(count('tab.background'), 2);
  assert.equal(count('tab.seen'), 1);
  assert.equal(count('tab.unseen'), 1);
  assert.equal(count('analysis.fresh'), 2);
  assert.equal(count('analysis.render'), 1);
  assert.doesNotMatch(JSON.stringify(events), /demo|搜索词|github\.com|hono/);
});
