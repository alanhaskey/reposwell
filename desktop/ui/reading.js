import { act, btn, div, el, icon, muted, small, space, toast } from './elements.js';
import { repoLabel } from './platform.js';

const scroll = document.querySelector('#scroll');
const toolbarObserver = new ResizeObserver(([entry]) => {
  const bar = entry.target;
  if (bar.isConnected) bar.parentElement.style.setProperty('--reader-top', 46 + bar.offsetHeight + 'px');
});
const blocks = () => [
  ...scroll.querySelectorAll('.read .markdown [data-line],.document-body .markdown [data-line]'),
];
export function anchor() {
  const y = scroll.scrollTop;
  const top =
    scroll.getBoundingClientRect().top +
    (scroll.querySelector('.detailnav')?.offsetHeight || 0) +
    (scroll.querySelector('.read > .bar')?.offsetHeight || 0) +
    (scroll.querySelector('.translation-progress')?.offsetHeight || 0);
  if (y > 0) {
    const node = blocks().find((n) => n.getBoundingClientRect().bottom > top);
    if (node && node.getBoundingClientRect().top <= top + 60)
      return { y, line: Number(node.dataset.line), at: node.getBoundingClientRect().top };
    const raw = scroll.querySelector('.read > .source-text');
    if (raw)
      return {
        y,
        line: Math.max(
          1,
          1 +
            Math.floor(
              (top - raw.getBoundingClientRect().top) / parseFloat(getComputedStyle(raw).lineHeight),
            ),
        ),
      };
  }
  return { y, line: 1 };
}
export function restoreAnchor(a) {
  if (!a) return;
  if (a.at != null) {
    const target = blocks().find((n) => Number(n.dataset.line) >= a.line);
    if (target) {
      scroll.scrollTop += target.getBoundingClientRect().top - a.at;
      return;
    }
  }
  scroll.scrollTop = a.y;
}
export function preserve(fn) {
  const a = anchor();
  fn();
  restoreAnchor(a);
}

// Merge UTF-16 ranges into the original, not the last partial translation.
// The chunk around the reader can complete before the beginning of the file.
function assemble(source, parts) {
  let out = '',
    pos = 0;
  for (const { start, end, text } of [...parts.values()].sort((a, b) => a.start - b.start)) {
    if (start < pos || end > source.length || end <= start) continue;
    out += source.slice(pos, start) + text;
    pos = end;
  }
  return out + source.slice(pos);
}
export function parallelText(root, original) {
  // Do not clone media, links or controls. An original paragraph stays adjacent
  // to its translation even in the narrowest window.
  const selector = 'p,li,h1,h2,h3,h4,h5,h6,td,th,summary';
  const source = [...original.querySelectorAll(selector)].filter((n) => !n.querySelector(selector));
  const targets = [...root.querySelectorAll(selector)].filter((n) => !n.querySelector(selector));
  const lines = new Map(source.filter((n) => n.dataset.line).map((n) => [n.dataset.line, n]));
  for (const [i, n] of targets.entries()) {
    const match = source.length === targets.length ? source[i] : lines.get(n.dataset.line);
    if (!match || n.tagName !== match.tagName || match.querySelector('.media-host')) continue;
    const text = match.textContent.trim();
    if (text && text !== n.textContent.trim()) n.append(el('span', 'parallel-source', text));
  }
}
export function createReading({ invoke, nextId, active, settings, configure, ask, redraw, save, taskCenter }) {
  const jobs = new Map();
  const visible = (t) => t === active() && t.pane === 'readme' && !t.language;
  taskCenter.register('translate', () =>
    [...jobs].flatMap(([id, t]) => {
      const job = t.translating;
      if (!job || job.cachedOnly) return [];
      const total = job.total || 0;
      return [
        {
          id: `translate:${id}`,
          title: '翻译 README',
          detail: repoLabel(t.name),
          icon: 'Languages',
          state: job.paused ? 'paused' : 'running',
          message: total
            ? `${job.done} / ${total} 段${job.failed ? ` · ${job.failed} 段保留原文` : ''}`
            : '准备翻译…',
          progress: total ? Math.min(100, Math.floor((job.done * 100) / total)) : null,
          actions: [
            {
              action: job.paused ? 'resume' : 'pause',
              label: job.paused ? '继续翻译' : '暂停翻译',
              run: () => control(t, job.paused ? 'resume' : 'pause'),
            },
            { action: 'cancel', label: '取消翻译', run: () => control(t, 'cancel') },
          ],
        },
      ];
    }),
  );
  function paint(t) {
    taskCenter.changed();
    if (t.pane !== 'readme' || t.language || t.restore) return;
    if (
      visible(t) &&
      (hasSelection() ||
        document.querySelector('.media-viewer[open]') ||
        [...scroll.querySelectorAll('video,audio')].some((m) => !m.paused))
    ) {
      clearTimeout(t.waitReader);
      t.waitReader = setTimeout(() => paint(t), 300);
      return;
    }
    if (visible(t)) preserve(() => redraw(t));
    else t.invalid = true;
  }
  function end(t) {
    const job = t.translating;
    if (!job) return;
    clearTimeout(job.timer);
    jobs.delete(job.id);
    t.translating = null;
  }
  function cancel(t) {
    clearTimeout(t.waitReader);
    if (!t.translating) return;
    const id = t.translating.id;
    end(t);
    void invoke('translation_control', { id, action: 'cancel' }).catch(toast);
  }
  async function control(t, action) {
    const job = t.translating;
    if (!job || job.pending) return;
    job.pending = true;
    try {
      await invoke('translation_control', { id: job.id, action });
      if (t.translating !== job) return;
      if (action === 'cancel') {
        end(t);
        t.translation = null;
        t.showZh = t.dual = false;
        t.translateError = null;
      } else job.paused = action === 'pause';
      paint(t);
    } catch (e) {
      if (t.translating === job) toast(String(e));
    } finally {
      job.pending = false;
    }
  }
  function progress({ id, done, total, failed, start, end, text }) {
    const t = jobs.get(id);
    const job = t?.translating;
    if (!job || job.id !== id || job.cachedOnly) return;
    job.parts.set(start, { start, end, text });
    if (done >= job.done) Object.assign(job, { done, total, failed });
    if (job.timer) return;
    const flush = () => {
      if (t.translating !== job) return;
      job.timer = null;
      t.translation = { text: assemble(job.source, job.parts), failed: job.failed };
      paint(t);
    };
    job.timer = setTimeout(flush, 90);
  }
  async function translate(t, cachedOnly = false) {
    if (t.translating || !t.data?.blob) return;
    if (!cachedOnly && !settings().hasKey) return configure();
    const { name, blob, revision, readme } = t.data;
    const line = visible(t) ? anchor().line : 1;
    const id = nextId();
    const job = (t.translating = {
      id,
      cachedOnly,
      docId: t.docId,
      source: readme,
      parts: new Map(),
      done: 0,
    });
    jobs.set(id, t);
    t.translateError = null;
    if (!cachedOnly) {
      t.raw = false;
      t.showZh = true;
      t.translation = { text: readme, failed: 0 };
      paint(t);
    }
    try {
      const result = await invoke('translate', {
        name,
        blob,
        revision: revision || null,
        id,
        line,
        cachedOnly,
      });
      if (t.translating !== job) return;
      t.translation = result;
      if (cachedOnly && t.restore && !t.language && t.docId === job.docId) t.showZh = true;
    } catch (e) {
      if (t.translating !== job) return;
      t.translateError = String(e);
      if (job.parts.size) t.translation = { text: assemble(job.source, job.parts), failed: job.failed };
      else {
        t.translation = null;
        t.showZh = t.dual = false;
      }
    } finally {
      if (t.translating === job) {
        end(t);
        paint(t);
        save();
      }
    }
  }
  function bar(t) {
    const job = t.translating;
    if (job) {
      const status = job.cachedOnly ? '读取本机译文…' : job.paused ? '已暂停' : '正在翻译';
      const count = job.total ? ` ${job.done} / ${job.total}` : '';
      const label = div(
        'translation-progress',
        !job.paused && icon('LoaderCircle', 14),
        status + count,
        job.failed > 0 && muted(`${job.failed} 段保留原文`),
        space(),
        !job.cachedOnly &&
          btn('link', job.paused ? '继续翻译' : '暂停翻译', () =>
            control(t, job.paused ? 'resume' : 'pause'),
          ),
        btn('link', '取消翻译', () => control(t, 'cancel')),
      );
      label.setAttribute('role', 'status');
      return label;
    }
    if (t.translateError || t.translation?.failed > 0)
      return div(
        'translation-progress',
        t.translateError || '部分段落未能翻译，已保留原文。',
        space(),
        btn('link', '重试翻译', () => translate(t)),
      );
  }
  function buttons(t, switchMode) {
    const toggle = act('Languages', t.showZh ? '看原文' : t.translation ? '看译文' : '译成中文', () =>
      t.translation ? switchMode(!t.showZh, false) : translate(t),
    );
    toggle.disabled = !t.data.blob || !!t.translating?.cachedOnly;
    if (!t.translation) return toggle;
    const dual = act('Columns2', '双语对照', () => switchMode(true, !t.dual), 'action dual-toggle');
    dual.setAttribute('aria-pressed', String(!!(t.showZh && t.dual)));
    return [toggle, dual];
  }
  // Explicit actions are anchored to a selection in the reader only, never to
  // text in a settings field, question, search box or earlier answer.
  const pop = div('selection-tools');
  pop.hidden = true;
  document.body.append(pop);
  let sequence = 0,
    selectedAt;
  function hide() {
    sequence++;
    pop.hidden = true;
    pop.replaceChildren();
  }
  function hasSelection() {
    const s = getSelection();
    return s && !s.isCollapsed && scroll.contains(s.anchorNode) && scroll.contains(s.focusNode);
  }
  function selection() {
    const t = active();
    if (!hasSelection() || !t || !['repo', 'file'].includes(t.kind)) return hide();
    const s = getSelection();
    const range = s.getRangeAt(0);
    const parent = range.commonAncestorContainer;
    const area = (parent.nodeType === 1 ? parent : parent.parentElement)?.closest(
      '.read .markdown,.read > .source-text,.document-body,.judgment,.proofs',
    );
    const text = s.toString().trim();
    if (!area || !text) return hide();
    const rect = range.getBoundingClientRect();
    selectedAt = scroll.scrollTop;
    const token = ++sequence;
    const position = () => {
      pop.style.left = Math.max(8, Math.min(innerWidth - pop.offsetWidth - 10, rect.left)) + 'px';
      pop.style.top =
        Math.max(
          65,
          rect.bottom + pop.offsetHeight + 10 < innerHeight
            ? rect.bottom + 7
            : rect.top - pop.offsetHeight - 7,
        ) + 'px';
    };
    pop.hidden = false;
    const actions = [
      act(
        'Sparkles',
        '用选区提问',
        () => {
          hide();
          ask(true, text);
          s.removeAllRanges();
        },
        'link',
      ),
    ];
    if (t.pane === 'readme' && !t.language && !t.showZh && t.data?.blob)
      actions.push(
        act(
          'Languages',
          '翻译选中内容',
          async () => {
            if (!settings().hasKey) {
              hide();
              return configure();
            }
            const { name, blob, revision } = t.data;
            const result = div('loading-inline', icon('LoaderCircle', 14), muted('正在翻译选区…'));
            pop.replaceChildren(result, small('X', '关闭选区翻译', hide));
            position();
            try {
              const v = await invoke('translate_selection', { name, blob, revision: revision || null, text });
              if (sequence === token) result.textContent = v.text;
            } catch (e) {
              if (sequence === token) result.textContent = String(e);
            }
            if (sequence === token) position();
          },
          'link',
        ),
      );
    pop.replaceChildren(...actions);
    position();
  }
  pop.onmousedown = (e) => {
    if (e.target.closest('button')) e.preventDefault();
  };
  document.addEventListener('pointerdown', (e) => {
    if (!pop.contains(e.target)) hide();
  });
  document.addEventListener('selectionchange', () => {
    if (!pop.contains(getSelection()?.anchorNode)) selection();
  });
  scroll.addEventListener(
    'scroll',
    () => {
      if (scroll.scrollTop !== selectedAt) hide();
    },
    { passive: true },
  );
  window.addEventListener('resize', hide);
  function sync() {
    toolbarObserver.disconnect();
    const toolbar = scroll.querySelector('.read > .bar');
    if (toolbar) toolbarObserver.observe(toolbar);
  }
  return { bar, buttons, translate, cancel, progress, hide, sync };
}
