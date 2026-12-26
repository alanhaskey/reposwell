import { btn, div, el, head, icon, muted, small, space, toast } from './elements.js';
import { byOS } from './os.js';

const taskOrder = { clone: 0, engine: 1.5, download: 1, update: 2, translate: 3, research: 4 };
const taskState = {
  running: '进行中',
  paused: '已暂停',
  saving: '正在保存',
  cancelling: '正在取消',
  extracting: '正在解压',
  installing: '正在安装',
  verifying: '正在校验',
};

// Modules publish read-only snapshots of their in-flight work. The page itself
// never owns task state, so switching tabs cannot lose a running task.
export function createTaskCenter() {
  const providers = new Map();
  const listeners = new Set();
  return {
    register(kind, read) {
      providers.set(kind, read);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    changed() {
      for (const fn of [...listeners]) fn();
    },
    list() {
      const tasks = [];
      for (const [kind, read] of providers) {
        try {
          for (const task of read() || []) if (task) tasks.push({ ...task, kind: task.kind || kind });
        } catch {}
      }
      return tasks.sort((a, b) => (taskOrder[a.kind] ?? 99) - (taskOrder[b.kind] ?? 99));
    },
  };
}

function size(n) {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(1)} GB`;
}

function taskRow(task) {
  const percent = Number.isFinite(task.progress)
    ? Math.max(0, Math.min(100, Math.round(task.progress)))
    : null;
  const main = div(
    'task-main',
    div(
      'task-title',
      el('strong', '', task.title),
      task.detail && muted(task.detail),
      space(),
      el('span', `task-state ${task.state}`, taskState[task.state] || task.state),
    ),
  );
  if (task.message) main.append(el('p', 'task-message', task.message));
  if (percent != null) {
    const fill = el('i');
    fill.style.width = `${percent}%`;
    const bar = div('task-progress', fill);
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', `${task.title} 进度`);
    bar.setAttribute('aria-valuenow', String(percent));
    main.append(div('task-progress-line', bar, muted(`${percent}%`)));
  }
  const actions = div(
    'task-actions',
    (task.actions || []).map((action) => {
      const node = btn('action task-action', action.label, action.run);
      if (action.action) node.dataset.taskAction = action.action;
      return node;
    }),
  );
  const row = div('task-row', icon(task.icon || 'Activity', 18), main, actions);
  row.dataset.kind = task.kind;
  row.dataset.state = task.state;
  return row;
}

export function taskCenterPage({ hub }) {
  const root = div('surface maintenance');
  const taskCount = el('span', 'muted task-count');
  const taskList = div('task-list');
  const taskPanel = div(
    'panel task-panel',
    el('h3', '', icon('Activity', 18), '后台任务', taskCount),
    taskList,
  );

  root.append(
    head(
      '任务中心',
      small('RefreshCw', '刷新任务', () => paintTasks()),
    ),
    taskPanel,
  );

  function paintTasks() {
    const tasks = hub.list();
    taskCount.textContent = tasks.length ? `${tasks.length} 项进行中` : '';
    if (!tasks.length) {
      taskList.replaceChildren(
        div('task-empty', icon('CircleCheck', 26), muted('当前没有后台任务')),
      );
      return;
    }
    taskList.replaceChildren(...tasks.map(taskRow));
  }
  root.refreshList = paintTasks;
  paintTasks();
  return root;
}

function storageIconButton(name, label, confirm, action, cls = 'icon') {
  let armed = false,
    timer;
  const reset = () => {
    armed = false;
    clearTimeout(timer);
    if (!button.isConnected) return;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.classList.remove('confirming');
  };
  const button = btn(
    cls,
    label,
    async () => {
      if (confirm && !armed) {
        armed = true;
        button.title = confirm;
        button.setAttribute('aria-label', confirm);
        button.classList.add('confirming');
        timer = setTimeout(reset, 5000);
        return;
      }
      reset();
      button.disabled = true;
      try {
        await action();
      } finally {
        button.disabled = false;
      }
    },
    icon(name, 15),
  );
  return button;
}

export function storageSettings({ invoke, onConversationsCleared }) {
  const root = div('pref-section storage-settings');
  const cacheCount = el('strong', '', '—');
  const cacheBytes = el('span', 'muted', '');
  const threadCount = el('strong', '', '—');
  const threadBytes = el('span', 'muted', '');
  const databaseBytes = el('strong', '', '—');
  const backupCount = el('strong', '', '—');
  const backupKeep = el('span', 'muted', '');
  const cacheError = div('storage-error');
  const backupList = div('backup-list');
  const backupDir = el('code', 'backup-dir', '—');
  const clearCache = storageIconButton(
    'Trash2',
    '清空可重建缓存',
    '确认清空可重建缓存',
    async () => {
      applyStorage(await invoke('clear_cache'));
      toast('已清空可重建缓存');
    },
    'icon storage-clear',
  );
  const clearThreads = storageIconButton(
    'Trash2',
    '清空问项目对话',
    '确认清空问项目对话',
    async () => {
      applyStorage(await invoke('clear_research_threads'));
      onConversationsCleared?.();
      toast('已清空问项目对话');
    },
    'icon storage-clear',
  );
  const backupNow = storageIconButton(
    'Archive',
    '立即备份',
    null,
    async () => {
      const next = await invoke('backup_now');
      applyStorage(next);
      toast(`已创建备份 ${next.file}`);
    },
    'icon primary',
  );

  root.append(
    div(
      'line storage-heading',
      el('h3', '', '存储与备份'),
      space(),
      small('RefreshCw', '刷新存储', () => loadStorage()),
    ),
    div(
      'storage-grid',
      div(
        'storage-card',
        div('storage-card-head', muted('可重建缓存'), clearCache),
        cacheCount,
        cacheBytes,
        cacheError,
      ),
      div(
        'storage-card',
        div('storage-card-head', muted('问项目对话'), clearThreads),
        threadCount,
        threadBytes,
      ),
      div('storage-card', muted('本机数据库'), databaseBytes, muted('desktop.sqlite3')),
      div('storage-card', muted('本地备份'), backupCount, backupKeep),
    ),
    div('backup-head', el('strong', '', '本地备份'), space(), backupNow),
    backupList,
    div(
      'backup-foot',
      el(
        'details',
        'pref-note storage-note',
        el('summary', '', icon('Info', 14), el('span', '', '存储说明')),
        div(
          'pref-note-body',
          el('p', '', '问项目对话会保留在本机，直到手动清空或在这里清空问项目对话。历史缓存可以重新获取。'),
          el(
            'p',
            '',
            byOS({
              macos:
                '最多保留 7 份备份；恢复前会自动备份当前数据。备份含已保存的问项目对话，但不含钥匙串凭据与窗口布局，也不影响收藏、解析历史、设置和统计。',
              windows:
                '最多保留 7 份备份；恢复前会自动备份当前数据。备份含已保存的问项目对话，但不含系统凭据与窗口布局，也不影响收藏、解析历史、设置和统计。',
              linux:
                '最多保留 7 份备份；恢复前会自动备份当前数据。备份含已保存的问项目对话，但不含系统凭据与窗口布局，也不影响收藏、解析历史、设置和统计。',
            }),
          ),
        ),
      ),
      space(),
      backupDir,
    ),
  );

  let storage = null,
    request = 0;
  function applyStorage(next) {
    storage = next;
    cacheCount.removeAttribute('title');
    cacheCount.textContent = `${storage.cacheEntries} 项`;
    cacheBytes.textContent = size(storage.cacheBytes);
    threadCount.textContent = `${storage.researchThreads ?? 0} 条`;
    threadBytes.textContent = size(storage.researchThreadBytes ?? 0);
    databaseBytes.textContent = size(storage.databaseBytes);
    backupCount.textContent = `${storage.backups.length} 份`;
    backupKeep.textContent = `最多保留 ${storage.backupKeep} 份`;
    backupDir.textContent = storage.backupDir;
    backupDir.title = storage.backupDir;
    cacheError.replaceChildren();
    if (!storage.backups.length) {
      backupList.replaceChildren(div('backup-empty', muted('还没有本地备份')));
      return;
    }
    backupList.replaceChildren(
      ...storage.backups.map((backup) => {
        const when = backup.at
          ? new Date(backup.at * 1000).toLocaleString('zh-CN', {
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })
          : '时间未知';
        return div(
          'backup-row',
          div('backup-main', el('strong', '', backup.name), muted(`${when} · ${size(backup.bytes)}`)),
          div(
            'backup-actions',
            storageIconButton(
              'RotateCcw',
              '恢复此备份',
              '确认恢复',
              async () => {
                await invoke('restore_backup', { file: backup.name });
                toast('已恢复备份，正在重新载入…');
                location.reload();
              },
              'icon backup-restore',
            ),
            storageIconButton(
              'Trash2',
              '删除此备份',
              '确认删除',
              async () => {
                applyStorage(await invoke('delete_backup', { file: backup.name }));
                toast(`已删除备份 ${backup.name}`);
              },
              'icon backup-delete',
            ),
          ),
        );
      }),
    );
  }
  async function loadStorage() {
    const id = ++request;
    if (!storage) {
      cacheCount.replaceChildren(icon('LoaderCircle', 15), '读取中…');
      cacheCount.title = '正在读取存储信息…';
      cacheBytes.textContent = '';
    }
    try {
      const next = await invoke('storage_overview');
      if (id === request) applyStorage(next);
    } catch (error) {
      if (id !== request) return;
      cacheError.replaceChildren(
        el('span', 'caution', String(error)),
        btn('link', '重试', loadStorage),
      );
    }
  }
  loadStorage();
  return root;
}
