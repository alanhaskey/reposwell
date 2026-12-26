import { btn, div, el, empty, icon, loading, muted, notice, small, translationActions } from './elements.js';
import { createPager, PAGE_SIZE } from './paging.js';
import { parallelText } from './reading.js';

const FILTERS = { all: '全部', open: '开放', closed: '已关闭' };
const key = (issue) => String(issue.number);
const state = (issue) => (issue.state === 'closed' ? 'closed' : 'open');
// A title and its Markdown body have independent costs, lifetimes and retries.
const MAX_REQUESTS = 3;
const failed = (part) => part?.error || part?.failed;

export function createIssues({ invoke, date, settings, configure, renderBody }) {
  async function translate(t, number, field, part) {
    t.issueRunning++;
    try {
      const result = await invoke('translate_issue', {
        title: field === 'title' ? part.source : '',
        body: field === 'body' ? part.source : '',
      });
      const text = result?.[field]?.trim();
      if (!text) throw Error('没有收到译文，请重试');
      part.text = text;
      part.failed = Number(result.failed) || 0;
    } catch (error) {
      part.error = String(error) || '翻译失败';
    } finally {
      t.issueRunning--;
      // A refresh can replace just one field while the other is still in flight.
      // The old result only updates its own (now discarded) record.
      const current = t.view?.querySelector('.issue-list');
      if (current?.isConnected) {
        if (t.issueTranslations.get(number)?.[field] === part) current.sync(number);
        current.pump();
      }
    }
  }

  function render(t) {
    const box = div('issue-list');
    t.issueTranslations ??= new Map();
    t.issueRunning ??= 0;
    t.issueOpen ??= new Set();
    t.issueFilter ??= 'all';
    t.issueLimit ??= PAGE_SIZE;
    const record = (issue) => t.issueTranslations.get(key(issue));
    const items = () => t.issueItems || [];
    const filtered = () =>
      items().filter((issue) => t.issueFilter === 'all' || state(issue) === t.issueFilter);
    const targets = () => filtered().slice(0, t.issueLimit);
    const rows = new Map();
    const list = div('issue-rows');
    const feedback = div('issue-feedback');
    const filters = div('seg');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', '问题状态');
    for (const [id, label] of Object.entries(FILTERS)) {
      const button = btn(
        '',
        label,
        () => {
          if (t.issueFilter === id) return;
          t.issueFilter = id;
          t.issueLimit = PAGE_SIZE;
          show();
          const scroll = box.closest('#scroll');
          if (scroll) {
            const offset = box.getBoundingClientRect().top - toolbar.getBoundingClientRect().top;
            if (offset < 0) scroll.scrollTop += offset;
          }
        },
        label,
        el('span', 'issue-count'),
      );
      button.dataset.filter = id;
      filters.append(button);
    }
    const refresh = small('RefreshCw', '刷新问题', () => load(true));
    const [toggle, dual] = translationActions(
      '译成中文',
      () => {
        if (!t.issueChinese && !settings().hasKey) return configure();
        t.issueChinese = !t.issueChinese;
        if (!t.issueChinese) t.issueDual = false;
        sync();
        pump();
      },
      () => {
        t.issueDual = !t.issueDual;
        sync();
      },
    );
    toggle.classList.add('issue-translate-all');
    dual.classList.add('issue-dual-all');
    const glyph = toggle.firstChild;
    const spinner = icon('LoaderCircle', 15);
    const retryTitles = small(
      'RotateCcw',
      '重试未译标题',
      () => {
        for (const issue of targets()) {
          const rec = record(issue);
          if (failed(rec?.title)) delete rec.title;
        }
        sync();
        pump();
      },
      'icon issue-retry-titles',
    );
    const batch = div('issue-batch', retryTitles, toggle);
    const toolbar = div('issue-toolbar', filters, batch, refresh);
    const pager = createPager(() => {
      t.issueLimit += PAGE_SIZE;
      show();
    });
    box.dispose = pager.disconnect;
    box.resume = () => {
      pager.resume();
      sync();
      pump();
    };
    box.append(toolbar, feedback, list, pager.node);

    // Recompute demand rather than queueing hidden issues. A newly opened
    // body gets the next free slot, before the rest of the title backlog.
    function pump() {
      if (!t.issueChinese || !box.isConnected || t.issueBusy || !settings().hasKey) return;
      const shown = targets();
      for (const field of ['body', 'title']) {
        for (const issue of shown) {
          if (t.issueRunning >= MAX_REQUESTS) return;
          const number = key(issue);
          if (field === 'body' && !rows.get(number)?.open) continue;
          const source = issue[field]?.trim();
          if (!source) continue;
          const rec = record(issue) || {};
          if (rec[field]) continue;
          t.issueTranslations.set(number, rec);
          rec[field] = { source };
          void translate(t, number, field, rec[field]);
        }
      }
    }
    box.pump = pump;
    function syncTools() {
      const shown = targets();
      const enabled = !!t.issueChinese;
      const records = shown.map(record);
      const errors = records.filter((rec) => failed(rec?.title)).length;
      const remaining = shown.filter((issue) => {
        const part = record(issue)?.title;
        return issue.title?.trim() && !part?.text && !part?.error;
      }).length;
      const busy = enabled && remaining > 0;
      batch.hidden = !shown.length;
      toggle.setAttribute('aria-pressed', String(enabled));
      toggle.setAttribute('aria-busy', String(busy));
      toggle.title = enabled
        ? busy
          ? `标题翻译中 · 剩余 ${remaining} 条，点击关闭`
          : '关闭中文翻译'
        : `翻译当前 ${shown.length} 个问题的标题，展开后翻译正文（使用模型）`;
      const next = busy ? spinner : glyph;
      if (toggle.firstChild !== next) toggle.firstChild.replaceWith(next);
      retryTitles.hidden = !enabled || !errors;
      retryTitles.title = `重试 ${errors} 个未译标题`;
      if (!enabled || !records.some((rec) => rec?.title?.text || rec?.body?.text)) return dual.remove();
      if (!dual.parentNode) batch.append(dual);
      dual.setAttribute('aria-pressed', String(!!t.issueDual));
    }

    function issueNode(issue) {
      const number = key(issue);
      const status = state(issue);
      const marker = el('span', 'issue-state', icon(status === 'closed' ? 'CircleCheck' : 'CircleDot', 17));
      marker.title = FILTERS[status];
      marker.setAttribute('role', 'img');
      marker.setAttribute('aria-label', marker.title);
      const title = el('span', 'issue-title');
      const labels = el(
        'span',
        'issue-labels',
        (issue.labels || []).map((label) =>
          Object.assign(el('span', 'issue-label', label), { title: label }),
        ),
      );
      const updated = issue.updated || issue.created;
      const meta = el(
        'span',
        'issue-meta',
        el('span', 'issue-number', `#${number}`),
        issue.author && el('span', 'issue-author', `@${issue.author}`),
        updated && el('time', '', `${date(updated)} 更新`),
        labels,
      );
      const comments = el('span', 'issue-comments', icon('MessageSquare', 14), String(issue.comments || 0));
      comments.title = `${issue.comments || 0} 条评论`;
      comments.setAttribute('aria-label', comments.title);
      const summary = el(
        'summary',
        '',
        marker,
        el('span', 'issue-main', title, meta),
        comments,
        icon('ChevronRight', 15),
      );
      const body = div('issue-body');
      const node = el('details', 'issue', summary, body);
      node.dataset.issue = number;
      node.dataset.state = status;
      node.open = t.issueOpen.has(number);
      let content, message, mode;
      function syncRow() {
        const rec = record(issue);
        const zh = t.issueChinese && rec?.title?.text;
        const dual = t.issueChinese && t.issueDual;
        title.title = (t.issueChinese && rec?.title?.error) || '';
        const original = issue.title || '（无标题）';
        const primary = zh || original;
        const secondary = dual && primary !== original ? original : '';
        if (title.textContent !== primary + secondary)
          title.replaceChildren(
            primary,
            ...(secondary ? [el('span', 'issue-title-original', secondary)] : []),
          );
        if (!node.open) {
          message?.replaceChildren();
          return;
        }
        if (!content) {
          content = div('issue-content');
          message = div('issue-message');
          body.append(message, content);
          if (issue.truncated) body.append(muted('正文过长，仅显示部分内容。'));
        }
        const source = issue.body?.trim() || '';
        const part = t.issueChinese && rec?.body;
        const pending = t.issueChinese && source && !part?.text && !part?.error;
        if (pending) {
          if (!message.firstChild?.classList?.contains('loading-animation'))
            message.replaceChildren(loading('正在翻译正文…', true));
        } else if (failed(part)) {
          message.replaceChildren(
            part.error || `${part.failed} 段未能翻译，已保留原文。`,
            btn('link', '重试翻译', () => {
              delete rec.body;
              syncRow();
              pump();
            }),
          );
        } else message.replaceChildren();
        // Keep the original Markdown mounted until this particular body is ready.
        const nextMode = part?.text ? (dual ? 'dual' : 'zh') : 'original';
        if (mode === nextMode) return;
        mode = nextMode;
        if (!source) return content.replaceChildren(muted('这个问题没有正文。'));
        const text = part?.text || source;
        const markdown = renderBody(t, text);
        if (dual && text !== source) parallelText(markdown, renderBody(t, source));
        content.replaceChildren(markdown);
      }
      node.sync = syncRow;
      node.ontoggle = () => {
        if (rows.get(number) !== node || !list.contains(node) || !t.view?.contains(box)) return;
        if (node.open) t.issueOpen.add(number);
        else t.issueOpen.delete(number);
        syncRow();
        if (node.open) pump();
      };
      return node;
    }

    // Scope translation updates to a single row. When a title above the current
    // viewport grows to two languages, keep the reader's first visible row fixed.
    function sync(number) {
      const scroll = box.closest('#scroll');
      const top = scroll?.scrollTop && toolbar.getBoundingClientRect().bottom;
      const anchor = top && [...list.children].find((node) => node.getBoundingClientRect().bottom > top);
      const before = anchor && anchor.getBoundingClientRect().top;
      syncTools();
      if (number) rows.get(number)?.sync();
      else for (const row of list.children) row.sync();
      if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - before;
    }
    function show() {
      const all = items();
      const open = all.filter((issue) => state(issue) === 'open').length;
      const counts = { all: all.length, open, closed: all.length - open };
      const visible = filtered();
      const shown = visible.slice(0, t.issueLimit);
      const initial = t.issueItems == null;
      toolbar.hidden = initial;
      for (const button of filters.children) {
        const id = button.dataset.filter;
        const selected = id === t.issueFilter;
        button.classList.toggle('on', selected);
        button.setAttribute('aria-pressed', String(selected));
        button.setAttribute('aria-label', `${FILTERS[id]} ${counts[id]}`);
        button.lastChild.textContent = counts[id];
      }
      syncTools();
      refresh.disabled = t.issueBusy;
      refresh.firstChild.classList.toggle('spin', !initial && !!t.issueBusy);
      refresh.setAttribute('aria-busy', String(!!t.issueBusy));
      feedback.replaceChildren();
      if (initial && t.issueBusy) feedback.append(loading('正在读取问题…'));
      else if (t.issueError)
        feedback.append(
          notice(
            t.issueError,
            btn('link', '重试', () => load(true)),
          ),
        );
      else if (!visible.length && !t.issueBusy)
        feedback.append(
          empty(all.length ? `没有${FILTERS[t.issueFilter]}的问题` : '还没有公开的问题', null, 'CircleDot'),
        );
      // Pagination appends only new rows. Retain open Markdown and focus on refresh failures.
      for (const [i, issue] of shown.entries()) {
        const number = key(issue);
        if (!rows.has(number)) rows.set(number, issueNode(issue));
        const node = rows.get(number);
        if (node !== list.children[i]) list.insertBefore(node, list.children[i] || null);
        node.sync();
      }
      while (list.children.length > shown.length) list.lastChild.remove();
      pager.update(shown.length, visible.length);
      queueMicrotask(pump);
    }
    async function load(force) {
      if (t.issueBusy) return;
      t.issueBusy = true;
      t.issueError = null;
      show();
      try {
        const result = await invoke('issues', { name: t.name, force });
        t.issueItems = Array.isArray(result) ? result : [];
        t.issueLimit = PAGE_SIZE;
        const current = new Map(items().map((issue) => [key(issue), issue]));
        for (const [number, rec] of t.issueTranslations) {
          const issue = current.get(number);
          for (const field of ['title', 'body']) {
            if (rec[field]?.source !== issue?.[field]?.trim()) delete rec[field];
          }
          if (!rec.title && !rec.body) t.issueTranslations.delete(number);
        }
        for (const number of t.issueOpen) if (!current.has(number)) t.issueOpen.delete(number);
        if (!t.issueTranslations.size) t.issueDual = false;
      } catch (error) {
        t.issueError = String(error);
      } finally {
        t.issueBusy = false;
        t.view?.querySelector('.issue-list')?.show(!t.issueError);
      }
    }
    box.sync = sync;
    box.show = (reset) => {
      if (reset) {
        list.replaceChildren();
        rows.clear();
      }
      show();
    };
    if (t.issueItems == null && !t.issueBusy && !t.issueError) void load(false);
    else show();
    return box;
  }
  return { render };
}
