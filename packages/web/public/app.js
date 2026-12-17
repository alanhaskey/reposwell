/**
 * UI 是 profile/brief 契约的投影，不含业务判断。
 * 无框架、无构建——这一层故意可替换：契约变了才需要动它。
 *
 * 三条交互原则：
 *   1. 进度必须是真的（SSE 阶段事件），不做假动画
 *   2. 有内容时刷新不清屏（保留旧视图 + 顶部进度条）
 *   3. 每个状态都有出口（错误可重试、空态有数据可点）
 */

import { createMetrics } from './insights.js';
import { newTab, repoName, restoreTabs, saveTabs } from './repo-tabs.js';
import { renderMarkdown } from './markdown.js';

const metrics = createMetrics();
const { track } = metrics;
const $ = (sel) => document.querySelector(sel);
const stage = $('#stage');
const meta = $('#meta');
const statusEl = $('#status');
const form = $('#search');
const input = $('#q');
const toastEl = $('#toast');
const bellEl = $('#bell');
const bellCountEl = $('#bell-count');
const inboxEl = $('#inbox');
const suggestEl = $('#suggest');
const settingsBtn = $('#settings-btn');

const tabBar = $('#repo-tabs');
const tabs = restoreTabs();
let activeTab = null;
let mountedTab = null;

const state = {
  /** 空输入聚焦时展示，不自动打开。 */
  recent: undefined,
  mode: 'repo',
  trending: null,
  trendLoading: false,
  trendError: null,
  period: 'daily',
  trendRefresh: false,
  inbox: null,
  inboxOpen: false,
  settings: null,
  storage: null,
  insights: null,
  insightDays: 7,
  radar: null,
  radarSelected: new Set(),
  compare: null,
  compareLoading: false,
  taste: null,
  recs: null,
  recLoading: false,
  radarQuery: '',
  radarLabel: '',
  settingsSaving: false,
  usage: null,
  trendMode: 'trending',
  curatedTopics: null,
  collections: null,
  collectionDetail: null,
  collectionLoading: false,
  collectionError: null,
  selectedCollection: '',
  language: '',
  topic: '',
  topicView: null,
  topicLoading: false,
  topicError: null,
  suggest: [],
  suggestMode: 'recent',
  suggestActive: -1,
  suggestError: null,
  searchResult: null,
  searchPicked: false,
  searchReused: false,
  lastQuery: '',
  suggestLoading: false,
  bookmarks: null,
  stars: null,
  starsLoading: false,
  starsError: null,
  starFilter: '',
  starLang: '',
  writeEnabled: false,
};

const SEARCH_PLACEHOLDER = '描述需求、搜关键词或输入 owner/repo';

/**
 * 当前仓库放进占位符，而不是写进输入框。
 * 写进输入框的后果是：想搜别的必须先全选删除，多一步操作，还会让人误以为输入框是「地址栏」。
 */
function setCurrentTarget(repo) {
  if (!input) return;
  const name = typeof repo === 'string' && repo ? repo : null;
  input.placeholder = name ?? SEARCH_PLACEHOLDER;
}

const LANGUAGES = [
  ['', '全部语言'], ['typescript', 'TypeScript'], ['javascript', 'JavaScript'],
  ['python', 'Python'], ['rust', 'Rust'], ['go', 'Go'], ['java', 'Java'],
  ['c++', 'C++'], ['c#', 'C#'], ['php', 'PHP'], ['ruby', 'Ruby'],
  ['swift', 'Swift'], ['kotlin', 'Kotlin'], ['shell', 'Shell'], ['vue', 'Vue'],
];

const STAGE_LABEL = {
  resolve: '解析目标',
  fetch: '拉取仓库',
  profile: '计算指标',
  cache: '读取缓存',
  analyze: '模型判断',
};

/** 三档口径与 backend prompt 里的定义保持一致，避免界面和结论两套说法。 */
const VERDICT_HELP = {
  worth: '能解决具体问题，维护活跃、上手成本可接受，且无停更或许可风险',
  watch: '方向有价值，但现在不宜投产：项目年轻、维护不稳、生态薄弱，或证据不足',
  skip: '已停滞、已被更优方案覆盖，或明确不适用于常见场景',
  insufficient: '证据不足以判断定位与价值，系统拒绝下结论',
};

/** 把模型置信度翻译成用户能据此行动的说法。 */
function evidenceStrength(confidence) {
  if (confidence >= 0.75) return ['证据充分', '可以由它决定是否采用'];
  if (confidence >= 0.5) return ['证据有限', '建议点开原文核对关键点'];
  return ['证据不足', '只能当作线索，不要据此决策'];
}

function evidenceTip(profile, brief) {
  const bytes = profile.quality.readmeBytes;
  const cites = brief.content.citations.length;
  const manifest = (profile.quality.manifestFiles ?? []).length > 0;
  const [label, action] = evidenceStrength(brief.content.confidence);
  return [
    `${label}：${action}`,
    `依据 README ${(bytes / 1024).toFixed(1)}KB、${cites} 条可跳转原文的引用${manifest ? '、依赖清单佐证' : ''}`,
    `模型自评把握 ${brief.content.confidence.toFixed(2)}（证据越薄，系统会把它压低）`,
  ].join('\n');
}

const VERDICT = {
  worth: ['值得看', 'b-worth', 'd-worth'],
  watch: ['观望', 'b-watch', 'd-watch'],
  skip: ['跳过', 'b-skip', 'd-skip'],
  insufficient: ['信息不足', 'b-insufficient', 'd-insufficient'],
};

// ── DOM 构造 ────────────────────────────────────────────────

function isNode(x) {
  // 不用 instanceof Node：跨 iframe/realm 的节点不满足该判断，会静默退化成字符串。
  return typeof x === 'object' && x !== null && typeof x.nodeType === 'number';
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'href') node.href = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(isNode(child) ? child : document.createTextNode(String(child)));
  }
  return node;
}

function fmtNum(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 100000) return `${Math.round(n / 1000)}k`;
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** ISO 时间 → 本地时区的 YYYY-MM-DD。空值返回空串，由调用方决定是否展示。 */
function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function relTime(iso) {
  if (!iso) return '';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff)) return '';
  const m = Math.round(diff / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

function shortRef(ref) {
  const m = /#L(\d+)-L(\d+)$/.exec(ref);
  return m ? `L${m[1]}–${m[2]}` : ref;
}

/** 证据 ref → GitHub 可跳转链接。这是「引用可核」的实际兑现点。 */
function citeUrl(ref, subject) {
  const path = ref.split('#')[0];
  if (!path || path === 'topics' || path === 'meta' || path === 'releases') return subject.htmlUrl;
  const hash = ref.includes('#') ? `#${ref.split('#')[1]}` : '';
  return `${subject.htmlUrl}/blob/${subject.defaultBranch}/${path}${hash}`;
}

// ── 详情 ────────────────────────────────────────────────────

/** 首屏要回答的第一个问题：这是什么、有多少人在看它。 */
function renderHero(view) {
  const { profile, brief } = view;
  const { subject, facts, health } = profile;
  const hero = el('header', { class: 'hero' });

  const top = el('div', { class: 'hero-top' },
    el('a', { class: 'repo-name', href: subject.htmlUrl, onclick: () => track('repo.github'), target: '_blank', rel: 'noreferrer', text: subject.fullName }),
  );
  if (subject.archived) top.append(el('span', { class: 'mini-badge', text: '已归档' }));
  if (subject.isFork) top.append(el('span', { class: 'mini-badge', text: 'fork' }));
  hero.append(top);

  const about = brief?.content.identity.about ?? facts.description;
  if (about) hero.append(el('p', { class: 'hero-about', text: about }));

  const plain = (v, key) =>
    el('span', { class: 'stat-plain' },
      el('b', { class: 'stat-val', text: v }),
      el('span', { class: 'stat-key', text: key }));

  const starred = Boolean(view.starred);
  const starBtn = el('button', {
    class: `star-btn${starred ? ' on' : ''}`,
    title: starred ? '已用你的账号标星，点击取消' : '用你的账号标星',
    onclick: () => toggleStar(subject.fullName, !starred),
  }, el('span', { class: 'star-mark', text: starred ? '★' : '☆' }),
     el('span', { class: 'stat-val', text: fmtNum(health.stars) }),
     el('span', { class: 'stat-key', text: 'Star' }));

  const bookmarked = Boolean(view.bookmarked);
  const markBtn = el('button', {
    class: `mark-btn${bookmarked ? ' on' : ''}`,
    title: bookmarked ? '已加入本地收藏，点击移出' : '加入本地收藏（不影响 GitHub）',
    onclick: () => toggleBookmark(subject.fullName, !bookmarked),
  }, bookmarked ? '已收藏' : '收藏');

  hero.append(el('div', { class: 'stats' },
    starBtn,
    plain(health.watchers === null || health.watchers === undefined ? '—' : fmtNum(health.watchers), 'Watch'),
    plain(fmtNum(health.forks), 'Fork'),
    health.starsPerDay30 !== null && health.starsPerDay30 !== undefined
      ? plain(`+${health.starsPerDay30}`, 'Star/天')
      : null,
    markBtn,
    el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      title: '生成可分享的 PDF 报告（判断 + 能力 + 指标 + 导读）',
      text: activeTab.pdfLoading === 'concise' ? '生成中…' : '导出 PDF',
      onclick: () => exportPdf('concise'),
    }),
    el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      title: '包含 README 原文与图片，页数较多',
      text: activeTab.pdfLoading === 'full' ? '生成中…' : '完整版',
      onclick: () => exportPdf('full'),
    }),
  ));

  const meta = [
    `${health.commitPerWeek90} 提交/周`,
    health.contributors === null ? '贡献者未知' : `${health.contributors} 贡献者`,
    health.openIssues !== undefined ? `${health.openIssues} 待处理` : null,
    health.releaseCadenceDays !== null && health.releaseCadenceDays !== undefined ? `${health.releaseCadenceDays} 天/版` : null,
  ].filter(Boolean);
  hero.append(el('div', { class: 'hero-meta', text: meta.join(' · ') }));

  // 创建时间与最近更新时间：判断一个项目「年轻还是老牌」「还在不在维护」最直接的两个信号
  const created = formatDate(health.createdAt);
  const updated = formatDate(health.pushedAt);
  const dates = [
    created ? `创建于 ${created}` : null,
    updated ? `最近更新 ${updated}（${relTime(health.pushedAt)}）` : null,
  ].filter(Boolean);
  if (dates.length > 0) hero.append(el('div', { class: 'hero-dates', text: dates.join(' · ') }));

  const tags = el('div', { class: 'topics' });
  for (const t of (facts.topics ?? []).slice(0, 12)) tags.append(el('span', { class: 'tag', text: t }));

  // 协议挪到顶部：它是一眼判断项，不该占一个独立版块
  const lic = profile.license;
  const riskCls = lic.risk === 'high' ? 'risk-high' : lic.risk === 'caution' ? 'risk-caution' : 'risk-none';
  tags.append(el('span', { class: `lic-chip sm ${riskCls} tip`, tabindex: '0' },
    lic.spdx ?? '未声明',
    el('span', { class: 'tip-pop', text: lic.summary ?? lic.reason ?? '' })));
  hero.append(tags);

  return hero;
}

function renderVerdict(brief, profile) {
  const c = brief.content;
  const [label, badgeCls] = VERDICT[c.verdict.label] ?? ['—', ''];
  const [evLabel] = evidenceStrength(c.confidence);

  const wrap = el('div', { class: 'verdict-card' },
    el('div', { class: 'verdict-top' },
      el('span', { class: `badge ${badgeCls} tip`, tabindex: '0' },
        label,
        el('span', { class: 'tip-pop', text: VERDICT_HELP[c.verdict.label] ?? '' }),
      ),
      el('span', { class: 'evidence tip tip-line', tabindex: '0' },
        evLabel,
        el('span', { class: 'tip-pop', text: evidenceTip(profile, brief) }),
      ),
      el('span', { class: 'verdict-reason', text: c.verdict.reason }),
    ),
  );

  if (c.verdict.bestFor) {
    wrap.append(el('div', { class: 'verdict-best', text: `最适合 ${c.verdict.bestFor}` }));
  }
  if (c.identity.notFor.length > 0) {
    wrap.append(el('div', { class: 'chips' },
      c.identity.notFor.map((t) => el('span', { class: 'chip-no', text: t }))));
  }
  return wrap;
}

/**
 * 档案过期提示：解析完之后仓库又有新提交，就该说一声。
 * pushed_at 与 generatedAt 都已在库里，不需要额外请求。
 */
function staleNotice(view) {
  const brief = view.brief;
  const pushedAt = view.profile.subject.pushedAt;
  if (!brief || !pushedAt) return null;

  const analyzedAt = Date.parse(brief.provenance.generatedAt);
  const pushed = Date.parse(pushedAt);
  if (!Number.isFinite(analyzedAt) || !Number.isFinite(pushed)) return null;
  // 留 1 小时余量：解析过程中仓库自己提交了不算过期
  if (pushed <= analyzedAt + 3_600_000) return null;

  const days = Math.max(1, Math.round((Date.now() - analyzedAt) / 86_400_000));
  return el('div', { class: 'stale' },
    el('span', { class: 'stale-text', text: `档案生成于 ${days} 天前，仓库此后有新提交` }),
    el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      text: '重新解析',
      onclick: () => load(view.profile.subject.fullName, { force: true }),
    }),
  );
}

/** 读者第一眼要的是「这项目是做什么的」，而不是判断结论。 */
function renderSummary(brief) {
  const text = brief.content.identity.summary;
  if (!text) return null;
  // 单栏满宽：限宽会在满宽卡片里留出半屏空白，双栏又像报纸，都不如直接铺满
  return el('section', { class: 'summary-block' },
    el('div', { class: 'section-head' }, el('h2', { text: '项目介绍' })),
    el('p', { class: 'summary-text', text }),
  );
}

function renderAlternatives(brief) {
  const c = brief.content;
  if (c.alternatives.length === 0) return null;

  return el('section', { class: 'section' },
    el('div', { class: 'section-head' },
      el('h2', { text: '同类' }),
      el('span', { class: 'count', text: '点击直接分析' })),
    ...c.alternatives.map((a) =>
      el('button', {
        class: 'alt alt-btn',
        title: a.repo ? `分析 ${a.repo}` : `在 GitHub 上搜索 ${a.name}`,
        onclick: () => {
          if (a.repo) {
            track('repo.alternative');
            load(a.repo);
          } else {
            // 模型没给出确定的 owner/repo 时，退回站内搜索，绝不猜一个链接
            window.open(`https://github.com/search?q=${encodeURIComponent(a.name)}&type=repositories`, '_blank', 'noreferrer');
          }
        },
      },
        el('span', { class: 'alt-name', text: a.name }),
        el('span', { class: 'alt-why', text: a.whenBetter }),
      )),
  );
}

function renderWarnings(brief) {
  const c = brief.content;
  if (c.warnings.length === 0) return null;
  return el('section', { class: 'section' },
    el('div', { class: 'section-head' }, el('h2', { text: '注意' })),
    ...c.warnings.map((w) => el('div', { class: 'warn', text: w })));
}

function renderCaps(brief) {
  const c = brief.content;
  if (c.capabilities.length === 0) return null;

  // 每条能力只保留「名称 + 一句说明」。
  // 原先每条挂一串 #L1-L17 的跳转 chip：读者并不想去核对行号，反而把版面切碎了。
  // 引用数据仍在 brief 里，供校验与 agent 使用。
  return el('section', { class: 'section' },
    el('div', { class: 'section-head' },
      el('h2', { text: '能力' }),
      el('span', { class: 'count', text: String(c.capabilities.length) })),
    el('div', { class: 'cap-list' }, c.capabilities.map((cap) =>
      el('div', { class: 'cap' },
        el('span', { class: 'cap-name', text: cap.name }),
        el('span', { class: 'cap-detail', text: cap.detail }),
      ))),
  );
}

// ── 文件树 ──────────────────────────────────────────────────

let treeListEl = null;
let readmeMdEl = null;
let readmeDetailsEl = null;

async function loadTree(tab) {
  const target = tab.view.profile.subject.fullName;
  const tree = { loading: true, entries: [], error: null, truncated: false };
  tab.tree = tree;
  paintTree();
  try {
    const res = await fetch(`/api/v1/tree?target=${encodeURIComponent(target)}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    if (tab.tree !== tree) return;
    tab.tree = { loading: false, entries: body.entries ?? [], error: null, truncated: body.truncated };
    // 默认只展开顶层目录：仓库大时全展开会瞬间刷出上千行
    tab.treeOpen = new Set(
      (body.entries ?? [])
        .filter((e) => e.type === 'dir' && !e.path.includes('/'))
        .map((e) => e.path),
    );
  } catch (err) {
    if (tab.tree !== tree) return;
    tab.tree = { loading: false, entries: [], error: err?.message ?? '加载失败', truncated: false };
  }
  if (isVisible(tab)) paintTree();
}

/** 把扁平的路径列表还原成目录树。 */
function buildTree(entries) {
  const root = { children: new Map() };

  for (const entry of entries) {
    const parts = entry.path.split('/');
    let node = root;

    for (let i = 0; i < parts.length; i++) {
      const name = parts[i];
      const isLast = i === parts.length - 1;
      const fileHere = isLast && entry.type === 'file';

      let child = node.children.get(name);
      if (!child) {
        child = {
          name,
          path: parts.slice(0, i + 1).join('/'),
          isDir: !fileHere,
          size: fileHere ? entry.size : null,
          children: new Map(),
        };
        node.children.set(name, child);
      }
      if (fileHere) {
        child.isDir = false;
        child.size = entry.size;
      }
      node = child;
    }
  }
  return root;
}

function paintNode(node, depth, container) {
  const kids = [...node.children.values()].sort((a, b) =>
    a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1);

  for (const kid of kids) {
    const open = activeTab.treeOpen.has(kid.path);
    const indent = 6 + depth * 14;

    container.append(el('button', {
      class: `tree-row${kid.isDir ? ' is-dir' : ''}`,
      style: `padding-left:${indent}px`,
      onclick: () => {
        if (!kid.isDir) {
          track('repo.file');
          openFile(activeTab.name, kid.path);
          return;
        }
        if (open) activeTab.treeOpen.delete(kid.path);
        else activeTab.treeOpen.add(kid.path);
        paintTree();
      },
    },
      el('span', { class: 'tree-caret', text: kid.isDir ? (open ? '▾' : '▸') : '' }),
      el('span', { class: 'tree-path', text: kid.name }),
      kid.size !== null && kid.size !== undefined
        ? el('span', { class: 'tree-size', text: formatSize(kid.size) })
        : null,
    ));

    if (kid.isDir && open) paintNode(kid, depth + 1, container);
  }
}

function paintTree() {
  if (!treeListEl) return;
  treeListEl.replaceChildren();
  const t = activeTab.tree;

  if (!t || t.loading) {
    treeListEl.append(el('div', { class: 'skeleton', style: 'padding:8px' },
      el('div', { class: 'sk sk-line', style: 'width:60%' }),
      el('div', { class: 'sk sk-line', style: 'width:45%' })));
    return;
  }
  if (t.error) {
    treeListEl.append(el('div', { class: 'notice', style: 'padding:8px' }, t.error));
    return;
  }

  const root = buildTree(t.entries);
  paintNode(root, 0, treeListEl);

  if (t.truncated) {
    treeListEl.append(el('div', { class: 'tree-more', text: '仓库文件过多，列表已截断' }));
  }
}

/** 字节数 → 人类可读体积。整数不补小数位（1 KB 而不是 1.0 KB）。 */
function formatSize(bytes) {
  if (!bytes || bytes < 1) return '';
  const round = (n) => String(Math.round(n * 10) / 10);

  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${round(mb)} MB`;
  return `${round(mb / 1024)} GB`;
}

function renderTreeSection() {
  treeListEl = el('div', { class: 'tree-list' });
  const section = el('section', { class: 'section' },
    el('div', { class: 'section-head' },
      el('h2', { text: '文件' }),
      el('span', { class: 'count', text: '点击查看内容' })),
    treeListEl,
  );
  if (!activeTab.tree) void loadTree(activeTab);
  else paintTree();
  return section;
}

async function openFile(target, path) {
  const overlay = el('div', { class: 'modal' });
  const close = () => overlay.remove();
  const body = el('div', { class: 'modal-body' });
  overlay.append(el('div', { class: 'modal-head' },
    el('span', { class: 'modal-path', text: path }),
    el('span', { class: 'spacer' }),
    el('button', { class: 'ref', style: 'cursor:pointer', text: '关闭', onclick: close }),
  ), body);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  body.append(el('div', { class: 'skeleton' }, el('div', { class: 'sk sk-line', style: 'width:70%' })));
  document.body.append(overlay);

  try {
    const res = await fetch(`/api/v1/file?target=${encodeURIComponent(target)}&path=${encodeURIComponent(path)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
    body.replaceChildren(el('pre', { class: 'file-pre', text: data.text }));
  } catch (err) {
    body.replaceChildren(el('div', { class: 'notice', text: err?.message ?? '读取失败' }));
  }
}

// ── 协议与发布 ───────────────────────────────────────────────

function renderLicenseBox(profile) {
  const lic = profile.license;
  const riskCls = lic.risk === 'high' ? 'risk-high' : lic.risk === 'caution' ? 'risk-caution' : 'risk-none';
  return el('section', { class: 'section' },
    el('div', { class: 'section-head' }, el('h2', { text: '协议' })),
    el('div', { class: 'box' },
      el('span', { class: `lic-chip ${riskCls} tip`, tabindex: '0' },
        lic.spdx ?? '未声明',
        el('span', { class: 'tip-pop', text: lic.summary ?? lic.reason ?? '' })),
      el('div', { class: 'box-note', text: lic.summary ?? lic.reason ?? '' }),
    ),
  );
}

function renderReleases(profile) {
  const releases = profile.facts.releases ?? [];
  const section = el('section', { class: 'section' },
    el('div', { class: 'section-head' },
      el('h2', { text: '发布' }),
      el('span', { class: 'count', text: releases.length > 0 ? `最新 ${releases[0].tag}` : '' })));

  if (releases.length === 0) {
    section.append(el('div', { class: 'empty', text: '没有发布版本' }));
    return section;
  }

  const latest = releases[0];
  const box = el('div', { class: 'box' });

  box.append(el('div', { class: 'rel-head' },
    el('span', { class: 'rel-tag', text: latest.tag }),
    el('span', { class: 'rel-date', text: relTime(latest.publishedAt) })));

  const assets = latest.assets ?? [];
  if (assets.length > 0) {
    box.append(el('div', { class: 'assets' }, assets.map((a) =>
      el('a', { class: 'asset', href: a.downloadUrl, rel: 'noreferrer', download: '' },
        el('span', { class: 'asset-name', text: a.name }),
        a.sizeKb !== null && a.sizeKb !== undefined
          ? el('span', { class: 'asset-size', text: formatSize(a.sizeKb * 1024) })
          : null,
      ))));
  }

  if (releases.length > 1) {
    box.append(el('details', { class: 'rel-old' },
      el('summary', { text: `更早 ${releases.length - 1} 个版本` }),
      ...releases.slice(1).map((r) =>
        el('div', { class: 'rel-row' },
          el('span', { class: 'rel-tag sm', text: r.tag }),
          el('span', { class: 'rel-date', text: (r.publishedAt ?? '').slice(0, 10) })))));
  }
  section.append(box);
  return section;
}

// ── README ──────────────────────────────────────────────────

async function toggleTranslation(target) {
  const tab = activeTab;
  if (tab.translating) return;
  if (tab.translation) {
    tab.showZh = !tab.showZh;
    render();
    return;
  }
  const sha = tab.view.profile.subject.readmeBlobSha;
  const started = performance.now();
  tab.translating = true;
  render();
  try {
    const res = await fetch(`/api/v1/translate?target=${encodeURIComponent(target)}`, { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    if (tab.view.profile.subject.readmeBlobSha !== sha) return;
    track('repo.translate', performance.now() - started);
    tab.translation = body.text;
    tab.showZh = true;
    if (isVisible(tab)) toast(body.cached ? '已载入译文' : '翻译完成');
  } catch (err) {
    track('repo.translateFailed');
    if (isVisible(tab)) toast(err?.message ?? '翻译失败');
  } finally {
    tab.translating = false;
    if (isVisible(tab)) render();
  }
}

function renderReadmeSection(readme, subject) {
  const d = readme.digest;
  const target = subject.fullName;
  const showZh = activeTab.showZh && activeTab.translation;

  const section = el('section', { class: 'section readme-section' },
    el('div', { class: 'section-head' },
      el('h2', { text: 'README' }),
      el('span', { class: 'count', text: showZh ? `${readme.path} · 译文` : readme.path })));

  // 翻译开关贴在「原文」旁边：它改变的就是下面这块内容，
  // 放到版块标题右侧会让人以为它影响整个页面。
  const translateBtn = readme.lang === 'zh'
    ? null
    : el('button', {
        class: 'ref translate-btn',
        text: activeTab.translating ? '翻译中…' : (showZh ? '看原文' : '译成中文'),
        onclick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleTranslation(target);
        },
      });

  // 这里只做「章节导航 + 原文」，不再评价文档写得好不好——
  // 读者要的是项目信息，不是对文档的评分。
  if (d && d.sections.length > 0) {
    section.append(el('div', { class: 'toc' }, d.sections.map((s) =>
      el('button', {
        class: `toc-row${s.important ? ' is-key' : ''}`,
        title: '跳到原文对应位置',
        onclick: () => scrollToHeading(s.heading),
      },
        el('span', { class: 'toc-head', text: s.heading }),
        el('span', { class: 'toc-digest', text: s.digest }),
        s.important ? el('span', { class: 'toc-key', text: '必看' }) : null,
      ))));
  }

  if (readme.images?.length > 0) {
    section.append(el('div', { class: 'gallery' }, readme.images.map((img) =>
      el('figure', { class: 'shot' },
        el('img', {
          src: img.src,
          alt: img.alt,
          loading: 'lazy',
          class: 'zoomable',
          onclick: () => openImage(img.src, img.alt),
        }),
        img.alt ? el('figcaption', { text: img.alt }) : null))));
  }

  // 译文与原文共用同一套渲染：翻译 prompt 要求保留 markdown 结构。
  // 标题会被翻译，所以按顺序建立「译文标题 → 原文标题」的映射，
  // 否则目录里存的英文标题在译文里找不到对应节点，点击就跳不动了。
  const bodyText = showZh ? activeTab.translation : readme.text;
  const alias = showZh ? buildHeadingAlias(readme.text, bodyText) : null;
  readmeMdEl = el('div', { class: 'md' }, renderMarkdown(bodyText, alias ? { headingAlias: alias } : {}));
  // 正文里的图也能点开
  for (const img of readmeMdEl.querySelectorAll?.('img') ?? []) {
    img.classList?.add('zoomable');
    img.addEventListener?.('click', () => openImage(img.src, img.alt));
  }

  readmeDetailsEl = el('details', { class: 'md-wrap' },
    el('summary', {}, translateBtn, el('span', { class: 'summary-label', text: showZh ? '中文译文' : '原文' })),
    readmeMdEl);
  readmeDetailsEl.open = activeTab.readmeOpen;
  section.append(readmeDetailsEl);

  return section;
}

/** 导读章节 → 原文对应标题。找不到就展开原文并把用户带到 README 区，不做静默失败。 */
/** 提取 markdown 的一到六级标题文本，保持文档顺序。 */
function extractHeadings(markdown) {
  return String(markdown ?? '')
    .split('\n')
    .map((line) => /^#{1,6}\s+(.+?)\s*$/.exec(line)?.[1])
    .filter(Boolean);
}

/**
 * 译文标题 → 原文标题。按顺序对齐：翻译要求保留 markdown 结构，
 * 两边标题数一致才能映射；不一致时返回 null，回退到按显示文本匹配。
 */
function buildHeadingAlias(original, translated) {
  const a = extractHeadings(original);
  const b = extractHeadings(translated);
  if (a.length === 0 || a.length !== b.length) return null;
  const map = new Map();
  for (let i = 0; i < a.length; i++) map.set(b[i], a[i]);
  return map;
}

function scrollToHeading(heading) {
  if (!readmeMdEl) return;
  track('repo.toc');
  if (readmeDetailsEl) readmeDetailsEl.open = true;

  const target = readmeMdEl.querySelector?.(`[data-heading="${cssEscape(heading)}"]`);
  if (!target) {
    readmeMdEl.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    return;
  }
  target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  target.classList?.add('flash');
  setTimeout(() => target.classList?.remove('flash'), 1200);
}

function cssEscape(value) {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value);
  return String(value).replace(/["\\]/g, '\\$&');
}

function openImage(src, alt) {
  const overlay = el('div', { class: 'lightbox', onclick: (e) => { if (e.target === overlay) overlay.remove(); } },
    el('img', { src, alt: alt ?? '', onclick: (e) => e.stopPropagation() }),
  );
  document.body.append(overlay);
  const onKey = (e) => {
    if (e.key === 'Escape') {
      overlay.remove();
      if (typeof window !== 'undefined') window.removeEventListener?.('keydown', onKey);
    }
  };
  if (typeof window !== 'undefined') window.addEventListener?.('keydown', onKey);
}

// ── 组装 ────────────────────────────────────────────────────

function renderDetail(view) {
  const { profile, brief } = view;
  const wrap = el('div', { class: 'detail' });

  // 阅读顺序 = 读者的提问顺序：
  // 这是什么（hero）→ 具体做什么（总结）→ 值不值得用（判断）→ 能力/同类 → 文件/发布 → README → 注意
  wrap.append(renderHero(view));

  const stale = staleNotice(view);
  if (stale) wrap.append(stale);

  if (brief) {
    const summary = renderSummary(brief);
    if (summary) wrap.append(summary);
    wrap.append(renderVerdict(brief, profile));

    const caps = renderCaps(brief);
    if (caps) wrap.append(caps);

    const alts = renderAlternatives(brief);
    if (alts) wrap.append(alts);
  } else if (view.skipReason === 'no_llm') {
    wrap.append(el('div', { class: 'verdict-card' },
      el('div', { class: 'verdict-top' },
        el('span', { class: 'badge b-watch', text: '未配置模型' }),
        el('span', { class: 'verdict-reason', text: '以下为客观数据与 README 原文' }))));
  }

  wrap.append(el('div', { class: 'two-col' },
    renderTreeSection(),
    el('div', { class: 'col-stack' }, renderReleases(profile))));

  if (view.readme) {
    wrap.append(renderReadmeSection(view.readme, profile.subject));
  }

  // 警告放最后：它是「补充注意」，不该抢在能力与同类前面
  if (brief) {
    const warnings = renderWarnings(brief);
    if (warnings) wrap.append(warnings);
  }

  return wrap;
}

// ── 收藏（本地关注）──────────────────────────────────────────

function renderBookmarks() {
  const wrap = el('div', { class: 'detail' });

  wrap.append(el('div', { class: 'trend-head' },
    el('input', {
      class: 'filter topic-input',
      placeholder: '筛选已收藏',
      value: state.bookmarkFilter ?? '',
      oninput: (e) => { state.bookmarkFilter = e.target.value; render(); },
    }),
    el('span', { class: 'trend-meta', text: '仅存在本机，不影响 GitHub' }),
  ));

  if (!state.bookmarks) {
    wrap.append(el('div', { class: 'empty', text: '还没有收藏。打开任意仓库点「收藏」即可加入。' }));
    stage.replaceChildren(wrap);
    meta.replaceChildren();
    return;
  }

  const q = (state.bookmarkFilter ?? '').trim().toLowerCase();
  const items = (state.bookmarks.items ?? []).filter(
    (it) => !q || it.fullName.toLowerCase().includes(q) || (it.tagline ?? '').toLowerCase().includes(q),
  );

  wrap.append(el('div', { class: 'trend-summary' }, `${items.length} 个收藏`));

  for (const it of items) {
    wrap.append(el('div', { class: 'srow' },
      el('button', {
        class: 'srow-main',
        onclick: () => load(it.fullName),
      },
        el('div', { class: 'tname', text: it.fullName }),
        el('div', { class: 'ttag', text: it.tagline ?? it.description ?? '（还没有信息，点巡检获取）' }),
      ),
      el('div', { class: 'tstats' },
        it.releaseTag ? el('span', { class: 'tstars', text: it.releaseTag }) : null,
        it.stars !== null && it.stars !== undefined ? el('span', { class: 'tlang', text: `★${fmtNum(it.stars)}` }) : null,
      ),
      el('button', {
        class: 'ref star-toggle',
        style: 'cursor:pointer',
        text: '移出',
        onclick: () => toggleBookmark(it.fullName, false),
      }),
    ));
  }

  if (items.length === 0) wrap.append(el('div', { class: 'empty', text: '无匹配' }));
  stage.replaceChildren(wrap);
  meta.replaceChildren(el('span', { text: `收藏 · ${(state.bookmarks.items ?? []).length}` }));
}

async function loadBookmarks() {
  try {
    const res = await fetch('/api/v1/bookmarks');
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.bookmarks = body;
  } catch (err) {
    state.bookmarks = { items: [], error: err?.message };
  }
  render();
}

// ── 标星（GitHub）───────────────────────────────────────────

function renderStars() {
  const wrap = el('div', { class: 'detail' });

  const head = el('div', { class: 'trend-head' },
    el('input', {
      class: 'filter topic-input',
      placeholder: '搜索仓库 / 标签',
      value: state.starFilter,
      oninput: (e) => { state.starFilter = e.target.value; render(); },
    }),
    el('select', {
      class: 'lang-select',
      onchange: (e) => { state.starLang = e.target.value; render(); },
    }, languageOptions(state.stars?.items ?? [])),
    el('button', { class: 'ref', style: 'cursor:pointer', text: '同步', onclick: () => syncStars() }),
    el('button', { class: 'ref', style: 'cursor:pointer', text: '生成中文标签', onclick: () => backfillTaglines() }),
    state.writeEnabled
      ? el('span', { class: 'trend-meta', text: '写操作已开启' })
      : el('span', { class: 'trend-meta', text: '只读（GA_ALLOW_WRITE=1 可开启标星）' }),
  );
  wrap.append(head);

  if (state.starsError && !state.starsLoading) {
    wrap.append(errorBox(state.starsError, () => loadStars()));
    stage.replaceChildren(wrap);
    meta.replaceChildren();
    return;
  }
  if (!state.stars) {
    wrap.append(el('div', { class: 'empty' }, '点「同步」从 GitHub 拉取你账号里的标星仓库'));
    stage.replaceChildren(wrap);
    meta.replaceChildren();
    return;
  }

  const all = state.stars.items ?? [];
  const q = state.starFilter.trim().toLowerCase();
  const items = all.filter((it) => {
    if (state.starLang && (it.language ?? '') !== state.starLang) return false;
    if (!q) return true;
    return it.fullName.toLowerCase().includes(q)
      || (it.description ?? '').toLowerCase().includes(q)
      || (it.tagline ?? '').toLowerCase().includes(q)
      || (it.topics ?? []).some((t) => t.toLowerCase().includes(q));
  });

  wrap.append(el('div', { class: 'trend-summary' },
    `${items.length} / ${all.length} 个标星`));

  for (const it of items) {
    wrap.append(el('div', { class: 'srow' },
      el('button', {
        class: 'srow-main',
        onclick: () => load(it.fullName),
      },
        el('div', { class: 'tname', text: it.fullName }),
        el('div', { class: 'ttag', text: it.tagline ?? it.description ?? '' }),
      ),
      el('div', { class: 'tstats' },
        it.stars !== null ? el('span', { class: 'tstars', text: `★${fmtNum(it.stars)}` }) : null,
        el('span', { class: 'tlang', text: it.language ?? '' }),
      ),
      state.writeEnabled
        ? el('button', {
            class: 'ref star-toggle',
            style: 'cursor:pointer',
            text: '取消',
            onclick: () => toggleStar(it.fullName, false),
          })
        : null,
    ));
  }

  if (items.length === 0) wrap.append(el('div', { class: 'empty', text: '无匹配' }));
  stage.replaceChildren(wrap);

  meta.replaceChildren(
    el('span', { text: `标星 · ${all.length}` }),
    el('span', { class: 'spacer' }),
    !state.writeEnabled ? el('span', { text: '只读模式' }) : null,
  );
}

function languageOptions(items) {
  const langs = [...new Set(items.map((i) => i.language).filter(Boolean))].sort();
  return [el('option', { value: '', text: '全部语言' }), ...langs.map((l) =>
    el('option', { value: l, text: l, ...(l === state.starLang ? { selected: 'selected' } : {}) }))];
}

async function loadStars() {
  state.starsLoading = true;
  render();
  try {
    const res = await fetch('/api/v1/stars');
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.stars = body;
    state.writeEnabled = Boolean(body.writeEnabled) || state.writeEnabled;
    state.starsError = null;
  } catch (err) {
    state.starsError = err?.message ?? '读取失败';
  } finally {
    state.starsLoading = false;
    render();
  }
}

async function syncStars() {
  state.starsLoading = true;
  state.starsError = null;
  setStatus('同步收藏', true);
  render();
  try {
    const res = await fetch('/api/v1/stars/sync', { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    toast(`已同步 ${body.total} 个标星`);
    setStatus('');
    await loadStars();
  } catch (err) {
    state.starsError = err?.message ?? '同步失败';
    state.starsLoading = false;
    setStatus('');
    render();
  }
}

/** 按需给收藏补中文一句话。默认只处理 40 个，避免一次点击烧掉上百次调用。 */
async function backfillTaglines() {
  setStatus('生成中文标签', true);
  try {
    const res = await fetch('/api/v1/stars/taglines?limit=40', { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    toast(`已处理 ${body.updated} 个`);
    setStatus('');
    await loadStars();
  } catch (err) {
    setStatus('');
    toast(err?.message ?? '生成失败');
  }
}

async function toggleBookmark(fullName, on) {
  const [owner, name] = fullName.split('/');
  if (!owner || !name) return;
  try {
    const res = await fetch(`/api/v1/bookmarks/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, {
      method: on ? 'PUT' : 'DELETE',
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    if (body.bookmarked) track('repo.bookmark');
    toast(on ? '已加入收藏' : '已移出收藏');
    const tab = findTab(fullName);
    if (tab?.view) tab.view.bookmarked = body.bookmarked;
    state.bookmarks = null;
    render();
  } catch (err) {
    toast(err?.message ?? '操作失败');
  }
}

async function toggleStar(fullName, starred) {
  const [owner, name] = fullName.split('/');
  if (!owner || !name) return;
  if (!state.writeEnabled) {
    toast('标星需要 GA_ALLOW_WRITE=1（会使用账号的公开仓库读写权限）');
    return;
  }
  try {
    const res = await fetch(`/api/v1/stars/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, {
      method: starred ? 'PUT' : 'DELETE',
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    if (body.starred) track('repo.star');
    toast(starred ? '已标星' : '已取消标星');

    const tab = findTab(fullName);
    if (tab?.view) {
      const changed = Boolean(tab.view.starred) !== body.starred;
      tab.view.starred = body.starred;
      // 星数要当场 ±1：只翻转徽标不改数字，用户会以为操作没生效而反复点击
      // （这正是「取消 star 但数字还是 1」的直接原因）
      const h = tab.view.profile?.health;
      if (changed && h && typeof h.stars === 'number') {
        h.stars = Math.max(0, h.stars + (body.starred ? 1 : -1));
      }
      render();
    }
    await loadStars();
  } catch (err) {
    toast(err?.message ?? '操作失败');
  }
}

// ── 懂我：口味画像与推荐 ────────────────────────────────────

const CONF_TEXT = { ok: '样本充足', low: '样本偏少，仅供参考', insufficient: '样本不足' };

async function loadTaste(forceRec = false) {
  if (!state.taste) {
    try {
      state.taste = await fetch('/api/v1/taste').then((r) => r.json());
    } catch (err) {
      state.taste = { error: err?.message ?? '读取失败' };
    }
    render();
  }
  if (!state.recs || forceRec) {
    state.recLoading = true;
    render();
    try {
      const res = await fetch('/api/v1/recommend');
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      state.recs = body;
      if (body.picks?.length) track('recommend.batch');
    } catch (err) {
      track('recommend.failed');
      state.recs = { error: err?.message ?? '推荐失败', picks: [] };
    } finally {
      state.recLoading = false;
      render();
    }
  }
}

function tasteRow(label, items, keyOf) {
  if (!items || items.length === 0) return null;
  return el('div', { class: 'taste-row' },
    el('span', { class: 'taste-key', text: label }),
    el('span', { class: 'taste-vals' }, items.map((it) =>
      el('span', { class: 'taste-tag' },
        el('span', { text: keyOf(it) }),
        el('b', { text: String(it.repos) }),
      ))),
  );
}

function renderTasteCard(taste) {
  const card = el('section', { class: 'section taste-card' });
  card.append(el('div', { class: 'section-head' },
    el('h2', { text: '你的口味' }),
    el('span', { class: `count conf-${taste.confidence}`, text: CONF_TEXT[taste.confidence] ?? taste.confidence })));

  card.append(el('div', { class: 'taste-sample' },
    `标星 ${taste.sample.starred} · 收藏 ${taste.sample.bookmarked} · 解析 ${taste.sample.analyzed}`));

  const rows = [
    tasteRow('话题', taste.topics.slice(0, 10), (x) => x.topic),
    tasteRow('语言', taste.languages.slice(0, 6), (x) => x.language),
    tasteRow('形态', taste.kinds.slice(0, 5), (x) => x.kind),
  ].filter(Boolean);
  if (rows.length === 0) card.append(el('div', { class: 'empty', text: '还没有足够的行为，先标星或解析几个项目' }));
  for (const r of rows) card.append(r);

  if (taste.avoid?.topics?.length) {
    card.append(el('div', { class: 'taste-row' },
      el('span', { class: 'taste-key', text: '回避' }),
      el('span', { class: 'taste-vals' }, taste.avoid.topics.slice(0, 6).map((t) =>
        el('span', { class: 'taste-tag is-avoid', text: t })))));
  }

  card.append(el('div', { class: 'field-hint', style: 'margin-top:10px' },
    '以上全部由你的标星、收藏、解析结论与打开记录算出，可以追溯，不是模型猜的'));
  return card;
}

function renderTaste() {
  const wrap = el('div', { class: 'detail' });

  const head = el('div', { class: 'section-head' },
    el('h2', { text: '懂我' }),
    el('span', { class: 'count', text: '越用越准' }),
    el('span', { style: 'flex:1' }),
    el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      text: state.recLoading ? '换一批中…' : '换一批',
      onclick: () => { track('recommend.refresh'); state.recs = null; loadTaste(true); },
    }));
  wrap.append(head);

  if (!state.taste) {
    wrap.append(skeletonRows());
  } else if (state.taste.error) {
    wrap.append(errorBox(state.taste.error, () => { state.taste = null; loadTaste(); }));
  } else {
    wrap.append(renderTasteCard(state.taste));

    const recs = state.recs;
    wrap.append(el('div', { class: 'section-head', style: 'margin-top:24px' },
      el('h2', { text: '为你推荐' }),
      recs && !recs.error ? el('span', { class: 'count', text: recs.source === 'llm' ? '模型挑选并解释' : '按匹配分排序' }) : null));

    if (!recs || state.recLoading) {
      wrap.append(skeletonRows());
    } else if (recs.error) {
      wrap.append(errorBox(recs.error, () => loadTaste(true)));
    } else {
      // 说明最多一条：多条提示会变成噪音，而这里通常只有「为什么没有个性化解释」
      const note = (recs.notes ?? [])[0];
      if (note) wrap.append(el('div', { class: 'rec-note', text: note }));
      if (recs.picks.length === 0) {
        wrap.append(el('div', { class: 'empty', text: '暂时没有可推荐的新项目' }));
      }
      for (const p of recs.picks) wrap.append(renderRecCard(p));
    }
  }

  stage.replaceChildren(wrap);
  meta.replaceChildren(el('span', { text: state.taste ? '基于你的行为实时计算' : '' }));
}

function renderRecCard(p) {
  const open = () => { track('recommend.open'); load(p.fullName); };
  const c = p.candidate;
  const card = el('div', {
    class: `rec-card fit-${p.fit}`,
    style: 'cursor:pointer',
    // 整张卡片可点：之前只有标题和「打开」可点，点说明文字没反应
    onclick: open,
  });

  card.append(el('div', { class: 'rec-top' },
    el('a', {
      class: 'rec-name',
      href: '#',
      text: p.fullName,
      onclick: (e) => { e.preventDefault(); e.stopPropagation?.(); open(); },
    }),
    el('span', { class: 'rec-stats', text: `★${fmtNum(c.stars)} · ${c.language ?? '未知语言'}` }),
  ));

  card.append(el('div', { class: 'rec-why', text: p.why }));

  const foot = el('div', { class: 'rec-foot' },
    el('span', { class: 'rec-reasons', text: `匹配：${c.reasons.join(' · ')}` }),
    el('span', { style: 'flex:1' }),
    el('button', { class: 'ref', style: 'cursor:pointer', text: '打开', onclick: (e) => { e?.stopPropagation?.(); open(); } }),
    el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      text: '收藏',
      onclick: (e) => { e?.stopPropagation?.(); bookmarkFromRec(p.fullName); },
    }),
    el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      text: '不看',
      onclick: (e) => { e?.stopPropagation?.(); dismissRec(p.fullName); },
    }),
  );
  card.append(foot);
  return card;
}

async function dismissRec(fullName) {
  track('recommend.dismiss');
  state.recs = { ...state.recs, picks: state.recs.picks.filter((p) => p.fullName !== fullName) };
  render();
  try {
    await fetch('/api/v1/interactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fullName, kind: 'dismiss' }),
    });
    toast('已记录，之后少推这类');
  } catch {
    toast('记录失败');
  }
}

async function bookmarkFromRec(fullName) {
  try {
    const [owner, name] = fullName.split('/');
    const res = await fetch(`/api/v1/bookmarks/${owner}/${name}`, { method: 'PUT' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const tab = findTab(fullName);
    track('recommend.save');
    if (tab?.view) tab.view.bookmarked = true;
    state.bookmarks = null;
    state.recs = { ...state.recs, picks: state.recs.picks.filter((p) => p.fullName !== fullName) };
    render();
    toast('已收藏');
  } catch {
    toast('收藏失败');
  }
}

// ── 技术雷达：历史解析结论的检索与导出 ──────────────────────

const LABEL_TEXT = { worth: '值得用', watch: '观望', skip: '不建议' };

async function loadRadar() {
  try {
    const params = new URLSearchParams();
    if (state.radarQuery) params.set('q', state.radarQuery);
    if (state.radarLabel) params.set('label', state.radarLabel);
    const res = await fetch(`/api/v1/radar?${params.toString()}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.radar = body;
  } catch (err) {
    state.radar = { error: err?.message ?? '读取失败', items: [], labels: {} };
  }
  render();
}

function renderRadar() {
  const wrap = el('div', { class: 'detail' });

  wrap.append(el('div', { class: 'section-head' },
    el('h2', { text: '技术雷达' }),
    el('span', { class: 'count', text: '你解析过的项目，按结论归档' }),
    el('span', { style: 'flex:1' }),
    el('a', {
      class: 'ref',
      href: '/api/v1/radar/export',
      download: 'radar.md',
      text: '导出 Markdown',
    })));

  const input = el('input', {
    class: 'filter',
    placeholder: '搜索：仓库名、一句话定位、判断理由',
    value: state.radarQuery,
    oninput: (e) => {
      state.radarQuery = e.target.value;
      clearTimeout(state.radarTimer);
      state.radarTimer = setTimeout(() => loadRadar(), 300);
    },
  });
  wrap.append(el('div', { class: 'radar-bar' }, input));

  const radar = state.radar;
  if (!radar) {
    wrap.append(skeletonRows());
  } else if (radar.error) {
    wrap.append(errorBox(radar.error, () => loadRadar()));
  } else {
    const labels = radar.labels ?? {};
    const chips = [['', '全部', radar.items.length]];
    for (const key of ['worth', 'watch', 'skip']) {
      if (labels[key]) chips.push([key, LABEL_TEXT[key], labels[key]]);
    }
    wrap.append(el('div', { class: 'chips' }, chips.map(([key, text, n]) =>
      el('button', {
        class: `chip-no${state.radarLabel === key ? ' on' : ''}`,
        style: 'cursor:pointer',
        text: `${text} ${n}`,
        onclick: () => { state.radarLabel = key; loadRadar(); },
      }))));

    if (radar.items.length === 0) {
      wrap.append(el('div', { class: 'empty', text: state.radarQuery || state.radarLabel ? '没有符合条件的解析' : '还没有解析记录' }));
    } else {
      if (state.radarSelected.size > 0) {
        wrap.append(el('div', { class: 'compare-bar' },
          el('span', { text: `已选 ${state.radarSelected.size} 个` }),
          el('span', { style: 'flex:1' }),
          el('button', {
            class: 'ref',
            style: 'cursor:pointer',
            text: '清空',
            onclick: () => { state.radarSelected.clear(); render(); },
          }),
          el('button', {
            class: 'ref primary',
            style: 'cursor:pointer',
            text: state.compareLoading ? '对比中…' : '对比',
            onclick: () => runCompare(),
          }),
        ));
      }

      if (state.compareLoading) {
        wrap.append(el('div', { class: 'compare-loading' },
          el('div', { class: 'trend-summary', text: '正在对比（需要拉取这些仓库的最新指标，通常 5–15 秒）' }),
          skeletonRows()));
      } else if (state.compare) {
        wrap.append(renderCompare(state.compare));
      }

      for (const a of radar.items) {
        const picked = state.radarSelected.has(a.fullName);
        wrap.append(el('div', { class: `radar-item${picked ? ' picked' : ''}` },
          el('input', {
            type: 'checkbox',
            class: 'radar-check',
            ...(picked ? { checked: 'checked' } : {}),
            onchange: (e) => {
              if (e.target.checked) state.radarSelected.add(a.fullName);
              else state.radarSelected.delete(a.fullName);
              if (state.compare) state.compare = null;
              render();
            },
          }),
          el('div', { class: 'radar-main', style: 'cursor:pointer', onclick: () => load(a.fullName) },
            el('div', { class: 'radar-top' },
              el('span', { class: 'radar-name', text: a.fullName }),
              el('span', { class: `radar-label is-${a.label}`, text: LABEL_TEXT[a.label] ?? a.label }),
              a.kind ? el('span', { class: 'radar-kind', text: a.kind }) : null,
            ),
            el('div', { class: 'radar-line', text: a.oneLiner }),
            a.reason ? el('div', { class: 'radar-reason', text: a.reason }) : null,
          ),
          // 只保留日期：解析花了多少 token 是内部成本，与「这个结论还新不新」无关
          el('div', { class: 'radar-side' },
            el('span', {
              class: 'radar-date',
              text: relTime(a.analyzedAt),
              ...(a.tokens ? { title: `解析消耗 ${a.tokens.toLocaleString('zh-CN')} tokens` } : {}),
            }),
          ),
        ));
      }
    }
  }

  stage.replaceChildren(wrap);
  meta.replaceChildren(el('span', {
    text: radar && !radar.error ? `${radar.items.length} 个项目` : '',
  }));
}

async function runCompare() {
  if (state.radarSelected.size < 2) {
    toast('至少选 2 个仓库');
    return;
  }
  const started = performance.now();
  state.compareLoading = true;
  render();
  try {
    const res = await fetch('/api/v1/compare', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targets: [...state.radarSelected], explain: true }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.compare = body;
    track('compare.done', performance.now() - started);
  } catch (err) {
    track('compare.failed');
    toast(err?.message ?? '对比失败');
  } finally {
    state.compareLoading = false;
    render();
  }
}

function renderCompare(cmp) {
  const box = el('section', { class: 'compare-box' });

  const cols = cmp.columns;
  const table = el('table', { class: 'cmp-table' });
  const thead = el('thead');
  const hr = el('tr');
  hr.append(el('th', { class: 'cmp-dim', text: '维度' }));
  for (const c of cols) {
    hr.append(el('th', {},
      el('a', { href: '#', text: c.fullName, onclick: (e) => { e.preventDefault(); load(c.fullName); } }),
      c.hasAnalysis ? null : el('span', { class: 'cmp-noanalysis', text: '未解析' }),
    ));
  }
  thead.append(hr);
  table.append(thead);

  const bestOf = (row) => {
    if (!row.best) return null;
    const nums = row.values.map((v) => (typeof v === 'number' ? v : null));
    const valid = nums.filter((v) => v !== null);
    if (valid.length < 2) return null;
    return row.best === 'high' ? Math.max(...valid) : Math.min(...valid);
  };

  const tbody = el('tbody');
  let lastGroup = '';
  for (const row of cmp.rows) {
    if (row.group !== lastGroup) {
      lastGroup = row.group;
      const sep = el('tr', { class: 'cmp-sep' });
      sep.append(el('td', { colspan: String(cols.length + 1), text: row.group === 'facts' ? '客观指标（程序计算）' : '判断结论（模型生成，已过闸门）' }));
      tbody.append(sep);
    }

    const best = bestOf(row);
    const tr = el('tr');
    tr.append(el('td', { class: 'cmp-dim', text: row.label }));
    row.values.forEach((v) => {
      const isBest = best !== null && v === best;
      const text = v === null || v === '' ? '—' : String(v);
      tr.append(el('td', { class: `cmp-cell${isBest ? ' is-best' : ''}${text === '—' ? ' is-empty' : ''}`, text }));
    });
    tbody.append(tr);
  }
  table.append(tbody);
  box.append(table);

  if (cmp.summary) {
    box.append(el('div', { class: 'cmp-summary' },
      el('div', { class: 'cmp-summary-label', text: '怎么选（模型基于上表生成）' }),
      el('div', { class: 'cmp-summary-text', text: cmp.summary })));
  }
  for (const w of cmp.warnings ?? []) box.append(el('div', { class: 'hint', text: w }));

  box.append(el('div', { class: 'field-hint', style: 'margin-top:8px' },
    '对比只用已有结论，不会为了对比重新解析（那样是几倍成本）'));

  return box;
}

// ── 设置 ────────────────────────────────────────────────────

function field(label, input, hint) {
  return el('label', { class: 'field' },
    el('span', { class: 'field-label', text: label }),
    el('span', { class: 'field-body' }, input, hint ? el('span', { class: 'field-hint', text: hint }) : null),
  );
}

async function loadSettings() {
  try {
    const days = state.insightDays;
    const report = metrics.flush().then(() => fetch(`/api/v1/insights?days=${days}`))
      .then(r => r.ok ? r.json() : null).catch(() => null);
    const [s, u, st, insights] = await Promise.all([
      fetch('/api/v1/settings').then((r) => r.json()),
      fetch('/api/v1/usage?days=30').then((r) => r.json()),
      fetch('/api/v1/storage').then((r) => r.json()),
      report,
    ]);
    if (days !== state.insightDays) return;
    state.insights = insights?.current && insights.previous ? insights : null;
    if (state.insights) metrics.setEnabled(insights.enabled);
    state.settingsSaving = false;
    state.settings = s;
    state.usage = u;
    state.storage = st;
  } catch (err) {
    state.settings = { error: err?.message ?? '读取失败' };
  }
  render();
}

async function saveSettings(patch) {
  state.settingsSaving = true;
  render();
  try {
    const res = await fetch('/api/v1/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    }
    lastSemantic = null;
    unpickedQuery = null;
    toast('已保存');
    await loadSettings();
  } catch (err) {
    toast(err?.message ?? '保存失败');
    state.settingsSaving = false;
    render();
  }
}

function secretRow(current, placeholder, onSave, onClear) {
  const input = el('input', {
    class: 'field-input',
    type: 'password',
    placeholder: current ? `已配置 ${placeholder}` : '未配置',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  return el('div', { class: 'secret-row' },
    input,
    el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      text: '保存',
      onclick: () => {
        if (!input.value.trim()) {
          toast('先填写再保存');
          return;
        }
        onSave(input.value.trim());
        input.value = '';
      },
    }),
    current
      ? el('button', { class: 'ref', style: 'cursor:pointer', text: '清除', onclick: onClear })
      : null,
  );
}

function renderUsage(usage) {
  const box = el('div', { class: 'usage' });
  if (!usage) return box;

  const n = (v) => v.toLocaleString('zh-CN');
  box.append(el('div', { class: 'usage-head' },
    el('div', {},
      el('div', { class: 'usage-num', text: n(usage.total.tokens) }),
      el('div', { class: 'num-key', text: `近 30 天 tokens · ${usage.total.calls} 次调用` })),
    el('div', {},
      el('div', { class: 'usage-num', text: n(usage.today.tokens) }),
      el('div', { class: 'num-key', text: '今日 tokens' })),
  ));

  if (usage.byTask.length > 0) {
    box.append(el('div', { class: 'usage-block' },
      el('div', { class: 'usage-label', text: '按任务' }),
      ...usage.byTask.map((t) => el('div', { class: 'usage-row' },
        el('span', { class: 'usage-key', text: TASK_LABEL[t.task] ?? t.task }),
        el('span', { class: 'usage-val', text: `${n(t.tokens)} tokens · ${t.calls} 次` })))));
  }

  if (usage.byModel.length > 0) {
    box.append(el('div', { class: 'usage-block' },
      el('div', { class: 'usage-label', text: '按模型' }),
      ...usage.byModel.map((m) => el('div', { class: 'usage-row' },
        el('span', { class: 'usage-key mono', text: m.model }),
        el('span', { class: 'usage-val', text: `${n(m.tokens)} tokens · ${m.calls} 次` })))));
  }

  if (usage.byDay.length > 1) {
    const max = Math.max(...usage.byDay.map((d) => d.tokens), 1);
    box.append(el('div', { class: 'usage-block' },
      el('div', { class: 'usage-label', text: '按天' }),
      el('div', { class: 'spark' }, usage.byDay.map((d) =>
        el('span', {
          class: 'spark-bar',
          style: `height:${Math.max(2, Math.round((d.tokens / max) * 34))}px`,
          title: `${d.day} · ${n(d.tokens)} tokens`,
        })))));
  }
  return box;
}

const TASK_LABEL = { search: '语义搜索', recommend: '个性化推荐', compare: '项目对比', analysis: '解析', tagline: '中文一句话', translate: 'README 翻译' };

async function updateMetrics(enabled) {
  const clear = enabled === null;
  if (clear && !confirm('清空本机的使用统计和视图计数？不会删除历史备份、口味画像、解析、标星或收藏。')) return;
  try {
    await metrics.flush();
    const res = await fetch('/api/v1/insights', clear ? { method: 'DELETE' } : {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }),
    });
    if (!res.ok) throw new Error();
    unpickedQuery = null;
    if (!clear) metrics.setEnabled(enabled);
    toast(clear ? '已清空本机使用统计' : enabled ? '已开启本机统计' : '已暂停本机统计');
  } catch {
    toast('统计设置未更改，请重试');
  }
  await loadSettings();
}

function renderInsights({ current, previous, enabled }) {
  const section = el('section', { class: 'section settings-block' });
  section.append(el('div', { class: 'section-head' },
    el('h2', { text: '使用统计' }),
    el('div', { class: 'seg' }, [7, 30].map(days => el('button', {
      class: state.insightDays === days ? 'active' : '', text: `${days} 天`,
      onclick: () => { state.insightDays = days; void loadSettings(); },
    }))),
    el('span', { style: 'flex:1' }),
    el('button', { class: 'ref', text: '清空统计', onclick: () => updateMetrics(null) }),
  ));
  section.append(field('仅本机统计', el('input', {
    type: 'checkbox', class: 'field-check', checked: enabled,
    onchange: e => updateMetrics(e.target.checked),
  }), '按天汇总操作次数与耗时，保留 90 天。不记录搜索词、项目名或正文。此开关也控制视图计数，不影响「懂我」和模型用量。'));

  const box = el('div', { class: 'usage' });
  const count = key => current.metrics[key]?.count ?? 0;
  const duration = ms => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} 秒`;
  const row = (label, value) => el('div', { class: 'usage-row' },
    el('span', { class: 'usage-key' }, label), el('span', { class: 'usage-val' }, value));
  box.append(el('div', { class: 'usage-label' }, `${current.from} 至 ${current.until} · ${current.activeDays} 天有记录`));
  if (!current.activeDays) box.append(el('div', { class: 'field-hint' }, '此期间还没有统计样本。'));
  for (const [key, name] of [['semantic', '语义搜索'], ['keyword', '关键词补全']]) {
    const results = count(`${key}.results`), empty = count(`${key}.empty`), failed = count(`${key}.failed`);
    if (results + empty + failed) box.append(row(name, `有结果 ${results} · 有选择 ${count(`${key}.selected`)} · 空 ${empty} · 失败 ${failed}`));
  }
  if (count('tab.background') + count('tab.seen') + count('tab.unseen')) {
    box.append(row('后台项目', `新开 ${count('tab.background')} · 首次查看 ${count('tab.seen')} · 未看即关 ${count('tab.unseen')}`));
  }
  for (const key of ['analysis.profile', 'analysis.fresh', 'analysis.model', 'analysis.cached', 'analysis.render']) {
    const m = current.metrics[key];
    if (m?.samples) box.append(row(m.label, `平均 ${duration(m.avgMs)} · ${m.samples} 次${m.slow ? ` · ≥10 秒 ${m.slow} 次` : ''}`));
  }
  const keys = new Set([...Object.keys(current.metrics), ...Object.keys(previous.metrics)]);
  if (keys.size) box.append(el('details', { class: 'metric-detail' },
    el('summary', {}, `全部统计 · 本期与上期（${previous.from} 至 ${previous.until}）`),
    el('div', { class: 'field-hint' }, '按操作发生日计数。每批新搜索结果只计首次选择，后台打开也算选择。无记录显示 —。各阶段样本可能不同，耗时不能相加。'),
    ...[...keys].sort().map(key => {
      const now = current.metrics[key], prev = previous.metrics[key];
      const value = m => !m ? '—' : `${m.count} 次${m.samples ? ` / ${duration(m.avgMs)}` : ''}`;
      return row((now ?? prev).label, `${value(now)}　对比　${value(prev)}`);
    }),
  ));
  section.append(box);
  return section;
}

function renderSettings() {
  const cfg = state.settings;
  const wrap = el('div', { class: 'detail' });

  wrap.append(el('div', { class: 'section-head' }, el('h2', { text: '设置' })));

  if (!cfg) {
    wrap.append(skeletonRows());
    stage.replaceChildren(wrap);
    meta.replaceChildren();
    return;
  }
  if (cfg.error) {
    wrap.append(el('div', { class: 'notice', text: cfg.error }));
    stage.replaceChildren(wrap);
    meta.replaceChildren();
    return;
  }

  // 模型
  const llm = cfg.llm;
  wrap.append(el('section', { class: 'section settings-block' },
    el('div', { class: 'section-head' }, el('h2', { text: '模型' })),
    field('API Key', secretRow(llm.keyConfigured, llm.keyMasked, (v) => saveSettings({ deepseekApiKey: v }), () => saveSettings({ deepseekApiKey: '' })),
      llm.origins.apiKey === 'env' ? '当前来自 .env，保存后以界面为准' : '仅存本机数据库'),
    field('接口地址', el('input', { class: 'field-input', value: llm.baseUrl, onchange: (e) => saveSettings({ deepseekBaseUrl: e.target.value }) }), '兼容 OpenAI 协议的地址'),
    field('主模型', el('input', { class: 'field-input', value: llm.model, onchange: (e) => saveSettings({ deepseekModel: e.target.value }) }), '判断、能力、导读用它'),
    field('快模型', el('input', { class: 'field-input', value: llm.modelFast, onchange: (e) => saveSettings({ deepseekModelFast: e.target.value }) }), '用于语义搜索和中文一句话'),
  ));

  // GitHub
  wrap.append(el('section', { class: 'section settings-block' },
    el('div', { class: 'section-head' }, el('h2', { text: 'GitHub' })),
    field('Token', secretRow(cfg.github.tokenConfigured, cfg.github.tokenMasked, (v) => saveSettings({ githubToken: v }), () => saveSettings({ githubToken: '' })),
      cfg.github.origin === 'env' ? '当前来自 .env，保存后以界面为准' : '只读公开数据即可；标星需要 public_repo 或 repo'),
    field('允许标星',
      el('input', {
        type: 'checkbox',
        class: 'field-check',
        ...(cfg.allowWrite ? { checked: 'checked' } : {}),
        onchange: (e) => saveSettings({ allowWrite: Boolean(e.target.checked) }),
      }),
      '开启后本工具可以修改你账号的标星状态'),
  ));

  // 通知
  wrap.append(el('section', { class: 'section settings-block' },
    el('div', { class: 'section-head' }, el('h2', { text: '通知' })),
    field('涨幅提醒',
      el('input', {
        type: 'checkbox',
        class: 'field-check',
        ...(cfg.notifySurge ? { checked: 'checked' } : {}),
        onchange: (e) => saveSettings({ notifySurge: Boolean(e.target.checked) }),
      }),
      '默认关闭：「涨幅显著」曾占全部通知的三分之二，实际很少有人认真看'),
  ));

  // 用量
  wrap.append(el('section', { class: 'section settings-block' },
    el('div', { class: 'section-head' }, el('h2', { text: '用量' })),
    renderUsage(state.usage),
  ));

  if (state.insights) wrap.append(renderInsights(state.insights));

  // 存储与巡检
  wrap.append(el('section', { class: 'section settings-block' },
    el('div', { class: 'section-head' },
      el('h2', { text: '存储与巡检' }),
      el('span', { style: 'flex:1' }),
      el('button', { class: 'ref', style: 'cursor:pointer', text: '立即巡检', onclick: () => refreshWatchNow() }),
      el('button', { class: 'ref', style: 'cursor:pointer', text: '立即备份', onclick: () => backupNow() }),
      el('button', { class: 'ref', style: 'cursor:pointer', text: '清理', onclick: () => pruneStorage() }),
    ),
    renderStorage(state.storage),
  ));

  stage.replaceChildren(wrap);
  meta.replaceChildren(el('span', { text: state.settingsSaving ? '保存中…' : '设置即时生效，无需重启' }));
}

/** 使用统计：判断哪些视图真的有人用，比看代码猜有用。 */
function renderViewStats(views) {
  if (!Array.isArray(views) || views.length === 0) {
    return el('div', { class: 'field-hint', text: '还没有使用记录' });
  }
  const total = views.reduce((a, v) => a + v.count, 0);
  return el('div', { class: 'storage-grid' }, views.map((v) =>
    el('div', { class: 'usage-row' },
      el('span', { class: 'usage-key', text: VIEW_LABEL[v.view] ?? v.view }),
      el('span', { class: 'usage-val', text: `${v.count} 次 · ${Math.round((v.count / total) * 100)}%` }),
    )));
}

const VIEW_LABEL = {
  repo: '解析',
  taste: '懂我',
  radar: '雷达',
  trending: '趋势',
  topic: '话题',
  explore: '探索',
  stars: '标星',
  bookmarks: '收藏',
  settings: '设置',
};

function renderStorage(storage) {
  if (!storage) return el('div', { class: 'empty', text: '读取中…' });

  // 防御：任何一个接口失败都不该把整页拖崩
  const tables = Array.isArray(storage.tables) ? storage.tables : [];

  const box = el('div', { class: 'usage' });
  box.append(el('div', { class: 'usage-label', text: '数据表行数' }),
    el('div', { class: 'storage-grid' }, tables
      .filter((t) => t.rows > 0)
      .map((t) => el('div', { class: 'usage-row' },
        el('span', { class: 'usage-key mono', text: t.table }),
        el('span', { class: 'usage-val', text: t.rows.toLocaleString('zh-CN') })))));

  box.append(el('div', { class: 'field-hint', style: 'margin-top:10px' },
    storage.lastMaintenanceAt
      ? `上次清理 ${relTime(storage.lastMaintenanceAt)} · 榜单明细保 90 天、长期按天聚合，已读通知保 30 天，每仓留最近 3 份解析`
      : '尚未执行过清理'));

  const backups = Array.isArray(storage.backups) ? storage.backups : [];
  box.append(el('div', { class: 'usage-label', style: 'margin-top:14px', text: '数据库备份' }));
  box.append(el('div', { class: 'field-hint' },
    backups.length === 0
      ? '还没有备份'
      : `共 ${backups.length} 份，最近一份 ${relTime(backups[0].at)}（${(backups[0].sizeBytes / 1048576).toFixed(1)}MB）· 启动时与每天各备份一次，保留 7 份`));
  if (backups.length > 0) {
    box.append(el('div', { class: 'storage-grid' }, backups.slice(0, 7).map((b) =>
      el('div', { class: 'usage-row' },
        el('span', { class: 'usage-key mono', text: (b.name ?? '').replace('ga-', '').replace('.db', '') }),
        el('span', { class: 'usage-val', text: `${(b.sizeBytes / 1048576).toFixed(1)}MB` })))));
  }

  box.append(el('div', { class: 'usage-label', style: 'margin-top:14px', text: '视图使用次数' }));
  box.append(renderViewStats(storage.views));
  return box;
}

async function refreshWatchNow() {
  setStatus('巡检中', true);
  try {
    const res = await fetch('/api/v1/watch/refresh', { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    toast(`检查 ${body.checked} 个，新发布 ${body.newReleases.length}，归档 ${body.newlyArchived.length}`);
    setStatus('');
    refreshInbox();
    await loadSettings();
  } catch (err) {
    setStatus('');
    toast(err?.message ?? '巡检失败');
  }
}

async function backupNow() {
  setStatus('备份中', true);
  try {
    const res = await fetch('/api/v1/storage/backup', { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    toast(`已备份 ${body.file}（${(body.sizeBytes / 1048576).toFixed(1)}MB）`);
    setStatus('');
    await loadSettings();
  } catch (err) {
    setStatus('');
    toast(err?.message ?? '备份失败');
  }
}

async function pruneStorage() {
  setStatus('清理中', true);
  try {
    const res = await fetch('/api/v1/storage/prune', { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    toast(`清理完成（已先备份 ${body.backup ?? ''}）：明细 -${body.trendDeleted}，缓存 -${body.fetchCacheDeleted}，通知 -${body.notificationsDeleted}，旧解析 -${body.briefsDeleted}，孤儿基线 -${body.orphanWatchesDeleted}`);
    setStatus('');
    await loadSettings();
  } catch (err) {
    setStatus('');
    toast(err?.message ?? '清理失败');
  }
}

/**
 * 导出 PDF。生成需要几秒（起 Chrome、拉图片、排版），所以要有明确的状态反馈，
 * 不能让按钮点下去像没反应。
 */
async function exportPdf(mode) {
  const tab = activeTab;
  const target = tab?.view?.profile?.subject?.fullName;
  if (!target) return;
  if (tab.pdfLoading) return;

  const started = performance.now();
  tab.pdfLoading = mode;
  render();
  try {
    const res = await fetch(`/api/v1/export/pdf?target=${encodeURIComponent(target)}&mode=${mode}`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    track('repo.pdf', performance.now() - started);
    const filename = `${target.replace('/', '-')}-${mode === 'full' ? 'full' : 'report'}.pdf`;

    // 用 <a download> 触发下载；测试环境没有 URL.createObjectURL，直接跳过
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click?.();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast(`已生成 ${filename}`);
    } else {
      toast('已生成 PDF');
    }
  } catch (err) {
    track('repo.pdfFailed');
    toast(err?.message ?? '导出失败');
  } finally {
    tab.pdfLoading = null;
    if (isVisible(tab)) render();
  }
}

// ── 骨架 / 空态 ─────────────────────────────────────────────

function renderSkeleton() {
  const wrap = el('div', { class: 'skeleton' });
  wrap.append(el('div', { class: 'progress' }, el('i', {})));
  wrap.append(el('div', { class: 'sk sk-line', style: 'width:180px' }));
  wrap.append(el('div', { class: 'sk sk-line', style: 'height:20px;width:70%;margin:14px 0' }));
  wrap.append(el('div', { class: 'sk sk-line', style: 'height:44px;width:100%;margin-bottom:22px' }));
  for (let i = 0; i < 4; i++) {
    wrap.append(el('div', { class: 'sk sk-line', style: `width:${88 - i * 9}%` }));
  }
  return wrap;
}

function renderEmpty() {
  return el('div', { class: 'empty' },
    '输入 ',
    el('code', { text: 'owner/repo' }),
    '，或描述你想找的工具，例如「能剪视频、加字幕，最好能离线用」',
  );
}

function renderError() {
  return el('div', {},
    el('div', { class: 'notice', text: activeTab.error }),
    el('div', { style: 'margin-top:10px' },
      el('button', { class: 'ref', style: 'cursor:pointer', onclick: () => reload(), text: '重试' }),
    ),
  );
}

// ── 总渲染 ──────────────────────────────────────────────────

function render() {
  if (mountedTab) {
    mountedTab.scrollY = globalThis.scrollY ?? 0;
    if (readmeDetailsEl) {
      mountedTab.readmeOpen = readmeDetailsEl.open;
      if (readmeDetailsEl.open) mountedTab.readmeScroll = readmeMdEl.scrollTop;
    }
    if (treeListEl) mountedTab.treeScroll = treeListEl.scrollTop;
  }
  readmeMdEl = readmeDetailsEl = treeListEl = null;
  mountedTab = state.mode === 'repo' ? activeTab : null;
  renderTabs();
  if (state.mode === 'repo') {
    trackView('repo');
    if (activeTab) updateProgress(activeTab);
    else setStatus('');
  }
  if (state.mode === 'trending') {
    renderTrending();
    return;
  }
  if (state.mode === 'stars') {
    renderStars();
    return;
  }
  if (state.mode === 'bookmarks') {
    renderBookmarks();
    return;
  }
  if (state.mode === 'settings') {
    renderSettings();
    return;
  }
  if (state.mode === 'radar') {
    renderRadar();
    return;
  }
  if (state.mode === 'taste') {
    renderTaste();
    return;
  }

  if (activeTab?.error && !activeTab.loading) {
    stage.replaceChildren(renderError());
    meta.replaceChildren();
    return;
  }

  if (activeTab?.loading && !activeTab.view) {
    stage.replaceChildren(renderSkeleton());
    meta.replaceChildren();
    return;
  }

  if (!activeTab?.view) {
    stage.replaceChildren(renderEmpty());
    meta.replaceChildren();
    return;
  }

  if (activeTab.raw) {
    stage.replaceChildren(el('pre', {
      style: 'font-family:var(--mono);font-size:11.5px;line-height:1.55;color:var(--dim);white-space:pre-wrap;word-break:break-word;background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:14px;overflow:auto',
      text: JSON.stringify(activeTab.view, null, 2),
    }));
  } else {
    const wrapper = el('div', {});
    if (activeTab.loading) wrapper.append(el('div', { class: 'progress' }, el('i', {})));
    const started = performance.now();
    wrapper.append(renderDetail(activeTab.view));
    stage.replaceChildren(wrapper);
    if (!activeTab.loading && activeTab.rendered !== activeTab.view) {
      track('analysis.render', performance.now() - started);
      activeTab.rendered = activeTab.view;
    }
    if (treeListEl) treeListEl.scrollTop = activeTab.treeScroll;
    if (readmeMdEl && activeTab.readmeOpen) readmeMdEl.scrollTop = activeTab.readmeScroll;
  }

  renderMeta();
  recordShown();
}

function renderMeta() {
  if (!meta) return;
  meta.replaceChildren();
  const view = activeTab.view;
  if (!view) return;

  const subject = view.profile.subject;

  if (view.profile.quality.readmePath) {
    meta.append(el('a', {
      href: `${subject.htmlUrl}/blob/${subject.defaultBranch}/${view.profile.quality.readmePath}`,
      target: '_blank',
      rel: 'noreferrer',
      text: 'README',
    }));
  }
  meta.append(el('button', { text: '复制', onclick: copyMarkdown }));
  meta.append(el('button', { class: activeTab.raw ? 'on' : '', text: 'JSON', onclick: toggleRaw }));
  meta.append(el('button', { text: '重新解析', onclick: () => load(subject.fullName, { force: true }) }));
  meta.append(el('span', { class: 'spacer' }));

  // 不再显示「模型 · 缓存 · prompt 版本」这类内部信息，改为用户真正关心的消耗
  const cost = tokensForView(view);
  if (cost.total > 0) {
    meta.append(el('span', {
      text: `${cost.total.toLocaleString('zh-CN')} tokens${cost.cached ? ' · 缓存' : ''}`,
      title: cost.detail,
    }));
  } else if (cost.cached) {
    meta.append(el('span', { text: '缓存命中' }));
  }

  meta.append(el('span', { text: relTime(view.profile.fetchedAt) }));
  if (subject.headSha) meta.append(el('span', { text: subject.headSha.slice(0, 7) }));
}

/** 本页这次解析消耗的 token：brief 与 README 导读各记一份，相加即为总量。 */
function tokensForView(view) {
  const parts = [];
  const b = view.brief?.provenance;
  const d = view.readme?.digest?.provenance;
  if (b) parts.push({ label: '解析', p: b });
  if (d) parts.push({ label: '导读', p: d });

  let total = 0;
  let cached = parts.length > 0;
  const lines = [];

  for (const { label, p } of parts) {
    const t = (p.tokensIn ?? 0) + (p.tokensOut ?? 0);
    total += t;
    if (!p.cacheHit) cached = false;
    lines.push(`${label} ${t.toLocaleString('zh-CN')} tokens（输入 ${p.tokensIn ?? 0} / 输出 ${p.tokensOut ?? 0}）`);
  }

  return { total, cached, detail: lines.join('\n') };
}

let lastTrackedView = '';
function trackView(name) {
  if (!name || name === lastTrackedView) return;
  lastTrackedView = name;
  track(`view.${name}`);
}

// 打开信号属于已有的「懂我」，不与匿名统计混存。只算实际可见、已有档案的一次展示。
function recordShown() {
  const tab = activeTab;
  if (!tab?.view || tab.error || !isVisible(tab) || tab.shown || document.hidden) return;
  tab.shown = true;
  track('repo.shown');
  if (tab.background) track('tab.seen');
  fetch('/api/v1/interactions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fullName: tab.view.profile.subject.fullName, kind: 'open' }),
  }).catch(() => {});
}
document.addEventListener?.('visibilitychange', recordShown);

function setStatus(text, busy = false) {
  if (!statusEl) return;
  statusEl.textContent = text;
  statusEl.className = `status${busy ? ' busy' : ''}`;
}

// ── 趋势视图 ────────────────────────────────────────────────

const PERIOD_LABEL = { daily: '日', weekly: '周', monthly: '月' };
const CHANGE_LABEL = { new: 'NEW', up: '↑', down: '↓', same: '' };

function renderTrendHead(view) {
  const head = el('div', { class: 'trend-head' });

  const modeSeg = el('div', { class: 'seg' });
  for (const [key, label] of [['trending', '趋势'], ['topic', '话题'], ['explore', '探索']]) {
    modeSeg.append(el('button', {
      class: state.trendMode === key ? 'active' : '',
      text: label,
      onclick: () => {
        if (state.trendMode === key) return;
        state.trendMode = key;
        trackView(key);
        state.collectionDetail = null;
        state.collectionError = null;
        state.topicView = null;
        render();
      },
    }));
  }
  head.append(modeSeg);

  if (state.trendMode === 'trending') {
    const seg = el('div', { class: 'seg' });
    for (const [key, label] of Object.entries(PERIOD_LABEL)) {
      seg.append(el('button', {
        class: key === state.period ? 'active' : '',
        text: label,
        onclick: () => {
          if (state.period === key) return;
          state.period = key;
          loadTrending();
        },
      }));
    }
    head.append(seg);

    head.append(el('select', {
      class: 'lang-select',
      onchange: (e) => {
        state.language = e.target.value;
        loadTrending();
      },
    }, LANGUAGES.map(([value, label]) =>
      el('option', { value, text: label, ...(value === state.language ? { selected: 'selected' } : {}) }))));

    head.append(el('span', {
      class: 'trend-meta',
      text: view?.batchAt ? `${relTime(view.batchAt)}抓取` : '',
    }));
    head.append(el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      text: '刷新',
      onclick: () => loadTrending(true),
    }));
  } else if (state.trendMode === 'topic') {
    head.append(el('input', {
      class: 'filter topic-input',
      placeholder: '话题，如 rust',
      value: state.topic,
      oninput: (e) => { state.topic = e.target.value; },
      onkeydown: (e) => { if (e.key === 'Enter') loadTopic(); },
    }));
    head.append(el('button', {
      class: 'ref',
      style: 'cursor:pointer',
      text: '查看',
      onclick: () => loadTopic(),
    }));
  }
  return head;
}

function renderRowList(items) {
  return items.map((item) => el('button', {
    class: 'trow',
    title: item.description ?? '',
    onclick: () => load(item.fullName),
  },
    el('span', { class: 'trank', text: String(item.rank) }),
    el('span', { class: `tchange ${item.change}`, text: CHANGE_LABEL[item.change] ?? '' }),
    el('div', {},
      el('div', { class: 'tname', text: item.fullName }),
      el('div', { class: 'ttag', text: item.tagline ?? item.description ?? '' }),
    ),
    el('div', { class: 'tstats' },
      item.starsPeriod !== null ? el('span', { class: 'tstars', text: `+${item.starsPeriod}` }) : null,
      item.stars !== null && item.stars !== undefined && item.starsPeriod === null
        ? el('span', { class: 'tstars', text: `★${fmtNum(item.stars)}` })
        : null,
      el('span', { class: 'tlang', text: item.primaryLanguage ?? '' }),
    ),
  ));
}

function renderTrendRows(view) {
  const wrap = el('div', {});

  const newCount = view.items.filter((i) => i.change === 'new').length;
  const upCount = view.items.filter((i) => i.change === 'up').length;
  const outCount = view.dropped.length;
  if (view.batchAt) {
    // 把基线时间写出来：只说「较上次」的话，用户无从判断这个「上次」是 6 小时前还是 30 秒前
    const baseline = view.previousAt ? `较 ${relTime(view.previousAt)}` : '暂无对比基准（需至少 6 小时前的一批）';
    wrap.append(el('div', { class: 'trend-summary' },
      view.previousAt
        ? [`${baseline} `, el('b', { class: 'n-new', text: `新进 ${newCount}` }), ' · ',
           el('b', { text: `${upCount} 上升` }), ' · ',
           el('b', { class: 'n-out', text: `掉出 ${outCount}` })]
        : baseline,
    ));
  }

  for (const row of renderRowList(view.items)) wrap.append(row);

  if (view.dropped.length > 0) {
    wrap.append(el('details', { class: 'dropped' },
      el('summary', { text: `掉出榜单 ${view.dropped.length}` }),
      el('ul', {}, view.dropped.map((d) => el('li', { text: `${d.fullName}（上次 #${d.prevRank}）` }))),
    ));
  }

  for (const note of view.notes ?? []) {
    wrap.append(el('div', { class: 'notice', text: note }));
  }
  return wrap;
}

function skeletonRows() {
  const wrap = el('div', { class: 'skeleton' });
  wrap.append(el('div', { class: 'progress' }, el('i', {})));
  for (let i = 0; i < 8; i++) {
    wrap.append(el('div', { class: 'sk sk-line', style: `width:${92 - i * 4}%` }));
  }
  return wrap;
}

function errorBox(message, retry) {
  return el('div', {},
    el('div', { class: 'notice', text: message }),
    el('div', { style: 'margin-top:10px' },
      el('button', { class: 'ref', style: 'cursor:pointer', text: '重试', onclick: retry })));
}

function renderTrending() {
  const mode = state.trendMode;
  const wrap = el('div', { class: 'detail' });

  if (mode === 'topic') {
    wrap.append(renderTrendHead(state.topicView));
    renderTopicMode(wrap);
  } else if (mode === 'explore') {
    wrap.append(renderTrendHead(null));
    renderExploreMode(wrap);
  } else {
    const view = state.trending;
    wrap.append(renderTrendHead(view));
    if (state.trendError && !state.trendLoading) {
      wrap.append(errorBox(state.trendError, () => loadTrending(true)));
    } else if (!view) {
      wrap.append(skeletonRows());
    } else {
      wrap.append(renderTrendRows(view));
    }
  }

  stage.replaceChildren(wrap);
  meta.replaceChildren();
}

/** 话题模式：没选话题时给推荐话题，选了就展示仓库列表。 */
function renderTopicMode(wrap) {
  const view = state.topicView;

  if (state.topicError && !state.topicLoading) {
    wrap.append(errorBox(state.topicError, () => loadTopic()));
    return;
  }

  if (view) {
    wrap.append(el('div', { class: 'trend-summary' },
      el('span', { text: `话题 ${view.topic} · ${view.items.length} 条` }),
      el('button', { class: 'ref', style: 'cursor:pointer;margin-left:10px', text: '返回推荐', onclick: () => { state.topicView = null; render(); } })));
    if (view.notes?.length > 0) wrap.append(el('div', { class: 'hint', text: view.notes.join('；') }));
    for (const row of renderRowList(view.items)) wrap.append(row);
    return;
  }

  if (state.topicLoading) { wrap.append(skeletonRows()); return; }
  if (!state.curatedTopics) { void loadCuratedTopics(); wrap.append(skeletonRows()); return; }

  const curated = state.curatedTopics;

  if (curated.mine?.length > 0) {
    wrap.append(el('div', { class: 'section-head' },
      el('h2', { text: '你常关注的话题' }),
      el('span', { class: 'count', text: '来自你的标星仓库' })));
    wrap.append(el('div', { class: 'chips' }, curated.mine.map((m) =>
      el('button', {
        class: 'chip-no',
        style: 'cursor:pointer',
        text: `${m.topic} ${m.count}`,
        onclick: () => { state.topic = m.topic; loadTopic(); },
      }))));
  }

  wrap.append(el('div', { class: 'section-head', style: 'margin-top:22px' },
    el('h2', { text: 'GitHub 精选话题' }),
    el('span', { class: 'count', text: `${curated.items.length} 个` })));
  wrap.append(el('div', { class: 'grid' }, curated.items.map((t) =>
    el('button', {
      class: 'grid-item',
      onclick: () => { state.topic = t.slug; loadTopic(); },
    },
      t.avatar ? el('img', { class: 'grid-avatar', src: t.avatar, alt: '', loading: 'lazy' }) : el('span', { class: 'grid-dot' }),
      el('div', { class: 'grid-body' },
        el('div', { class: 'grid-name', text: t.name }),
        t.description ? el('div', { class: 'grid-desc', text: t.description }) : null,
      ),
    ))));
}

/** 探索模式：GitHub 编辑精选的集合。 */
function renderExploreMode(wrap) {
  if (state.collectionDetail) {
    const d = state.collectionDetail;
    wrap.append(el('div', { class: 'trend-summary' },
      el('span', { text: `${state.selectedCollection} · ${d.items.length} 个仓库` }),
      el('button', { class: 'ref', style: 'cursor:pointer;margin-left:10px', text: '返回集合', onclick: () => { state.collectionDetail = null; state.collectionError = null; render(); } })));
    for (const row of renderRowList(d.items.map((r, i) => ({
      rank: i + 1,
      fullName: r.fullName,
      description: r.description,
      tagline: r.tagline,
      primaryLanguage: r.language,
      stars: r.stars,
      starsPeriod: null,
      change: 'same',
      prevRank: null,
    })))) wrap.append(row);
    return;
  }

  // 点了集合、内容还没回来时必须有反馈：原来会直接渲染回集合网格，看起来像点不动
  if (state.collectionLoading) {
    wrap.append(el('div', { class: 'trend-summary' },
      el('span', { text: `加载 ${state.selectedCollection} …` })));
    wrap.append(skeletonRows());
    return;
  }

  if (state.collectionError) {
    wrap.append(errorBox(state.collectionError, () => loadCollection(state.selectedCollection)));
    return;
  }

  if (!state.collections) { void loadCollections(); wrap.append(skeletonRows()); return; }

  if (state.collections.error) {
    wrap.append(errorBox(state.collections.error, () => { state.collections = null; render(); }));
    return;
  }

  wrap.append(el('div', { class: 'section-head' },
    el('h2', { text: 'GitHub 精选集合' }),
    el('span', { class: 'count', text: `${state.collections.items.length} 个` })));

  wrap.append(el('div', { class: 'grid' }, state.collections.items.map((c) =>
    el('button', {
      class: 'grid-item',
      onclick: () => loadCollection(c.slug),
    },
      c.avatar ? el('img', { class: 'grid-avatar', src: c.avatar, alt: '', loading: 'lazy' }) : el('span', { class: 'grid-dot' }),
      el('div', { class: 'grid-body' },
        el('div', { class: 'grid-name', text: c.name }),
        c.description ? el('div', { class: 'grid-desc', text: c.description }) : null,
      ),
    ))));
}

async function loadCuratedTopics() {
  try {
    const res = await fetch('/api/v1/topics/curated');
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.curatedTopics = body;
  } catch (err) {
    state.topicError = err?.message ?? '推荐话题加载失败';
  }
  render();
}

async function loadCollections() {
  try {
    const res = await fetch('/api/v1/collections');
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.collections = body;
  } catch (err) {
    state.collections = { items: [], error: err?.message };
  }
  render();
}

async function loadCollection(slug) {
  state.selectedCollection = slug;
  state.collectionDetail = null;
  state.collectionLoading = true;
  state.collectionError = null;
  setStatus('加载集合', true);
  render();
  try {
    const res = await fetch(`/api/v1/collections/${encodeURIComponent(slug)}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.collectionDetail = body;
    setStatus('');
  } catch (err) {
    // 只记这一层错误：原来会把 collections 整个清空，等于把目录也弄没了
    state.collectionError = err?.message ?? '集合加载失败';
    setStatus('');
  } finally {
    state.collectionLoading = false;
    render();
  }
}

async function loadTopic() {
  const topic = state.topic.trim();
  if (!topic) {
    state.topicError = '请输入话题名，例如 rust';
    render();
    return;
  }
  state.topicLoading = true;
  state.topicError = null;
  // 换话题时清掉旧结果，让骨架屏接上；同一个话题重复查则保留内容不闪
  if (state.topicView && state.topicView.topic.toLowerCase() !== topic.toLowerCase()) {
    state.topicView = null;
  }
  setStatus('检索话题', true);
  render();
  try {
    const res = await fetch(`/api/v1/topic?name=${encodeURIComponent(topic)}`);
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.topicView = body;
    setStatus('');
  } catch (err) {
    state.topicError = err?.message ?? '检索失败';
    setStatus('');
    toast(state.topicError);
  } finally {
    state.topicLoading = false;
    render();
  }
}


async function loadTrending(refresh = false) {
  state.trendLoading = true;
  state.trendError = null;
  state.trendRefresh = refresh;
  setStatus('抓取趋势', true);
  render();

  try {
    const lang = state.language ? `&language=${encodeURIComponent(state.language)}` : '';
    const url = `/api/v1/trending?period=${encodeURIComponent(state.period)}${lang}${refresh ? '&refresh=1' : ''}`;
    const res = await fetch(url);
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.trending = body;
    setStatus('');
    // 抓取可能产生新提醒，顺手刷新角标
    refreshHealth();
  refreshInbox();
  } catch (err) {
    state.trendError = err?.message ?? '抓取失败';
    setStatus('');
    toast(state.trendError);
  } finally {
    state.trendLoading = false;
    render();
  }
}

const MODES = new Set(['repo', 'taste', 'trending', 'radar', 'stars', 'bookmarks', 'settings']);

function setMode(mode, push = true) {
  if (!MODES.has(mode)) return;
  if (state.mode === mode && !(mode === 'repo' && !activeTab && tabs.length)) return;
  if (mode === 'repo' && (activeTab || tabs.length)) {
    return load((activeTab ?? tabs[0]).name, { push });
  }
  state.mode = mode;
  closeSuggest();
  setStatus('');
  trackView(mode === 'trending' ? state.trendMode : mode);
  updateNav();
  if (push) writeRoute();
  render();
  globalThis.scrollTo?.(0, 0);
  if (mode === 'trending' && !state.trending) loadTrending();
  if (mode === 'stars' && !state.stars) loadStars();
  if (mode === 'bookmarks' && !state.bookmarks) loadBookmarks();
  if (mode === 'settings') loadSettings();
  if (mode === 'radar') loadRadar();
  if (mode === 'taste') loadTaste();
}

function updateNav() {
  for (const btn of document.querySelectorAll?.('.nav-item') ?? []) {
    btn.classList?.toggle('active', btn.dataset?.mode === state.mode);
  }
}

// ── 收件箱 ──────────────────────────────────────────────────

const KIND_TEXT = { new_entrant: '新进榜', surge: '涨幅异常', release: '新发布', archived: '已归档' };

function renderBell() {
  if (!bellCountEl || !bellEl) return;
  const unread = state.inbox?.unread ?? 0;
  bellCountEl.textContent = unread > 99 ? '99+' : String(unread);
  bellCountEl.hidden = unread === 0;
  bellEl.classList?.toggle('has-unread', unread > 0);
}

function renderInbox() {
  if (!inboxEl) return;
  inboxEl.hidden = !state.inboxOpen;
  if (!state.inboxOpen) return;

  inboxEl.replaceChildren();

  const head = el('div', { class: 'inbox-head' },
    el('h3', { text: '提醒' }),
    el('span', { class: 'spacer' }),
    el('a', { href: '/api/v1/feed.xml', target: '_blank', rel: 'noreferrer', text: 'RSS' }),
    el('button', { text: '全部已读', onclick: markInboxRead }),
  );
  inboxEl.append(head);

  const items = state.inbox?.items ?? [];
  if (items.length === 0) {
    inboxEl.append(el('div', { class: 'inbox-empty', text: '还没有提醒' }));
    return;
  }

  for (const item of items) {
    const kindText = KIND_TEXT[item.kind] ?? item.kind;
    inboxEl.append(el('button', {
      class: 'nitem',
      onclick: () => {
        state.inboxOpen = false;
        renderInbox();
        track('inbox.pick');
        load(item.full_name);
      },
    },
      el('div', { class: 'nitem-top' },
        el('span', { class: `nkind ${item.kind}`, text: kindText }),
        el('span', { class: 'nnname' , text: item.full_name }),
        item.stars_period !== null ? el('span', { class: 'nstars', text: `+${item.stars_period}` }) : null,
        el('span', { class: 'spacer', style: 'flex:1' }),
        el('span', { class: 'ntime', text: relTime(item.created_at) }),
      ),
      item.tagline
        ? el('div', { class: 'nline', text: item.tagline })
        : item.detail
          ? el('div', { class: 'nline', text: item.detail })
          : null,
    ));
  }
}

async function refreshHealth() {
  try {
    const res = await fetch('/api/v1/health');
    if (!res.ok) return;
    const body = await res.json();
    if (body.metricsEnabled === false) metrics.setEnabled(false);
    state.writeEnabled = Boolean(body.starWriteEnabled) || state.writeEnabled;
  } catch {
    // 健康检查失败不影响主流程
  }
}

async function refreshInbox() {
  try {
    const res = await fetch('/api/v1/inbox');
    if (!res.ok) return;
    state.inbox = await res.json();
  } catch {
    return;
  }
  renderBell();
  if (state.inboxOpen) renderInbox();
}

async function markInboxRead() {
  try {
    await fetch('/api/v1/inbox/read', { method: 'POST' });
  } catch {
    // 标记失败不阻塞界面
  }
  if (state.inbox) state.inbox.unread = 0;
  renderBell();
}

function toggleInbox() {
  state.inboxOpen = !state.inboxOpen;
  renderInbox();
  // 打开即视为已读：否则角标会一直挂着，用户以为没看过
  if (state.inboxOpen && (state.inbox?.unread ?? 0) > 0) markInboxRead();
}

// ── Toast ───────────────────────────────────────────────────

let toastTimer;
function toast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 1900);
  toastTimer?.unref?.();
}

// ── 复制为 Markdown ─────────────────────────────────────────

function toMarkdown(view) {
  const { profile, brief } = view;
  const out = [`# ${profile.subject.fullName}`];
  if (brief) {
    const c = brief.content;
    out.push('', `> ${c.identity.oneLiner}`, '');
    const label = VERDICT[c.verdict.label]?.[0] ?? c.verdict.label;
    out.push(`**${label}**（置信 ${c.confidence.toFixed(2)}）— ${c.verdict.reason}`);
    if (c.verdict.bestFor) out.push(`最适合：${c.verdict.bestFor}`);
    if (c.identity.notFor.length) out.push('', '## 不适合', ...c.identity.notFor.map((x) => `- ${x}`));
    if (c.capabilities.length) {
      out.push('', '## 能力');
      for (const cap of c.capabilities) {
        const refs = cap.citations.map((id) => c.citations.find((x) => x.id === id)?.ref).filter(Boolean);
        out.push(`- **${cap.name}** ${cap.detail}${refs.length ? `（${refs.join(', ')}）` : ''}`);
      }
    }
    if (c.alternatives.length) {
      out.push('', '## 同类', ...c.alternatives.map((a) => `- **${a.name}** — ${a.whenBetter}`));
    }
    if (c.warnings.length) out.push('', '## 警告', ...c.warnings.map((w) => `- ${w}`));
  } else {
    out.push('', profile.facts.description ?? '');
  }
  const h = profile.health;
  out.push('', '---', `star ${h.stars} · ${h.commitPerWeek90} 提交/周 · ${h.contributors ?? '?'} 贡献者 · ${profile.license.spdx ?? '未声明'}`);
  return out.join('\n');
}

async function copyMarkdown() {
  if (!activeTab?.view) return;
  const md = toMarkdown(activeTab.view);
  try {
    await navigator.clipboard.writeText(md);
    toast('已复制 Markdown');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = md;
    document.body.append(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('已复制 Markdown');
    } catch {
      toast('复制失败');
    }
    ta.remove();
  }
}

function toggleRaw() {
  activeTab.raw = !activeTab.raw;
  render();
}

// ── 搜索补全 ────────────────────────────────────────────────

let searchTimer = null;
let searchSeq = 0;
let composing = false;

// 只在当前页面保留上次结果。打开一个候选后还能回来选另一个，不重新计费。
let lastSemantic = null;
// 只在页面内关联前后两次提交；不上传内容，未选结果后改写才计数。
let unpickedQuery = null;
const SEARCH_TTL = 5 * 60 * 1000;

function closeSuggest() {
  if (state.suggestLoading && state.suggestMode === 'semantic') track('semantic.abandoned');
  clearTimeout(searchTimer);
  searchSeq++; // 输入、清空、Esc 和外部点击都应立即废弃旧响应，不能等下一次防抖。
  state.suggest = [];
  state.suggestActive = -1;
  state.suggestLoading = false;
  state.suggestError = null;
  state.searchResult = null;
  if (suggestEl) suggestEl.hidden = true;
}

function prefersSemantic(q) {
  if (/\b[\w-]+:\S/.test(q)) return false; // 保留 GitHub 原生限定符
  return /\p{Script=Han}/u.test(q) || q.split(/\s+/).length >= 3;
}

function renderSuggest() {
  if (!suggestEl) return;
  const semantic = state.suggestMode === 'semantic';
  const recent = state.suggestMode === 'recent';
  const result = state.searchResult;
  suggestEl.hidden = false;
  if (state.suggestLoading || state.suggestError) {
    suggestEl.replaceChildren(
      el('div', { class: 'sug-head' }, state.suggestError ? '搜索失败' : semantic ? '语义搜索中' : '搜索中'),
      el('div', { class: 'sug-loading' },
        state.suggestLoading ? el('span', { class: 'spinner' }) : null,
        state.suggestError || (semantic ? '正在理解需求、检索公开仓库并核对匹配点…' : `正在检索「${state.lastQuery}」`),
      ),
    );
    return;
  }

  const header = [];
  if (recent && lastSemantic && Date.now() - lastSemantic.at < SEARCH_TTL) {
    header.push(el('button', { type: 'button', class: 'sug return-search', onclick: (e) => {
      e.stopPropagation();
      input.value = lastSemantic.query;
      input.focus();
      void updateSuggest(input.value, true);
    } }, `返回上次搜索 · ${lastSemantic.query}`));
  }
  const label = { semantic: '语义匹配', expanded: '扩展关键词', keyword: '关键词结果' }[result?.source];
  if (!recent || state.suggest.length) header.push(el('div', { class: 'sug-head' },
    recent ? '最近查看' : label || '搜索结果',
    semantic && result?.queries?.length ? el('span', { class: 'sug-terms' }, result.queries.join(' · ')) : null,
  ));
  for (const note of result?.notes ?? []) header.push(el('div', { class: 'sug-hint' }, note));
  if (!recent && !state.suggest.length) {
    header.push(el('div', { class: 'sug-loading' }, semantic
      ? '没有找到明确匹配的项目。试试只保留最重要的用途。' : '没有匹配的项目'));
  }
  const rows = state.suggest.map((item, i) => {
    const main = el('button', {
      type: 'button', class: `sug${i === state.suggestActive ? ' active' : ''}`,
      onclick: () => pickSuggest(i),
    },
      el('div', { class: 'sug-row' },
        item.verdict ? el('span', { class: `sug-dot ${VERDICT[item.verdict]?.[2] ?? ''}` }) : null,
        el('span', { class: 'sug-name', text: item.fullName }),
        el('span', { class: 'sug-meta' },
          [item.language, item.stars != null ? `★${fmtNum(item.stars)}` : null,
            semantic ? item.license || '许可未确认' : null].filter(Boolean).join(' · ')),
      ),
      item.reason ? el('div', { class: 'sug-reason' }, item.reason) : null,
      el('div', { class: 'sug-desc', title: item.description }, item.quote ? `依据：${item.quote}` : item.description ?? ''),
    );
    if (recent) return main;
    const existing = findTab(item.fullName);
    const opened = Boolean(existing && (existing.view || existing.loading || existing.error));
    const extra = el('button', {
      type: 'button', class: 'sug-open', disabled: opened,
      title: opened ? '点击项目名切换到此页签' : '在新页签开始解析，保留当前搜索结果',
      'aria-label': `${opened ? '已打开' : '后台打开'} ${item.fullName}`,
      text: opened ? '已打开' : '后台打开',
      onclick: (e) => {
        e.stopPropagation();
        recordPick(i);
        load(item.fullName, { background: true });
        extra.disabled = true;
        extra.textContent = '已打开';
        extra.title = '点击项目名切换到此页签';
        extra.setAttribute('aria-label', `已打开 ${item.fullName}`);
        input.focus({ preventScroll: true });
      },
    });
    return el('div', { class: 'sug-entry' }, main, extra);
  });
  suggestEl.hidden = !header.length && !rows.length;
  suggestEl.replaceChildren(...header, ...rows);
  if (state.suggestActive > 0) rows[state.suggestActive]?.scrollIntoView?.({ block: 'nearest' });
  else suggestEl.scrollTop = 0;
}

function showRecentInSuggest() {
  closeSuggest();
  state.suggest = (state.recent ?? []).map((r) => ({
    fullName: r.fullName, description: r.oneLiner ?? '', verdict: r.verdict ?? null,
  }));
  state.suggestMode = 'recent';
  state.suggestActive = state.suggest.length ? 0 : -1;
  renderSuggest();
}

async function updateSuggest(raw, semantic = false) {
  const q = raw.trim();
  const mode = semantic ? 'semantic' : 'search';
  if (state.suggestLoading && state.suggestMode === mode && state.lastQuery === q) return;
  closeSuggest();
  const seq = searchSeq;
  const started = performance.now();
  const prefix = semantic ? 'semantic' : 'keyword';
  state.searchPicked = false;
  state.searchReused = false;
  state.lastQuery = q;
  state.suggestMode = mode;
  state.suggestLoading = true;
  renderSuggest();
  try {
    let body;
    if (semantic && lastSemantic?.query === q && Date.now() - lastSemantic.at < SEARCH_TTL) {
      state.searchReused = true;
      track('semantic.reuse');
      body = lastSemantic.body;
    } else {
      if (semantic) {
        if (unpickedQuery && started - unpickedQuery.at < SEARCH_TTL && q !== unpickedQuery.query) track('semantic.reformulate');
        unpickedQuery = null;
      }
      const res = semantic
        ? await fetch('/api/v1/search/semantic', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q }),
          })
        : await fetch(`/api/v1/search?q=${encodeURIComponent(q)}`);
      body = await res.json();
      if (seq !== searchSeq) return;
      if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      if (semantic && body.source === 'semantic' && body.items.length && !body.notes?.length) {
        lastSemantic = { query: q, body, at: Date.now() };
      }
    }
    state.suggest = body.items ?? [];
    state.searchResult = body;
    if (!state.searchReused) {
      track(`${prefix}.${state.suggest.length ? 'results' : 'empty'}`, performance.now() - started);
      if (semantic) {
        unpickedQuery = { query: q, at: performance.now() };
        if (body.source !== 'semantic') track('semantic.fallback');
      }
    }
  } catch (err) {
    if (seq !== searchSeq) return;
    track(`${prefix}.failed`, performance.now() - started);
    state.suggestError = err?.message ?? '搜索失败';
  } finally {
    if (seq === searchSeq) {
      state.suggestLoading = false;
      state.suggestActive = state.suggest.length && !semantic ? 0 : -1;
      renderSuggest();
    }
  }
}

function recordPick(index) {
  unpickedQuery = null;
  if (state.suggestMode === 'recent' || state.searchPicked || state.searchReused) return;
  state.searchPicked = true;
  track(state.suggestMode === 'semantic' ? 'semantic.selected' : 'keyword.selected');
  track(index < 3 ? 'pick.top3' : 'pick.other');
}

function pickSuggest(index) {
  const item = state.suggest[index];
  if (!item) return;
  recordPick(index);
  load(item.fullName);
}

// ── 数据加载 ────────────────────────────────────────────────

async function refreshRecent() {
  try {
    const res = await fetch('/api/v1/recent');
    const body = await res.json();
    state.recent = body.items ?? [];
  } catch {
    state.recent = state.recent ?? [];
  }
}

/** 走 SSE 拿真实阶段进度；EventSource 不可用时退回一次性请求。 */
function loadView(repo, force, signal, onStage, onPartial) {
  if (typeof EventSource === 'undefined') {
    const url = `/api/v1/view?target=${encodeURIComponent(repo)}${force ? '&force=1' : ''}`;
    return fetch(url, { signal }).then(async (res) => {
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      return body;
    });
  }

  return new Promise((resolve, reject) => {
    const url = `/api/v1/stream?target=${encodeURIComponent(repo)}${force ? '&force=1' : ''}`;
    const es = new EventSource(url);
    let settled = false;

    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      es.close();
      fn(arg);
    };

    signal.addEventListener('abort', () => finish(reject, signal.reason), { once: true });

    // 抓取完成即先交付一版：用户不必对着骨架屏等模型跑完
    es.addEventListener('profile', (e) => {
      if (settled) return;
      try {
        onPartial?.(JSON.parse(e.data));
      } catch {
        // 半成品解析失败不影响最终结果
      }
    });

    es.addEventListener('stage', (e) => {
      if (!settled) onStage(JSON.parse(e.data).stage);
    });
    es.addEventListener('done', (e) => finish(resolve, JSON.parse(e.data)));
    es.addEventListener('failed', (e) => {
      const d = JSON.parse(e.data);
      finish(reject, new Error(d.message || '解析失败'));
    });
    es.onerror = () => finish(reject, new Error('连接中断'));
  });
}

// ── 解析工作区 ───────────────────────────────────────────────

function findTab(name) {
  return tabs.find(t => t.name.toLowerCase() === name.toLowerCase());
}

function isVisible(tab) {
  return state.mode === 'repo' && activeTab === tab;
}

// 后台任务完成只更新对应按钮，不替换其余按钮（键盘焦点和横向滚动不丢）。
function renderTabs() {
  const buttons = tabs.map(tab => {
    if (!tab.chip) {
      const select = el('button', { class: 'repo-tab-select', onclick: () => load(tab.name, { switchTab: true }) });
      const close = el('button', { class: 'repo-tab-close', text: '×', onclick: () => closeTab(tab) });
      tab.chip = el('div', {}, select, close);
    }
    const [select, close] = tab.chip.children;
    const current = isVisible(tab);
    tab.chip.className = `repo-tab${current ? ' current' : ''}`;
    select.setAttribute('aria-current', current ? 'page' : 'false');
    const status = tab.loading ? STAGE_LABEL[tab.stage] ?? '解析中' : tab.error ? '解析失败' : '';
    const label = status ? `${tab.name} · ${status}` : tab.name;
    if (tab.label !== label) {
      tab.label = label;
      select.setAttribute('title', label);
      select.setAttribute('aria-label', label);
      close.setAttribute('title', `关闭 ${tab.name}`);
      close.setAttribute('aria-label', `关闭 ${tab.name}`);
      const text = el('span', { class: 'repo-tab-name', text: tab.name });
      if (tab.loading) select.replaceChildren(el('span', { class: 'spinner' }), text);
      else if (tab.error) select.replaceChildren(el('span', { class: 'repo-tab-error', text: '!' }), text);
      else select.replaceChildren(text);
    }
    return tab.chip;
  });
  tabBar.hidden = !tabs.length;
  if (tabBar.children.length !== buttons.length || buttons.some((button, i) => tabBar.children[i] !== button)) {
    tabBar.replaceChildren(...buttons);
  }
}

function closeTab(tab) {
  const index = tabs.indexOf(tab);
  if (index < 0) return;
  track('tab.close');
  if (tab.loading) track('tab.pending');
  if (tab.background && !tab.shown) track('tab.unseen');
  tabs.splice(index, 1);
  tab.request?.abort();
  saveTabs(tabs);
  if (tab === activeTab) {
    const next = tabs[index] ?? tabs[index - 1] ?? null;
    if (state.mode === 'repo') {
      if (next) return load(next.name, { replace: true });
      activeTab = null;
      setCurrentTarget(null);
      writeRoute(true);
      render();
      globalThis.scrollTo?.(0, 0);
      return;
    }
    activeTab = next;
    setCurrentTarget(next?.name);
  }
  renderTabs();
}

function updateProgress(tab) {
  if (isVisible(tab)) setStatus(tab.loading ? STAGE_LABEL[tab.stage] ?? '解析中' : '', tab.loading);
}

// 请求隶属于创建它的页签，而不是响应到达时恰好选中的页签。
async function analyzeTab(tab, force) {
  const started = performance.now();
  if (force) track('analysis.force');
  const request = new AbortController();
  tab.request = request;
  tab.loading = true;
  tab.stage = 'resolve';
  tab.error = null;
  if (isVisible(tab)) render();
  else renderTabs();
  try {
    const view = await loadView(tab.name, force, request.signal, stage => {
      tab.stage = stage;
      renderTabs();
      updateProgress(tab);
    }, partial => {
      track('analysis.profile', performance.now() - started);
      if (tab.view || request.signal.aborted) return; // 刷新保留已有完整内容
      tab.view = partial;
      if (isVisible(tab)) render();
    });
    if (request.signal.aborted) return;
    const provenance = view.brief?.provenance;
    track(!provenance ? 'analysis.noBrief' : provenance.cacheHit ? 'analysis.cached' : 'analysis.fresh', performance.now() - started);
    if (provenance && !provenance.cacheHit) track('analysis.model', provenance.latencyMs);
    if (tab.view && tab.view.profile.subject.headSha !== view.profile.subject.headSha) {
      tab.tree = null;
      tab.treeOpen.clear();
    }
    if (tab.view?.profile.subject.readmeBlobSha !== view.profile.subject.readmeBlobSha) {
      tab.translation = null;
      tab.showZh = false;
    }
    // SSE 的完成帧携带抓取时的收藏和标星；不要覆盖用户在半成品上刚做的操作。
    if (tab.view?.partial) {
      view.bookmarked = tab.view.bookmarked;
      view.starred = tab.view.starred;
      view.profile.health.stars = tab.view.profile.health.stars;
    }
    tab.view = view;
    const canonical = view.profile.subject.fullName;
    if (tab.name !== canonical) {
      tab.name = canonical;
      if (isVisible(tab)) writeRoute(true);
    }
    saveTabs(tabs);
    refreshRecent();
  } catch (err) {
    if (request.signal.aborted) return;
    track('analysis.failed', performance.now() - started);
    tab.error = err?.message ?? '请求失败';
  } finally {
    if (!request.signal.aborted) {
      tab.request = null;
      tab.loading = false;
      tab.stage = null;
      if (isVisible(tab)) {
        setCurrentTarget(tab.name);
        render();
      } else renderTabs();
    }
  }
}

function load(repo, opts = {}) {
  const name = repoName(repo);
  if (!name) return toast('需要 owner/repo 或 GitHub 仓库地址');
  let tab = findTab(name);
  if (!tab) {
    tab = newTab(name);
    tab.background = Boolean(opts.background);
    track(tab.background ? 'tab.background' : 'tab.front');
    tabs.push(tab);
    saveTabs(tabs);
  }
  const switching = !isVisible(tab);
  if (opts.retry) track('analysis.retry');
  if (opts.switchTab && switching) track('tab.switch');
  if (!opts.background) {
    closeSuggest();
    if (input) input.value = '';
    state.mode = 'repo';
    activeTab = tab;
    updateNav();
    setCurrentTarget(tab.name);
    if (opts.push !== false && switching) writeRoute(opts.replace);
  }
  if (!tab.loading && (opts.force || opts.retry || (!tab.view && !tab.error))) {
    void analyzeTab(tab, Boolean(opts.force));
  } else if (!opts.background) {
    render();
  }
  if (!opts.background && switching) {
    tab.chip?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    globalThis.scrollTo?.(0, tab.scrollY);
  }
}

let trendingPrefetched = false;
async function prefetchTrending() {
  if (trendingPrefetched || state.trending) return;
  trendingPrefetched = true;
  try {
    const res = await fetch(`/api/v1/trending?period=${encodeURIComponent(state.period)}`);
    if (!res.ok) return;
    const body = await res.json();
    if (!state.trending) state.trending = body;
  } catch {
    trendingPrefetched = false;
  }
}

function reload() {
  if (activeTab) load(activeTab.name, { retry: true });
}

// ── 路由 ────────────────────────────────────────────────────

function writeRoute(replace = false) {
  const u = new URL(location.href);
  u.searchParams.delete('view');
  u.searchParams.delete('repo');
  if (state.mode !== 'repo') u.searchParams.set('view', state.mode);
  else if (activeTab) u.searchParams.set('repo', activeTab.name);
  if (replace) history.replaceState(null, '', u);
  else history.pushState(null, '', u);
}

function readRoute() {
  closeSuggest();
  const params = new URL(location.href).searchParams;
  const mode = params.get('view');
  const repo = params.get('repo');
  if (mode && MODES.has(mode) && mode !== 'repo') return setMode(mode, false);
  if (repo && repoName(repo)) return load(repo, { push: false });
  activeTab = null;
  setCurrentTarget(null);
  state.mode = 'repo';
  updateNav();
  render();
  globalThis.scrollTo?.(0, 0);
}

if (typeof window !== 'undefined' && window.addEventListener) {
  history.scrollRestoration = 'manual';
  window.addEventListener('popstate', readRoute);
}

// ── 事件绑定 ────────────────────────────────────────────────

function suggestInput() {
  closeSuggest();
  const q = input.value.trim();
  if (!q) return showRecentInSuggest();
  if (repoName(q)) return;
  if (lastSemantic?.query === q && Date.now() - lastSemantic.at < SEARCH_TTL) return void updateSuggest(q, true);
  // 完整描述不逐字发给 GitHub。只有回车或点按钮才会付费调用模型。
  if (prefersSemantic(q) && q.length > 1) {
    suggestEl.hidden = false;
    suggestEl.replaceChildren(el('div', { class: 'sug-hint' },
      '按回车，用模型理解需求并跨语言搜索。',
      el('button', { class: 'keyword-btn', type: 'button', onclick: (e) => {
        e.stopPropagation();
        void updateSuggest(q);
      } }, '仅搜原词'),
    ));
    return;
  }
  if (q.length < 2 && /^[\x00-\x7f]$/.test(q)) return;
  searchTimer = setTimeout(() => void updateSuggest(q), 260);
  searchTimer?.unref?.();
}

input?.addEventListener('focus', () => {
  if (!input.value.trim() || suggestEl.hidden) suggestInput();
});
input?.addEventListener('input', (e) => {
  if (composing || e.isComposing) closeSuggest();
  else suggestInput();
});
input?.addEventListener('compositionstart', () => { composing = true; closeSuggest(); });
input?.addEventListener('compositionend', () => { composing = false; suggestInput(); });

input?.addEventListener('keydown', (e) => {
  if (composing || e.isComposing) return;
  if (e.key === 'Escape') {
    closeSuggest();
    input.blur?.();
    return;
  }
  if (!state.suggest.length || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const n = state.suggest.length;
  state.suggestActive = e.key === 'ArrowDown' ? (state.suggestActive + 1) % n
    : state.suggestActive <= 0 ? n - 1 : state.suggestActive - 1;
  renderSuggest();
});

function submitSearch(explicitSemantic) {
  if (composing) return;
  const raw = input.value.trim();
  const target = repoName(raw);
  if (target) {
    load(target);
    return;
  }
  const same = state.suggestMode === 'recent' ? !raw : state.lastQuery === raw;
  if (!explicitSemantic && same && state.suggest.length) {
    if (state.suggestActive >= 0) pickSuggest(state.suggestActive);
    return;
  }
  if (!raw) {
    input.focus();
    return;
  }
  void updateSuggest(raw, explicitSemantic || prefersSemantic(raw));
}

$('#semantic-search')?.addEventListener('click', () => {
  input.focus();
  submitSearch(true);
});
form?.addEventListener('submit', (e) => {
  e.preventDefault();
  submitSearch(false);
});

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', (e) => {
    if (!suggestEl) return;
    if (suggestEl.contains?.(e.target) || form?.contains?.(e.target)) return;
    closeSuggest();
  });
}

settingsBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  setMode(state.mode === 'settings' ? 'repo' : 'settings');
});

bellEl?.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleInbox();
});

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', (e) => {
    if (!state.inboxOpen) return;
    const target = e.target;
    if (inboxEl?.contains?.(target) || bellEl?.contains?.(target)) return;
    state.inboxOpen = false;
    renderInbox();
  });
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName ?? '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA';
    if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 'k') {
      e.preventDefault();
      input?.focus();
      input?.select?.();
      return;
    }
    if (e.key === '/' && !typing) {
      e.preventDefault();
      input?.focus();
      return;
    }
    if (e.key === 'Escape' && tag === 'INPUT') {
      e.target.blur();
    }
  });
}

// ── 启动 ────────────────────────────────────────────────────

function boot() {
  const params = new URL(location.href).searchParams;
  const period = params.get('period');

  for (const btn of document.querySelectorAll?.('.nav-item') ?? []) {
    btn.addEventListener?.('click', () => setMode(btn.dataset?.mode ?? 'repo'));
  }

  // 与落在哪个视图无关的全局初始化——
  // 早期版本把这段放在 boot 末尾，结果从 ?repo= 链接进入时提醒轮询和趋势预热都不启动。
  refreshHealth();
  refreshInbox();
  // unref：浏览器里 setInterval 返回数字（可选调用即跳过），Node 里返回 Timeout，
  // 不 unref 会让测试进程永远不退出。
  const inboxTimer = setInterval(refreshInbox, 60_000);
  inboxTimer?.unref?.();
  setTimeout(prefetchTrending, 400);

  void refreshRecent();
  if (period === 'weekly' || period === 'monthly') state.period = period;
  readRoute();
}


boot();
