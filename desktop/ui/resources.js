import { isGitee, repoLabel, repoUrl, fileUrl } from './platform.js';
import { btn, el, div, icon, space, muted, small, toast, notice, copyText } from './elements.js';
import { byOS } from './os.js';
import { createPager, PAGE_SIZE } from './paging.js';

export const mediaPath = /\.(?:png|jpe?g|gif|webp|avif|mp4|mov|m4v|webm|mp3|m4a|wav|ogg|flac)$/i;
const labels = {
  en: 'English',
  zh: '中文',
  'zh-cn': '简体中文',
  'zh-tw': '繁體中文',
  'zh-hans': '简体中文',
  'zh-hant': '繁體中文',
  cn: '中文',
  ja: '日本語',
  jp: '日本語',
  ko: '한국어',
  kr: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt: 'Português',
  'pt-br': 'Português (BR)',
  it: 'Italiano',
  ru: 'Русский',
  ar: 'العربية',
  vi: 'Tiếng Việt',
  tr: 'Türkçe',
  id: 'Bahasa Indonesia',
  hi: 'हिन्दी',
  pl: 'Polski',
};
export const isReadme = (path) => /(?:^|\/)readme(?:[._-][a-zA-Z0-9_-]+)?\.(md|markdown|mdown)$/i.test(path);
export function languageName(path) {
  const code =
    path.match(/readme[._-]([a-z]{2,3}(?:[._-][a-z]{2,4})?)\.(?:md|markdown|mdown)$/i)?.[1] ||
    path.match(/(?:^|\/)([a-z]{2}(?:[-_]\w{2,4})?)\/readme\.md$/i)?.[1];
  return labels[code?.toLowerCase().replace(/[_.]/g, '-')] || path;
}
export function rawUrl(repo, path) {
  if (isGitee(repo.name)) return fileUrl(repo, path);
  return `https://raw.githubusercontent.com/${repo.name}/${(repo.revision || repo.branch || 'HEAD').split('/').map(encodeURIComponent).join('/')}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
export function decodeMedia(data) {
  const bytes = new Uint8Array(data),
    end = bytes.length - 1,
    offset = end - bytes[end];
  if (offset <= 0) throw Error('未收到完整的媒体数据');
  const type = new TextDecoder().decode(bytes.subarray(offset, end));
  if (!/^(image|audio|video)\/[a-z0-9]+$/.test(type)) throw Error('不支持的媒体类型');
  return new Blob([bytes.subarray(0, offset)], { type });
}
function size(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(1)} GB`;
}
export function createReleases({ nextId, invoke, date, track, settings, renderNotes, external, taskCenter }) {
  // A file is identified by its repository, release and asset (0 = source ZIP).
  // A transfer attempt has its own window-wide ID, including after cancellation.
  const jobs = new Map();
  const running = new Map();
  const phases = { downloading: 0, verifying: 1, saving: 2 };
  const labels = {
    idle: '下载',
    cancel: '取消',
    cancelling: '取消中',
    saving: '保存中',
    done: '已下载',
    error: '重试',
  };
  taskCenter.register('download', () =>
    [...jobs.values()]
      .filter((state) => state.busy)
      .map((state) => ({
        id: `download:${state.id}`,
        title: `下载 ${state.asset || '附件'}`,
        detail: `${repoLabel(state.repo)} · ${state.tag}`,
        icon: 'ArrowDownToLine',
        state: state.cancel ? 'cancelling' : state.phase === 'saving' ? 'saving' : 'running',
        message:
          state.message ||
          (state.phase === 'verifying'
            ? '校验文件…'
            : state.phase === 'saving'
              ? '正在保存…'
              : state.connected
                ? state.total > 0
                  ? `${size(state.received)} / ${size(state.total)}`
                  : `已接收 ${size(state.received)}`
                : '正在连接…'),
        progress: state.total > 0 ? Math.min(100, Math.floor((state.received * 100) / state.total)) : null,
        actions:
          !state.cancel && state.phase !== 'saving'
            ? [{ action: 'cancel', label: '取消下载', run: () => cancel(state) }]
            : [],
      })),
  );
  function actionMode(state) {
    if (state?.done) return 'done';
    if (state?.error) return 'error';
    if (!state?.busy) return 'idle';
    if (state.phase === 'saving' || state.cancel === 'finishing') return 'saving';
    return state.cancel ? 'cancelling' : 'cancel';
  }
  function progress({ job, received, total, phase = 'downloading' }) {
    const state = running.get(job);
    if (!state || !Object.hasOwn(phases, phase) || phases[phase] < phases[state.phase]) return;
    if (phase === state.phase && received < state.received) return;
    if (Number.isSafeInteger(received) && received > state.received) state.received = received;
    if (Number.isSafeInteger(total) && total > 0 && !state.total) state.total = total;
    state.phase = phase;
    state.connected = true;
    state.paint();
  }
  async function cancel(state) {
    if (state.cancel || state.phase === 'saving') return;
    state.cancel = 'pending';
    state.paint();
    try {
      const accepted = await invoke('cancel_download', { job: state.id });
      if (running.get(state.id) !== state) return;
      // An acknowledgement cannot determine the file's outcome. Only the
      // original download promise commits success, cancellation or failure.
      state.cancel = accepted ? 'accepted' : 'finishing';
    } catch {
      if (running.get(state.id) !== state) return;
      state.cancel = null;
      if (state.phase !== 'saving') toast('取消请求未送达，请重试');
    }
    state.paint();
  }
  function asset(name, v, a) {
    const key = JSON.stringify([name.toLowerCase(), v.tag, a.id]);
    const label = el('span');
    const button = btn(
      'action asset-action',
      '下载 ' + a.name,
      start,
      icon('ArrowDownToLine', 15),
      icon('X', 15),
      icon('Check', 15),
      label,
    );
    const copy =
      a.url &&
      btn(
        'icon copy-asset',
        '复制附件下载链接',
        async () => {
          if (await copyText(a.url)) toast('已复制附件链接');
          else toast('无法复制附件链接');
        },
        icon('Copy', 15),
      );
    const status = el('small', 'asset-status');
    status.setAttribute('role', 'status');
    const amount = el('span', 'asset-amount');
    const fill = el('i');
    const bar = div('asset-meter', fill);
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', a.name + ' 下载进度');
    const row = div(
      'asset',
      icon(a.id ? 'Archive' : 'CodeXml', 17),
      div('asset-name', el('b', '', a.name), status),
      amount,
      copy,
      button,
      bar,
    );
    // All elements survive progress notifications. Only the bar transform and
    // numeric text change during transfer; the active control keeps its focus.
    function paint() {
      const state = jobs.get(key);
      const busy = !!state?.busy;
      const mode = actionMode(state);
      const known = busy && state.total > 0;
      if (row.dataset.mode !== mode) {
        row.dataset.mode = mode;
        label.textContent = labels[mode];
        button.disabled = mode === 'saving' || mode === 'cancelling';
        button.title = state?.done
          ? byOS({
              macos: `已保存到下载/${state.done}，再次下载`,
              windows: `已保存到系统下载文件夹：${state.done}，再次下载`,
              linux: `已保存到系统下载文件夹：${state.done}，再次下载`,
            })
          : `${mode === 'cancel' ? '取消下载' : label.textContent} ${a.name}`;
        button.setAttribute('aria-label', button.title);
      }
      const message = state?.message || '';
      if (status.textContent !== message) {
        status.textContent = message;
        status.title = message;
      }
      status.hidden = !message;
      const fraction = known ? Math.min(1, state.received / state.total) : 0;
      const percent = known ? Math.min(100, Math.floor((state.received * 100) / state.total)) : 0;
      let value = busy ? '' : size(a.size);
      if (mode === 'cancel') {
        if (state.phase === 'verifying') value = '校验中';
        else if (known) value = `${percent}%`;
        else value = state.connected ? size(state.received) : '连接中';
      }
      if (amount.textContent !== value) amount.textContent = value;
      amount.title = busy ? `${size(state.received)}${known ? ' / ' + size(state.total) : ''}` : '';
      bar.hidden = mode !== 'cancel';
      if (!bar.hidden) {
        bar.classList.toggle('unknown', !known);
        if (known) {
          bar.setAttribute('aria-valuenow', String(percent));
          fill.style.transform = `scaleX(${fraction})`;
        } else {
          bar.removeAttribute('aria-valuenow');
          fill.style.removeProperty('transform');
        }
        bar.setAttribute('aria-valuetext', value);
      }
      taskCenter.changed();
    }
    async function start() {
      const previous = jobs.get(key);
      if (previous?.busy) return cancel(previous);
      const state = {
        id: nextId(),
        busy: true,
        phase: 'downloading',
        received: 0,
        total: 0,
        asset: a.name,
        repo: name,
        tag: v.tag,
        paint,
      };
      jobs.set(key, state);
      running.set(state.id, state);
      paint();
      try {
        state.done = await invoke('download_asset', { name, tag: v.tag, id: a.id, job: state.id });
        state.message = byOS({
          macos: `下载/${state.done}`,
          windows: `系统下载文件夹：${state.done}`,
          linux: `系统下载文件夹：${state.done}`,
        });
        toast(
          byOS({
            macos: '已保存到「下载」：' + state.done,
            windows: '已保存到「系统下载文件夹」：' + state.done,
            linux: '已保存到「系统下载文件夹」：' + state.done,
          }),
        );
      } catch (e) {
        if (String(e) === '下载已取消') state.message = '已取消';
        else {
          state.error = true;
          state.message = String(e);
          toast(state.message);
        }
      } finally {
        running.delete(state.id);
        state.busy = false;
        state.cancel = null;
        state.paint();
        // Do not retain a closed tab's DOM after the last progress notification.
        delete state.paint;
      }
    }
    row.syncDownload = () => {
      const state = jobs.get(key);
      if (state?.busy) state.paint = paint;
      paint();
    };
    row.syncDownload();
    return row;
  }
  function populate(t, v, notes) {
    if (!v.body?.trim()) {
      if (typeof v.body === 'string') notes.append(muted('此版本未提供更新说明'));
      return;
    }
    t.summaries ??= new Map();
    let job = t.summaries.get(v.tag);
    if (!job || job.body !== v.body) {
      job = { body: v.body };
      t.summaries.set(v.tag, job);
    }
    const summary = div('change-summary');
    summary.setAttribute('aria-live', 'polite');
    const original = el(
      'details',
      'original-notes',
      el('summary', '', icon('ChevronRight', 14), '原始更新日志'),
    );
    function reveal() {
      if (!original.querySelector('.markdown')) original.append(renderNotes(t, v.body));
    }
    original.open = job.open ?? (!settings().hasKey || settings().autoRelease === false || !!job.error);
    if (original.open) reveal();
    original.ontoggle = () => {
      if (!original.isConnected) return;
      job.open = original.open;
      if (original.open) reveal();
    };
    notes.append(summary, original);
    function display() {
      if (job.data) {
        summary.replaceChildren(
          div('change-label', icon('Sparkles', 14), job.data.partial ? 'AI 摘要 · 节选' : 'AI 摘要'),
          el(
            'ul',
            '',
            job.data.changes.map((point) => Object.assign(el('li', '', point.text), { title: point.quote })),
          ),
        );
      } else if (job.busy)
        summary.replaceChildren(div('change-label', icon('LoaderCircle', 14), '正在总结更新…'));
      else if (job.error) {
        summary.replaceChildren(
          div(
            'line',
            muted(job.error),
            btn('link', '重试', () => request()),
          ),
        );
        if (job.open == null) {
          original.open = true;
          reveal();
        }
      } else if (settings().hasKey)
        summary.replaceChildren(
          btn('link', '生成 AI 摘要', () => request(), icon('Sparkles', 14), '生成 AI 摘要'),
        );
    }
    async function request(automatic = false) {
      if (job.busy || job.data || !notes.isConnected) return;
      job.busy = true;
      job.error = null;
      display();
      try {
        job.data = await invoke('release_summary', {
          name: t.name,
          tag: v.tag,
          digest: v.digest ?? null,
          automatic,
        });
      } catch (e) {
        job.error = String(e);
      } finally {
        job.busy = false;
        job.paint?.();
      }
    }
    job.paint = display;
    display();
    if (settings().hasKey && settings().autoRelease !== false && !job.error && !job.data && !job.busy)
      queueMicrotask(() => {
        if (notes.closest('.release')?.open) void request(true);
      });
  }
  function render(t) {
    const r = t.data,
      box = div('release-list');
    t.releasePager?.disconnect();
    const pager = createPager(() => {
      const list = t.versions ?? r.releases ?? [];
      t.releaseLimit = Math.min(list.length, (t.releaseLimit || PAGE_SIZE) + PAGE_SIZE);
      show();
    });
    t.releasePager = pager;
    const show = () => {
      const list = t.versions ?? r.releases ?? [];
      t.releaseLimit ??= PAGE_SIZE;
      let limit = Math.min(t.releaseLimit, list.length);
      if (t.noticeTag) {
        const at = list.findIndex((v) => v.tag === t.noticeTag);
        if (at >= limit) {
          limit = at + 1;
          t.releaseLimit = limit;
        }
      }
      box.replaceChildren(
        div(
          'line',
          el('h3', '', '版本发布'),
          space(),
          small('RefreshCw', '刷新发布', () => refresh(true)),
        ),
      );
      if (t.releaseBusy) {
        box.append(div('notice', icon('LoaderCircle'), '正在获取版本…'));
        return;
      }
      if (t.releaseError)
        box.append(
          notice(
            t.releaseError,
            btn('link', '重试', () => refresh(true)),
          ),
        );
      if (!t.releaseError && t.noticeTag && !list.some((v) => v.tag === t.noticeTag))
        box.append(notice(`提醒中的 ${t.noticeTag} 不在最近 30 个公开版本中。`));
      else if (!list.length && !t.releaseError) box.append(muted('还没有公开的发布版本。'));
      for (const tag of t.summaries?.keys() ?? []) {
        if (!list.some((v) => v.tag === tag)) t.summaries.delete(tag);
      }
      list.slice(0, limit).forEach((v, i) => {
        const assets = v.assets || [];
        const notes = div('release-notes');
        const files = isGitee(r.name)
          ? null
          : div(
              'release-assets',
              ...assets.map((a) => asset(r.name, v, a)),
              asset(r.name, v, { id: 0, name: '源代码 · ZIP' }),
            );
        const d = el('details', 'release');
        function fill() {
          if (notes.childElementCount) return;
          populate(t, v, notes);
        }
        const jump = isGitee(r.name)
          ? btn(
              'link',
              '在 Gitee 查看版本',
              (e) => {
                e.preventDefault();
                track('gitee');
                const base = repoUrl(r.name) + '/releases';
                const url = typeof v.url === 'string' && v.url.startsWith(base + '/') ? v.url : base;
                return external(url);
              },
              '在 Gitee 查看',
              icon('ArrowUpRight', 14),
            )
          : btn(
              'link',
              '查看下载文件',
              (e) => {
                e.preventDefault();
                d.open = true;
                fill();
                files.scrollIntoView({ block: 'nearest' });
                files.querySelector('.action')?.focus({ preventScroll: true });
              },
              icon('ArrowDownToLine', 14),
              assets.length ? `${assets.length} 个附件` : '源代码',
            );
        d.append(
          el(
            'summary',
            '',
            icon('ChevronRight', 16),
            el('strong', '', v.tag),
            v.preview && muted('预发布'),
            muted(date(v.date)),
            space(),
            jump,
          ),
          ...(v.title && v.title !== v.tag ? [el('h4', 'release-title', v.title)] : []),
          notes,
          ...(files ? [files] : []),
        );
        d.open = t.releaseOpen?.has(v.tag) ?? i === 0;
        if (d.open) fill();
        d.ontoggle = (event) => {
          if (event.target !== d || !d.isConnected) return;
          if (d.open) fill();
          t.releaseOpen ??= new Set(list.slice(0, 1).map((v) => v.tag));
          if (d.open) t.releaseOpen.add(v.tag);
          else t.releaseOpen.delete(v.tag);
        };
        box.append(d);
        if (v.tag === t.noticeTag && !t.releaseError) {
          queueMicrotask(() => {
            if (!d.isConnected || t.noticeTag !== v.tag) return;
            t.noticeTag = null;
            d.scrollIntoView({ block: 'nearest' });
          });
        }
      });
      pager.update(Math.min(limit, list.length), list.length);
      if (limit < list.length) box.append(pager.node);
    };
    async function refresh(force) {
      if (t.releaseBusy) return;
      if (force) t.releaseLimit = PAGE_SIZE;
      t.releaseBusy = true;
      t.releaseError = null;
      show();
      try {
        t.versions = await invoke('releases', { name: r.name, force });
      } catch (e) {
        t.releaseError = String(e);
      } finally {
        t.releaseBusy = false;
        if (t.releaseBox?.isConnected) t.releaseRender?.();
        else if (t.releaseBox) t.releaseBox.dataset.stale = '1';
      }
    }
    t.releaseRender = show;
    t.releaseBox = box;
    if (t.refreshReleases && !t.releaseBusy) {
      t.refreshReleases = false;
      void refresh(false);
    } else if (
      !t.versions &&
      !t.releaseBusy &&
      !t.releaseError &&
      (!r.releases?.length ||
        r.releases.some((v) => (!isGitee(r.name) && !v.assets) || typeof v.body !== 'string'))
    )
      void refresh(false);
    else show();
    return box;
  }
  function resume(t) {
    if (t.pane !== 'releases' || !t.releaseBox?.isConnected) return;
    if (t.releaseBox.dataset.stale) {
      delete t.releaseBox.dataset.stale;
      t.releaseRender();
    } else for (const row of t.releaseBox.querySelectorAll('.asset')) row.syncDownload();
  }
  return { render, progress, resume };
}
