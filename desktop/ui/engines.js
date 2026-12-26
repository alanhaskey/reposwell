import { btn, div, el, icon, space, small, toast } from './elements.js';

const ENGINES = {
  dsh: { name: 'DSH', status: 'dsh_status' },
  codex: { name: 'Codex', status: 'codex_status' },
};

const PHASE_STATES = {
  resolving: 'running',
  downloading: 'running',
  extracting: 'extracting',
  installing: 'installing',
  verifying: 'verifying',
  activating: 'saving',
};

// Engine installation is intentionally explicit: nothing is downloaded until
// the user clicks the install button. Managed installs live under app data and
// never touch the user's global npm prefix.
export function createEngines({ invoke, listen, nextId, taskCenter, onActivated }) {
  const state = {
    status: {},
    loading: {},
    error: {},
    installs: new Map(),
    listeners: new Set(),
    attached: false,
  };

  taskCenter.register('engine', () =>
    [...state.installs.values()].map((task) => {
      const name = ENGINES[task.engine]?.name || task.engine;
      const progress =
        task.total > 0 && ['starting', 'resolving', 'downloading'].includes(task.phase)
          ? Math.min(100, Math.floor((task.received * 100) / task.total))
          : null;
      return {
        id: `engine:${task.job}`,
        title: `安装 ${name} 引擎`,
        detail: '下载到应用数据目录',
        icon: 'ArrowDownToLine',
        state: task.cancel ? 'cancelling' : PHASE_STATES[task.phase] || 'running',
        message: task.message || `正在安装 ${name}…`,
        progress,
        actions: task.cancel
          ? []
          : [{ action: 'cancel', label: '取消安装', run: () => cancel(task.job) }],
      };
    }),
  );

  function changed() {
    taskCenter.changed();
    for (const listener of [...state.listeners]) {
      try {
        listener();
      } catch {}
    }
  }

  async function attach() {
    if (state.attached) return;
    state.attached = true;
    await listen('engine-progress', ({ payload }) => progressEvent(payload));
  }

  function progressEvent(payload) {
    if (!payload || typeof payload.job !== 'number') return;
    const task = state.installs.get(payload.job);
    if (!task || task.engine !== payload.engine || task.cancel) return;
    if (typeof payload.phase === 'string') task.phase = payload.phase;
    if (typeof payload.message === 'string' && payload.message) task.message = payload.message;
    if (Number.isFinite(payload.received)) task.received = payload.received;
    if (Number.isFinite(payload.total) && payload.total > 0) task.total = payload.total;
    changed();
  }

  async function refresh(engine) {
    const meta = ENGINES[engine];
    if (!meta || state.loading[engine]) return;
    state.loading[engine] = true;
    state.error[engine] = null;
    changed();
    try {
      state.status[engine] = await invoke(meta.status);
    } catch (error) {
      state.error[engine] = String(error);
    } finally {
      state.loading[engine] = false;
      changed();
    }
  }

  async function install(engine) {
    const meta = ENGINES[engine];
    if (!meta || [...state.installs.values()].some((task) => task.engine === engine)) return null;
    const job = nextId();
    state.installs.set(job, {
      engine,
      job,
      phase: 'starting',
      message: `准备安装 ${meta.name}…`,
      received: 0,
      total: 0,
      cancel: false,
    });
    state.error[engine] = null;
    changed();
    try {
      const result = await invoke('engine_install', { engine, job });
      await refresh(engine);
      onActivated?.(engine, result);
      return result;
    } catch (error) {
      const message = String(error);
      if (!/取消/.test(message)) {
        state.error[engine] = message;
        toast(message);
      }
      return null;
    } finally {
      state.installs.delete(job);
      changed();
    }
  }

  async function cancel(job) {
    const task = state.installs.get(job);
    if (!task || task.cancel) return;
    task.cancel = true;
    task.message = `正在取消安装 ${ENGINES[task.engine]?.name || ''}…`;
    changed();
    try {
      await invoke('engine_install_cancel', { job });
    } catch (error) {
      task.cancel = false;
      task.message = `取消失败：${String(error)}`;
      changed();
      toast(String(error));
    }
  }

  // A compact status + install control reused by Settings and the onboarding
  // guide. It stays live while an install runs and while task progress arrives.
  function controls(engine) {
    const meta = ENGINES[engine];
    const status = el('small', 'dsh-state', '正在检测…');
    status.setAttribute('role', 'status');
    const installButton = btn(
      'link engine-install',
      `一键安装 ${meta.name}`,
      () => install(engine),
      icon('ArrowDownToLine', 14),
      '一键安装',
    );
    installButton.dataset.engine = engine;
    installButton.title = `一键安装 ${meta.name}（下载到应用数据目录并启用）`;
    const retry = small(
      'RefreshCw',
      `重新检测 ${meta.name}`,
      () => refresh(engine),
      'icon mini engine-refresh',
    );
    retry.dataset.engine = engine;
    const node = div('engine-controls', status, space(), retry, installButton);
    node.dataset.engine = engine;
    function paint() {
      const active = [...state.installs.values()].find((task) => task.engine === engine);
      if (active) {
        status.replaceChildren(
          icon('LoaderCircle', 13),
          active.message || `正在安装 ${meta.name}…`,
        );
        status.title = '';
        status.classList.remove('caution');
        installButton.hidden = retry.hidden = true;
        node.classList.add('busy');
        return;
      }
      node.classList.remove('busy');
      if (state.loading[engine]) {
        status.replaceChildren(icon('LoaderCircle', 13), `正在检测 ${meta.name}…`);
        status.title = '';
        status.classList.remove('caution');
        installButton.hidden = retry.hidden = true;
        return;
      }
      if (state.error[engine]) {
        status.textContent = state.error[engine];
        status.title = '';
        status.classList.add('caution');
        installButton.hidden = retry.hidden = false;
        return;
      }
      const result = state.status[engine];
      if (result?.available) {
        status.textContent = `已检测到 ${result.label}`;
        status.title = result.path || '';
        status.classList.remove('caution');
        installButton.hidden = true;
        retry.hidden = false;
      } else {
        status.textContent = result?.message || `未找到 ${meta.name}`;
        status.title = '';
        status.classList.add('caution');
        installButton.hidden = retry.hidden = false;
      }
    }
    state.listeners.add(paint);
    paint();
    if (!state.loading[engine]) void refresh(engine);
    return node;
  }

  return { attach, refresh, install, cancel, controls, state };
}
