import { btn, div, el, icon, muted, space, toast } from './elements.js';
import { byOS } from './os.js';

const SOURCE = 'alanhaskey/reposwell';
const PHASES = { downloading: 0, verifying: 1, saving: 2 };
const OPENED = '已打开更新安装包，请按系统提示完成更新';

function size(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(1)} GB`;
}
function checkedAtText(seconds) {
  if (!seconds) return '';
  return new Date(seconds * 1000).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
function phaseText(job) {
  if (job.phase === 'saving') return '正在保存更新包…';
  if (job.phase === 'verifying') return '正在校验更新包…';
  if (job.cancel) return '正在取消下载…';
  return job.connected ? '正在下载更新…' : '正在连接…';
}
function taskText(job) {
  if (job.phase === 'saving') return '正在保存更新包…';
  if (job.phase === 'verifying') return '正在校验更新包…';
  if (!job.connected) return '正在连接…';
  return job.total > 0 ? `${size(job.received)} / ${size(job.total)}` : `已接收 ${size(job.received)}`;
}
function guidanceText() {
  return byOS({
    macos: '先退出 RepoSwell，再打开 DMG 完成更新。',
    windows: '先退出 RepoSwell，再运行安装程序完成更新。',
    linux: '先退出 RepoSwell，再按发行方式完成更新。',
  });
}

export function createUpdates({
  nextId,
  invoke,
  listen,
  taskCenter,
  external,
  date,
  version,
  onAvailable,
}) {
  const state = {
    info: null,
    checking: false,
    checkError: null,
    downloaded: null,
    job: null,
    downloadError: null,
    cancelled: false,
    availableNotified: false,
  };
  let attached = false;
  let panel = null;
  let opening = false;
  let startupPromise = null;

  taskCenter.register('update', () => {
    const job = state.job;
    if (!job) return [];
    return [
      {
        id: `update:${job.id}`,
        title: `下载更新 ${job.version}`,
        detail: job.asset || '更新包',
        icon: 'ArrowDownToLine',
        state: job.cancel ? 'cancelling' : job.phase === 'saving' ? 'saving' : 'running',
        message: taskText(job),
        progress: job.total > 0 ? Math.min(100, Math.floor((job.received * 100) / job.total)) : null,
        actions:
          job.cancel || job.phase === 'saving'
            ? []
            : [{ action: 'cancel', label: '取消下载', run: () => cancel(job) }],
      },
    ];
  });

  async function attach() {
    if (attached) return;
    attached = true;
    await listen('update-progress', ({ payload }) => progress(payload));
  }

  function paint() {
    panel?.paint?.();
  }

  async function check(force = false) {
    if (state.checking) return;
    state.checking = true;
    state.checkError = null;
    paint();
    try {
      const info = await invoke('update_check', { force: !!force });
      state.info = info;
      state.downloaded = info?.downloaded || null;
      if (info?.available && !state.availableNotified) {
        state.availableNotified = true;
        try {
          onAvailable?.(info);
        } catch {}
      } else if (!info?.available) {
        state.availableNotified = false;
      }
      if (!state.job) {
        state.downloadError = null;
        state.cancelled = false;
      }
    } catch (error) {
      state.checkError = String(error);
    } finally {
      state.checking = false;
      paint();
    }
  }

  // Called once per app launch. A forced check makes "once per startup" a real
  // network check rather than a reuse of the 6-hour page cache. Failures stay
  // quiet here; opening the update tab can retry them.
  function startup() {
    if (!startupPromise) {
      startupPromise = check(true);
    }
    return startupPromise;
  }

  function open() {
    if (state.checking || state.job) return;
    void check(false);
  }

  async function start() {
    if (state.job) return;
    const info = state.info;
    const release = info?.release;
    const asset = release?.asset;
    if (!info?.available || !release || !asset) return;
    state.downloadError = null;
    state.cancelled = false;
    const job = {
      id: nextId(),
      version: release.version || info.latest,
      asset: asset.name || '更新包',
      size: asset.size || 0,
      phase: 'downloading',
      received: 0,
      total: 0,
      connected: false,
      cancel: null,
    };
    state.job = job;
    paint();
    taskCenter.changed();
    try {
      const result = await invoke('update_download', { version: job.version, job: job.id });
      if (state.job !== job) return;
      state.job = null;
      if (result) state.downloaded = result;
      state.downloadError = null;
      state.cancelled = false;
      paint();
    } catch (error) {
      if (state.job !== job) return;
      state.job = null;
      if (String(error) === '下载已取消') {
        state.cancelled = true;
        state.downloadError = null;
      } else {
        state.downloadError = String(error);
        state.cancelled = false;
        toast(state.downloadError);
      }
      paint();
    } finally {
      taskCenter.changed();
    }
  }

  async function cancel(job) {
    if (state.job !== job || job.cancel || job.phase === 'saving') return;
    job.cancel = 'pending';
    paint();
    taskCenter.changed();
    try {
      const accepted = await invoke('cancel_download', { job: job.id });
      if (state.job !== job) return;
      // Only the original update_download promise decides the outcome.
      job.cancel = accepted ? 'accepted' : 'finishing';
    } catch {
      if (state.job !== job) return;
      job.cancel = null;
      toast('取消请求未送达，请重试');
    }
    paint();
    taskCenter.changed();
  }

  function progress(payload) {
    const job = state.job;
    if (!job || !payload || payload.job !== job.id) return;
    const phase = payload.phase || 'downloading';
    if (!Object.hasOwn(PHASES, phase) || PHASES[phase] < PHASES[job.phase]) return;
    if (phase === job.phase && Number.isFinite(payload.received) && payload.received < job.received) return;
    if (Number.isSafeInteger(payload.received) && payload.received > job.received) job.received = payload.received;
    if (Number.isSafeInteger(payload.total) && payload.total > 0 && !job.total) job.total = payload.total;
    job.phase = phase;
    job.connected = true;
    panel?.paintProgress?.();
    taskCenter.changed();
  }

  async function openUpdate() {
    if (opening) return;
    opening = true;
    try {
      await invoke('update_open', {});
      toast(OPENED);
    } catch (error) {
      toast(String(error));
      // The backend removes a tampered/incomplete package and its record when
      // opening fails. Make "下载更新" available again and refresh the state.
      state.downloaded = null;
      state.downloadError = null;
      state.cancelled = false;
      paint();
      void check(false);
    } finally {
      opening = false;
    }
  }

  function settings() {
    const root = div('pref-section update-panel');
    root.setAttribute('aria-label', '软件更新');
    root.open = open;
    let refs = null;

    function refreshProgress() {
      const job = state.job;
      if (!refs || !job) return;
      const known = job.total > 0;
      const percent = known ? Math.min(100, Math.floor((job.received * 100) / job.total)) : 0;
      const fraction = known ? Math.min(1, job.received / job.total) : 0;
      if (refs.phase.textContent !== phaseText(job)) refs.phase.textContent = phaseText(job);
      refs.percent.textContent = known ? `${percent}%` : '';
      refs.percent.hidden = !known;
      refs.amount.textContent = known
        ? `${size(job.received)} / ${size(job.total)}`
        : `已接收 ${size(job.received)}`;
      refs.job.dataset.phase = job.phase;
      refs.bar.classList.toggle('unknown', !known);
      if (known) {
        refs.bar.setAttribute('aria-valuenow', String(percent));
        refs.fill.style.transform = `scaleX(${fraction})`;
      } else {
        refs.bar.removeAttribute('aria-valuenow');
        refs.fill.style.removeProperty('transform');
      }
      refs.bar.setAttribute('aria-valuetext', known ? `${percent}%` : `已接收 ${size(job.received)}`);
      const label = job.cancel ? '取消中…' : '取消下载';
      if (refs.cancelLabel.textContent !== label) refs.cancelLabel.textContent = label;
      refs.cancel.title = label;
      refs.cancel.setAttribute('aria-label', label);
      refs.cancel.disabled = !!job.cancel || job.phase === 'saving';
    }

    function errorRow(text, action, label) {
      return div(
        'update-error',
        icon('CircleAlert', 16),
        el('span', '', text),
        action ? btn('link update-retry', label || '重试', action) : null,
      );
    }

    function assetButton(retry) {
      return btn(
        retry ? 'action primary update-retry' : 'action primary update-download',
        retry ? '重试下载' : '下载更新',
        start,
        icon('ArrowDownToLine', 15),
        el('span', '', retry ? '重试下载' : '下载更新'),
      );
    }

    function releaseBlock(info) {
      const release = info.release || {};
      const minor = release.version || info.latest || '';
      const head = div(
        'update-release-head',
        el('strong', 'update-new-version', `发现新版本 ${minor}`),
        release.title && el('span', 'update-release-title', release.title),
        el('span', 'update-published', `发布时间：${date(release.publishedAt)}`),
      );
      const notes = el('details', 'pref-note update-notes');
      notes.open = true;
      notes.append(el('summary', '', icon('Info', 14), el('span', '', '更新说明')));
      const text = div('update-notes-text');
      text.textContent = typeof release.body === 'string' && release.body.trim() ? release.body : '此版本未提供更新说明';
      notes.append(text);
      return [head, notes];
    }

    function jobBlock(job) {
      const phase = el('span', 'update-phase');
      const percent = el('span', 'update-percent');
      const amount = el('span', 'update-amount');
      const cancelLabel = el('span', '', '取消下载');
      const cancelButton = btn(
        'action update-cancel',
        '取消下载',
        () => cancel(job),
        icon('X', 15),
        cancelLabel,
      );
      const fill = el('i');
      const bar = div('update-meter', fill);
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', '更新包下载进度');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      const row = div(
        'update-job',
        div(
          'update-job-head',
          icon('ArrowDownToLine', 16),
          el('b', '', `更新包 ${job.asset}`),
          space(),
          cancelButton,
        ),
        div('update-job-status', phase, space(), percent, amount),
        bar,
      );
      row.dataset.phase = job.phase;
      phase.setAttribute('role', 'status');
      phase.setAttribute('aria-live', 'polite');
      refs = { job: row, phase, percent, amount, bar, fill, cancel: cancelButton, cancelLabel };
    }

    function downloadedBlock(downloaded) {
      return [
        div(
          'update-downloaded',
          icon('CircleCheck', 18),
          div(
            'update-downloaded-main',
            el('strong', '', '已下载并通过校验'),
            muted(
              [downloaded.file, size(downloaded.size)].filter(Boolean).join(' · '),
            ),
          ),
          btn(
            'action primary update-open',
            '打开安装包',
            openUpdate,
            icon('ExternalLink', 15),
            el('span', '', '打开安装包'),
          ),
        ),
        div('update-guidance', icon('Info', 14), el('span', '', guidanceText())),
      ];
    }

    function infoBlock(info) {
      if (!info.available) {
        return [
          div(
            'update-latest',
            icon('CircleCheck', 19),
            el('strong', '', '已是最新版本'),
          ),
        ];
      }
      const release = info.release || {};
      const parts = releaseBlock(info);
      if (state.downloaded) {
        parts.push(...downloadedBlock(state.downloaded));
        return parts;
      }
      if (state.job) {
        jobBlock(state.job);
        parts.push(refs.job);
        return parts;
      }
      if (state.downloadError) parts.push(errorRow(`下载更新失败：${state.downloadError}`));
      if (state.cancelled) {
        parts.push(div('update-cancelled', icon('Info', 14), el('span', '', '已取消下载')));
      }
      const asset = release.asset;
      if (asset) {
        parts.push(
          div(
            'update-asset',
            icon('Archive', 17),
            div(
              'update-asset-main',
              el('b', '', asset.name || '更新包'),
              muted(`更新包大小：${size(asset.size) || '未知'}`),
            ),
            assetButton(!!state.downloadError),
          ),
        );
      } else {
        parts.push(
          div(
            'update-no-asset',
            icon('CircleAlert', 16),
            el('span', '', '当前平台没有匹配的更新包。'),
            release.url &&
              btn(
                'link update-release-link',
                '前往 Release 页面',
                () => external(release.url),
                icon('ArrowUpRight', 14),
                el('span', '', '前往 Release 页面'),
              ),
          ),
        );
      }
      return parts.filter(Boolean);
    }

    function build() {
      refs = null;
      const headerStatus = state.checking
        ? '正在检查更新…'
        : state.checkError
          ? '检查更新失败'
          : state.info?.checkedAt
            ? `最近检查：${checkedAtText(state.info.checkedAt)}${state.info.cached ? '（缓存）' : ''}`
            : '尚未检查更新';
      const status = el('span', `update-state${state.checkError ? ' caution' : ''}`, headerStatus);
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      const checkLabel = state.checking ? '正在检查…' : '检查更新';
      const checkButton = btn(
        'action update-check',
        checkLabel,
        () => check(true),
        icon(state.checking ? 'LoaderCircle' : 'RefreshCw', 15),
        el('span', '', checkLabel),
      );
      checkButton.disabled = state.checking;
      if (state.checking) checkButton.setAttribute('aria-busy', 'true');
      const head = div(
        'update-head',
        div(
          'update-current',
          muted('当前版本'),
          el('strong', 'update-current-version', version?.() || state.info?.current || '—'),
          el('span', 'update-source', `GitHub Releases · ${SOURCE}`),
        ),
        div('update-checkline', status, checkButton),
      );
      const body = div('update-body');
      const parts = [];
      if (state.checkError) {
        parts.push(
          errorRow(`检查更新失败：${state.checkError}`, () => check(true), '重试'),
        );
      }
      if (state.checking && !state.info) {
        parts.push(div('update-loading', icon('LoaderCircle', 16), muted('正在检查更新…')));
      } else if (state.info) {
        parts.push(...infoBlock(state.info));
      } else if (!state.checkError) {
        parts.push(div('update-idle', muted('尚未检查更新。')));
      }
      body.append(...parts);
      const note = el('details', 'pref-note update-note');
      note.append(el('summary', '', icon('Info', 14), el('span', '', '关于更新')));
      const noteBody = div('pref-note-body');
      noteBody.append(
        el(
          'p',
          '',
          '每次启动会自动检查一次更新；也可在本页点击「检查更新」立即复查。不会自动下载、安装或退出应用。',
        ),
      );
      note.append(noteBody);
      root.replaceChildren(el('h3', '', '软件更新'), div('pref-group update-group', head, body), note);
      if (state.job) refreshProgress();
    }

    root.paint = build;
    root.paintProgress = refreshProgress;
    panel = root;
    build();
    return root;
  }

  return { attach, settings, check, open, startup };
}
