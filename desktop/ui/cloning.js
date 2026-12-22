import { btn, div, el, icon, small, toast } from './elements.js';
import { badge, repoLabel, slug } from './platform.js';

const stages = {
  preparing: '正在连接',
  counting: '统计对象',
  compressing: '压缩对象',
  receiving: '接收对象',
  resolving: '解析差异',
  checkout: '检出文件',
  saving: '正在保存',
};
const order = Object.keys(stages);
const live = (task) => task?.phase === 'running';
const cancellable = (task) => live(task) && !task.cancel && task.stage !== 'saving';
// Native messages are short and static. Never echo paths, Git output or URLs.
const safe = (s, fallback) =>
  typeof s === 'string' && s.length <= 160 && /[\u4e00-\u9fff]/.test(s) && !/[\\/\r\n]/.test(s)
    ? s
    : fallback;

export function createClones({ invoke, nextId, listen, taskCenter }) {
  // Git clones a branch, not the revision of the snapshot being read. Keep one
  // row per platform/repo/branch; each attempt has a distinct IPC job ID.
  const tasks = new Map();
  const running = new Map();
  const finished = new Set();
  let picking = false;
  taskCenter.register('clone', () =>
    [...tasks.values()]
      .filter(live)
      .map((task) => ({
        id: `clone:${task.job}`,
        title: `克隆 ${repoLabel(task.name)}`,
        detail: task.branch,
        icon: 'GitFork',
        state: task.cancel ? 'cancelling' : task.stage === 'saving' ? 'saving' : 'running',
        message: task.message,
        progress: Number.isFinite(task.percent) ? task.percent : null,
        actions: cancellable(task)
          ? [{ action: 'cancel', label: '取消克隆', run: () => cancel(task) }]
          : [],
      })),
  );
  const menu = el('details', 'menu clone-menu');
  const summary = el('summary', 'icon', icon('ArrowDownToLine'));
  const heading = el('b');
  const clear = btn('link clone-clear', '清除已结束的克隆任务', clearFinished, '清除已结束');
  const list = div('clone-task-list');
  const panel = div('popup clone-task-panel', div('clone-task-heading', heading, clear), list);
  menu.append(summary, panel);
  menu.hidden = true;
  summary.title = '克隆任务';
  summary.setAttribute('aria-label', '克隆任务');
  menu.ontoggle = () => {
    if (menu.open)
      for (const other of document.querySelectorAll('.menu[open]')) if (other !== menu) other.open = false;
  };

  function syncMenu() {
    if (!tasks.size) menu.open = false;
    menu.hidden = !tasks.size;
    menu.classList.toggle('busy', !!running.size);
    heading.textContent = running.size ? `克隆任务 · ${running.size} 个进行中` : '克隆任务';
    clear.hidden = !finished.size;
    clear.disabled = picking;
  }
  function remove(key) {
    tasks.get(key).row.remove();
    tasks.delete(key);
    finished.delete(key);
  }
  function clearFinished() {
    for (const key of finished) remove(key);
    syncMenu();
    syncProject();
    if (!menu.hidden) summary.focus({ preventScroll: true });
  }

  // Project and popover share the same controls. Build once, then only update
  // the stage, bar and action state; never move a focused row during progress.
  function statusFor(key, inline) {
    const stage = el('span', 'clone-task-stage');
    stage.setAttribute('role', 'status');
    const percent = el('span', 'clone-task-percent');
    const fill = div('clone-progress-fill');
    const bar = div('clone-progress-line', fill);
    bar.setAttribute('role', 'progressbar');
    const stop = small(
      'X',
      '取消克隆',
      () => cancel(tasks.get(key)),
      inline ? 'icon clone-cancel' : 'icon clone-panel-cancel',
    );
    const retry = btn(
      'link clone-retry',
      '重试克隆',
      () => {
        const current = tasks.get(key);
        if (current) return start(current);
      },
      '重试',
    );
    const node = div(inline ? 'clone-state clone-status' : 'clone-state', stage, bar, percent, stop, retry);
    node.sync = () => {
      const task = tasks.get(key);
      node.hidden = !task;
      if (!task) return;
      const active = live(task);
      const showBar = active && !task.cancel && task.stage !== 'saving';
      const known = showBar && task.percent != null;
      const label =
        task.cancel === 'finishing'
          ? '正在收尾'
          : task.cancel
            ? '正在取消…'
            : task.cancelError
              ? `${task.message} · 取消未送达`
              : task.message;
      if (stage.textContent !== label) {
        stage.textContent = label;
        stage.title = label;
        bar.setAttribute('aria-label', label);
      }
      node.dataset.phase = task.phase;
      bar.hidden = !showBar;
      bar.classList.toggle('unknown', showBar && !known);
      if (known) {
        bar.setAttribute('aria-valuenow', task.percent);
        fill.style.transform = `scaleX(${task.percent / 100})`;
      } else {
        bar.removeAttribute('aria-valuenow');
        fill.style.removeProperty('transform');
      }
      const amount = known ? `${task.percent}%` : '';
      if (percent.textContent !== amount) percent.textContent = amount;
      percent.hidden = !known;
      stop.hidden = !cancellable(task);
      retry.hidden = task.phase !== 'cancelled' && task.phase !== 'error';
      retry.disabled = picking;
    };
    return node;
  }

  function createRow({ key, name, branch }) {
    const title = el('b', 'clone-task-name', slug(name));
    title.title = repoLabel(name);
    const ref = el('span', 'clone-task-branch', branch);
    ref.title = branch;
    const row = div(
      'clone-task-row',
      div('clone-task-row-head', title, badge(name), icon('GitBranch', 13), ref),
      statusFor(key, false),
    );
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', `${repoLabel(name)} · ${branch}`);
    list.prepend(row);
    return row;
  }
  function syncProject(key) {
    document.querySelector('#content .clone-action')?.sync(key);
  }
  function paint(task) {
    task.row.querySelector('.clone-state').sync();
    syncProject(task.key);
    taskCenter.changed();
  }
  function setPicking(value) {
    picking = value;
    clear.disabled = value;
    for (const button of list.querySelectorAll('.clone-retry')) button.disabled = value;
    syncProject();
  }
  async function start({ name, branch, key }) {
    if (picking || live(tasks.get(key))) return;
    setPicking(true);
    let folder;
    try {
      folder = await invoke('pick_clone_dir');
    } catch (error) {
      if (!/cancel|取消|无界面|不可用|not available|no gui/i.test(String(error))) toast('无法选择克隆目录');
      return;
    } finally {
      setPicking(false);
    }
    if (!folder) return;
    const job = nextId();
    const task = {
      key,
      name,
      branch,
      job,
      phase: 'running',
      stage: 'preparing',
      message: stages.preparing,
      percent: null,
      row: tasks.get(key)?.row || createRow({ key, name, branch }),
    };
    tasks.set(key, task);
    running.set(job, task);
    finished.delete(key);
    syncMenu();
    paint(task);
    try {
      // Only this call receives the selected parent. Never retain the result path.
      const result = await invoke('clone_repo', { name, branch, folder, job });
      const leaf = result?.folder;
      task.phase = 'done';
      task.message = leaf && !/[\\/\r\n]/.test(leaf) ? `已克隆到 ${leaf}` : '克隆完成';
    } catch (error) {
      const reason = error?.message || error;
      task.phase = reason === '克隆已取消' ? 'cancelled' : 'error';
      task.message = task.phase === 'cancelled' ? '已取消' : safe(reason, '克隆失败，请重试');
    }
    task.cancel = null;
    task.cancelError = false;
    running.delete(job);
    finished.add(key);
    // Bound history even when the user never clears it. Never evict an active job.
    if (finished.size > 12) {
      remove(finished.values().next().value);
      syncProject();
    }
    syncMenu();
    paint(task);
  }
  async function cancel(task) {
    if (!cancellable(task)) return;
    task.cancelError = false;
    task.cancel = 'pending';
    paint(task);
    try {
      const accepted = await invoke('cancel_clone', { job: task.job });
      if (!live(task) || task.stage === 'saving') return;
      // Only clone_repo can settle the task, even if cancellation was accepted.
      task.cancel = accepted ? 'accepted' : 'finishing';
    } catch {
      if (!live(task) || task.stage === 'saving') return;
      task.cancel = null;
      task.cancelError = true;
    }
    paint(task);
  }
  function progress({ job, stage, message, percent }) {
    const task = running.get(job);
    if (!task || !Object.hasOwn(stages, stage) || order.indexOf(stage) < order.indexOf(task.stage)) return;
    const value = Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : null;
    if (stage === task.stage && task.percent != null && (value == null || value <= task.percent)) return;
    if (stage === 'saving') {
      task.cancel = null;
      task.cancelError = false;
    }
    task.stage = stage;
    task.message = safe(message, stages[stage]);
    task.percent = value;
    paint(task);
  }
  function controls({ name, data }) {
    const branch = data.branch || 'main';
    const key = JSON.stringify([name.toLowerCase(), branch]);
    const button = small(
      'GitFork',
      `克隆 ${repoLabel(name)} · ${branch}`,
      () => start({ key, name, branch }),
      'icon clone-action',
    );
    const status = statusFor(key, true);
    button.sync = (changedKey) => {
      if (changedKey && changedKey !== key) return;
      button.disabled = picking || live(tasks.get(key));
      status.sync();
    };
    button.sync();
    return { button, status };
  }
  const attach = () => listen('clone-progress', ({ payload }) => progress(payload));
  return { controls, attach, toggle: menu, syncProject };
}
