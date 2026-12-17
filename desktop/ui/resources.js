import { isGitee, repoUrl, fileUrl } from './platform.js';
import { btn, el, div, icon, space, muted, small, toast, notice } from './elements.js';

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
  return `${(n / 1048576).toFixed(1)} MB`;
}
export function createReleases({ invoke, date, track, settings, renderNotes, external }) {
  const jobs = new Map();
  let serial = 0;
  function update(job) {
    for (const row of document.querySelectorAll('.asset'))
      if (row.dataset.key === job.key) {
        const b = row.querySelector('.action');
        b.disabled = job.busy;
        b.replaceChildren(
          icon(job.busy ? 'LoaderCircle' : job.done ? 'Check' : 'ArrowDownToLine', 15),
          job.label,
        );
        b.title = job.done ? `已保存到下载/${job.done}，再次下载` : job.label;
        row.querySelector('.asset-status').textContent = job.message || '';
      }
  }
  const progress = ({ job, received, total }) => {
    const j = [...jobs.values()].find((x) => x.id === job);
    if (!j?.busy) return;
    j.label = total ? `${Math.min(99, Math.floor((received / total) * 100))}%` : size(received);
    update(j);
  };
  function asset(name, v, a) {
    const key = JSON.stringify([name, v.tag, a.id]);
    const job = jobs.get(key);
    const button = btn(
      'action',
      '下载 ' + a.name,
      async () => {
        if (jobs.get(key)?.busy) return;
        const state = { id: ++serial, key, label: '下载中', busy: true };
        jobs.set(key, state);
        update(state);
        try {
          state.done = await invoke('download_asset', { name, tag: v.tag, id: a.id, job: state.id });
          state.label = '已下载';
          state.message = `下载/${state.done}`;
          toast('已保存到「下载」：' + state.done);
          track('download');
        } catch (e) {
          state.label = '重试';
          state.message = String(e);
          toast(String(e));
        } finally {
          state.busy = false;
          update(state);
        }
      },
      icon(job?.busy ? 'LoaderCircle' : job?.done ? 'Check' : 'ArrowDownToLine', 15),
      job?.label || '下载',
    );
    button.disabled = !!job?.busy;
    const copy =
      a.url &&
      btn(
        'icon copy-asset',
        '复制附件下载链接',
        async () => {
          await navigator.clipboard.writeText(a.url);
          toast('已复制附件链接');
        },
        icon('Copy', 15),
      );
    const row = div(
      'asset',
      icon(a.id ? 'Archive' : 'CodeXml', 17),
      div('asset-name', el('b', '', a.name), el('small', 'asset-status', job?.message || '')),
      space(),
      muted(size(a.size)),
      copy,
      button,
    );
    row.dataset.key = key;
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
    const show = () => {
      const list = t.versions ?? r.releases ?? [];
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
        box.append(notice(`提醒中的 ${t.noticeTag} 不在最近 5 个公开版本中。`));
      else if (!list.length && !t.releaseError) box.append(muted('还没有公开的发布版本。'));
      for (const tag of t.summaries?.keys() ?? []) {
        if (!list.some((v) => v.tag === tag)) t.summaries.delete(tag);
      }
      list.forEach((v, i) => {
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
    };
    async function refresh(force) {
      if (t.releaseBusy) return;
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
    } else for (const job of jobs.values()) if (job.busy || job.done || job.message) update(job);
  }
  return { render, progress, resume };
}
