/**
 * UI 是 profile/brief 契约的投影，不含业务判断。
 * 无框架、无构建——这一层故意可替换：契约变了才需要动它。
 *
 * 三条交互原则：
 *   1. 进度必须是真的（SSE 阶段事件），不做假动画
 *   2. 有内容时刷新不清屏（保留旧视图 + 顶部进度条）
 *   3. 每个状态都有出口（错误可重试、空态有数据可点）
 */

import { renderMarkdown } from './markdown.js';

const $ = (sel) => document.querySelector(sel);
const stage = $('#stage');
const meta = $('#meta');
const listEl = $('#list');
const filterEl = $('#filter');
const statusEl = $('#status');
const form = $('#search');
const input = $('#q');
const toastEl = $('#toast');
const bellEl = $('#bell');
const bellCountEl = $('#bell-count');
const inboxEl = $('#inbox');

/** 已看过的仓库在本地留住，二次点击立刻出结果，再后台静默刷新。 */
const viewCache = new Map();
const VIEW_CACHE_TTL = 5 * 60 * 1000;

const state = {
  view: null,
  raw: false,
  loading: false,
  stage: null,
  /** undefined = 未拉取；[] = 空 */
  recent: undefined,
  filter: '',
  active: null,
  error: null,
  mode: 'repo',
  trending: null,
  trendLoading: false,
  trendError: null,
  period: 'daily',
  trendRefresh: false,
  inbox: null,
  inboxOpen: false,
};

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

// ── 侧栏 ────────────────────────────────────────────────────

function renderSidebar() {
  if (!listEl) return;
  listEl.replaceChildren();

  if (state.recent === undefined) {
    for (let i = 0; i < 4; i++) {
      listEl.append(el('div', { class: 'item' }, el('span', { class: 'sk sk-line', style: 'width:100%' })));
    }
    return;
  }

  const q = state.filter.trim().toLowerCase();
  const items = state.recent.filter((it) => !q || it.fullName.toLowerCase().includes(q));

  if (state.recent.length === 0) {
    listEl.append(el('div', { class: 'empty', style: 'padding:8px' }, el('code', { text: 'owner/repo' })));
    return;
  }
  if (items.length === 0) {
    listEl.append(el('div', { class: 'empty', style: 'padding:8px', text: '无匹配' }));
    return;
  }

  for (const item of items) {
    const dotCls = VERDICT[item.verdict]?.[2] ?? '';
    listEl.append(
      el('button', {
        class: `item${item.fullName === state.active ? ' active' : ''}`,
        title: item.oneLiner ?? item.fullName,
        onclick: () => {
          input.value = item.fullName;
          load(item.fullName);
        },
      },
        el('span', { class: `item-dot ${dotCls}` }),
        el('span', { class: 'item-name', text: item.fullName }),
      ),
    );
  }
}

// ── 详情 ────────────────────────────────────────────────────

function renderHead(profile, brief, skipReason) {
  const head = el('div', { class: 'head' });
  const subject = profile.subject;

  head.append(
    el('div', { class: 'repo' },
      el('a', { href: subject.htmlUrl, target: '_blank', rel: 'noreferrer', text: subject.fullName }),
      subject.archived ? el('span', { text: '已归档' }) : null,
      subject.isFork ? el('span', { text: 'fork' }) : null,
    ),
  );

  if (brief) {
    const c = brief.content;
    const [label, badgeCls] = VERDICT[c.verdict.label] ?? ['—', ''];
    head.append(el('h1', { class: 'oneliner', text: c.identity.oneLiner }));

    // 「关于」独立成副标题：标题回答「是什么」，关于回答「项目自己怎么说」
    if (c.identity.about) {
      head.append(el('div', { class: 'about', text: c.identity.about }));
    }

    const [evLabel] = evidenceStrength(c.confidence);
    head.append(
      el('div', { class: 'verdict' },
        el('span', { class: `badge ${badgeCls} tip`, tabindex: '0' },
          label,
          el('span', { class: 'tip-pop', text: VERDICT_HELP[c.verdict.label] ?? '' }),
        ),
        el('span', { class: 'evidence tip', tabindex: '0' },
          evLabel,
          el('span', { class: 'tip-pop', text: evidenceTip(profile, brief) }),
        ),
        el('span', { class: 'reason', text: c.verdict.reason }),
      ),
    );
    if (c.verdict.bestFor) {
      head.append(el('div', { style: 'margin-top:9px;font-size:12.5px;color:var(--faint)' }, `最适合 ${c.verdict.bestFor}`));
    }
  } else {
    head.append(el('h1', { class: 'oneliner', text: profile.facts.description ?? profile.subject.fullName }));
    if (skipReason === 'zh_readme') {
      head.append(
        el('div', { class: 'verdict' },
          el('span', { class: 'badge b-watch', text: '已跳过解析' }),
          el('span', { class: 'reason', text: '自带中文 README' }),
          el('button', {
            class: 'ref',
            style: 'cursor:pointer',
            onclick: () => load(profile.subject.fullName, { force: true }),
            text: '生成精简介绍',
          }),
        ),
      );
    } else if (skipReason === 'no_llm') {
      head.append(el('div', { class: 'verdict' }, el('span', { class: 'reason', text: '未配置模型，仅客观数据' })));
    }
  }

  return head;
}

function renderCaps(brief, subject) {
  const c = brief.content;
  if (c.capabilities.length === 0) return null;

  const section = el('section', { class: 'section' },
    el('div', { class: 'section-head' },
      el('h2', { text: '能力' }),
      el('span', { class: 'count', text: String(c.capabilities.length) }),
    ),
  );

  for (const cap of c.capabilities) {
    const refs = cap.citations.map((id) => c.citations.find((x) => x.id === id)).filter(Boolean);
    section.append(
      el('div', { class: 'cap' },
        el('div', { class: 'cap-top' },
          el('span', { class: 'cap-name', text: cap.name }),
          el('span', { class: 'cap-detail', text: cap.detail }),
        ),
        refs.length > 0
          ? el('div', { class: 'refs' }, refs.map((r) =>
              el('a', {
                class: 'ref',
                href: citeUrl(r.ref, subject),
                target: '_blank',
                rel: 'noreferrer',
                tabindex: '0',
              },
                shortRef(r.ref),
                el('span', { class: 'ref-pop', text: r.quote }),
              ),
            ))
          : null,
      ),
    );
  }
  return section;
}

function renderDetail(view) {
  const { profile, brief, skipReason } = view;
  const wrap = el('div', { class: 'detail' });
  wrap.append(renderHead(profile, brief, skipReason));

  if (!brief) {
    // 自带中文 README 时，直接把原文渲染出来——让用户跳转到 GitHub 才能读，
    // 等于把「跳过解析」做成了「什么都不给」。
    if (view.readme && view.readme.lang === 'zh') {
      wrap.append(renderReadme(view.readme));
    }
    wrap.append(renderHealth(profile));
    return wrap;
  }

  const c = brief.content;

  if (c.identity.notFor.length > 0) {
    wrap.append(
      el('section', { class: 'section' },
        el('div', { class: 'section-head' }, el('h2', { text: '不适合' })),
        el('div', { class: 'chips' }, c.identity.notFor.map((t) => el('span', { class: 'chip-no', text: t }))),
      ),
    );
  }

  const caps = renderCaps(brief, profile.subject);
  if (caps) wrap.append(caps);

  if (c.alternatives.length > 0) {
    wrap.append(
      el('section', { class: 'section' },
        el('div', { class: 'section-head' }, el('h2', { text: '同类' })),
        ...c.alternatives.map((a) =>
          el('div', { class: 'alt' },
            el('span', { class: 'alt-name', text: a.name }),
            el('span', { class: 'alt-why', text: a.whenBetter }),
          ),
        ),
      ),
    );
  }

  if (c.warnings.length > 0) {
    wrap.append(
      el('section', { class: 'section' },
        el('div', { class: 'section-head' }, el('h2', { text: '警告' })),
        ...c.warnings.map((w) => el('div', { class: 'warn', text: w })),
      ),
    );
  }

  wrap.append(renderHealth(profile));
  return wrap;
}

function renderReadme(readme) {
  return el('section', { class: 'section' },
    el('div', { class: 'section-head' },
      el('h2', { text: 'README' }),
      el('span', { class: 'count', text: readme.path }),
    ),
    el('details', { class: 'md-wrap', open: '' },
      el('summary', { text: '展开 / 收起' }),
      el('div', { class: 'md' }, renderMarkdown(readme.text)),
    ),
  );
}

function renderHealth(profile) {
  const h = profile.health;
  const nums = [
    ['star', fmtNum(h.stars)],
    ['fork', fmtNum(h.forks)],
    ['提交/周', String(h.commitPerWeek90)],
    ['贡献者', h.contributors === null ? '—' : fmtNum(h.contributors)],
  ];
  if (h.starsPerDay30 !== null && h.starsPerDay30 !== undefined) nums.push(['增速/天', `+${h.starsPerDay30}`]);
  if (h.releaseCadenceDays !== null && h.releaseCadenceDays !== undefined) nums.push(['发版间隔', `${h.releaseCadenceDays}d`]);
  if (h.openIssues !== undefined) nums.push(['待处理', fmtNum(h.openIssues)]);

  const riskCls = profile.license.risk === 'high' ? 'risk-high' : profile.license.risk === 'caution' ? 'risk-caution' : '';

  return el('section', { class: 'section' },
    el('div', { class: 'section-head' }, el('h2', { text: '健康' })),
    el('div', { class: 'nums' }, nums.map(([k, v]) =>
      el('div', {}, el('div', { class: 'num-val', text: v }), el('div', { class: 'num-key', text: k })),
    )),
    el('div', { class: 'lic' },
      el('span', { class: `lic-chip ${riskCls} tip`, tabindex: '0' },
        profile.license.spdx ?? '未声明许可',
        el('span', { class: 'tip-pop', text: profile.license.summary ?? profile.license.reason ?? '' }),
      ),
      profile.license.reason ? el('span', { text: profile.license.reason }) : null,
    ),
  );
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
  const hasRecent = (state.recent?.length ?? 0) > 0;
  return el('div', { class: 'empty' },
    hasRecent
      ? '从左侧选择，或输入 '
      : '输入 ',
    el('code', { text: 'owner/repo' }),
    ' 开始',
  );
}

function renderError() {
  return el('div', {},
    el('div', { class: 'notice', text: state.error }),
    el('div', { style: 'margin-top:10px' },
      el('button', { class: 'ref', style: 'cursor:pointer', onclick: () => reload(), text: '重试' }),
    ),
  );
}

// ── 总渲染 ──────────────────────────────────────────────────

function render() {
  renderSidebar();
  if (state.mode === 'trending') {
    renderTrending();
    return;
  }

  if (state.error && !state.loading) {
    stage.replaceChildren(renderError());
    meta.replaceChildren();
    return;
  }

  if (state.loading && !state.view) {
    stage.replaceChildren(renderSkeleton());
    meta.replaceChildren();
    return;
  }

  if (!state.view) {
    stage.replaceChildren(renderEmpty());
    meta.replaceChildren();
    return;
  }

  if (state.raw) {
    stage.replaceChildren(el('pre', {
      style: 'font-family:var(--mono);font-size:11.5px;line-height:1.55;color:var(--dim);white-space:pre-wrap;word-break:break-word;background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:14px;overflow:auto',
      text: JSON.stringify(state.view, null, 2),
    }));
  } else {
    const wrapper = el('div', {});
    if (state.loading) wrapper.append(el('div', { class: 'progress' }, el('i', {})));
    wrapper.append(renderDetail(state.view));
    stage.replaceChildren(wrapper);
  }

  renderMeta();
}

function renderMeta() {
  if (!meta) return;
  meta.replaceChildren();
  const view = state.view;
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
  meta.append(el('button', { class: state.raw ? 'on' : '', text: 'JSON', onclick: toggleRaw }));
  meta.append(el('button', { text: '重新解析', onclick: () => load(subject.fullName, { force: true }) }));
  meta.append(el('span', { class: 'spacer' }));

  const p = view.brief?.provenance;
  if (p) {
    meta.append(el('span', { text: `${p.model ?? '?'} · ${p.cacheHit ? '缓存' : `${p.latencyMs ?? 0}ms`} · ${p.promptVersion}` }));
  }
  meta.append(el('span', { text: relTime(view.profile.fetchedAt) }));
  if (subject.headSha) meta.append(el('span', { text: subject.headSha.slice(0, 7) }));
}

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
  return head;
}

function renderTrendRows(view) {
  const wrap = el('div', {});

  const newCount = view.items.filter((i) => i.change === 'new').length;
  const upCount = view.items.filter((i) => i.change === 'up').length;
  const outCount = view.dropped.length;
  const prev = view.previousAt ? '较上次' : '首次抓取，无对比基准';

  if (view.batchAt) {
    wrap.append(el('div', { class: 'trend-summary' },
      prev === '较上次'
        ? ['较上次 ', el('b', { class: 'n-new', text: `新进 ${newCount}` }), ' · ',
           el('b', { text: `${upCount} 上升` }), ' · ',
           el('b', { class: 'n-out', text: `掉出 ${outCount}` })]
        : prev,
    ));
  }

  for (const item of view.items) {
    wrap.append(el('button', {
      class: 'trow',
      title: item.description ?? '',
      onclick: () => {
        setMode('repo');
        input.value = item.fullName;
        load(item.fullName);
      },
    },
      el('span', { class: 'trank', text: String(item.rank) }),
      el('span', { class: `tchange ${item.change}`, text: CHANGE_LABEL[item.change] ?? '' }),
      el('div', {},
        el('div', { class: 'tname', text: item.fullName }),
        el('div', { class: 'ttag', text: item.tagline ?? item.description ?? '' }),
      ),
      el('div', { class: 'tstats' },
        item.starsPeriod !== null ? el('span', { class: 'tstars', text: `+${item.starsPeriod}` }) : null,
        el('span', { class: 'tlang', text: item.primaryLanguage ?? '' }),
      ),
    ));
  }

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

function renderTrending() {
  if (state.trendError && !state.trendLoading) {
    stage.replaceChildren(
      el('div', {},
        el('div', { class: 'notice', text: state.trendError }),
        el('div', { style: 'margin-top:10px' },
          el('button', { class: 'ref', style: 'cursor:pointer', text: '重试', onclick: () => loadTrending(true) }),
        ),
      ),
    );
    meta.replaceChildren();
    return;
  }

  if (!state.trending) {
    const wrap = el('div', { class: 'skeleton' });
    wrap.append(el('div', { class: 'progress' }, el('i', {})));
    wrap.append(el('div', { class: 'sk sk-line', style: 'width:120px;margin-bottom:18px' }));
    for (let i = 0; i < 8; i++) {
      wrap.append(el('div', { class: 'sk sk-line', style: `width:${92 - i * 4}%` }));
    }
    stage.replaceChildren(wrap);
    meta.replaceChildren();
    return;
  }

  const wrap = el('div', { class: 'detail' });
  wrap.append(renderTrendHead(state.trending));
  wrap.append(renderTrendRows(state.trending));
  stage.replaceChildren(wrap);

  meta.replaceChildren(
    el('span', { text: `${state.trending.period} · ${state.trending.items.length} 条` }),
    el('span', { class: 'spacer' }),
    el('span', { text: state.trending.batchAt ? relTime(state.trending.batchAt) : '' }),
  );
}

async function loadTrending(refresh = false) {
  state.trendLoading = true;
  state.trendError = null;
  state.trendRefresh = refresh;
  setStatus('抓取趋势', true);
  render();

  try {
    const url = `/api/v1/trending?period=${encodeURIComponent(state.period)}${refresh ? '&refresh=1' : ''}`;
    const res = await fetch(url);
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.trending = body;
    setStatus('');
    // 抓取可能产生新提醒，顺手刷新角标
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

function setMode(mode) {
  if (state.mode === mode) return;
  state.mode = mode;
  updateNav();
  try {
    const u = new URL(location.href);
    if (mode === 'trending') {
      u.searchParams.delete('repo');
      u.searchParams.set('view', 'trending');
    } else {
      u.searchParams.delete('view');
    }
    history.pushState({ mode }, '', u);
  } catch {
    // 非浏览器环境
  }
  render();
  if (mode === 'trending' && !state.trending) loadTrending();
}

function updateNav() {
  for (const btn of document.querySelectorAll?.('.nav-item') ?? []) {
    btn.classList?.toggle('active', btn.dataset?.mode === state.mode);
  }
}

// ── 收件箱 ──────────────────────────────────────────────────

const KIND_TEXT = { new_entrant: '新进榜', surge: '涨幅异常' };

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
        setMode('repo');
        input.value = item.full_name;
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
      item.tagline ? el('div', { class: 'nline', text: item.tagline }) : null,
    ));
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
  if (!state.view) return;
  const md = toMarkdown(state.view);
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
  state.raw = !state.raw;
  render();
}

// ── 数据加载 ────────────────────────────────────────────────

function normalizeInput(raw) {
  const v = raw.trim();
  if (!v) return null;
  return v.includes('/') ? v : null;
}

async function refreshRecent() {
  try {
    const res = await fetch('/api/v1/recent');
    const body = await res.json();
    state.recent = body.items ?? [];
  } catch {
    state.recent = state.recent ?? [];
  }
  renderSidebar();
}

/** 走 SSE 拿真实阶段进度；EventSource 不可用时退回一次性请求。 */
function loadView(repo, force) {
  if (typeof EventSource === 'undefined') {
    const url = `/api/v1/view?target=${encodeURIComponent(repo)}${force ? '&force=1' : ''}`;
    return fetch(url).then(async (res) => {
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

    es.addEventListener('stage', (e) => {
      state.stage = JSON.parse(e.data).stage;
      const label = STAGE_LABEL[state.stage];
      if (label) setStatus(label, true);
    });
    es.addEventListener('done', (e) => finish(resolve, JSON.parse(e.data)));
    es.addEventListener('failed', (e) => {
      const d = JSON.parse(e.data);
      finish(reject, new Error(d.message || '解析失败'));
    });
    es.onerror = () => finish(reject, new Error('连接中断'));
  });
}

async function load(repo, opts = {}) {
  const hit = opts.force ? null : viewCache.get(repo);
  if (hit && Date.now() - hit.at < VIEW_CACHE_TTL) {
    state.view = hit.view;
    state.active = hit.view.profile.subject.fullName;
    state.error = null;
    state.loading = false;
    state.mode = 'repo';
    setStatus('');
    render();
    revalidate(repo);
    return;
  }

  state.loading = true;
  state.error = null;
  state.raw = false;
  state.stage = 'resolve';
  state.active = repo;
  setStatus('解析中', true);
  render();

  try {
    const view = await loadView(repo, Boolean(opts.force));
    state.view = view;
    state.active = view.profile.subject.fullName;
    viewCache.set(repo, { view, at: Date.now() });
    viewCache.set(view.profile.subject.fullName, { view, at: Date.now() });
    if (opts.push !== false) pushRoute(view.profile.subject.fullName);
    setStatus('');
  } catch (err) {
    state.error = err?.message ?? '请求失败';
    setStatus('');
    toast(state.error);
  } finally {
    state.loading = false;
    state.stage = null;
    render();
    refreshRecent();
  }
}

/** 后台静默刷新：命中本地缓存后仍去要一次，内容变了才替换，不打断阅读。 */
async function revalidate(repo) {
  try {
    const fresh = await loadView(repo, false);
    const before = JSON.stringify(state.view?.brief?.content ?? null);
    const after = JSON.stringify(fresh?.brief?.content ?? null);
    viewCache.set(repo, { view: fresh, at: Date.now() });
    if (before === after) return;
    if (state.active !== fresh.profile.subject.fullName) return;
    state.view = fresh;
    render();
  } catch {
    // 静默失败：旧内容仍然可用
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
  if (state.active) load(state.active, { push: false });
}

// ── 路由 ────────────────────────────────────────────────────

function pushRoute(repo) {
  try {
    const u = new URL(location.href);
    u.searchParams.set('repo', repo);
    history.pushState({ repo }, '', u);
  } catch {
    // 非浏览器环境（测试）直接跳过
  }
}

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('popstate', () => {
    const repo = new URL(location.href).searchParams.get('repo');
    if (repo) {
      input.value = repo;
      load(repo, { push: false });
    } else {
      state.view = null;
      state.error = null;
      render();
    }
  });
}

// ── 事件绑定 ────────────────────────────────────────────────

form?.addEventListener('submit', (e) => {
  e.preventDefault();
  const target = normalizeInput(input.value);
  if (!target) {
    state.view = null;
    state.error = '需要 owner/repo 或完整 GitHub 地址';
    render();
    toast(state.error);
    return;
  }
  load(target);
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

filterEl?.addEventListener('input', () => {
  state.filter = filterEl.value;
  renderSidebar();
});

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

async function boot() {
  const params = new URL(location.href).searchParams;
  const initial = params.get('repo');
  const view = params.get('view');
  const period = params.get('period');

  for (const btn of document.querySelectorAll?.('.nav-item') ?? []) {
    btn.addEventListener?.('click', () => setMode(btn.dataset?.mode === 'trending' ? 'trending' : 'repo'));
  }

  // 与落在哪个视图无关的全局初始化——
  // 早期版本把这段放在 boot 末尾，结果从 ?repo= 链接进入时提醒轮询和趋势预热都不启动。
  refreshInbox();
  // unref：浏览器里 setInterval 返回数字（可选调用即跳过），Node 里返回 Timeout，
  // 不 unref 会让测试进程永远不退出。
  const inboxTimer = setInterval(refreshInbox, 60_000);
  inboxTimer?.unref?.();
  setTimeout(prefetchTrending, 400);

  await refreshRecent();

  if (view === 'trending') {
    state.mode = 'trending';
    if (period === 'weekly' || period === 'monthly') state.period = period;
    updateNav();
    loadTrending();
    return;
  }

  if (initial) {
    input.value = initial;
    load(initial, { push: false });
    return;
  }

  render();
  // 首屏不留白：自动打开最近一条，读的是本地缓存，不额外调用模型
  const first = (state.recent ?? [])[0];
  if (first) {
    input.value = first.fullName;
    load(first.fullName, { push: false });
  }
}


boot();
