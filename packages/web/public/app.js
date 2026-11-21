/**
 * UI 是 profile/brief 契约的投影，不含任何业务判断。
 * 无框架、无构建：这一层故意做得可替换——契约变了才需要改它，UI 变了不必碰 core。
 */

const state = {
  view: null,
  raw: false,
  loading: false,
  /** undefined = 还没拉；[] = 拉到了但为空。两者渲染不同。 */
  recent: undefined,
};

const stage = document.querySelector('#stage');
const meta = document.querySelector('#meta');
const dot = document.querySelector('#dot');
const form = document.querySelector('#search');
const input = document.querySelector('#q');

// ── DOM 小工具（用 textContent 构造，不拼 innerHTML，避免模型输出里的尖括号出问题）

function isNode(x) {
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
    // 不用 instanceof Node：跨 iframe/realm 的节点不满足该判断，会静默退化成字符串。
    node.append(isNode(child) ? child : document.createTextNode(String(child)));
  }
  return node;
}

const VERDICT = {
  worth: ['值得看', 'v-worth'],
  watch: ['观望', 'v-watch'],
  skip: ['跳过', 'v-skip'],
  insufficient: ['信息不足', 'v-insufficient'],
};

function fmtNum(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function relTime(iso) {
  if (!iso) return '—';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff)) return '—';
  const m = Math.round(diff / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

/** 证据 ref → GitHub 可跳转链接。这是「引用可核」的实际兑现点。 */
function citeUrl(ref, subject) {
  const [path] = ref.split('#');
  if (!path || path === 'topics' || path === 'meta' || path === 'releases') {
    return subject.htmlUrl;
  }
  const hash = ref.includes('#') ? `#${ref.split('#')[1]}` : '';
  return `${subject.htmlUrl}/blob/${subject.defaultBranch}/${path}${hash}`;
}

// ── 渲染

function renderVerdict(view) {
  const { profile, brief, skipReason } = view;
  const pane = el('div', { class: 'verdict-pane' });

  pane.append(el('div', { class: 'repo', text: profile.subject.fullName }));

  if (brief) {
    pane.append(el('div', { class: 'oneliner', text: brief.content.identity.oneLiner }));
    const [label, cls] = VERDICT[brief.content.verdict.label] ?? ['—', ''];
    pane.append(
      el('div', { class: 'verdict' },
        el('b', { class: cls, text: label }),
        el('span', { class: 'conf', text: `置信 ${brief.content.confidence.toFixed(2)}` }),
      ),
    );
    pane.append(el('div', { class: 'reason-line', text: brief.content.verdict.reason }));
    if (brief.content.verdict.bestFor) {
      pane.append(el('div', { class: 'bestfor', text: `最适合 ${brief.content.verdict.bestFor}` }));
    }
    if (brief.content.identity.notFor.length > 0) {
      pane.append(
        el('section', { class: 'notfor' },
          el('h2', { text: '不适合' }),
          el('ul', {}, brief.content.identity.notFor.map((t) => el('li', { text: t }))),
        ),
      );
    }
  } else {
    const description = profile.facts.description ?? '';
    pane.append(el('div', { class: 'oneliner', text: description }));

    if (skipReason === 'zh_readme') {
      pane.append(
        el('div', { class: 'notice', text: '自带中文 README，未解析' }),
        el('div', { style: 'margin-top:10px' },
          el('button', {
            class: 'chip',
            style: 'cursor:pointer;background:none',
            text: '生成精简介绍',
            onclick: () => requestBrief(view.profile.subject.fullName),
          }),
        ),
      );
    } else if (skipReason === 'no_llm') {
      pane.append(el('div', { class: 'hint', text: '未配置模型，仅客观数据' }));
    }
  }

  return pane;
}

function renderEvidence(view) {
  const { profile, brief } = view;
  const pane = el('div', { class: 'evidence-pane' });
  const subject = profile.subject;

  if (brief) {
    const c = brief.content;

    if (c.capabilities.length > 0) {
      pane.append(
        el('section', {},
          el('h2', { text: '能力' }),
          c.capabilities.map((cap) => {
            const refs = cap.citations
              .map((id) => c.citations.find((x) => x.id === id))
              .filter(Boolean);
            return el('div', { class: 'cap' },
              el('div', { class: 'cap-head' },
                el('span', { class: 'cap-name', text: cap.name }),
                el('span', { class: 'cap-detail', text: cap.detail }),
                ...refs.map((r) =>
                  el('a', {
                    class: 'chip',
                    href: citeUrl(r.ref, subject),
                    target: '_blank',
                    rel: 'noreferrer',
                    text: shortRef(r.ref),
                    title: r.quote,
                  }),
                ),
              ),
            );
          }),
        ),
      );
    }

    if (c.alternatives.length > 0) {
      pane.append(
        el('section', {},
          el('h2', { text: '同类' }),
          c.alternatives.map((a) =>
            el('div', { class: 'alt' },
              el('span', { class: 'alt-name', text: a.name }),
              el('span', { class: 'alt-why', text: a.whenBetter }),
            ),
          ),
        ),
      );
    }

    if (c.warnings.length > 0) {
      pane.append(
        el('section', {},
          el('h2', { text: '警告' }),
          c.warnings.map((w) => el('div', { class: 'warn', text: w })),
        ),
      );
    }
  }

  // 健康数字：始终存在，即使没有解析
  const h = profile.health;
  const nums = [
    ['star', fmtNum(h.stars)],
    ['fork', fmtNum(h.forks)],
    ['提交/周', String(h.commitPerWeek90)],
    ['贡献者', h.contributors === null ? '—' : fmtNum(h.contributors)],
  ];
  if (h.starsPerDay30 !== null) nums.push(['增速/天', `+${h.starsPerDay30}`]);
  if (h.releaseCadenceDays !== null) nums.push(['发版间隔', `${h.releaseCadenceDays}d`]);

  pane.append(
    el('section', {},
      el('h2', { text: '健康' }),
      el('div', { class: 'nums' }, nums.map(([k, v]) =>
        el('div', {}, el('div', { class: 'num-val', text: v }), el('div', { class: 'num-key', text: k })),
      )),
      el('div', { class: 'lic', text: `${profile.license.spdx ?? '未声明'} · 风险 ${profile.license.risk}${profile.license.reason ? ` — ${profile.license.reason}` : ''}` }),
    ),
  );

  return pane;
}

function shortRef(ref) {
  const m = /#L(\d+)-L(\d+)$/.exec(ref);
  if (m) return `L${m[1]}–${m[2]}`;
  return ref;
}

function renderMeta(view) {
  meta.replaceChildren();
  const { profile, brief } = view;

  if (view.raw) {
    meta.append(
      el('button', { text: '关闭 JSON', onclick: toggleRaw }),
      el('span', { class: 'spacer' }),
    );
    return;
  }

  if (profile.quality.readmePath) {
    meta.append(
      el('a', {
        href: `${profile.subject.htmlUrl}/blob/${profile.subject.defaultBranch}/${profile.quality.readmePath}`,
        target: '_blank',
        rel: 'noreferrer',
        text: 'README',
      }),
    );
  }
  meta.append(el('button', { text: 'JSON', onclick: toggleRaw }));
  meta.append(el('button', { text: '重新解析', onclick: () => load(profile.subject.fullName, true) }));
  meta.append(el('span', { class: 'spacer' }));
  if (brief) {
    meta.append(el('span', { text: `${brief.provenance.model ?? '?'} · ${brief.provenance.cacheHit ? '缓存' : `${brief.provenance.latencyMs ?? 0}ms`}` }));
  }
  meta.append(el('span', { text: relTime(profile.fetchedAt) }));
  meta.append(el('span', { text: profile.subject.headSha.slice(0, 7) || '—' }));
}

/** 输入守卫：不把明显不合法的目标发出去换一个看不懂的 404。 */
function normalizeInput(raw) {
  const v = raw.trim();
  if (!v) return null;
  if (v.includes('/')) return v;
  return null;
}

const VERDICT_SHORT = { worth: '值得看', watch: '观望', skip: '跳过', insufficient: '不足' };

/** 空态：用最近解析过的仓库填充，而不是写一句「请输入仓库地址」。 */
function renderEmpty() {
  const wrap = el('div', { class: 'empty' });

  if (state.recent === undefined) {
    wrap.append(el('div', { class: 'skeleton', text: '…' }));
  } else if (state.recent.length === 0) {
    wrap.append(el('div', { class: 'hint', text: 'owner/repo' }));
  } else {
    for (const item of state.recent) {
      wrap.append(
        el('button', {
          class: 'recent',
          onclick: () => {
            input.value = item.fullName;
            load(item.fullName);
          },
        },
          el('span', { class: 'recent-name', text: item.fullName }),
          el('span', { class: 'recent-line', text: item.oneLiner ?? '' }),
          item.verdict
            ? el('span', { class: `recent-v v-${item.verdict}`, text: VERDICT_SHORT[item.verdict] ?? '' })
            : null,
        ),
      );
    }
  }

  stage.replaceChildren(wrap);
  meta.replaceChildren();
}

async function ensureRecent() {
  if (state.recent !== undefined) return;
  try {
    const res = await fetch('/api/v1/recent');
    const body = await res.json();
    state.recent = body.items ?? [];
  } catch {
    state.recent = [];
  }
  if (!state.view && !state.loading) render();
}

function render() {
  if (state.loading) {
    stage.replaceChildren(el('div', { class: 'skeleton', text: '解析中…' }));
    meta.replaceChildren();
    return;
  }
  if (!state.view) {
    renderEmpty();
    return;
  }
  if (state.view.error) {
    stage.replaceChildren(el('div', { class: 'notice', text: state.view.error }));
    meta.replaceChildren();
    return;
  }

  if (state.raw) {
    stage.replaceChildren(el('pre', { class: 'raw', text: JSON.stringify(state.view, null, 2) }));
  } else {
    stage.replaceChildren(renderVerdict(state.view), renderEvidence(state.view));
  }
  renderMeta(state.view);
}

function toggleRaw() {
  state.raw = !state.raw;
  render();
}

// ── 数据加载

async function load(repo, refresh = false) {
  if (!repo) return;
  state.loading = true;
  state.raw = false;
  dot.className = 'dot busy';
  render();

  const url = `/api/v1/repos/${repo}${refresh ? '?refresh=1' : ''}`;
  try {
    const res = await fetch(url);
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.view = body;
    dot.className = 'dot ok';
    if (!refresh) {
      const u = new URL(location.href);
      u.searchParams.set('repo', repo);
      history.replaceState(null, '', u);
    }
  } catch (err) {
    state.view = { error: err.message };
    dot.className = 'dot err';
  } finally {
    state.loading = false;
    render();
  }
}

async function requestBrief(repo) {
  state.loading = true;
  dot.className = 'dot busy';
  render();
  try {
    const res = await fetch(`/api/v1/repos/${repo}/brief`, { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    state.view = body;
    dot.className = 'dot ok';
  } catch (err) {
    state.view = { error: err.message };
    dot.className = 'dot err';
  } finally {
    state.loading = false;
    render();
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const target = normalizeInput(input.value);
  if (!target) {
    state.view = { error: '需要 owner/repo 或完整 GitHub 地址' };
    render();
    return;
  }
  load(target);
});

const initial = new URL(location.href).searchParams.get('repo');
if (initial) {
  input.value = initial;
  load(initial);
} else {
  ensureRecent();
}
