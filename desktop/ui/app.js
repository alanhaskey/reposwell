import { createResearch } from './research.js';
import { createReading, parallelText, preserve, anchor, restoreAnchor } from './reading.js';
import { sessionManager } from './session.js';
import { authorPage, authorIdentity, authorKey } from './authors.js';
import { createClones } from './cloning.js';
import { collectionPage } from './collections.js';
import { syncMedia, mediaPreview, cachedMedia, closeViewer } from './media.js';
import { createIntros } from './intros.js';
import { connection, modelConnection } from './verification.js';
import { isGitee, platform, provider, slug, repoLabel, badge, treeUrl, fileUrl, target } from './platform.js';
import { mediaPath, rawUrl, decodeMedia, isReadme, languageName, createReleases } from './resources.js';
import { createIssues } from './issues.js';
import { createTaskCenter, taskCenterPage, storageSettings } from './maintenance.js';
import {
  icon,
  el,
  div,
  space,
  muted,
  btn,
  small,
  act,
  clickable,
  head,
  segment,
  box,
  notice,
  empty,
  loading,
  busy,
  fmt,
  avatar,
  info,
  toast,
  copyText,
  verdicts,
} from './elements.js';
import { renderMarkdown, revealBlock } from './markdown.js';
import { byOS, chord, isMac, setOS } from './os.js';

import { branchPicker } from './branches.js';
import { exportPdf } from './report.js';
import { usagePage } from './usage.js';
import { createSearch } from './search.js';
import { createNotifications } from './notifications.js';
import { createUpdates } from './updates.js';
import { createPager, PAGE_SIZE } from './paging.js';
import { createEngines } from './engines.js';
const $ = (s) => document.querySelector(s);
const { invoke } = window.__TAURI__.core;
const track = (key) => invoke('track', { key }).catch(() => {});
const content = $('#content'),
  scroll = $('#scroll'),
  dialog = $('#dialog');
// Plain text by default; README formatting goes through the isolated renderer.
const date = (t) => (t ? new Date(typeof t === 'number' ? t * 1000 : t).toLocaleDateString('zh-CN') : '—');
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const periods = { daily: '今日', weekly: '本周', monthly: '本月' };
const navItems = {
  discover: ['Compass', '发现'],
  trending: ['TrendingUp', '趋势'],
  taste: ['Sparkles', '懂我'],
  history: ['History', '解析历史'],
  inbox: ['Bell', '消息中心'],
  usage: ['ChartNoAxesColumn', 'Token 统计'],
  settings: ['Settings', '设置'],
  saved: ['Bookmark', '我的收藏'],
  stars: ['Star', '我的标星'],
  tasks: ['Activity', '任务中心'],
  author: ['Users', '作者仓库'],
  guide: ['BookOpen', '新手引导'],
};
function external(url) {
  return invoke('external', { url });
}
const findTab = (name) => tabs.find((t) => t.kind === 'repo' && same(t.name, name));
const findCard = (name) => library.find((t) => same(t.name, name));
let page = 'discover',
  cfg = {},
  library = [],
  stars,
  period = 'daily',
  tabs = [],
  active = null,
  serial = 0,
  theme = localStorage.getItem('theme') || 'system';
let finder;
const intros = createIntros(invoke, () => cfg);
const trends = {};
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  document.documentElement.dataset.theme =
    theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : theme;
}
applyTheme();
systemTheme.addEventListener('change', applyTheme);
function toggleTheme() {
  theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', theme);
  applyTheme();
  chrome();
  if (page === 'settings') updateThemeButtons();
}
const pageTab = (kind) => tabs.find((t) => t.kind === kind);
const feature = (kind, detail = {}) => ({
  kind,
  ...detail,
  name: kind === 'author' ? `${detail.owner} · ${provider(detail.source + ':x/y')}` : navItems[kind][1],
  y: 0,
  positions: {},
});
let visit = 0;
const nextId = () => ++serial;
const session = sessionManager({
  tabs: () => tabs,
  active: () => active,
  makeTab,
  feature: (kind, detail) =>
    kind === 'author' ? feature(kind, detail) : Object.hasOwn(navItems, kind) ? feature(kind) : null,
  makeFile,
  select: selectTab,
  close: closeTab,
  chrome,
  remember: rememberPosition,
  fold,
});
const saveSession = session.save;
const workspace = {
  invoke,
  nextId,
  active: () => active,
  settings: () => cfg,
  configure: () => go('settings').view.section('general'),
  save: session.later,
};
const taskCenter = createTaskCenter();
const research = createResearch({ ...workspace, external, resize: preserve, taskCenter });
const reading = createReading({ ...workspace, ask: research.open, redraw: refreshReadme, taskCenter });
const clones = createClones({ invoke, nextId, listen: window.__TAURI__.event.listen, taskCenter });
taskCenter.subscribe(() => changed('tasks'));
function rememberPosition() {
  if (!active) return;
  if (active.restore || (page === 'repo' && !active.data) || (page === 'file' && active.busy)) return;
  if (page === 'repo') active.positions[viewKey(active)] = scroll.scrollTop;
  else active.y = scroll.scrollTop;
}
function markDirty(t, section, dirty) {
  if (!tabs.includes(t)) return;
  t.edits ??= new Set();
  const before = t.edits.size;
  if (dirty) t.edits.add(section);
  else t.edits.delete(section);
  if (before !== t.edits.size) {
    drawTabs();
    revealTab();
  }
}
function go(kind) {
  let tab = pageTab(kind);
  if (!tab) {
    tab = feature(kind);
    tabs.push(tab);
  }
  selectTab(tab);
  return tab;
}
function openAuthor(name) {
  const { owner, source } = authorIdentity(name);
  const id = `@author:${source}:${encodeURIComponent(owner.toLowerCase())}`;
  let t = tabs.find((x) => x.kind === 'author' && authorKey(x.source, x.owner) === authorKey(source, owner));
  if (!t) {
    t = feature('author', { owner, source });
    tabs.push(t);
    t.sessionKey = id;
    saveSession();
  }
  selectTab(t);
  return t;
}
function startPage(t) {
  if (t.started) return;
  t.started = true;
  if (t.kind === 'guide') localStorage.setItem(GUIDE_KEY, '1');
  else track(t.kind);
  if (t.kind === 'discover') void getTrend('daily');
  if (t.kind === 'trending') void getTrend(period);
  if (t.kind === 'stars') void getStars();
  if (t.kind === 'taste') void getTaste();
}
function selectTab(t) {
  if (!tabs.includes(t)) return;
  if (active !== t) {
    closeViewer();
    reading.hide();
    rememberPosition();
    if (active) {
      active.lastHidden = Date.now();
      active.view?.suspend?.();
      pauseMedia(content);
      content.querySelectorAll('.menu[open]').forEach((m) => (m.open = false));
      if (t.kind === 'repo' && (t.data || t.busy)) track('switch');
    }
    active = t;
    page = t.kind;
    t.visit = ++visit;
    if (!t.seen) {
      t.seen = true;
      if (t.bg) track('seen');
    }
    saveSession();
    chrome();
    const mounted = t.view && !t.invalid;
    if (!mounted) draw();
    else {
      content.replaceChildren(t.view);
      reading.sync();
      research.sync();
    }
    if (page === 'settings') updateThemeButtons();
    if (page === 'repo') {
      syncStar(t);
      t.view.querySelector('.repo-about')?.resume?.();
      if (mounted) {
        clones.syncProject();
        releases.resume(t);
      }
      for (const b of content.querySelectorAll('.refresh-repo,.regenerate'))
        b.disabled = !!(t.data?.revision ? t.data.briefBusy : t.busy);
    }
    scroll.scrollTop = page === 'repo' ? t.positions[viewKey(t)] || 0 : t.y || 0;
    t.view.resume?.();
    if (mounted) syncMedia(cfg.autoMedia !== false);
    if (mounted) void intros.resume();
    if (t.focus && content.contains(t.focus) && !document.activeElement.closest('aside') && !t.focus.disabled)
      t.focus.focus({ preventScroll: true });
    if (page === 'repo') {
      if (!t.busy && !t.data && !t.error) void analyze(t, false);
    } else if (page === 'file') {
      if (!t.started) t.start();
    } else startPage(t);
  } else if (t.invalid) draw();
  revealTab();
}
function revealTab() {
  const bar = $('#tabs'),
    tab = bar.querySelector('.on');
  if (!tab) return;
  const a = bar.getBoundingClientRect(),
    b = tab.getBoundingClientRect();
  if (b.left < a.left + 15) bar.scrollLeft += b.left - a.left - 15;
  else if (b.right > a.right - 15) bar.scrollLeft += b.right - a.right + 15;
}
content.addEventListener('focusin', (e) => {
  if (active && e.target.matches('input,textarea,select') && !e.target.closest('.menu'))
    active.focus = e.target;
});
function invalidate(t) {
  if (!t) return;
  if (t === active) draw();
  else t.invalid = true;
}
function changed(kind) {
  const t = pageTab(kind);
  if (!t?.started) return;
  if (t.view?.refreshList) t.view.refreshList();
  else invalidate(t);
}
function toggleFinder() {
  if (active?.asking && innerWidth <= 1280) fold(false);
  else fold(!document.body.classList.contains('folded'));
}
function fold(hidden) {
  if (!hidden && active?.asking && innerWidth <= 1280) research.open(false);
  document.body.classList.toggle('folded', hidden);
  if (active) session.later();
  const toggle = $('#toggle button');
  toggle.title = (hidden ? '展开搜索栏 · ' : '收起搜索栏 · ') + chord('Mod', 'B');
  toggle.setAttribute('aria-label', toggle.title);
  toggle.setAttribute('aria-expanded', String(!hidden));
}
function menu(label, glyph, items) {
  const node = el('details', 'menu');
  const trigger = el('summary', '', icon(glyph, 18));
  if (label) {
    trigger.title = label;
    trigger.setAttribute('aria-label', label);
  }
  const popup = div('popup', items);
  node.append(trigger, popup);
  popup.addEventListener('click', () => (node.open = false), true);
  node.ontoggle = () => {
    if (node.open)
      document.querySelectorAll('.menu[open]').forEach((m) => {
        if (m !== node) m.open = false;
      });
  };
  return node;
}
document.addEventListener('pointerdown', (e) => {
  for (const m of document.querySelectorAll('.menu[open]')) if (!m.contains(e.target)) m.open = false;
});
const notices = createNotifications({
  invoke,
  go,
  track,
  listen: window.__TAURI__.event.listen,
  open(item) {
    if (item.provider !== provider(item.name)) return toast('消息来源与仓库不一致');
    openRepo(item.name, false, item.kind === 'release' ? item.tag : null);
  },
});
function setupChrome() {
  $('#toggle').append(small('PanelLeft', '收起搜索栏', toggleFinder));
  fold(false);
  const tabBar = $('#tabs');
  const edges = () => {
    tabBar.classList.toggle('edge-left', tabBar.scrollLeft > 2);
    tabBar.classList.toggle('edge-right', tabBar.scrollLeft + tabBar.clientWidth < tabBar.scrollWidth - 2);
  };
  tabBar.addEventListener('scroll', edges, { passive: true });
  new ResizeObserver(() => {
    syncOverflow();
    revealTab();
    edges();
  }).observe(tabBar);
  tabBar.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && tabBar.scrollWidth > tabBar.clientWidth) {
        e.preventDefault();
        tabBar.scrollLeft += e.deltaY;
      }
    },
    { passive: false },
  );
  const navLink = (k) => act(...navItems[k], () => go(k), 'navrow');
  const shortcut = (k) => {
    const button = small(...navItems[k], () => go(k));
    button.dataset.page = k;
    return button;
  };
  $('#nav').append(
    menu('发现', 'Compass', ['discover', 'trending', 'taste', 'guide'].map(navLink)),
    shortcut('saved'),
    shortcut('stars'),
    shortcut('history'),
    space(),
    shortcut('usage'),
    small('SunMoon', '切换深浅色', toggleTheme),
    shortcut('settings'),
  );
  const tabMenu = menu('', 'ChevronDown', []);
  tabMenu.classList.add('tab-menu');
  const taskToggle = small('Activity', '任务中心', () => go('tasks'), 'icon task-toggle');
  taskToggle.setAttribute('aria-pressed', 'false');
  $('#toolbar').append(
    small('Search', `搜索 · ${chord('Mod', 'K')}`, () => finder.focus(), 'icon quick'),
    tabMenu,
    research.toggle,
    taskToggle,
    notices.bell,
    clones.toggle,
  );
  setupWindowControls();
}
function setupWindowControls() {
  const host = $('#window-controls');
  if (!host || cfg.os !== 'windows') return;
  const win = window.__TAURI__.window?.getCurrentWindow?.();
  if (!win) return;
  let sequence = 0;
  const sync = async () => {
    const id = ++sequence;
    let maximized = false;
    try {
      maximized = await win.isMaximized();
    } catch {
      return;
    }
    if (id !== sequence) return;
    maximize.replaceChildren(icon(maximized ? 'Copy' : 'Square', 14));
    maximize.title = maximized ? '还原' : '最大化';
    maximize.setAttribute('aria-label', maximize.title);
    maximize.setAttribute('aria-pressed', String(maximized));
    host.dataset.maximized = String(maximized);
  };
  const minimize = small('Minus', '最小化', () => win.minimize(), 'window-control window-min');
  const maximize = small(
    'Square',
    '最大化',
    async () => {
      await win.toggleMaximize();
      await sync();
    },
    'window-control window-max',
  );
  const close = small('X', '关闭', () => win.close(), 'window-control window-close');
  host.replaceChildren(minimize, maximize, close);
  host.hidden = false;
  window.addEventListener('resize', () => void sync());
  void sync();
}
function chrome() {
  for (const item of document.querySelectorAll('#nav [data-page]')) {
    const on = item.dataset.page === page;
    item.classList.toggle('active', on);
    item.setAttribute('aria-current', on ? 'page' : 'false');
  }
  notices.bell.classList.toggle('active', page === 'inbox');
  const taskToggle = $('#toolbar .task-toggle');
  taskToggle?.classList.toggle('active', page === 'tasks');
  taskToggle?.setAttribute('aria-pressed', String(page === 'tasks'));
  drawTabs();
  finder?.update();
}
function syncOverflow() {
  const bar = $('#tabs'),
    overflow = $('#toolbar .tab-menu');
  if (!overflow) return;
  // Compare the natural tab width to the space available without the menu.
  const toolbar = $('#toolbar');
  const gap = parseFloat(getComputedStyle(toolbar).columnGap) || 0;
  const available = bar.clientWidth + (overflow.hidden ? 0 : overflow.offsetWidth + gap);
  overflow.hidden = tabs.length < 2 || bar.scrollWidth <= available + 1;
  bar.classList.toggle('edge-left', bar.scrollLeft > 2);
  bar.classList.toggle('edge-right', bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 2);
}
function drawTabs() {
  const bar = $('#tabs'),
    overflow = $('#toolbar .tab-menu');
  const currentX = bar.scrollLeft;
  const rows = [];
  tabs.forEach((t, i) => {
    const repo = t.kind === 'repo',
      on = active === t;
    const label = repo
      ? slug(t.name).split('/').pop()
      : t.kind === 'author'
        ? `${t.owner} · ${platform(t.source + ':x/y')}`
        : t.name;
    const full = repo
      ? repoLabel(t.name)
      : t.kind === 'author'
        ? `${platform(t.source + ':x/y')} · ${t.owner} 的仓库`
        : t.title || t.name;
    const peers = tabs.filter(
      (o) => o !== t && o.kind === t.kind && same(repo ? slug(o.name).split('/').pop() : o.name, label),
    );
    const id = repo ? t.name : t.repoId || (t.kind === 'author' ? t.source + ':' + t.owner : null);
    const collision = id && peers.some((o) => provider(o.repoId || o.name) !== provider(id));
    const qualified = repo && peers.some((o) => provider(o.name) === provider(t.name)) ? slug(t.name) : label;
    const text = collision ? `${platform(id)} · ${qualified}` : qualified;
    const symbol = () =>
      repo
        ? avatar(t.name)
        : t.kind === 'file'
          ? icon('FileText', 16)
          : t.kind === 'author'
            ? icon('Users', 16)
            : icon(navItems[t.kind][0], 16);
    const error = t.error || t.data?.briefError;
    const dirty = !!t.edits?.size;
    const caption =
      full +
      (t.pinned ? ' · 已固定' : '') +
      (i < 9 ? ` · ${chord('Mod', String(i + 1))}` : '') +
      (dirty ? ' · 未保存' : t.busy ? ' · 解析中' : error ? ' · 解析失败' : t.bg && !t.seen ? ' · 未读' : '');
    if (!t.tab) {
      const b = btn('switch', full, () => selectTab(t));
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-controls', 'content');
      b.id = `tab-${++serial}`;
      b.onkeydown = (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const index =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : (tabs.indexOf(t) + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        selectTab(tabs[index]);
        tabs[index].tab.firstChild.focus({ preventScroll: true });
      };
      t.tab = div(
        'tabbar',
        b,
        small('X', `关闭 ${full}`, () => closeTab(t), 'close'),
      );
      t.tab.dataset.kind = t.kind;
      if (repo || t.repoId) t.tab.dataset.source = provider(t.repoId || t.name);
      else if (t.kind === 'author') t.tab.dataset.source = t.source;
      t.tab.oncontextmenu = (e) => session.options(t, e);
      t.tab.onauxclick = (e) => {
        if (e.button === 1) closeTab(t);
      };
    }
    const b = t.tab.firstChild;
    t.tab.classList.toggle('on', on);
    t.tab.classList.toggle('pinned', !!t.pinned);
    t.tab.lastChild.hidden = !!t.pinned;
    t.tab.classList.toggle('dirty', dirty);
    if (b.title !== caption || b.querySelector('span')?.textContent !== text) {
      b.replaceChildren(t.pinned ? icon('Pin', 14) : symbol(), el('span', '', text));
      if (t.busy || error) b.append(icon(t.busy ? 'LoaderCircle' : 'CircleAlert', 13));
      else if (t.bg && !t.seen) b.append(el('i', 'unread'));
      b.title = caption;
      b.setAttribute('aria-label', full + (dirty ? '，未保存' : ''));
    }
    b.tabIndex = on ? 0 : -1;
    b.setAttribute('aria-current', on ? 'page' : 'false');
    b.setAttribute('aria-selected', String(on));
    if (on) content.setAttribute('aria-labelledby', b.id);
    if (bar.children[i] !== t.tab) bar.insertBefore(t.tab, bar.children[i] || null);
    rows.push(
      btn(
        on ? 'navrow active' : 'navrow',
        `切换到 ${full}`,
        () => selectTab(t),
        symbol(),
        el('span', '', full),
        space(),
        dirty && el('i', 'draft-dot'),
        i < 9 ? muted(chord('Mod', String(i + 1))) : null,
      ),
    );
  });
  overflow.firstChild.setAttribute('aria-label', '全部页签');
  overflow.firstChild.title = '全部页签';
  overflow.querySelector('.popup').replaceChildren(...rows);
  bar.scrollLeft = currentX;
  syncOverflow();
}
function makeTab(name, bg = false) {
  return {
    kind: 'repo',
    name,
    bg,
    seen: false,
    pane: 'summary',
    positions: {},
    proof: 0,
    starSeq: 0,
    docId: 0,
    languages: new Map(),
    localized: new Map(),
    documents: new Map(),
    id: ++serial,
    busy: false,
    data: null,
    files: null,
  };
}
function closeTab(t, discard = false) {
  const i = tabs.indexOf(t);
  if (i < 0) return;
  if (t.saving || t.view?.saving?.()) return toast('正在保存设置，请稍后再关闭');
  if (t.edits?.size && !discard) {
    if (dialog.open) return;
    const keep = btn('action', '继续编辑', () => {
      dialog.close();
      selectTab(t);
    });
    dialog.className = 'discard';
    dialog.replaceChildren(
      el('h3', '', '放弃未保存的设置？'),
      div(
        'actions',
        btn('link', '放弃更改', () => {
          dialog.close();
          closeTab(t, true);
        }),
        keep,
      ),
    );
    dialog.showModal();
    keep.focus();
    return;
  }
  if (t.bg && !t.seen) track('unseen');
  if (t.kind === 'repo' && t.busy) track('closed_pending');
  session.removed(t, i);
  tabs.splice(i, 1);
  if (t.kind === 'repo') reading.cancel(t);
  if (t.kind === 'repo' || t.kind === 'file') research.release(t, tabs);
  t.tab?.remove();
  t.view?.querySelectorAll('input[type=password]').forEach((input) => (input.value = ''));
  t.view?.dispose?.();
  t.releasePager?.disconnect();
  if (active === t) {
    const last = tabs.filter((o) => o.visit).sort((a, b) => b.visit - a.visit)[0];
    const next = last || tabs[i] || tabs[i - 1];
    if (next) selectTab(next);
    else go('discover');
  } else {
    saveSession();
    chrome();
    revealTab();
  }
  t.view = t.focus = t.tab = null;
}
function openRepo(name, bg = false, releaseTag = null) {
  let t = findTab(name);
  if (!t) {
    t = makeTab(name, bg);
    tabs.push(t);
    track(bg ? 'background' : 'front');
    saveSession();
  }
  if (releaseTag) {
    if (t === active) rememberPosition();
    t.invalid = true;
    t.pane = 'releases';
    t.positions[viewKey(t)] = 0;
    t.noticeTag = releaseTag;
    t.restore = null;
    t.releaseOpen = new Set([releaseTag]);
    t.releaseError = null;
    // New tabs already fetch an up-to-date release list as part of the project profile.
    t.refreshReleases =
      !!t.data && !t.releaseBusy && !(t.versions ?? t.data.releases ?? []).some((v) => v.tag === releaseTag);
  }
  if (!bg) return selectTab(t);
  if (!t.busy && !t.data && !t.error) void analyze(t, false);
}
function resetReader(t) {
  t.dirSeq = (t.dirSeq || 0) + 1;
  t.loadingDir = null;
  t.docId++;
  t.line = null;
  t.proof = 0;
  t.files = null;
  t.languages.clear();
  t.localized.clear();
  t.documents.clear();
  t.language = null;
  t.loadingDoc = null;
  t.raw = false;
  t.showZh = false;
  t.translation = null;
  reading.cancel(t);
  t.translateError = null;
  t.newDocument = null;
  t.dual = false;
}
function fileParams(t, path) {
  return { name: t.name, path, revision: t.data.revision || t.data.branch || null };
}
function refreshBranch(t) {
  if (active !== t || page !== 'repo') return;
  const control = $('.branches');
  if (control) control.replaceWith(branchPicker(t, invoke, selectBranch));
}
async function selectBranch(t, b) {
  t.restore = null;
  const seq = (t.branchSeq = (t.branchSeq || 0) + 1);
  const primary = t.primary || t.data;
  const base = b.name === primary.branch;
  const unchanged = b.name === t.data.branch && (base || t.data.revision === b.sha);
  t.branchPending = null;
  if (unchanged) {
    refreshBranch(t);
    return;
  }
  t.branchPending = b.name;
  refreshBranch(t);
  try {
    const snapshot = base
      ? null
      : await invoke('branch_snapshot', { name: t.name, branch: b.name, sha: b.sha });
    if (!tabs.includes(t) || seq !== t.branchSeq) return;
    // Swap only after the new tree has loaded. Preserve the old view on errors.
    if (active === t && page === 'repo') {
      rememberPosition();
    }
    const data = t.primary || t.data;
    if (t.newDocument) Object.assign(data, t.newDocument);
    data.stars = t.data.stars;
    t.primary = base ? null : data;
    t.data = base ? data : { ...data, ...snapshot };
    if (!base) {
      const stored = t.branchBriefs?.get(b.name);
      if (stored?.revision === b.sha) t.data.brief = stored.brief;
    }
    t.branchPending = null;
    t.error = null;
    resetReader(t);
    t.invalid = true;
    if (['summary', 'releases', 'issues'].includes(t.pane)) t.pane = 'files';
    if (t.pane === 'files') t.positions[viewKey(t)] = 0;
    if (active === t && page === 'repo') {
      draw();
      scroll.scrollTop = t.pane === 'readme' ? t.positions[viewKey(t)] || 0 : 0;
    }
    chrome();
    saveSession();
  } catch (e) {
    if (seq !== t.branchSeq || !tabs.includes(t)) return;
    t.branchPending = null;
    refreshBranch(t);
    toast(`无法切换到 ${b.name}：${String(e)}`);
  }
}
async function analyzeBranch(t, force) {
  const view = t.data;
  const modelSettings = cfg;
  if (view.briefBusy) return;
  view.briefBusy = true;
  view.briefError = null;
  draw();
  try {
    view.brief = await invoke('branch_brief', {
      name: t.name,
      branch: view.branch,
      sha: view.revision,
      force,
    });
    if (cfg === modelSettings && view.brief) {
      t.branchBriefs ??= new Map();
      t.branchBriefs.set(view.branch, { revision: view.revision, brief: view.brief });
    }
  } catch (e) {
    view.briefError = String(e);
  } finally {
    view.briefBusy = false;
    if (t.data === view && t.pane === 'summary') t.invalid = true;
    if (t.data === view && active === t && page === 'repo') {
      if (t.pane === 'summary') draw();
      else if ($('.refresh-repo')) $('.refresh-repo').disabled = false;
    }
  }
}
// Restore after a useful snapshot, not while the placeholder is still mounted.
// Every await is conditional on the original navigation still being current.
async function restoreReading(t) {
  const state = t.restore;
  if (!state || state.loading || !t.data) return;
  if (t.stage === 'metadata' || (t.stage === 'readme' && ['files', 'releases', 'issues'].includes(t.pane))) return;
  if (t.pane === 'summary' && !state.revision && !['complete', 'cached'].includes(t.stage)) return;
  state.loading = true;
  const valid = () => tabs.includes(t) && t.restore === state;
  try {
    if (state.revision && state.branch) {
      const snapshot = await invoke('branch_snapshot', {
        name: t.name,
        branch: state.branch,
        sha: state.revision,
      });
      if (!valid()) return;
      t.primary = t.data;
      resetReader(t);
      t.data = { ...t.primary, ...snapshot };
    }
    if (state.directory) {
      const result = await invoke('file', fileParams(t, state.directory));
      if (!valid()) return;
      if (result.files) t.files = { path: state.directory, files: result.files };
    }
    if (state.language) {
      const doc = await invoke('file', fileParams(t, state.language));
      if (!valid()) return;
      if (doc.text) {
        t.localized.set(state.language, doc);
        t.language = state.language;
        t.languages.set(state.language, languageName(state.language));
      }
    }
    t.raw = state.raw;
    if (state.translated && !t.language && t.data.blob) {
      t.dual = state.dual;
      await reading.translate(t, true);
      if (!valid()) return;
    }
  } catch (e) {
    if (valid() && active === t) toast('未能恢复上次文档：' + String(e));
  }
  if (!valid()) return;
  t.restore = null;
  if (t !== active) t.invalid = true;
  else {
    draw();
    scroll.scrollTop = t.positions[viewKey(t)] || 0;
  }
  saveSession();
}
const stages = { cached: 1, metadata: 2, readme: 3, profile: 4, complete: 5 };
function receive({ id, view, stage }) {
  const t = tabs.find((t) => t.kind === 'repo' && t.id === id);
  if (!t?.busy || !view || !(stage in stages) || stages[stage] <= stages[t.stage]) return;
  const old = t.primary || t.data;
  if (old && (stage === 'cached' || stage === 'metadata')) return;
  if (old?.readme && !view.readme && stage === 'readme') return;
  const prev = t.stage;
  t.stage = stage;
  if (t.starred != null && old && t.starChanged) view.stars = old.stars;
  if (t.primary) {
    t.primary = view;
    return;
  }
  // Keep an already-open document on its exact snapshot. A background update
  // may replace the README even while the reader has a paragraph selected.
  const changedBlob = !!old?.readme && old.blob !== view.blob;
  if (
    changedBlob &&
    t.pane === 'readme' &&
    !t.language &&
    !t.explicitRefresh &&
    (t.view?.querySelector('.read') || t.translating)
  ) {
    t.newDocument = {
      blob: view.blob,
      readme: view.readme,
      readmePath: view.readmePath,
      readmeError: view.readmeError,
    };
    view = { ...view, blob: old.blob, readme: old.readme, readmePath: old.readmePath };
    const button = t.view?.querySelector('.update-document');
    if (button) button.hidden = false;
  } else if (changedBlob) {
    resetReader(t);
  } else if (t.newDocument && stage === 'profile' && old?.blob === view.blob) {
    t.newDocument = null;
    const button = t.view?.querySelector('.update-document');
    if (button) button.hidden = true;
  }
  // A README-only event has no release, tree or stats data. Do not replace
  // usable cached fields with empty placeholders until the full profile arrives.
  if (stage === 'readme' && old?.readme) {
    view = { ...old, ...view };
    for (const k of ['files', 'releases', 'commits90', 'contributors', 'watchers', 'forks']) {
      if (view[k] == null || (Array.isArray(view[k]) && !view[k].length)) view[k] = old[k];
    }
  }
  t.data = view;
  t.name = view.name;
  if (t.restore && !t.restore.loading && stage !== 'metadata') void restoreReading(t);
  if (stage === 'profile')
    void refreshLibrary()
      .then(() => {
        if (active === t)
          for (const b of content.querySelectorAll('.save-repo'))
            b.disabled = !findCard(t.name);
      })
      .catch(toast);
  const stable =
    old &&
    (!changedBlob || !!t.newDocument) &&
    ((t.pane === 'readme' && !!old.readme) ||
      (['files', 'releases', 'issues'].includes(t.pane) &&
        (prev === 'profile' || (stage === 'readme' && prev === 'cached'))));
  if (!stable) {
    if (active === t) preserve(draw);
    else t.invalid = true;
  } else if (stage === 'profile' && active !== t) t.invalid = true;
  else if (active === t && stage === 'profile') {
    // Enrich the header in place. Don't detach the selected paragraph, media,
    // translated document or file navigation while someone is reading.
    preserve(() => {
      const meta = content.querySelector('.metadata');
      if (!meta?.querySelector('[open]')) meta?.replaceWith(repoMetadata(t));
      content.querySelector('.project-stats')?.replaceWith(projectStats(t));
      const description = content.querySelector('.repo-about');
      if (old.description !== view.description) {
        const next = about(t);
        description?.remove();
        if (next) content.querySelector('.repo-head')?.after(next);
      }
      research.sync();
    });
  }
}
async function analyze(t, force, regenerate = false) {
  if (t.data?.revision) return analyzeBranch(t, force);
  if (t.busy) return;
  t.busy = true;
  t.error = null;
  t.stage = null;
  t.explicitRefresh = force;
  const id = (t.id = nextId());
  if (force) {
    track('retry');
    t.starChanged = false;
    if (!t.starBusy) {
      t.starred = null;
      t.starError = null;
    }
    t.versions = null;
    t.releaseError = null;
    t.branches = null;
  }
  chrome();
  if (active === t) draw();
  try {
    const view = await invoke('analyze', { name: t.name, force, id, background: active !== t, regenerate });
    receive({ id, view, stage: 'complete' });
    await refreshLibrary();
  } catch (e) {
    if (!t.primary) t.error = String(e);
  } finally {
    t.busy = false;
    if (tabs.includes(t)) {
      saveSession();
      chrome();
      if (active === t) {
        if (t.pane === 'summary' || !$('.repository .detailnav') || t.error) preserve(draw);
        else {
          for (const b of content.querySelectorAll('.refresh-repo,.regenerate'))
            b.disabled = !!t.data?.briefBusy;
          for (const b of content.querySelectorAll('.save-repo'))
            b.disabled = !findCard(t.name);
        }
        if (t.toProofs) {
          t.toProofs = false;
          $('.proofs')?.scrollIntoView({ block: 'start' });
        }
      } else if (t.pane === 'summary' || !t.view?.querySelector('.detailnav') || t.error) t.invalid = true;
    }
  }
}
let librarySeq = 0;
async function refreshLibrary() {
  const seq = ++librarySeq;
  const result = await invoke('library');
  if (seq !== librarySeq) return;
  library = result;
  finder?.refresh();
  changed('history');
  changed('saved');
  changed('stars');
}
async function saveRepo(name) {
  const saved = !findCard(name)?.saved;
  await invoke('bookmark', { name, saved });
  await refreshLibrary();
  invalidate(findTab(name));
  toast(saved ? '已加入收藏' : '已移出收藏');
}
function tile(item, index) {
  const [owner, name] = slug(item.name).split('/');
  const n = btn(
    'tile',
    item.name,
    (e) => openRepo(item.name, e.metaKey || e.ctrlKey),
    div(
      'line',
      avatar(item.name),
      div('identity', el('b', '', name), el('small', '', owner)),
      space(),
      el('span', 'rank', String(index + 1).padStart(2, '0')),
    ),
    intros.paragraph(item),
    info(item),
  );
  n.title = [item.name, item.description].filter(Boolean).join('\n');
  return n;
}
function row(r, index, source = '') {
  const [owner, name] = slug(r.name).split('/');
  const open = (event) => {
    if (source === 'taste') track('recommend_open');
    openRepo(r.name, !!(event?.metaKey || event?.ctrlKey));
  };
  const body = clickable(
    div(
      'rowmain',
      el('h3', '', el('span', '', owner + ' / '), name, source === 'library' && badge(r.name)),
      ['taste', 'trending'].includes(source)
        ? intros.paragraph(r)
        : el('p', '', r.reason || r.brief?.summary || r.description || '暂无项目简介'),
      r.quote && muted('原文 · ' + r.quote),
      r.fit && muted('匹配话题 · ' + r.fit.join(' / ')),
      info(r),
    ),
    open,
  );
  const actions = div('actions');
  if (source === 'library') {
    actions.append(
      small(
        'Bookmark',
        r.saved ? '移出收藏' : '收藏',
        () => saveRepo(r.name),
        `icon ${r.saved ? 'active' : ''}`,
      ),
    );
  }
  return div(
    'row',
    source === 'trending' ? el('span', 'rank', String(index + 1).padStart(2, '0')) : avatar(r.name),
    body,
    actions,
  );
}
function home() {
  const panel = div(
    'home',
    div(
      'welcome',
      el('h1', '', '发现项目'),

      div(
        'hints',
        ...[
          ['video editor', '视频剪辑'],
          ['local ai', '本地 AI'],
          ['note taking', '笔记工具'],
          ['developer tools', '开发工具'],
        ].map(([q, l], i) =>
          act(
            ['Layers', 'CircuitBoard', 'BookOpen', 'CodeXml'][i],
            l,
            () => finder.submit(cfg.hasKey ? l : q, !!cfg.hasKey),
            'chip',
          ),
        ),
      ),
      !cfg.hasKey &&
        notice(
          '未连接模型。仍可搜索、查看档案和阅读 README。',
          div(
            'notice-actions',
            btn('link', '新手引导', () => go('guide')),
            btn('link', '设置模型', () => go('settings')),
          ),
        ),
    ),
  );
  const lower = div('home-bottom');
  panel.append(lower);
  fillHome(lower);
  return panel;
}
function fillHome(lower) {
  const trend = trends.daily;
  lower.replaceChildren(
    div(
      'sectionhead',
      icon('TrendingUp', 19),
      el('h2', '', 'GitHub 今日趋势'),
      space(),
      small('RefreshCw', '刷新趋势', () => getTrend('daily', true)),
      btn('more', '查看全部', () => go('trending'), '查看全部', icon('ArrowRight', 14)),
    ),
  );
  if (!trend || trend.busy) lower.append(busy('正在获取今日趋势…'));
  else if (trend.error)
    lower.append(
      div(
        'glass',
        empty(
          trend.error,
          btn('action', '重试', () => getTrend('daily', true)),
          'CircleAlert',
        ),
      ),
    );
  else {
    if (trend.note) lower.append(notice(trend.note));
    lower.append(div('tiles', trend.items.slice(0, 6).map(tile)));
    intros.bind(lower);
  }
}
async function getTrend(p, force = false) {
  if (trends[p]?.busy || (!force && trends[p]?.items)) return;
  trends[p] = { busy: true };
  refreshTrend(p);
  try {
    trends[p] = await invoke('trending', { period: p, force });
  } catch (e) {
    trends[p] = { error: String(e) };
  }
  refreshTrend(p);
}
function refreshTrend(p) {
  const home = pageTab('discover')?.view?.querySelector('.home-bottom');
  if (p === 'daily' && home) fillHome(home);
  if (period === p) changed('trending');
}
async function getStars(force = false) {
  if (!cfg.hasToken || stars?.busy || (!force && stars?.items && !stars.stale)) return;
  const request = (stars = { ...stars, busy: true, error: null, stale: false });
  changed('stars');
  try {
    const value = await invoke('starred', { force });
    if (stars !== request) return;
    stars = value;
  } catch (e) {
    if (stars !== request) return;
    stars = { ...request, busy: false, error: String(e) };
  }
  changed('stars');
}
let taste;
async function getTaste(force = false) {
  if (taste?.busy || (!force && taste?.items)) return;
  const request = (taste = { busy: true });
  changed('taste');
  try {
    const result = await invoke('recommendations', { force });
    if (taste === request) taste = result;
  } catch (e) {
    if (taste === request) taste = { error: String(e) };
  }
  changed('taste');
}
function renderTaste() {
  const p = div(
    'surface',
    head(
      '懂我',
      badge('github'),
      small('RefreshCw', '刷新推荐', () => getTaste(true), 'mini'),
    ),
  );
  if (!taste || taste.busy) p.append(busy('正在查找相似项目…'));
  else if (taste.error)
    p.append(
      empty(
        taste.error,
        btn('action', '重试', () => getTaste(true)),
        'CircleAlert',
      ),
    );
  else {
    if (taste.topics.length)
      p.append(
        box(
          'Radar',
          '兴趣话题',
          div(
            'bar',
            taste.topics.map(([topic, score]) =>
              btn('action', `${topic} · ${score}`, () => {
                finder.submit('topic:' + topic, false, 'github');
              }),
            ),
          ),
        ),
      );
    if (taste.note) p.append(notice(taste.note));
    if (taste.items.length) {
      p.append(...taste.items.map((r, i) => row(r, i, 'taste')));
      intros.bind(p);
    } else if (!taste.note) p.append(empty('没有找到新的相关项目。'));
  }
  return p;
}
function browse() {
  const r = trends[period];
  const reload = () => getTrend(period, true);
  const panel = div(
    'surface',
    head(
      'GitHub 趋势',
      segment(periods, period, (p) => {
        period = p;
        draw();
        getTrend(p);
      }),
      small('RefreshCw', '刷新', reload, 'mini'),
    ),
  );
  if (!r || r.busy) panel.append(busy('正在获取趋势…'));
  else if (r.error) panel.append(empty(r.error, btn('action', '重试', reload), 'CircleAlert'));
  else {
    if (r.note) panel.append(notice(r.note));
    panel.append(
      muted(`${r.items.length} 个公开仓库 · 更新于 ${new Date(r.at * 1000).toLocaleString('zh-CN')}`),
      ...r.items.map((it, i) => row(it, i, 'trending')),
    );
    intros.bind(panel);
  }
  return panel;
}
function collection() {
  return collectionPage({
    kind: page,
    scroll,
    read: () => ({ library, stars, hasToken: cfg.hasToken }),
    go,
    openRepo,
    track,
    refresh: getStars,
    saveRepo,
  });
}
function archive() {
  const input = el('input', 'filter');
  input.placeholder = '筛选名称、描述或语言';
  const tab = active;
  input.value = tab.filter || '';
  const list = div('');
  let visible = PAGE_SIZE;
  let lastFilter = null;
  const pager = createPager(() => {
    visible += PAGE_SIZE;
    paint();
  });
  const filtered = (filter) =>
    library.filter((r) =>
      [repoLabel(r.name), r.name, r.description, r.language, r.brief?.summary]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    );
  const paint = () => {
    const items = filtered(tab.filter || '');
    list.replaceChildren(
      ...items.slice(0, visible).map((it, i) => {
        const node = row(it, i, 'library');
        node.dataset.repo = it.name;
        return node;
      }),
    );
    if (!items.length)
      list.append(
        empty(
          filter ? '没有符合条件的项目' : '你解析过的项目会出现在这里。',
          act('Compass', '去发现', () => go('discover')),
          'History',
        ),
      );
    pager.update(Math.min(visible, items.length), items.length);
  };
  const update = () => {
    const filter = (tab.filter = input.value);
    if (filter !== lastFilter) {
      visible = PAGE_SIZE;
      lastFilter = filter;
    }
    paint();
  };
  input.oninput = update;
  update();
  const root = div('surface', head('解析历史', input), list, pager.node);
  root.dispose = () => pager.disconnect();
  root.refreshList = () => {
    // Preserve the visible item when a background analysis prepends a history row.
    const top = scroll.getBoundingClientRect().top;
    const anchor =
      root.isConnected &&
      scroll.scrollTop &&
      [...list.children].find((n) => n.dataset.repo && n.getBoundingClientRect().bottom > top);
    const offset = anchor && anchor.getBoundingClientRect().top;
    update();
    const next = anchor && [...list.children].find((n) => n.dataset.repo === anchor.dataset.repo);
    if (next) scroll.scrollTop += next.getBoundingClientRect().top - offset;
  };
  return root;
}
function license(r) {
  return r.license && r.license !== 'NOASSERTION' ? r.license : '许可未确认';
}
function commits(r) {
  return r.commits90 === 100 ? '≥100' : fmt(r.commits90);
}
const releases = createReleases({
  nextId,
  invoke,
  date,
  track,
  settings: () => cfg,
  external,
  taskCenter,
  renderNotes: (t, source) =>
    renderMarkdown(source, {
      repo: t.data,
      path: 'RELEASES.md',
      external,
      loadMedia: (url) => loadMedia(t, url),
      openDocument: (...args) => openDocument(t, ...args),
    }),
});
const issues = createIssues({
  invoke,
  date,
  settings: () => cfg,
  configure: () => go('settings').view.section('general'),
  renderBody: (t, source) =>
    renderMarkdown(source, {
      repo: t.data,
      path: 'ISSUES.md',
      external,
      loadMedia: (url) => loadMedia(t, url),
      openDocument: (...args) => openDocument(t, ...args),
    }),
});
const updates = createUpdates({
  nextId,
  invoke,
  listen: window.__TAURI__.event.listen,
  taskCenter,
  external,
  date,
  version: () => cfg.version,
  onAvailable(info) {
    const latest = info.latest || info.release?.version || '';
    const settingsButton = document.querySelector('#nav [data-page=settings]');
    if (settingsButton) {
      settingsButton.classList.add('has-update');
      if (latest) settingsButton.setAttribute('aria-description', `发现新版本 ${latest}`);
    }
    if (latest) toast(`发现新版本 ${latest}，可在「设置 → 软件更新」查看`);
  },
});
const GUIDE_KEY = 'reposwell-guide-v1';
const engines = createEngines({
  invoke,
  listen: window.__TAURI__.event.listen,
  nextId,
  taskCenter,
  onActivated(engine) {
    cfg = { ...cfg, researchEngine: engine };
    if (page === 'settings') active?.view?.selectEngine?.(engine);
    changed('guide');
    toast(`${engine === 'dsh' ? 'DSH' : 'Codex'} 已安装并启用`);
  },
});
const defaultPath = (t) => t.data.readmePath || 'README.md';
function loadMedia(t, url) {
  return cachedMedia(t.name, url, async () =>
    decodeMedia(await invoke('preview_media', { name: t.name, url })),
  );
}
function openDocument(t, path, hash = '') {
  if (!isReadme(path)) return loadFile(t, { path });
  if (!t.languages.has(path)) t.languages.set(path, languageName(path));
  return switchReadme(t, path, hash);
}
async function switchReadme(t, path, hash = '') {
  t.restore = null;
  t.dual = false;
  const id = ++t.docId;
  const original = path === defaultPath(t);
  const from = t.pane;
  const valid = () => tabs.includes(t) && id === t.docId && t.pane === from;
  const here = () => valid() && active === t;
  try {
    let doc = original ? null : t.localized.get(path);
    if (!original && !doc) {
      t.loadingDoc = path;
      if (here()) draw();
      doc = await invoke('file', fileParams(t, path));
      if (!doc.text) throw Error('未获取到文档内容');
      if (id !== t.docId) return;
      if (t.localized.size >= 10)
        t.localized.delete([...t.localized.keys()].find((key) => key !== t.language));
      t.localized.set(path, doc);
    }
    if (!valid()) return;
    if (here()) rememberPosition();
    if (from !== 'readme') track('readme');
    t.language = original ? null : path;
    t.showZh = false;
    t.raw = false;
    t.line = null;
    t.loadingDoc = null;
    t.pane = 'readme';
    saveSession();
    if (t !== active) {
      t.invalid = true;
      return;
    }
    draw();
    scroll.scrollTop = t.positions[viewKey(t)] || 0;
    if (hash) {
      const key = decodeURIComponent(hash);
      const h = [...content.querySelectorAll('[data-heading]')].find(
        (n) => n.dataset.heading.toLowerCase().replace(/\s+/g, '-') === key.toLowerCase(),
      );
      if (h) revealBlock(h);
    }
  } catch (e) {
    if (here()) toast(String(e));
  } finally {
    if (id === t.docId && t.loadingDoc) {
      t.loadingDoc = null;
      if (here()) draw();
      else t.invalid = true;
    }
  }
}
function languageMenu(t, documentRoot) {
  const primary = defaultPath(t);
  if (!t.languages.has(primary)) t.languages.set(primary, '默认文档');
  if (!t.language && !t.showZh && documentRoot) {
    const first = [...documentRoot.querySelectorAll('[data-doc]')].find((a) => isReadme(a.dataset.doc));
    const selected = first?.parentElement.querySelector(':scope > b, :scope > strong');
    const label = selected?.textContent.trim();
    if (label && label.length < 18) t.languages.set(primary, label);
  }
  for (const file of t.data.files || []) {
    if (isReadme(file.path) && file.path !== primary) t.languages.set(file.path, languageName(file.path));
  }
  for (const a of documentRoot?.querySelectorAll('[data-doc]') || []) {
    const path = a.dataset.doc;
    if (!isReadme(path) || path === primary) continue;
    const label = a.textContent.replace(/readme|[→↗]/gi, '').trim();
    t.languages.set(path, label && label.length < 24 ? label : languageName(path));
  }
  if (t.languages.size < 2) return muted(t.showZh ? '中文译文' : primary);
  const select = el('select', 'locales');
  select.setAttribute('aria-label', '仓库提供的 README 语言');
  for (const [path, label] of t.languages) {
    const option = el('option', '', label);
    option.value = path;
    option.title = path;
    select.append(option);
  }
  select.value = t.loadingDoc || t.language || primary;
  select.onchange = () => switchReadme(t, select.value);
  return div(
    'locale',
    icon(t.loadingDoc ? 'LoaderCircle' : 'Languages', 15),
    select,
    icon('ChevronDown', 13),
  );
}
function readmePane(t) {
  const r = t.data,
    localized = t.localized.get(t.language),
    path = t.language || defaultPath(t);
  const source = localized?.text ?? (t.showZh ? t.translation.text : r.readme);
  if (!source)
    return empty(
      r.readmeError || '未获取到可读的 README。',
      act('ArrowUpRight', `在 ${platform(r.name)} 上查看`, () => external(treeUrl(r) + '#readme')),
      'BookOpen',
    );
  const root = t.raw ? null : renderDocument(t, source, path, !localized && !t.showZh && t.line);
  if (root && t.showZh && t.dual && !localized) {
    const original = renderDocument(t, r.readme, path, null, true);
    if (original !== root && !root.querySelector('.parallel-source')) parallelText(root, original);
  }
  const newer = btn('link update-document', '查看新版 README', () => applyDocument(t));
  newer.hidden = !t.newDocument;
  const view = segment({ preview: '预览', raw: '源码' }, t.raw ? 'raw' : 'preview', (key) =>
    switchDocument(t, key === 'raw', !!t.showZh),
  );
  return div(
    'read',
    div(
      'bar',
      languageMenu(t, root),
      newer,
      space(),
      view,
      !localized && reading.buttons(t, (zh, dual) => switchDocument(t, false, zh, dual)),
    ),
    localized?.cut && notice('文档过长，已截取前 120,000 字。'),
    !localized && reading.bar(t),
    t.raw ? el('pre', 'source-text', source) : root,
  );
}
function syncStar(t) {
  const button = $('.github-star');
  if (!button || active !== t || page !== 'repo') return;
  const label = !cfg.hasToken
    ? '配置 GitHub Token 后标星'
    : t.starError
      ? '重新读取 GitHub 标星状态'
      : t.starred
        ? '取消 GitHub Star'
        : '在 GitHub 上 Star';
  button.title = t.starError || label;
  button.setAttribute('aria-label', label);
  button.disabled = !!t.starBusy;
  button.setAttribute('aria-pressed', String(!!t.starred));
  button.classList.toggle('starred', !!t.starred);
  button.replaceChildren(
    icon(t.starBusy ? 'LoaderCircle' : t.starError ? 'CircleAlert' : 'Star', 16),
    t.starError ? '重试' : t.starred ? '已 Star' : 'Star',
    el('span', '', fmt(t.data.stars).replace('K', 'k')),
  );
}
async function requestStar(t, desired = null) {
  if (isGitee(t.name) || t.starBusy || !cfg.hasToken) return;
  const seq = ++t.starSeq;
  t.starBusy = true;
  t.starError = null;
  syncStar(t);
  try {
    const value = await invoke('repo_star', { name: t.data.name, desired });
    if (seq !== t.starSeq) return;
    if (desired !== null) {
      t.starChanged = true;
      if (typeof t.data.stars === 'number') {
        t.data.stars = Math.max(0, t.data.stars + (value ? 1 : -1));
        const card = findCard(t.name);
        if (card) {
          card.stars = t.data.stars;
          if (card.saved) {
            library = library.slice();
            changed('saved');
          }
        }
        finder?.refresh();
      }
      // Apply the confirmed account mutation without discarding a live local filter.
      if (stars?.items) {
        const items = stars.items.filter((r) => !same(r.name, t.name));
        if (value) {
          const { name, description, language, topics, stars: count, license, pushed, archived } = t.data;
          items.unshift({ name, description, language, topics, stars: count, license, pushed, archived });
        }
        stars = { ...stars, items, busy: false, stale: !!stars.busy };
        changed('stars');
      } else if (stars?.busy) {
        stars = null;
        void getStars(true);
      }
      toast(`${t.name} · ${value ? '已在 GitHub 标星' : '已取消 GitHub 标星'}`);
    }
    t.starred = value;
  } catch (e) {
    if (seq === t.starSeq) {
      t.starError = String(e);
      if (desired !== null || active === t) toast(String(e));
    }
  } finally {
    if (seq === t.starSeq) {
      t.starBusy = false;
      syncStar(t);
    }
  }
}
function starButton(t) {
  const button = btn('github-star', 'GitHub Star', () => {
    if (!cfg.hasToken) return go('settings');
    if (t.starError || typeof t.starred !== 'boolean') return requestStar(t);
    return requestStar(t, !t.starred);
  });
  queueMicrotask(() => {
    if (!button.isConnected) return;
    syncStar(t);
    if (cfg.hasToken && t.starred == null && !t.starError) void requestStar(t);
  });
  return button;
}
function projectStats(t) {
  const r = t.data;
  return div(
    'project-stats',
    isGitee(r.name) ? div('stat', icon('Star', 15), 'Star', el('b', '', fmt(r.stars))) : starButton(t),
    ...[
      ['GitFork', 'Fork', fmt(r.forks)],
      ['Users', '贡献者', fmt(r.contributors)],
      ['Activity', '90 天提交', commits(r)],
      ['Eye', 'Watch', fmt(r.watchers)],
    ].map(([ico, label, value]) => div('stat', icon(ico, 15), label, el('b', '', value))),
  );
}

function viewKey(t, pane = t.pane) {
  if (pane === 'releases' || pane === 'issues') return pane;
  const prefix = t.data?.revision || 'default';
  return JSON.stringify([
    prefix,
    pane,
    ...(pane === 'readme' ? [t.language || null, !!t.showZh, !!t.raw, !!(t.showZh && t.dual)] : []),
  ]);
}
function switchDocument(t, raw, zh, dual = t.dual) {
  const a = anchor();
  rememberPosition();
  t.restore = null;
  t.raw = raw;
  t.showZh = zh;
  t.dual = dual;
  refreshReadme(t);
  restoreAnchor(a);
  session.later();
}
function refreshReadme(t) {
  if (active !== t || t.pane !== 'readme') return;
  const previous = content.querySelector('.read');
  if (!previous) return draw();
  const replacement = readmePane(t);
  const from = previous.querySelector('.markdown'),
    to = replacement.querySelector('.markdown');
  if (from && to) {
    // Transfer decoded media without ever using a translated path as a cache key.
    const hosts = new Map();
    for (const node of from.querySelectorAll('.media-host')) {
      if (!node.loaded && !node.loading) continue;
      if (!hosts.has(node.sourceUrl)) hosts.set(node.sourceUrl, []);
      hosts.get(node.sourceUrl).push(node);
    }
    for (const target of to.querySelectorAll('.media-host')) {
      const loaded = hosts.get(target.sourceUrl)?.shift();
      if (loaded) {
        const marker = document.createComment('media');
        loaded.replaceWith(marker);
        target.replaceWith(loaded);
        marker.replaceWith(target);
      }
    }
    const expanded = [...from.querySelectorAll('details')];
    to.querySelectorAll('details').forEach((node, i) => {
      if (expanded[i]) node.open = expanded[i].open;
    });
  }
  pauseMedia(previous);
  previous.replaceWith(replacement);
  reading.sync();
  syncMedia(cfg.autoMedia !== false);
  session.later();
}
function applyDocument(t) {
  if (!t.newDocument) return;
  Object.assign(t.data, t.newDocument);
  resetReader(t);
  if (active === t) preserve(draw);
  else t.invalid = true;
  session.later();
}
function changePane(t, p) {
  t.restore = null;
  rememberPosition();
  t.pane = p;
  if (t.newDocument && p !== 'readme' && !t.translating) {
    Object.assign(t.data, t.newDocument);
    resetReader(t);
  }
  draw();
  scroll.scrollTop = t.positions[viewKey(t)] || 0;
  saveSession();
  if (p === 'readme') track('readme');
}
// Retain the primary README and two other document trees per tab. A return
// preserves expanded details, loaded pictures and horizontal table positions.
function renderDocument(t, text, path, line, original = false) {
  const key = (t.showZh && !original ? (t.dual ? 'dual:' : 'zh:') : 'original:') + path;
  let view = t.documents.get(key);
  if (view?.text !== text) {
    const root = renderMarkdown(text, {
      repo: t.data,
      path,
      external,
      loadMedia: (url) => loadMedia(t, url),
      openDocument: (...args) => openDocument(t, ...args),
    });
    view = { text, root };
  }
  t.documents.delete(key);
  if (t.documents.size >= 3) {
    const primary = 'original:' + defaultPath(t);
    const oldest = [...t.documents.keys()].find((k) => k !== primary);
    t.documents.delete(oldest);
  }
  t.documents.set(key, view);
  const { root } = view;
  root.querySelector('.source-block')?.classList.remove('source-block');
  if (line) {
    const block = [...root.querySelectorAll('[data-line]')]
      .reverse()
      .find((n) => Number(n.dataset.line) <= line);
    block?.classList.add('source-block');
  }
  return root;
}
function verdictText(reason) {
  const lead = reason.match(/^.{8,46}?[。！？]/u)?.[0];
  if (reason.length > 48 && lead) return [el('h2', '', lead), el('p', '', reason.slice(lead.length))];
  return [el('h2', reason.length > 48 ? 'long' : '', reason)];
}
function updated(value) {
  const days = Math.floor((Date.now() - Date.parse(value)) / 86400000);
  if (!Number.isFinite(days) || days < 0 || days >= 30) return `最近推送 ${date(value)}`;
  return days === 0 ? '今天更新' : `${days} 天前更新`;
}
// Preserve the literal evidence, highlighting only the part verified by Rust.
function excerpt(readme, capability) {
  const { quote } = capability;
  const i = readme.indexOf(quote);
  if (i < 0) return el('blockquote', '', quote);
  const before = readme
    .slice(Math.max(0, i - 64), i)
    .split('\n')
    .pop();
  const after = readme.slice(i + quote.length, i + quote.length + 64).split('\n')[0];
  return el('blockquote', '', before, el('mark', '', quote), after);
}
function about(t) {
  const text = t.data.description?.trim();
  if (!text) return null;
  const paragraph = el('p', '', text);
  const toggle = small(
    'ChevronDown',
    '展开简介',
    () => {
      t.aboutOpen = !t.aboutOpen;
      sync();
    },
    'about-toggle',
  );
  const row = div('repo-about', paragraph, toggle);
  function sync() {
    row.classList.toggle('expanded', !!t.aboutOpen);
    toggle.hidden = !t.aboutOpen && paragraph.scrollWidth <= paragraph.clientWidth;
    toggle.title = t.aboutOpen ? '收起简介' : '展开简介';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', String(!!t.aboutOpen));
  }
  const observer = new ResizeObserver(() => {
    if (!row.isConnected) observer.disconnect();
    else sync();
  });
  row.resume = () => observer.observe(row);
  row.resume();
  sync();
  return row;
}
function topicBar(t) {
  const topics = t.data.topics || [];
  if (!topics.length) return null;
  const tag = (text) =>
    btn(
      'topic',
      text,
      () => finder.submit(isGitee(t.name) ? text : 'topic:' + text, false, provider(t.name)),
      text,
    );
  const overflow = topics.length > 2 ? menu('全部话题', 'Ellipsis', topics.map(tag)) : null;
  if (overflow) overflow.firstChild.textContent = '+' + (topics.length - 2);
  return div('repo-topics', topics.slice(0, 2).map(tag), overflow);
}
function repoMetadata(t) {
  const r = t.data;
  const pushed = el('time', 'muted', r.pushed ? updated(r.pushed) : '—');
  const created = r.created
    ? el('time', 'muted', `创建于 ${date(r.created)}`)
    : el('span', 'muted', '创建时间未知');
  const node = div(
    'metadata',
    info({ language: r.language, license: license(r) }),
    div('separator'),
    created,
    pushed,
    r.branch && branchPicker(t, invoke, selectBranch),
    r.archived && el('b', 'caution', '已归档'),
    topicBar(t),
  );
  created.title = `创建于 ${date(r.created)}`;
  pushed.title = [
    `最近推送 ${date(r.pushed)}`,
    `获取于 ${date(r.fetched)}`,
  ].join(' · ');
  return node;
}
function renderRepo(t) {
  const p = div('surface repository');
  const r = t.data;
  if (!r || (!t.error && t.restore?.revision && !t.primary)) {
    p.append(
      head(repoLabel(t.name)),
      t.error
        ? empty(
            t.error,
            act('RefreshCw', '重试', () => analyze(t, false)),
            'CircleAlert',
          )
        : busy(t.restore?.revision ? '正在恢复分支…' : '正在获取项目档案…'),
    );
    return p;
  }

  const [owner, name] = slug(r.name).split('/');
  const saved = findCard(r.name)?.saved;
  const save = small(
    saved ? 'BookMarked' : 'Bookmark',
    saved ? '移出收藏' : '收藏',
    () => saveRepo(r.name),
    saved ? 'icon active' : 'icon',
  );
  save.disabled = !findCard(r.name);
  save.classList.add('save-repo');
  const analyzing = r.revision ? r.briefBusy : t.busy;
  const refresh = act(
    'RefreshCw',
    r.revision ? '重新解读当前分支' : '刷新项目资料',
    () => analyze(t, true),
    'navrow',
  );
  refresh.disabled = !!analyzing;
  refresh.classList.add('refresh-repo');
  const regenerate = act('Sparkles', '重新生成解读', () => analyze(t, false, true), 'navrow regenerate');
  regenerate.disabled = !!analyzing;
  const more = menu('', 'Ellipsis', [
    act(
      'ArrowUpRight',
      `在 ${platform(r.name)} 打开`,
      () => {
        track(provider(r.name));
        return external(treeUrl(r));
      },
      'navrow',
    ),
    refresh,
    !r.revision && cfg.hasKey && regenerate,
    act('ArrowDownToLine', '导出 PDF', () => exportPdf(t, invoke, date), 'navrow'),
  ]);
  more.firstChild.setAttribute('aria-label', '更多操作');
  const clone = clones.controls(t);
  const description = about(t);
  p.append(
    div(
      'repo-head' + (name.length > 24 ? ' wide-name' : ''),
      avatar(r.name),
      div(
        'identity',
        div(
          'repo-owner',
          btn('author-link', `查看 ${owner} 的公开仓库`, () => openAuthor(r.name), owner),
          badge(r.name),
        ),
        el('h1', '', name),
      ),
      space(),
      save,
      small(
        'Copy',
        '复制项目链接',
        async () => {
          if (await copyText(treeUrl(r))) toast('已复制项目链接');
          else toast('无法复制项目链接');
        },
        'icon share-repo',
      ),
      clone.button,
      more,
    ),
    clone.status,
    ...(description ? [description] : []),
    repoMetadata(t),
    projectStats(t),
  );
  p.append(
    div(
      'detailnav',
      segment(
        { summary: '解读', readme: 'README', files: '文件', issues: '问题', releases: '发布' },
        t.pane,
        (k) => changePane(t, k),
      ),
    ),
  );
  if (analyzing && t.pane === 'summary')
    p.append(
      loading(
        t.stage === 'cached'
          ? '正在更新本机快照…'
          : t.stage === 'metadata'
            ? '正在读取 README…'
            : cfg.hasKey
              ? '正在生成项目解读…'
              : '正在整理档案…',
        !!r.brief,
      ),
    );
  if (t.pane === 'summary' && (t.error || r.briefError))
    p.append(
      notice(
        t.error || r.briefError,
        btn('', '重试', () => analyze(t, false)),
      ),
    );
  if (t.error && t.pane !== 'summary')
    p.append(
      notice(
        t.error,
        btn('link', '重试', () => analyze(t, false)),
      ),
    );
  if (
    t.busy &&
    !r.revision &&
    ((t.stage === 'metadata' && !['summary', 'issues'].includes(t.pane)) ||
      (t.stage === 'readme' &&
        ((t.pane === 'files' && !r.files?.length) || (t.pane === 'releases' && !r.releases?.length))))
  )
    p.append(busy('正在读取项目资料…'));
  else if (t.pane === 'files') p.append(files(t));
  else if (t.pane === 'issues') {
    const list = issues.render(t);
    p.append(list);
    p.resume = list.resume;
    p.suspend = p.dispose = list.dispose;
  } else if (t.pane === 'releases') p.append(releases.render(t));
  else if (t.pane === 'readme') p.append(readmePane(t));
  else {
    const b = r.brief;
    if (b) {
      const positive = b.verdict === 'worth';
      p.append(
        div(
          'judgment',
          div(
            'verdict',
            Object.assign(
              el(
                'b',
                positive ? 'positive' : 'caution',
                icon(positive ? 'CircleCheck' : 'CircleAlert', 17),
                verdicts[b.verdict],
              ),
              { title: [b.model, b.cached && '本机缓存'].filter(Boolean).join(' · ') },
            ),
            b.generated && el('time', 'muted', `解析于 ${date(b.generated)}`),
          ),
          ...verdictText(b.reason),
          el('p', '', b.summary),
          b.notFor && el('p', '', el('strong', '', '使用限制：'), b.notFor),
        ),
      );
      if (b.capabilities.length) {
        const proofs = div('proofs', el('h3', '', '核对证据', muted(`${b.capabilities.length} 处`)));
        b.capabilities.forEach((c, i) => {
          const source = btn(
            'link',
            '定位到原文',
            () => {
              t.showZh = false;
              t.raw = false;
              t.language = null;
              t.loadingDoc = null;
              t.docId++;
              t.line = c.line;
              changePane(t, 'readme');
              const block = $('#content .source-block');
              if (block) revealBlock(block, 'center');
              else toast('未找到对应段落');
            },
            '定位到原文',
            icon('ArrowUpRight', 15),
          );
          const item = el(
            'details',
            'proof',
            el(
              'summary',
              '',
              el('span', 'num', String(i + 1)),
              el('b', '', c.title),
              space(),
              muted(`README · 第 ${c.line} 行`),
              icon('ChevronRight', 16),
            ),
            div(
              'quote',
              excerpt(r.readme || '', c),
              div(
                'proof-tools',
                source,
                space(),
                btn('link explain', '能力说明', (e) => {
                  const detail = e.currentTarget.parentElement.nextElementSibling;
                  detail.hidden = !detail.hidden;
                  e.currentTarget.textContent = detail.hidden ? '能力说明' : '收起说明';
                }),
              ),
              Object.assign(el('p', '', c.detail), { hidden: true }),
            ),
          );
          item.open = t.proof === i;
          item.ontoggle = () => {
            if (!item.isConnected) return;
            if (item.open) {
              t.proof = i;
              for (const other of proofs.querySelectorAll('details[open]'))
                if (other !== item) other.open = false;
            } else if (t.proof === i) t.proof = -1;
          };
          proofs.append(item);
        });
        p.append(proofs);
      }
      if (b.alternatives.length)
        p.append(
          box(
            'Boxes',
            '同类项目',
            b.alternatives.map((a) =>
              el(
                'p',
                '',
                btn('inline', slug(a.name), () => {
                  finder.submit(a.name, false, provider(r.name));
                }),
                '　' + a.when,
              ),
            ),
          ),
        );
      if (b.warnings.length)
        p.append(
          box(
            'CircleAlert',
            '注意事项',
            b.warnings.map((w) => el('p', '', w)),
          ),
        );
      if (b.sections.length)
        p.append(
          box(
            'ListTree',
            'README 导读',
            b.sections.map((s) =>
              btn(
                'path',
                s.heading,
                () => {
                  t.showZh = false;
                  t.raw = false;
                  t.language = null;
                  t.loadingDoc = null;
                  t.docId++;
                  t.line = null;
                  changePane(t, 'readme');
                  const h = [...content.querySelectorAll('[data-heading]')].find(
                    (n) => n.dataset.heading === s.heading,
                  );
                  if (h) revealBlock(h);
                },
                s.heading,
                muted(s.guide),
              ),
            ),
          ),
        );
    } else if (!analyzing && !r.briefError && r.readme) {
      p.append(
        notice(
          cfg.hasKey ? (r.revision ? `尚未解读 ${r.branch}` : '尚未解读') : '连接模型后可生成解读。',
          cfg.hasKey
            ? btn('', '生成解读', () => analyze(t, false))
            : btn('', '设置模型', () => go('settings')),
        ),
      );
    }
    if (r.revision && !r.readme) p.append(notice(r.readmeError || '此分支没有 README'));
    for (const note of r.notes || []) p.append(notice(note));
  }
  return p;
}
function openRoot(t) {
  t.dirSeq = (t.dirSeq || 0) + 1;
  t.loadingDir = null;
  t.files = null;
  saveSession();
  invalidate(t);
  if (active === t && t.pane === 'files') scroll.scrollTop = 0;
}
function goDirectory(t, path) {
  if (!path) return openRoot(t);
  return loadFile(t, { kind: 'dir', path });
}
function fileBreadcrumbs(t) {
  const parts = (t.files?.path || '').split('/').filter(Boolean);
  const nav = el('nav', 'file-breadcrumbs');
  nav.setAttribute('aria-label', '目录路径');
  const root = el('span', '', icon('FolderGit2', 14), '仓库根目录');
  if (!parts.length) {
    const current = el('span', 'file-crumb current', root);
    current.setAttribute('aria-current', 'page');
    nav.append(current);
  } else nav.append(btn('link file-crumb', '仓库根目录', () => openRoot(t), root));
  parts.forEach((part, i) => {
    nav.append(el('span', 'file-crumb-sep', icon('ChevronRight', 13)));
    const path = parts.slice(0, i + 1).join('/');
    if (i === parts.length - 1) {
      const current = el('span', 'file-crumb current', part);
      current.setAttribute('aria-current', 'page');
      nav.append(current);
    } else nav.append(btn('link file-crumb', part, () => goDirectory(t, path), part));
  });
  return nav;
}
function files(t) {
  const list = t.files?.files || t.data.files || [];
  const p = box('FolderGit2', '文件');
  p.append(fileBreadcrumbs(t));
  if (t.loadingDir) p.append(loading(`正在读取 ${t.loadingDir}…`, true));
  if (!list.length) p.append(muted('没有可显示的文件。'));
  for (const f of [...list].sort(
    (a, b) => (b.kind === 'dir') - (a.kind === 'dir') || a.name.localeCompare(b.name),
  ))
    p.append(
      btn(
        'path',
        f.path,
        () =>
          f.kind !== 'dir' && isReadme(f.path) && t.data.readme ? switchReadme(t, f.path) : loadFile(t, f),
        icon(f.kind === 'dir' ? 'Folder' : 'FileText', 16),
        f.name,
        el(
          'span',
          '',
          f.kind === 'dir' ? '›' : f.size > 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} B`,
        ),
      ),
    );
  return p;
}
// File previews are independent, session-only documents. Keep the revision from
// the click, even after the originating tab changes branches or is closed.
async function loadFile(t, f) {
  if (f.kind === 'dir') {
    const id = (t.dirSeq = (t.dirSeq || 0) + 1);
    track('file');
    t.loadingDir = f.path;
    invalidate(t);
    try {
      const data = await invoke('file', fileParams(t, f.path));
      if (t.dirSeq !== id || !tabs.includes(t)) return;
      if (!data.files) throw Error('该目录不可用');
      t.files = { path: f.path, files: data.files };
      saveSession();
      t.positions[viewKey(t, 'files')] = 0;
    } catch (e) {
      if (t.dirSeq === id) toast(String(e));
    } finally {
      if (t.dirSeq === id && tabs.includes(t)) {
        t.loadingDir = null;
        if (t.pane === 'files') {
          invalidate(t);
          if (active === t) scroll.scrollTop = 0;
        }
      }
    }
    return;
  }
  const { name, branch, revision, readmePath } = t.data;
  const identity = JSON.stringify([name.toLowerCase(), revision || branch, f.path]);
  const existing = tabs.find((view) => view.identity === identity);
  if (existing) {
    selectTab(existing);
    return;
  }
  const tab = makeFile({ name, branch, revision, readmePath }, f.path);
  tab.asking = t.asking;
  tabs.push(tab);
  selectTab(tab);
}
function makeFile(repo, path) {
  const { name, branch, revision } = repo;
  const f = { path, name: path.split('/').pop() };
  const identity = JSON.stringify([name.toLowerCase(), revision || branch, path]);
  const tab = {
    fileRepo: repo,
    filePath: path,
    kind: 'file',
    name: f.name || f.path.split('/').pop(),
    identity,
    repoId: name,
    title: `${repoLabel(name)} · ${branch} · ${f.path}`,
    y: 0,
    started: false,
  };
  const body = div('document-body', busy('正在读取文件…'));
  const origin = btn(
    'link',
    `返回 ${repoLabel(name)}`,
    () => {
      const parent = findTab(name);
      if (parent) selectTab(parent);
      else openRepo(name);
    },
    icon('FolderGit2', 15),
    slug(name),
    badge(name),
  );
  const actions = div('line');
  tab.view = div(
    'surface file-view',
    div('file-context', origin, icon('GitBranch', 14), muted(branch)),
    head(f.path, actions),
    body,
  );
  tab.start = () => {
    tab.started = true;
    track('file');
    const owner = { name, data: repo };
    const media = (url) => loadMedia(owner, url);
    if (mediaPath.test(f.path)) {
      body.classList.add('file-media');
      body.replaceChildren(
        mediaPreview(rawUrl(repo, f.path), f.name || f.path, media, () => external(fileUrl(repo, f.path))),
      );
      syncMedia(cfg.autoMedia !== false);
      return;
    }
    async function read() {
      tab.busy = true;
      tab.error = null;
      drawTabs();
      body.replaceChildren(busy('正在读取文件…'));
      try {
        const data = await invoke('file', fileParams(owner, f.path));
        if (!tabs.includes(tab)) return;
        if (data.files) throw Error('请选择文件');
        const code = el('pre', 'source-text', data.text + (data.cut ? '\n… 后续内容已截断' : ''));
        if (!/\.(md|markdown|mdown)$/i.test(f.path)) {
          body.replaceChildren(code);
          return;
        }
        const preview = renderMarkdown(data.text, {
          repo,
          path: f.path,
          external,
          loadMedia: media,
          openDocument: (path, hash) => {
            const parent = findTab(name);
            if (
              isReadme(path) &&
              parent?.data &&
              (parent.data.revision || parent.data.branch) === (revision || branch)
            ) {
              selectTab(parent);
              return openDocument(parent, path, hash);
            }
            return loadFile(owner, { path });
          },
        });
        const show = (key) => {
          tab.raw = key === 'raw';
          session.later();
          actions.replaceChildren(segment({ preview: '预览', raw: '源码' }, key, show));
          body.replaceChildren(
            key === 'raw' ? code : preview,
            ...(data.cut ? [notice('文件较长，仅展示前半部分。')] : []),
          );
        };
        show(tab.raw ? 'raw' : 'preview');
      } catch (e) {
        tab.error = String(e);
        body.replaceChildren(notice(tab.error, btn('link', '重试', read)));
      } finally {
        tab.busy = false;
        if (tabs.includes(tab)) drawTabs();
        if (active === tab) scroll.scrollTop = tab.y || 0;
      }
    }
    void read();
  };
  return tab;
}
function field(label, value, type = 'text', placeholder = '') {
  const n = el('input');
  n.type = type;
  n.value = value || '';
  n.placeholder = placeholder;
  n.autocomplete = 'off';
  n.spellcheck = false;
  return { node: el('label', '', label, n), input: n };
}
function toggle(label, checked) {
  const n = el('input');
  n.type = 'checkbox';
  n.checked = checked;
  return { node: el('label', 'toggle', n, label), input: n };
}
function settingNote(title, text) {
  return el(
    'details',
    'pref-note',
    el('summary', '', icon('Info', 14), el('span', '', title)),
    el('p', '', text),
  );
}
function updateThemeButtons() {
  document.querySelectorAll('.form > .sectionhead .seg button').forEach((b, i) => {
    if (i < 3) b.classList.toggle('on', ['system', 'light', 'dark'][i] === theme);
  });
}
function guideStatus(ok, label) {
  return el(
    'span',
    `guide-status${ok ? ' done' : ''}`,
    ok && icon('CircleCheck', 14),
    label,
  );
}
function guideStep(number, title, body, status, actions) {
  return div(
    'guide-step',
    div('guide-step-number', String(number)),
    div(
      'guide-step-main',
      div('guide-step-head', el('h2', '', title), status || null),
      el('p', '', body),
      actions ? div('guide-step-actions', actions) : null,
    ),
  );
}
function guide() {
  const done = () => {
    localStorage.setItem(GUIDE_KEY, '1');
    go('discover');
  };
  const p = div('surface guide-page');
  const engineCard = (name, id) =>
    div('guide-engine', el('b', '', name), engines.controls(id));
  p.append(
    head(
      '新手引导',
      btn('link', '开始使用', done, icon('ArrowRight', 14), '开始使用'),
    ),
    div(
      'guide-intro',
      el('h2', '', '欢迎使用 RepoSwell'),
      el(
        'p',
        '',
        '按下面几步完成准备即可。所有配置只保存在本机；只有模型 API Key 是必需的，其余都可以稍后再配。',
      ),
    ),
    div(
      'guide-steps',
      guideStep(
        1,
        '配置模型 API Key',
        '模型用于中文解读、语义搜索和问项目。支持 DeepSeek 官方接口，也支持其他 HTTPS Chat Completions 接口。填写 API Key 后可点「验证 API Key」确认连接，再保存设置。未配置模型时仍可搜索、查看档案和阅读 README。',
        guideStatus(!!cfg.hasKey, cfg.hasKey ? '已配置' : '必填'),
        btn('action primary', '去配置模型', () => go('settings').view.section('general')),
      ),
      guideStep(
        2,
        '搜索、阅读和问项目',
        '在左上角搜索框输入需求、owner/repo 或 GitHub / Gitee 链接，回车搜索或打开项目。打开项目后可在「解读」「README」「文件」「发布」之间切换；在项目页右侧的「问项目」提问，回答会标注可核对的源码引用。',
        null,
        [
          btn('action', '去发现页', () => go('discover')),
          btn('link', '聚焦搜索框', () => {
            go('discover');
            finder.focus();
          }),
        ],
      ),
      guideStep(
        3,
        '可选：GitHub Token',
        '需要同步「我的标星」、点 Star 或接收动态提醒时再填写。只搜索和阅读公开项目可以不配置。',
        guideStatus(!!cfg.hasToken, cfg.hasToken ? '已配置' : '可选'),
        btn('link', '配置 GitHub Token', () => go('settings').view.section('general')),
      ),
      guideStep(
        4,
        '可选：本机研究引擎',
        'DSH 与 Codex 可用于问项目时的深入源码分析。DSH 使用上方的模型配置；Codex 使用本机 Codex CLI 自己的登录与额度。未检测到时可一键安装，安装进度可在「任务中心」查看；程序安装在应用数据目录，不修改系统环境。',
        null,
        div(
          'guide-engines',
          engineCard('DSH', 'dsh'),
          engineCard('Codex', 'codex'),
        ),
      ),
    ),
    div(
      'guide-footer',
      btn('action primary', '开始使用', done, icon('ArrowRight', 14), '开始使用'),
      muted('之后可在「设置」页的「新手引导」按钮或「发现 → 新手引导」重新查看。'),
    ),
  );
  return p;
}
function settings() {
  const t = active;
  const p = div(
    'surface form',
    head(
      '设置',
      segment({ system: '跟随系统', light: '浅色', dark: '深色' }, theme, (k) => {
        theme = k;
        localStorage.setItem('theme', k);
        applyTheme();
        chrome();
        updateThemeButtons();
      }),
    ),
  );
  const keys = { general: '模型与平台', storage: '存储与备份', watch: '动态提醒', updates: '软件更新' };
  const panels = { general: general(), storage: null, watch: null, updates: null };
  const sections = div('seg pref-tabs');
  const y = {};
  let current;
  function dirty(k, on) {
    markDirty(t, k, on);
    sections.querySelector(`[data-section="${k}"]`)?.classList.toggle('edited', on);
  }
  for (const [key, label] of Object.entries(keys)) {
    const b = btn('', label, () => p.section(key));
    b.dataset.section = key;
    sections.append(b);
  }
  const about = btn(
    'about-app',
    '关于 RepoSwell',
    () => invoke('show_about'),
    icon('Info', 15),
    '关于 RepoSwell',
    cfg.version && el('span', 'app-version', cfg.version),
  );
  if (cfg.version) about.setAttribute('aria-description', `版本 ${cfg.version}`);
  const guideLink = btn(
    'guide-settings',
    '新手引导',
    () => go('guide'),
    icon('BookOpen', 15),
    '新手引导',
  );
  p.append(div('pref-toolbar', sections, div('pref-toolbar-actions', guideLink, about)));
  p.section = (key) => {
    if (key === current) return;
    if (current) {
      y[current] = scroll.scrollTop;
      panels[current].suspend?.();
      panels[current].remove();
    }
    current = key;
    if (key === 'storage' && !panels.storage)
      panels.storage = storageSettings({
        invoke,
        onConversationsCleared: () => research.clearConversations(),
      });
    if (key === 'watch' && !panels.watch)
      panels.watch = notices.settings(cfg.hasToken, (on) => dirty('watch', on));
    if (key === 'updates' && !panels.updates) panels.updates = updates.settings();
    for (const b of sections.children) {
      b.classList.toggle('on', b.dataset.section === key);
      b.setAttribute('aria-pressed', String(b.dataset.section === key));
    }
    p.append(panels[key]);
    if (p.isConnected) scroll.scrollTop = y[key] || 0;
    if (key === 'updates') panels.updates.open?.();
  };
  p.section('general');
  p.selectEngine = (mode) => panels.general?.selectEngine?.(mode);
  p.suspend = () => panels.general.suspend();
  p.saving = () => !!panels.watch?.saving;
  p.dispose = () => {
    panels.general.suspend();
    panels.general.querySelectorAll('input[type=password]').forEach((n) => (n.value = ''));
    panels.watch?.dispose?.();
  };
  function general() {
    const endpoint = field('模型接口地址', cfg.endpoint),
      model = field('主模型', cfg.model),
      fast = field('搜索模型', cfg.fast, 'text', '沿用主模型'),
      key = field('模型 API Key', '', 'password', cfg.hasKey ? '已保存 · 留空不更改' : '输入模型密钥'),
      giteeToken = field(
        'Gitee Token',
        '',
        'password',
        cfg.hasGiteeToken ? '已保存 · 留空不更改' : '可选，仅用于 Gitee',
      ),
      token = field(
        'GitHub Token',
        '',
        'password',
        cfg.hasToken ? '已保存 · 留空不更改' : '可选，标星需 Starring 读写权限',
      );
    const resetKey = toggle('清除已保存的模型密钥', false),
      resetToken = toggle('清除已保存的 GitHub Token', false),
      resetGitee = toggle('清除已保存的 Gitee Token', false),
      autoRelease = toggle('展开版本时自动生成 AI 摘要', cfg.autoRelease !== false),
      autoIntro = toggle('默认显示中文简介（缺少时调用快模型，消耗额度）', cfg.autoIntro !== false),
      autoMedia = toggle('自动加载 README 中可见的图片和视频', cfg.autoMedia !== false),
      metrics = toggle('记录本机用量与耗时', cfg.metrics);
    const engineSelect = el('select');
    engineSelect.append(
      new Option('内建只读检索', 'builtin'),
      new Option('DSH 本机引擎', 'dsh'),
      new Option('Codex 本机引擎', 'codex'),
    );
    engineSelect.value = ['builtin', 'dsh', 'codex'].includes(cfg.researchEngine)
      ? cfg.researchEngine
      : 'builtin';
    const engine = { node: el('label', '', '问项目引擎', engineSelect), input: engineSelect };
    const dshCommand = field(
      'DSH 可执行文件',
      cfg.dshCommand || '',
      'text',
      '留空自动查找 dsh 或 DSH Desktop',
    );
    const dshState = engines.controls('dsh');
    const codexCommand = field(
      'Codex 可执行文件',
      cfg.codexCommand || '',
      'text',
      '留空自动查找 codex',
    );
    const codexState = engines.controls('codex');
    function syncEngineFields() {
      const mode = engineSelect.value;
      dshCommand.node.hidden = mode !== 'dsh';
      dshState.hidden = mode !== 'dsh';
      codexCommand.node.hidden = mode !== 'codex';
      codexState.hidden = mode !== 'codex';
    }
    engineSelect.addEventListener('change', syncEngineFields);
    syncEngineFields();
    const modelCheck = modelConnection(invoke, {
      endpoint: endpoint.input,
      model: model.input,
      key: key.input,
      reset: resetKey.input,
      saved: () => ({ hasKey: cfg.hasKey, endpoint: cfg.endpoint, model: cfg.model }),
    });
    const check = connection(invoke, 'gitee', cfg.hasGiteeToken, giteeToken.input, resetGitee.input);
    const github = connection(invoke, 'github', cfg.hasToken, token.input, resetToken.input);
    const save = btn('primary', '保存设置', async () => {
      check.reset();
      github.reset();
      const values = {
        model: model.input.value,
        fast: fast.input.value,
        endpoint: endpoint.input.value,
        autoRelease: autoRelease.input.checked,
        autoMedia: autoMedia.input.checked,
        autoIntro: autoIntro.input.checked,
        metrics: metrics.input.checked,
        researchEngine: engine.input.value,
        dshCommand: dshCommand.input.value,
        codexCommand: codexCommand.input.value,
      };
      if (resetKey.input.checked) values.key = '';
      else if (key.input.value.trim()) values.key = key.input.value.trim();
      if (resetToken.input.checked) values.token = '';
      else if (token.input.value.trim()) values.token = token.input.value.trim();
      if (resetGitee.input.checked) values.giteeToken = '';
      else if (giteeToken.input.value.trim()) values.giteeToken = giteeToken.input.value.trim();
      const previous = cfg;
      t.saving = true;
      const controls = root.querySelectorAll('button,input,select');
      controls.forEach((n) => (n.disabled = true));
      try {
        cfg = await invoke('save_settings', { values });
        research.refreshSamples();
        if (values.token != null || previous.hasToken !== cfg.hasToken) {
          stars = null;
          taste = null;
          for (const kind of ['stars', 'taste']) {
            const target = pageTab(kind);
            if (target) {
              target.view?.dispose?.();
              target.view = target.focus = null;
              target.y = 0;
              target.invalid = true;
              target.started = false;
              if (target === active) {
                draw();
                startPage(target);
              }
            }
          }
        }
        const modelChange =
          previous.model !== cfg.model ||
          previous.endpoint !== cfg.endpoint ||
          previous.hasKey !== cfg.hasKey ||
          previous.autoRelease !== cfg.autoRelease ||
          values.key != null;
        const modelConfigChanged =
          previous.endpoint !== cfg.endpoint ||
          previous.fast !== cfg.fast ||
          previous.model !== cfg.model ||
          values.key != null;
        if (modelConfigChanged) intros.reset();
        if (previous.autoIntro !== cfg.autoIntro || modelChange || previous.fast !== cfg.fast)
          void intros.resume();
        if (previous.autoMedia !== cfg.autoMedia) syncMedia(cfg.autoMedia !== false);
        for (const tab of tabs) {
          if (tab.kind !== 'repo') continue;
          if (modelConfigChanged) {
            tab.issueChinese = tab.issueDual = false;
            tab.issueTranslations?.clear();
            if (tab.pane === 'issues') tab.invalid = true;
          }
          if (modelChange) {
            tab.summaries = null;
            tab.branchBriefs?.clear();
          }
          if (values.token != null && !isGitee(tab.name)) {
            tab.starSeq++;
            tab.starred = null;
            tab.starBusy = false;
            tab.starError = null;
          }
          if (
            (modelChange && ['summary', 'releases'].includes(tab.pane)) ||
            (!isGitee(tab.name) && values.token != null) ||
            (isGitee(tab.name) && values.giteeToken != null)
          )
            tab.invalid = true;
        }
        if (previous.hasKey !== cfg.hasKey) changed('discover');
        changed('guide');
        pageTab('usage')?.view?.preferences?.(cfg, previous.endpoint !== cfg.endpoint || values.key != null);
        key.input.value = token.input.value = giteeToken.input.value = '';
        if (tabs.includes(t)) {
          const next = general();
          if (root.contains(t.focus)) t.focus = null;
          root.replaceWith(next);
          panels.general = next;
          panels.watch?.updateToken?.(cfg.hasToken);
          dirty('general', false);
        }
        toast('设置已保存');
      } finally {
        t.saving = false;
        controls.forEach((n) => (n.disabled = false));
        check.reset();
        github.reset();
        key.input.disabled = resetKey.input.checked;
        token.input.disabled = resetToken.input.checked;
        giteeToken.input.disabled = resetGitee.input.checked;
      }
    });
    const root = div(
      'general-prefs',
      div(
        'pref-section',
        el('h3', '', '模型服务'),
        div(
          'pref-group input-group',
          endpoint.node,
          div('columns', model.node, fast.node),
          div('', key.node, modelCheck.node, cfg.hasKey && resetKey.node),
        ),
        settingNote('接口说明', '使用 HTTPS Chat Completions 接口。语义搜索需求和公开项目资料将发送至该接口。'),
      ),
      div(
        'pref-section',
        el('h3', '', '代码托管平台'),
        div(
          'pref-group input-group columns',
          div('', token.node, github.node, cfg.hasToken && resetToken.node),
          div('', giteeToken.node, check.node, cfg.hasGiteeToken && resetGitee.node),
        ),
        settingNote(
          '凭据说明',
          byOS({
            macos: '密钥保存在 macOS 钥匙串。Star 会同步到 GitHub。',
            windows: '密钥保存在 Windows 凭据管理器。Star 会同步到 GitHub。',
            linux: '密钥保存在系统凭据存储。Star 会同步到 GitHub。',
          }),
        ),
      ),
      div(
        'pref-section',
        el('h3', '', '问项目'),
        div(
          'pref-group input-group',
          engine.node,
          dshCommand.node,
          dshState,
          codexCommand.node,
          codexState,
        ),
        settingNote(
          'DSH 说明',
          'DSH 以 headless 只读沙箱运行，禁用 shell 与网页工具；小仓库使用完整快照，大仓库自动切换为 RepoSwell 的只读仓库工具，按需列目录、分批读取源码。目前仅支持 GitHub 公开仓库；沿用本应用的模型接口与密钥，不计入 Token 统计。',
        ),
        settingNote(
          'Codex 说明',
          'Codex 使用本机 Codex CLI 自己的登录、默认模型与额度，RepoSwell 不读取或保存其凭据。它以只读沙箱运行；小仓库使用完整快照，大仓库也接入 RepoSwell 的按需源码工具。目前仅支持 GitHub 公开仓库，调用不计入本应用的 Token 统计。',
        ),
      ),
      div(
        'pref-section',
        div(
          'pref-group local-options',
          autoMedia.node,
          autoIntro.node,
          autoRelease.node,
          div('line sample-settings', metrics.node, space(), research.clearButton()),
        ),
      ),
      div('actions', save),
    );
    root.suspend = () => {
      check.suspend();
      github.suspend();
      modelCheck.suspend();
    };
    const fields = [...root.querySelectorAll('input,select')];
    const value = (input) => (input.type === 'checkbox' ? input.checked : input.value);
    const initial = fields.map(value);
    root.selectEngine = (mode) => {
      if (!['builtin', 'dsh', 'codex'].includes(mode)) return;
      engineSelect.value = mode;
      syncEngineFields();
      const index = fields.indexOf(engineSelect);
      if (index >= 0) initial[index] = mode;
      dirty(
        'general',
        fields.some((n, i) => value(n) !== initial[i]),
      );
    };
    root.oninput = root.onchange = () => {
      key.input.disabled = resetKey.input.checked;
      token.input.disabled = resetToken.input.checked;
      giteeToken.input.disabled = resetGitee.input.checked;
      dirty(
        'general',
        fields.some((n, i) => value(n) !== initial[i]),
      );
    };
    return root;
  }
  return p;
}
function pauseMedia(root) {
  for (const m of root.querySelectorAll('video,audio')) m.pause();
}
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    pauseMedia(dialog);
    dialog.replaceChildren();
  }
});
function draw() {
  if (active.kind === 'repo') active.view?.dispose?.();
  pauseMedia(content);
  const pos = scroll.scrollTop;
  const render = {
    discover: home,
    repo: () => renderRepo(active),
    trending: browse,
    taste: renderTaste,
    history: archive,
    saved: collection,
    stars: collection,
    tasks: () => taskCenterPage({ hub: taskCenter }),
    guide,
    author: () => authorPage({ tab: active, invoke, openRepo }),
    inbox: notices.inbox,
    usage: () => usagePage(invoke, cfg, () => go('settings')),
    settings,
  };
  active.view = render[page]();
  active.invalid = false;
  content.replaceChildren(active.view);
  reading.sync();
  research.sync();
  syncMedia(cfg.autoMedia !== false);
  scroll.scrollTop = pos;
}
document.addEventListener('keydown', (e) => {
  if (e.isComposing || document.querySelector('dialog[open]')) return;
  const mod = e.metaKey || e.ctrlKey;
  if (!finder) return;
  if (mod && e.shiftKey && e.key.toLowerCase() === 't') {
    e.preventDefault();
    session.reopen();
    return;
  }
  if (e.key === 'Escape' && e.target.closest('#research')) {
    research.open(false);
    return;
  }
  if (e.key === 'Escape' && $('.selection-tools:not([hidden])')) {
    reading.hide();
    return;
  }
  if (mod && e.key.toLowerCase() === 'f' && active?.view?.focusSearch) {
    e.preventDefault();
    active.view.focusSearch();
    return;
  }
  if (e.ctrlKey && e.key === 'Tab' && active) {
    e.preventDefault();
    selectTab(tabs[(tabs.indexOf(active) + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]);
    return;
  }
  // Windows/Linux have no native menu, so the menu accelerators that only exist
  // on macOS are handled here. Bracket keys arrive as { } under Shift, so use
  // the physical code instead of e.key.
  if (!isMac() && e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey) {
    if (e.code === 'KeyE') {
      e.preventDefault();
      workspaceAction('export');
      return;
    }
    if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      e.preventDefault();
      workspaceAction(e.code === 'BracketLeft' ? 'previous-tab' : 'next-tab');
      return;
    }
  }
  if (e.key === 'Escape' && page === 'file' && !$('.menu[open]') && !e.target.closest('aside')) {
    e.preventDefault();
    closeTab(active);
    return;
  }
  if (e.key === 'Escape')
    document.querySelectorAll('.menu[open]').forEach((m) => {
      m.open = false;
      m.querySelector('summary').focus();
    });
  const action = { k: 'search', t: 'new', b: 'sidebar', w: 'close' }[e.key.toLowerCase()];
  if (mod && !e.altKey && !e.shiftKey && action) {
    e.preventDefault();
    workspaceAction(action);
    return;
  }
  finder.key(e);
  if (mod && e.key === ',') {
    e.preventDefault();
    go('settings');
    return;
  }
  if (mod && /^[1-9]$/.test(e.key) && tabs[Number(e.key) - 1]) {
    e.preventDefault();
    selectTab(tabs[Number(e.key) - 1]);
  }
});
function workspaceAction(action) {
  if (!finder) return;
  if ($('.media-viewer[open]')) {
    if (action === 'close') closeViewer();
    return;
  }
  if (dialog.open) {
    if (action === 'close') dialog.close();
    return;
  }
  if (action === 'reopen' || action === 'reopen-tab') return session.reopen();
  if (action === 'settings') {
    go('settings');
    return;
  }
  if (action === 'next-tab' || action === 'previous-tab') {
    if (active)
      selectTab(tabs[(tabs.indexOf(active) + (action === 'next-tab' ? 1 : -1) + tabs.length) % tabs.length]);
    return;
  }
  if (action === 'close') {
    if (active) closeTab(active);
    return;
  }
  if (action === 'export') {
    if (page === 'repo' && active?.data) void exportPdf(active, invoke, date).catch(toast);
    else toast('请先打开一个项目');
    return;
  }
  if (action === 'sidebar') toggleFinder();
  else if (action === 'search' || action === 'new') finder.focus(action === 'new');
}
async function boot() {
  await clones.attach();
  await updates.attach();
  await engines.attach();
  await window.__TAURI__.event.listen('download-progress', ({ payload }) => releases.progress(payload));
  await window.__TAURI__.event.listen('workspace-action', ({ payload }) => workspaceAction(payload));
  const { listen } = window.__TAURI__.event;
  await listen('research-progress', ({ payload }) => research.progress(payload));
  await listen('research-stream', ({ payload }) => research.stream(payload));
  await listen('translation-progress', ({ payload }) => reading.progress(payload));
  await listen('repo-preview', ({ payload }) => receive(payload));
  await listen('repo-profile', ({ payload }) => receive({ ...payload, stage: 'profile' }));
  [cfg, library] = await Promise.all([invoke('settings'), invoke('library')]);
  setOS(cfg.os);
  finder = createSearch({
    invoke,
    track,
    target,
    openRepo,
    findTab: (name) => {
      const t = findTab(name);
      return t && { ...t, current: page === 'repo' && active === t };
    },
    go,
    configured: () => cfg.hasKey,
    recent: () => library,
    reveal: () => fold(false),
  });
  setupChrome();
  void updates.startup();
  const current = session.restore();
  await notices.start().catch(toast);
  const firstRun =
    !active &&
    !tabs.length &&
    !localStorage.getItem(GUIDE_KEY) &&
    !cfg.hasKey &&
    !cfg.hasToken &&
    !cfg.hasGiteeToken &&
    !library.length;
  if (firstRun) {
    go('guide');
    return;
  }
  if (active) return;
  if (current) selectTab(current);
  else go('discover');
}
boot().catch((e) =>
  content.replaceChildren(
    div(
      'surface',
      empty(
        '启动失败：' + String(e),
        btn('action', '重试', () => location.reload()),
        'CircleAlert',
      ),
    ),
  ),
);
