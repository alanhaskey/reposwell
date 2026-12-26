import { btn, div, el, icon, muted, small, space, loading, notice, segment } from './elements.js';
import { createPager, PAGE_SIZE } from './paging.js';

const FILTERS = { all: '全部', open: '开放', closed: '已关闭' };

function issueState(issue) {
  return issue.state === 'closed' ? 'closed' : 'open';
}

function issueNode(t, issue, renderBody, { date, external }) {
  const state = issueState(issue);
  const number = String(issue.number);
  const labels = div(
    'issue-labels',
    ...(issue.labels || []).slice(0, 6).map((name) => el('span', 'issue-label', name)),
  );
  const updated = issue.updated || issue.created;
  const meta = div(
    'issue-meta',
    issue.author && muted(`@${issue.author}`),
    updated && muted(date ? date(updated) : updated),
    issue.comments > 0 &&
      el('span', 'issue-comments', icon('MessageSquare', 14), String(issue.comments)),
  );
  const original = btn(
    'link issue-original',
    '在原站查看',
    (event) => {
      event.preventDefault();
      return external(issue.url);
    },
    icon('ArrowUpRight', 14),
    '在原站查看',
  );
  const summary = el(
    'summary',
    '',
    icon('ChevronRight', 16),
    icon(state === 'closed' ? 'CircleCheck' : 'CircleDot', 16),
    el('span', 'issue-state', state === 'closed' ? '已关闭' : '开放'),
    el('strong', 'issue-number', `#${number}`),
    el('span', 'issue-title', issue.title || '（无标题）'),
    labels,
    space(),
    meta,
    original,
  );
  const body = div('issue-body');
  let filled = false;
  function fill() {
    if (filled) return;
    filled = true;
    if (issue.body?.trim()) body.append(renderBody(t, issue.body));
    else body.append(muted('这个问题没有正文。'));
    if (issue.truncated) body.append(muted('正文较长，已截断。'));
    if (issue.url)
      body.append(
        div(
          'issue-readonly',
          muted('只读'),
          space(),
          btn(
            'link',
            '在原站查看',
            (event) => {
              event.preventDefault();
              return external(issue.url);
            },
            icon('ArrowUpRight', 14),
            '在原站查看',
          ),
        ),
      );
  }
  const node = el('details', 'issue');
  node.dataset.issue = number;
  node.dataset.state = state;
  node.append(summary, body);
  node.open = t.issueOpen?.has(number) ?? false;
  if (node.open) fill();
  node.ontoggle = (event) => {
    if (event.target !== node || !node.isConnected) return;
    if (node.open) fill();
    t.issueOpen ??= new Set();
    if (node.open) t.issueOpen.add(number);
    else t.issueOpen.delete(number);
  };
  return node;
}

export function createIssues({ invoke, date, external, renderBody }) {
  function render(t) {
    const r = t.data;
    const box = div('issue-list');
    t.issuePager?.disconnect();
    const pager = createPager(() => {
      t.issueLimit = Math.min(visible().length, (t.issueLimit || PAGE_SIZE) + PAGE_SIZE);
      show();
    });
    t.issuePager = pager;
    const visible = () => {
      const items = Array.isArray(t.issueItems) ? t.issueItems : [];
      if (!t.issueFilter || t.issueFilter === 'all') return items;
      return items.filter((issue) => issueState(issue) === t.issueFilter);
    };
    function show() {
      const all = Array.isArray(t.issueItems) ? t.issueItems : [];
      const open = all.filter((issue) => issueState(issue) === 'open').length;
      const closed = all.length - open;
      t.issueLimit ??= PAGE_SIZE;
      const list = visible();
      const limit = Math.min(t.issueLimit, list.length);
      box.replaceChildren(
        div(
          'line issue-head',
          el('h3', '', '问题'),
          all.length ? muted(`开放 ${open} · 已关闭 ${closed}`) : null,
          space(),
          small('RefreshCw', '刷新问题', () => load(true)),
        ),
        div(
          'issue-toolbar',
          segment(FILTERS, t.issueFilter || 'all', (key) => {
            t.issueFilter = key;
            t.issueLimit = PAGE_SIZE;
            if (t.issueBox?.isConnected) t.issueRender?.();
          }),
          space(),
          muted('只读'),
        ),
      );
      if (t.issueBusy) {
        box.append(loading('正在读取问题…'));
        return;
      }
      if (t.issueError) {
        box.append(
          notice(t.issueError, btn('link', '重试', () => load(true))),
        );
        if (!all.length) return;
      }
      if (!all.length) {
        box.append(muted('还没有公开的问题。'));
        return;
      }
      if (!list.length) {
        box.append(muted(`没有${FILTERS[t.issueFilter] || ''}的问题。`));
        return;
      }
      for (const issue of list.slice(0, limit))
        box.append(issueNode(t, issue, renderBody, { date, external }));
      pager.update(limit, list.length);
      if (limit < list.length) box.append(pager.node);
    }
    async function load(force = false) {
      if (t.issueBusy) return;
      t.issueBusy = true;
      t.issueError = null;
      if (force) t.issueLimit = PAGE_SIZE;
      show();
      try {
        const rows = await invoke('issues', { name: r.name, force });
        t.issueItems = Array.isArray(rows) ? rows : [];
      } catch (error) {
        t.issueError = String(error);
      } finally {
        t.issueBusy = false;
        if (t.issueBox) t.issueRender?.();
      }
    }
    t.issueRender = show;
    t.issueBox = box;
    if (t.issueItems == null && !t.issueBusy && !t.issueError) void load(false);
    else show();
    return box;
  }
  return { render };
}
