import { btn, div, icon, muted, space } from './elements.js';
import { target } from './platform.js';
import { isReadme } from './resources.js';

const key=(t)=>t.kind==='repo'?t.name:t.kind==='file'?'#'+t.identity:
  t.kind==='author'?`@author:${t.source}:${encodeURIComponent(t.owner.toLowerCase())}`:'@'+t.kind;
const validRepo = (name) => typeof name === 'string' && !!name && target(name) === name;
const validPath = (path) =>
  typeof path === 'string' &&
  path.length < 4096 &&
  !path.split('/').some((s) => !s || s === '.' || s === '..');
const validSHA = (sha) => typeof sha === 'string' && /^[0-9a-f]{40,64}$/i.test(sha);
function describe(t) {
  const state = { pinned: !!t.pinned, asking: !!t.asking };
  if (t.kind === 'repo') {
    if (t.restore) {
      const { loading, ...pending } = t.restore;
      return { ...pending, ...state };
    }
    return {
      ...state,
      pane: t.pane,
      positions: t.positions,
      branch: t.data?.branch,
      revision: t.data?.revision,
      language: t.language,
      raw: t.raw,
      translated: !!(t.showZh && (!t.translating || t.translating.cachedOnly)),
      dual: !!t.dual,
      directory: t.files?.path,
    };
  }
  if (t.kind === 'file') {
    const { name, branch, revision } = t.fileRepo;
    return { ...state, name, branch, revision, path: t.filePath, y: t.y, raw: t.raw };
  }
  return state;
}
// Deliberate allowlist: do not serialize live tabs, model output, drafts,
// questions, source text, form state or search history.
export function sessionManager({
  tabs,
  active,
  chosen,
  makeTab,
  feature,
  makeFile,
  select,
  close,
  chrome,
  remember,
  fold,
}) {
  const closed = [];
  let timer, lastSnapshot;
  function save() {
    clearTimeout(timer);
    timer = null;
    const all = tabs();
    const value = {
      tabs: all.map(key),
      current: active() ? key(active()) : null,
      folded: document.body.classList.contains('folded'),
      chosen: [...chosen],
      views: Object.fromEntries(all.map((t) => [key(t), describe(t)])),
    };
    try {
      lastSnapshot = JSON.stringify(value);
      localStorage.setItem('session', lastSnapshot);
    } catch {}
  }
  function later() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      remember();
      save();
    }, 180);
  }
  function create(id, s = {}) {
    if (typeof id !== 'string' || !s || typeof s !== 'object') return;
    let t;
    if(id.startsWith('@author:')){
      const match=/^@author:(github|gitee):(.+)$/i.exec(id);
      if(!match)return;
      let owner;try{owner=decodeURIComponent(match[2]);}catch{return;}
      if(!/^[\w.-]{1,100}$/.test(owner)||owner==='.'||owner==='..')return;
      t=feature('author',{owner,source:match[1].toLowerCase()});
    }else if(id.startsWith('@')) t=feature(id.slice(1));
    else if (id.startsWith('#')) {
      if (
        !validRepo(s.name) ||
        !validPath(s.path) ||
        typeof s.branch !== 'string' ||
        (s.revision && !validSHA(s.revision))
      )
        return;
      t = makeFile({ name: s.name, branch: s.branch, revision: s.revision }, s.path);
      t.y = Number(s.y) || 0;
      t.raw = !!s.raw;
    } else if (validRepo(id)) {
      t = makeTab(id);
      if (['summary', 'readme', 'files', 'releases'].includes(s.pane)) {
        t.pane = s.pane;
        t.positions = Object.fromEntries(
          Object.entries(s.positions || {}).filter(([, y]) => Number.isFinite(y) && y >= 0),
        );
        t.restore = {
          pane: t.pane,
          positions: t.positions,
          raw: !!s.raw,
          translated: !!s.translated,
          dual: !!s.dual,
          branch: typeof s.branch === 'string' ? s.branch : null,
          revision: validSHA(s.revision) ? s.revision : null,
          language: validPath(s.language) && isReadme(s.language) ? s.language : null,
          directory: validPath(s.directory) ? s.directory : null,
        };
      }
    }
    if (t) {
      t.pinned = !!s.pinned;
      t.asking = !!s.asking;
    }
    return t;
  }
  function find(id) {
    return tabs().find(
      (t) =>
        key(t) === id ||
        (t.kind === 'repo' && typeof id === 'string' && t.name.toLowerCase() === id.toLowerCase()),
    );
  }
  function restore() {
    let session;
    try {
      session = JSON.parse(localStorage.getItem('session'));
    } catch {}
    if (!Array.isArray(session?.tabs)) return;
    if (session.folded) fold(true);
    for (const name of Array.isArray(session.chosen) ? session.chosen.slice(0, 5) : [])
      if (validRepo(name)) chosen.add(name);
    for (const id of session.tabs) {
      if (find(id)) continue;
      const t = create(id, session.views?.[id]);
      if (t) tabs().push(t);
    }
    return find(session.current);
  }
  function removed(t, index) {
    if (active() === t) remember();
    closed.push({ id: key(t), state: describe(t), index });
    if (closed.length > 20) closed.shift();
  }
  function reopen() {
    const entry = closed.pop();
    if (!entry) return;
    let t = find(entry.id);
    if (!t) {
      t = create(entry.id, entry.state);
      if (!t) return;
      const pins = tabs().filter((x) => x.pinned).length;
      tabs().splice(t.pinned ? Math.min(pins, entry.index) : Math.max(pins, entry.index), 0, t);
    }
    select(t);
  }
  const menu = div('tab-options');
  menu.hidden = true;
  document.body.append(menu);
  document.addEventListener('pointerdown', (e) => {
    if (!menu.contains(e.target)) menu.hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') menu.hidden = true;
  });
  window.addEventListener('blur', () => (menu.hidden = true));
  function options(t, e) {
    e.preventDefault();
    function item(symbol, label, fn, hint) {
      return btn(
        'navrow',
        label,
        () => {
          menu.hidden = true;
          fn();
        },
        icon(symbol, 15),
        label,
        space(),
        hint && muted(hint),
      );
    }
    const undo = item('History', '恢复关闭的页签', reopen, '⌘⇧T');
    undo.disabled = !closed.length;
    menu.replaceChildren(
      item('Pin', t.pinned ? '取消固定' : '固定页签', () => {
        const all = tabs();
        all.splice(all.indexOf(t), 1);
        t.pinned = !t.pinned;
        all.splice(all.filter((x) => x.pinned).length, 0, t);
        chrome();
        save();
        active()?.tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }),
      item('X', '关闭页签', () => close(t), '⌘W'),
      undo,
    );
    menu.hidden = false;
    menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 8) + 'px';
    menu.style.top = Math.min(e.clientY, innerHeight - menu.offsetHeight - 8) + 'px';
  }
  // Drop detached document trees, not the data or in-flight work. No IPC on wake.
  function sleep() {
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const t of tabs()) {
      if (
        t === active() ||
        t.pinned ||
        t.kind !== 'repo' ||
        !t.view ||
        !t.lastHidden ||
        t.lastHidden > cutoff ||
        t.busy ||
        t.translating ||
        t.loadingDoc ||
        t.loadingDir ||
        t.branchPending ||
        t.releaseBusy ||
        t.data?.briefBusy ||
        t.pane === 'releases'
      )
        continue;
      t.view = t.focus = null;
      t.releaseBox = t.releaseRender = null;
      for (const job of t.summaries?.values() || []) job.paint = null;
      t.documents.clear();
      t.invalid = true;
    }
  }
  setInterval(sleep, 60000);
  window.addEventListener('pagehide', () => {
    if (timer && active() && localStorage.getItem('session') === lastSnapshot) {
      remember();
      save();
    }
  });
  document.querySelector('#scroll').addEventListener('scroll', later, { passive: true });
  return { save, later, restore, removed, reopen, options };
}
