import { btn, div, el, icon, muted, small, space } from './elements.js';

// The list is fetched only after opening the branch picker. One page at a time,
// shared across redraws of this repository, not the entire workspace.
export function branchPicker(t, invoke, select) {
  const r = t.data;
  const menu = el('details', 'menu branches');
  const trigger = el(
    'summary',
    'stat',
    icon(t.branchPending ? 'LoaderCircle' : 'GitBranch', 14),
    el('span', '', r.branch),
    icon('ChevronDown', 12),
  );
  trigger.title = t.branchPending ? '正在切换到 ' + t.branchPending : '切换分支 · ' + r.branch;
  trigger.setAttribute('aria-label', trigger.title);
  const filter = el('input');
  filter.type = 'search';
  filter.placeholder = '筛选分支';
  filter.spellcheck = false;
  filter.setAttribute('aria-label', '筛选分支');
  const list = div('branch-list');
  const popup = div(
    'popup',
    div(
      'line',
      filter,
      small('RefreshCw', '刷新分支', () => load(1)),
    ),
    list,
  );
  menu.append(trigger, popup);
  const state = (t.branches ??= { items: [], page: 0 });
  const primary = t.primary?.branch || r.branch;
  function show() {
    const items = new Map(state.items.map((item) => [item.name, item]));
    if (!items.has(primary)) items.set(primary, { name: primary });
    if (!items.has(r.branch)) items.set(r.branch, { name: r.branch, sha: r.revision });
    const shown = [...items.values()].filter((b) =>
      b.name.toLowerCase().includes(filter.value.trim().toLowerCase()),
    );
    const score = (b) => (b.name === r.branch ? 0 : b.name === primary ? 1 : 2);
    shown.sort((a, b) => score(a) - score(b));
    list.replaceChildren(
      ...shown.map((b) => {
        const current = b.name === r.branch;
        const option = btn(
          'branch-choice',
          b.name,
          () => {
            menu.open = false;
            state.paint = null;
            trigger.focus({ preventScroll: true });
            return select(t, b);
          },
          current ? icon('Check', 14) : el('i'),
          el('span', '', b.name),
          space(),
          b.name === primary && muted('默认'),
        );
        option.setAttribute('aria-current', current ? 'true' : 'false');
        return option;
      }),
    );
    if (state.busy) list.append(div('branch-status', icon('LoaderCircle', 14), '读取分支…'));
    else if (state.error)
      list.append(
        div(
          'branch-status',
          state.error,
          btn('link', '重试', () => load(state.failedPage)),
        ),
      );
    else {
      if (!shown.length) list.append(div('branch-status', '没有匹配的分支'));
      if (state.more) list.append(btn('link', '加载更多分支', () => load(state.page + 1)));
    }
  }
  async function load(page) {
    if (state.busy) return;
    state.busy = true;
    state.error = null;
    show();
    try {
      const result = await invoke('branches', { name: t.name, page });
      state.items = page === 1 ? result.items : state.items.concat(result.items);
      state.page = page;
      state.more = result.more;
      state.at = Date.now();
    } catch (e) {
      state.error = String(e);
      state.failedPage = page;
    } finally {
      state.busy = false;
      state.paint?.();
    }
  }
  menu.ontoggle = () => {
    if (!menu.open || !menu.isConnected) {
      if (state.paint === show) state.paint = null;
      return;
    }
    document.querySelectorAll('.menu[open]').forEach((m) => {
      if (m !== menu) m.open = false;
    });
    state.paint = show;
    filter.value = '';
    show();
    list.scrollTop = 0;
    const bounds = trigger.getBoundingClientRect();
    const host = menu.closest('.metadata')?.getBoundingClientRect();
    const right = Math.min(window.innerWidth - 14, host?.right ?? window.innerWidth - 14);
    popup.style.left = Math.min(0, right - bounds.left - popup.offsetWidth - 2) + 'px';
    filter.focus({ preventScroll: true });
    if (!state.page || Date.now() - state.at > 120000) void load(1);
  };
  filter.oninput = () => {
    show();
    list.scrollTop = 0;
  };
  popup.onkeydown = (e) => {
    if (e.isComposing) return;
    const options = [...list.querySelectorAll('button')];
    if (e.key === 'Enter' && e.target === filter) {
      e.preventDefault();
      options[0]?.click();
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = options.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1);
      (i < 0 ? filter : options[i])?.focus();
    }
  };
  return menu;
}
