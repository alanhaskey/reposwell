import { btn, div, el, icon, loading, muted, notice, segment, small, space } from './elements.js';
import { createPager, PAGE_SIZE } from './paging.js';
import { parallelText } from './reading.js';

const FILTERS = { all: '全部', open: '开放', closed: '已关闭' };

function issueState(issue) {
  return issue.state === 'closed' ? 'closed' : 'open';
}

export function createIssues({ invoke, date, settings, configure, renderBody }) {
  function record(t, issue) {
    return t.issueTranslations?.get(String(issue.number));
  }
  function repaint(t) {
    const scroller = document.querySelector('#scroll');
    const y = scroller?.scrollTop || 0;
    if (t.issueBox) t.issueRender?.();
    if (scroller) scroller.scrollTop = y;
  }
  function beginTranslation(t, issue, dual) {
    const number = String(issue.number);
    t.issueTranslations ??= new Map();
    t.issueTranslations.set(number, {
      status: 'loading',
      showZh: true,
      dual: !!dual,
      sourceTitle: issue.title || '',
      sourceBody: issue.body || '',
    });
  }
  async function finishTranslation(t, issue) {
    const number = String(issue.number);
    const current = t.issueTranslations?.get(number);
    if (!current || current.status !== 'loading') return;
    try {
      const value = await invoke('translate_issue', {
        title: issue.title || '',
        body: issue.body || '',
      });
      const still = t.issueTranslations?.get(number);
      if (!still || still.status !== 'loading') return;
      t.issueTranslations.set(number, {
        status: 'done',
        showZh: still.showZh,
        dual: !!still.dual,
        title: String(value?.title || ''),
        body: String(value?.body || ''),
        failed: Number(value?.failed) || 0,
        sourceTitle: still.sourceTitle,
        sourceBody: still.sourceBody,
      });
    } catch (error) {
      t.issueTranslations.set(number, {
        status: 'error',
        showZh: false,
        dual: false,
        error: String(error),
        sourceTitle: issue.title || '',
        sourceBody: issue.body || '',
      });
    }
    repaint(t);
  }
  async function translateIssue(t, issue, dual) {
    if (record(t, issue)?.status === 'loading') return;
    if (!settings().hasKey) return configure();
    beginTranslation(t, issue, dual);
    repaint(t);
    await finishTranslation(t, issue);
  }
  function batchTargets(t) {
    const all = Array.isArray(t.issueItems) ? t.issueItems : [];
    const list =
      !t.issueFilter || t.issueFilter === 'all'
        ? all
        : all.filter((issue) => issueState(issue) === t.issueFilter);
    return list.slice(0, Math.min(t.issueLimit || PAGE_SIZE, list.length));
  }
  function translateBatch(t, dualMode) {
    const targets = batchTargets(t);
    if (!targets.length) return;
    const allDual =
      targets.length > 0 &&
      targets.every((issue) => {
        const rec = record(t, issue);
        return rec?.status === 'done' && rec.showZh && rec.dual;
      });
    const wantedDual = dualMode ? !allDual : false;
    if (!settings().hasKey) return configure();
    const launches = [];
    let changed = false;
    for (const issue of targets) {
      const rec = record(t, issue);
      if (rec?.status === 'loading') {
        rec.showZh = true;
        rec.dual = wantedDual;
        changed = true;
        continue;
      }
      if (rec?.status === 'done') {
        rec.showZh = true;
        rec.dual = wantedDual;
        changed = true;
        continue;
      }
      if (dualMode && !wantedDual) continue;
      beginTranslation(t, issue, wantedDual);
      launches.push(issue);
      changed = true;
    }
    if (changed) repaint(t);
    if (launches.length)
      void Promise.all(launches.map((issue) => finishTranslation(t, issue)));
  }
  function controls(t, issue, rec) {
    const busy = rec?.status === 'loading';
    const done = rec?.status === 'done';
    const label = busy
      ? '翻译中…'
      : done
        ? rec.showZh
          ? '看原文'
          : '看译文'
        : rec?.status === 'error'
          ? '重试翻译'
          : '译成中文';
    const translate = btn(
      'link issue-translate',
      label,
      () => {
        if (busy) return;
        if (done) {
          rec.showZh = !rec.showZh;
          if (!rec.showZh) rec.dual = false;
          repaint(t);
          return;
        }
        return translateIssue(t, issue, rec?.dual ?? false);
      },
      icon(busy ? 'LoaderCircle' : 'Languages', 14),
      el('span', '', label),
    );
    translate.disabled = busy;
    const dual = btn(
      'link issue-dual',
      '双语对照',
      () => {
        if (busy) return;
        if (done) {
          rec.showZh = true;
          rec.dual = !rec.dual;
          repaint(t);
          return;
        }
        return translateIssue(t, issue, true);
      },
      icon('Columns2', 14),
      '双语对照',
    );
    dual.setAttribute('aria-pressed', String(!!(done && rec.showZh && rec.dual)));
    dual.disabled = busy;
    const tools = div('issue-tools', translate, dual);
    if (rec?.status === 'error')
      tools.append(el('span', 'issue-translate-error caution', rec.error || '翻译失败'));
    return tools;
  }
  function titleNode(issue, rec) {
    const original = issue.title || '（无标题）';
    if (rec?.status !== 'done' || !rec.showZh) return el('span', 'issue-title', original);
    const translated = rec.title?.trim() || original;
    if (!rec.dual) return el('span', 'issue-title', translated);
    return div(
      'issue-title issue-title-dual',
      el('span', 'issue-title-original', original),
      el('span', 'issue-title-zh', translated),
    );
  }
  function issueNode(t, issue) {
    const rec = record(t, issue);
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
    const summary = el(
      'summary',
      '',
      icon('ChevronRight', 16),
      icon(state === 'closed' ? 'CircleCheck' : 'CircleDot', 16),
      el('span', 'issue-state', state === 'closed' ? '已关闭' : '开放'),
      el('strong', 'issue-number', `#${number}`),
      titleNode(issue, rec),
      labels,
      space(),
      meta,
    );
    const body = div('issue-body');
    let filled = false;
    function fill() {
      if (filled) return;
      filled = true;
      body.append(controls(t, issue, rec));
      if (rec?.status === 'loading') {
        body.append(loading('正在翻译问题…'));
        return;
      }
      if (rec?.status === 'error') {
        body.append(notice(`翻译失败：${rec.error || '请重试'}`));
      }
      const showZh = rec?.status === 'done' && rec.showZh;
      const source = issue.body?.trim() || '';
      if (!source) {
        body.append(muted('这个问题没有正文。'));
        return;
      }
      if (showZh && rec.body?.trim()) {
        const translated = renderBody(t, rec.body);
        if (rec.dual) {
          const original = renderBody(t, source);
          if (original !== translated) parallelText(translated, original);
        }
        body.append(translated);
        if (rec.failed) body.append(muted(`${rec.failed} 段未能翻译，已保留原文。`));
      } else {
        body.append(renderBody(t, source));
      }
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
      const targets = batchTargets(t);
      const loadingCount = targets.filter((issue) => record(t, issue)?.status === 'loading').length;
      const allDual =
        targets.length > 0 &&
        targets.every((issue) => {
          const rec = record(t, issue);
          return rec?.status === 'done' && rec.showZh && rec.dual;
        });
      const translateAll = btn(
        'link issue-translate-all',
        '译成中文',
        () => translateBatch(t, false),
        icon('Languages', 14),
        '译成中文',
      );
      const dualAll = btn(
        'link issue-dual-all',
        '双语对照',
        () => translateBatch(t, true),
        icon('Columns2', 14),
        '双语对照',
      );
      dualAll.setAttribute('aria-pressed', String(allDual));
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
          all.length ? space() : null,
          all.length ? translateAll : null,
          all.length ? dualAll : null,
          loadingCount
            ? el(
                'span',
                'issue-batch-status',
                icon('LoaderCircle', 14),
                `正在翻译 ${loadingCount} 个问题…`,
              )
            : null,
        ),
      );
      if (t.issueBusy) {
        box.append(loading('正在读取问题…'));
        return;
      }
      if (t.issueError) {
        box.append(notice(t.issueError, btn('link', '重试', () => load(true))));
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
      for (const issue of list.slice(0, limit)) box.append(issueNode(t, issue));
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
        if (t.issueTranslations) {
          const current = new Map(t.issueItems.map((issue) => [String(issue.number), issue]));
          for (const [number, rec] of t.issueTranslations) {
            const issue = current.get(number);
            if (
              !issue ||
              rec.sourceTitle !== (issue.title || '') ||
              rec.sourceBody !== (issue.body || '')
            )
              t.issueTranslations.delete(number);
          }
        }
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
