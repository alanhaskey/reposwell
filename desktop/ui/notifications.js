import { badge as platformBadge, slug, repoLabel } from './platform.js';
import { el, div, muted, icon, space, btn, act, small, head, empty, toast } from './elements.js';
import { byOS } from './os.js';
import { createPager, PAGE_SIZE } from './paging.js';

function permissionText(value) {
  if (value === 'allowed') return byOS({ macos: 'macOS 已授权', windows: '已授权', linux: '已授权' });
  if (value === 'undecided') return '保存或测试时请求授权';
  if (value === 'denied')
    return byOS({
      macos: '请在「系统设置 → 通知 → RepoSwell」中允许通知。',
      windows: '请在「设置 → 系统 → 通知」中允许 RepoSwell 通知。',
      linux: '请在桌面环境的通知设置中允许 RepoSwell 通知。',
    });
  return byOS({
    macos: '无法读取系统权限，请使用已打包的 App。',
    windows: '无法读取系统通知权限，请检查系统通知设置。',
    linux: '无法读取系统通知权限，请检查系统通知设置。',
  });
}
const kinds = {
  release: ['Rocket', '新版本'],
  push: ['GitBranch', '代码推送'],
  archive: ['Archive', '项目归档'],
  hot: ['TrendingUp', '热门项目'],
};
const time = (s) =>
  new Date(s * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
function day(s) {
  const d = new Date(s * 1000),
    today = new Date(),
    yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return '今天';
  if (d.toDateString() === yesterday.toDateString()) return '昨天';
  return d.toLocaleDateString('zh-CN', {
    year: d.getFullYear() !== today.getFullYear() ? 'numeric' : undefined,
    month: 'long',
    day: 'numeric',
  });
}

export function createNotifications({ invoke, go, open, track, listen }) {
  let state,
    seq = 0,
    pending = false;
  const bell = small('Bell', '消息中心', () => go('inbox'), 'icon bell');
  const badge = el('span', 'bell-badge');
  badge.hidden = true;
  bell.append(badge);
  // Only update live status, not editable controls. Hidden tabs remain subscribed
  // until explicitly closed; switching tabs does not issue another IPC request.
  const views = new Set();
  function observe(root, paint) {
    views.add(paint);
    root.dispose = () => views.delete(paint);
    paint();
  }
  function sync() {
    if (!state) return;
    badge.hidden = !state.unread;
    badge.textContent = state.unread > 99 ? '99+' : String(state.unread);
    bell.setAttribute('aria-label', state.unread ? `消息中心，${state.unread} 条未读` : '消息中心');
    for (const paint of views) paint();
  }
  async function refresh() {
    const id = ++seq;
    const latest = await invoke('notification_state');
    if (id !== seq && state) return;
    state = latest;
    sync();
  }
  async function activate() {
    if (await invoke('take_notice_open')) go('inbox');
  }
  async function start() {
    await listen('notice-change', () => refresh().catch(toast));
    await listen('notice-open', () => activate().catch(toast));
    await refresh().catch(toast);
    await activate();
  }
  async function check() {
    if (pending || state?.busy || !state?.options.enabled) return;
    pending = true;
    sync();
    try {
      await invoke('check_notifications');
    } finally {
      pending = false;
      sync();
      await refresh();
    }
  }
  function statusControls() {
    const action = act('RefreshCw', '立即检查', check, 'action watch-check');
    const status = el('span', 'watch-status');
    const notes = div('watch-notes');
    status.setAttribute('role', 'status');
    function update() {
      if (!state) return;
      const { options, report: r } = state,
        busy = pending || state.busy;
      action.disabled = busy || !options.enabled;
      action.replaceChildren(icon(busy ? 'LoaderCircle' : 'RefreshCw', 14), busy ? '检查中' : '立即检查');
      status.textContent = !options.enabled
        ? '自动检查已关闭'
        : busy
          ? '正在检查动态…'
          : !r.at
            ? '首次检查仅记录当前状态'
            : `上次检查 ${day(r.at)} ${time(r.at)}`;
      status.title = r.at
        ? `已检查 ${r.checked}/${r.total} 个关注项目 · 新增 ${r.added} 条 · 失败 ${r.failed} 个`
        : '';
      notes.textContent = options.enabled ? r.notes.join(' · ') : '';
    }
    return { action, status, notes, update };
  }
  function settings(hasToken, dirty) {
    const wrapper = div('watch-panel');
    let closed = false;
    wrapper.dispose = () => {
      closed = true;
    };
    async function render() {
      if (!state) await refresh();
      if (closed) return;
      const options = { ...state.options },
        inputs = {};
      const controls = statusControls();
      const closeToTray = byOS({ macos: false, windows: true, linux: false });
      function toggle(key, label, sw = false) {
        const input = el('input');
        input.type = 'checkbox';
        input.checked = options[key];
        input.dataset.option = key;
        inputs[key] = input;
        if (sw) input.setAttribute('role', 'switch');
        return el('label', sw ? 'toggle setting-switch' : 'toggle', input, label);
      }
      const threshold = el('input');
      threshold.type = 'number';
      threshold.min = '10';
      threshold.max = '1000000';
      threshold.value = String(options.threshold);
      threshold.setAttribute('aria-label', '日榜新增星数阈值');
      const frequency = el('select');
      frequency.setAttribute('aria-label', '自动检查间隔');
      for (const n of [1, 3, 6, 12, 24]) frequency.append(new Option(`每 ${n} 小时`, String(n)));
      frequency.value = String(options.hours);
      const permission = el('span', 'permission');
      let authSeq = 0;
      async function request(ask) {
        const id = ++authSeq;
        const value = await invoke('notification_permission', { ask });
        if (id === authSeq) {
          permission.textContent = permissionText(value);
          permission.dataset.state = value;
        }
        return value === 'allowed';
      }
      const test = btn('link', '发送测试通知', async () => {
        test.disabled = true;
        try {
          if (!(await request(true)) || closed) return;
          await invoke('test_notification', { sound: inputs.sound.checked });
          toast(byOS({ macos: '测试通知已提交给 macOS', windows: '测试通知已提交', linux: '测试通知已提交' }));
        } finally {
          update();
        }
      });
      const values = () => ({
        ...Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.checked])),
        hours: Number(frequency.value),
        threshold: Number(threshold.value),
      });
      let saving = false;
      const save = btn('primary', '保存提醒设置', async () => {
        const next = values();
        if (!next.enabled || !next.hot) {
          next.threshold = options.threshold;
          threshold.value = String(next.threshold);
        }
        if (!threshold.value || !threshold.checkValidity())
          return toast('新增星数请输入 10–1,000,000 之间的整数');
        if (
          next.enabled &&
          !next.hot &&
          (!(next.saved || next.stars) || !(next.pushes || next.archived || next.releases))
        )
          return toast('请选择关注来源和动态，或开启热门项目提醒');
        wrapper.saving = saving = true;
        update();
        try {
          const blocked = next.enabled && next.system && !(await request(true));
          if (closed) return;
          if (blocked) {
            next.system = false;
            inputs.system.checked = false;
          }
          await invoke('save_notifications', { options: next });
          Object.assign(options, next);
          await refresh();
          toast(blocked ? '系统未授权，仍可在消息中心查看' : '提醒设置已保存');
        } finally {
          wrapper.saving = saving = false;
          update();
        }
      });
      const line = (label, ...children) =>
        div('watch-line', el('span', 'setting-label', label), div('setting-controls', children));
      const group = (label, ...rows) => div('pref-section', el('h3', '', label), div('pref-group', rows));
      const tokenNote = el('small', '', '未配置 GitHub Token，不检查 GitHub 标星。');
      wrapper.updateToken = (ok) => (tokenNote.hidden = ok);
      wrapper.updateToken(hasToken);
      wrapper.replaceChildren(
        div('settings-toolbar', controls.status, space(), controls.action),
        controls.notes,
        div(
          'pref-group',
          div('watch-line master', toggle('enabled', '自动检查项目动态', true), space(), frequency),
          closeToTray
            ? div(
                'watch-line master',
                el('span', 'setting-label', '关闭窗口时最小化到托盘'),
                space(),
                muted('托盘菜单「退出 RepoSwell」才真正退出'),
              )
            : div(
                'watch-line master',
                toggle('background', '关闭窗口后继续检查', true),
                space(),
                muted(
                  byOS({
                    macos: '⌘Q 完全退出',
                    windows: '退出请在托盘菜单选择「退出」',
                    linux: '退出请在托盘菜单选择「退出」',
                  }),
                ),
              ),
        ),
        group(
          '关注项目',
          line('来源', toggle('saved', '我的收藏'), toggle('stars', 'GitHub 标星'), tokenNote),
          line(
            '动态',
            toggle('releases', '新正式版'),
            toggle('archived', '项目归档（仅 GitHub）'),
            toggle('pushes', '代码推送'),
          ),
        ),
        group(
          '热门项目',
          div(
            'watch-line master',
            toggle('hot', 'GitHub 日榜', true),
            space(),
            el('label', 'watch-inline', '当日新增 ≥', threshold, '星'),
          ),
        ),
        group(
          '通知方式',
          div(
            'watch-line master',
            toggle('system', byOS({ macos: 'macOS 系统通知', windows: '系统通知', linux: '系统通知' }), true),
            space(),
            permission,
          ),
          div('watch-line master', toggle('sound', '提示音'), space(), test),
        ),
        div('actions', muted('系统通知可能在锁屏上显示仓库名与版本号。'), space(), save),
      );
      function update() {
        const enabled = inputs.enabled.checked;
        for (const [key, input] of Object.entries(inputs))
          input.disabled = saving || (key !== 'enabled' && !enabled);
        for (const key of ['releases', 'archived', 'pushes'])
          inputs[key].disabled = saving || !enabled || (!inputs.saved.checked && !inputs.stars.checked);
        threshold.disabled = saving || !enabled || !inputs.hot.checked;
        frequency.disabled = saving || !enabled;
        inputs.sound.disabled = test.disabled = saving || !enabled || !inputs.system.checked;
        const changed = Object.entries(values()).some(([k, v]) => options[k] !== v);
        dirty(changed);
        save.disabled = saving || !changed;
      }
      wrapper.oninput = wrapper.onchange = update;
      update();
      observe(wrapper, controls.update);
      const dispose = wrapper.dispose;
      wrapper.dispose = () => {
        closed = true;
        dispose();
      };
      request(false).catch(() => (permission.textContent = permissionText('unavailable')));
    }
    render().catch((e) => wrapper.replaceChildren(muted(String(e)), btn('link', '重试', render)));
    return wrapper;
  }
  function inbox() {
    const p = div('surface inbox-page');
    const controls = statusControls();
    let unread = false,
      kind = 'all',
      lastItems,
      selected,
      limit = PAGE_SIZE;
    const settings = () => go('settings').view.section('watch');
    const filters = div('seg');
    const category = el('select', 'notice-kind');
    category.setAttribute('aria-label', '动态类型');
    category.append(new Option('全部类型', 'all'));
    for (const [key, [, label]] of Object.entries(kinds)) category.append(new Option(label, key));
    const rows = div('notice-rows');
    const pager = createPager(() => {
      limit += PAGE_SIZE;
      paint(true);
    });
    let anchor;
    function capture() {
      const scroll = document.querySelector('#scroll');
      if (!p.isConnected || !scroll.scrollTop) return null;
      const start = scroll.getBoundingClientRect().top;
      const first = [...rows.children].find((n) => n.dataset.id && n.getBoundingClientRect().bottom > start);
      return first && { id: first.dataset.id, offset: first.getBoundingClientRect().top - start };
    }
    function restore() {
      if (!anchor || !p.isConnected) return;
      const scroll = document.querySelector('#scroll');
      const first = [...rows.children].find((n) => n.dataset.id === anchor.id);
      if (first)
        scroll.scrollTop +=
          first.getBoundingClientRect().top - scroll.getBoundingClientRect().top - anchor.offset;
      anchor = null;
    }
    p.suspend = () => {
      anchor = capture();
    };
    p.resume = restore;
    async function mark(id) {
      await invoke('mark_notices', { id });
      await refresh();
    }
    const all = act(
      'Check',
      '全部已读',
      async () => {
        all.disabled = true;
        try {
          await mark(null);
        } finally {
          all.disabled = !state?.unread;
        }
      },
      'link mark-all',
    );
    const reset = () => {
      limit = PAGE_SIZE;
      document.querySelector('#scroll').scrollTop = 0;
      paint(true);
    };
    category.onchange = () => {
      kind = category.value;
      reset();
    };
    const modes = [
      btn(
        'on',
        '显示全部',
        () => {
          unread = false;
          reset();
        },
        '全部',
      ),
      btn(
        '',
        '只看未读',
        () => {
          unread = true;
          reset();
        },
        '未读',
      ),
    ];
    const count = el('span', 'inbox-count');
    modes[1].append(count);
    filters.append(...modes);
    p.append(
      head('消息中心', small('SlidersHorizontal', '管理提醒', settings), controls.action),
      div('inbox-tools', filters, category, space(), all),
      controls.notes,
      rows,
      pager.node,
      div('inbox-footer', controls.status),
    );
    function paint(force = false) {
      if (!state) {
        rows.replaceChildren(empty('暂时无法读取消息', btn('action', '重试', refresh), 'Bell'));
        pager.update(0, 0);
        return;
      }
      controls.update();
      all.disabled = !state.unread;
      count.textContent = String(state.unread);
      modes.forEach((b, i) => {
        b.classList.toggle('on', !!i === unread);
        b.setAttribute('aria-pressed', String(!!i === unread));
      });
      if (!force && state.items === lastItems) return;
      if (p.isConnected) anchor = force ? null : capture();
      lastItems = state.items;
      const list = state.items
        .filter((n) => (!unread || !n.seen) && (kind === 'all' || kind === n.kind))
        .sort((a, b) => b.created - a.created || b.id - a.id);
      const focused = rows.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      const nodes = [];
      if (!list.length) {
        const disabled = !state.options.enabled && !state.items.length;
        nodes.push(
          empty(
            disabled ? '开启提醒后，项目动态会出现在这里' : unread ? '没有未读消息' : '暂无相关动态',
            disabled ? btn('action', '开启动态提醒', settings) : null,
            'Bell',
          ),
        );
      }
      let lastDay;
      for (const item of list.slice(0, limit)) {
        const date = day(item.created);
        if (date !== lastDay) {
          nodes.push(el('h3', 'notice-day', date));
          lastDay = date;
        }
        const [glyph, label] = kinds[item.kind] || ['Bell', '项目动态'];
        const [owner, name] = slug(item.name).split('/');
        const row = btn(
          `notice-item ${item.seen ? '' : 'new'}`,
          `${repoLabel(item.name)} · ${label}`,
          () => {
            selected = item.id;
            rows.querySelector('.selected')?.classList.remove('selected');
            row.classList.add('selected');
            if (!item.seen) void mark(item.id).catch(toast);
            track('notice_open');
            open(item);
          },
          div(`notice-glyph kind-${item.kind}`, icon(glyph, 18)),
          div(
            'notice-body',
            div(
              'notice-title',
              el('strong', '', name || owner),
              name && muted(owner),
              platformBadge(item.name),
            ),
            el('p', '', item.detail),
          ),
          div('notice-meta', el('time', '', time(item.created)), el('small', '', label)),
        );
        row.dataset.id = item.id;
        row.classList.toggle('selected', item.id === selected);
        nodes.push(row);
      }
      rows.replaceChildren(...nodes);
      pager.update(Math.min(limit, list.length), list.length);
      if (focused) [...rows.children].find((n) => n.dataset.id === focused)?.focus({ preventScroll: true });
      restore();
    }
    observe(p, paint);
    const dispose = p.dispose;
    p.dispose = () => {
      dispose();
      pager.disconnect();
    };
    return p;
  }
  return { start, settings, inbox, bell };
}
