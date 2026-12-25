import { candidateReview } from './verification.js';
import { badge, slug, repoLabel } from './platform.js';
import { chord, isMac, keycap } from './os.js';
import {
  icon,
  div,
  el,
  btn,
  small,
  act,
  space,
  muted,
  avatar,
  info,
  busy,
  notice,
  empty,
} from './elements.js';
// The search trail belongs to this window only. Completion updates its own entry,
// never another query, the editable draft, or the open document.
export function createSearch({ invoke, track, target, openRepo, findTab, go, configured, recent, reveal }) {
  const $ = (s) => document.querySelector(s);
  const list = $('#results'),
    heading = $('#resultHead'),
    input = el('input');
  const trail = [];
  let at = -1,
    semantic = true;
  const current = () => trail[at];
  input.id = 'q';
  input.type = 'search';
  input.placeholder = '描述需求，或输入 owner/repo';
  input.setAttribute('aria-label', '搜索公开仓库');
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = 400;
  const mode = el('select');
  mode.setAttribute('aria-label', '搜索方式');
  for (const [value, label] of [
    ['semantic', '语义搜索'],
    ['keyword', '关键词'],
  ]) {
    const opt = el('option', '', label);
    opt.value = value;
    mode.append(opt);
  }
  const modeBox = div('mode', icon('Sparkles', 16), mode, icon('ChevronDown', 12));
  function setMode(type) {
    semantic = type;
    mode.value = type ? 'semantic' : 'keyword';
    modeBox.firstChild.replaceWith(icon(type ? 'Sparkles' : 'Search', 16));
    mode.title = type ? '语义搜索 · 切换方式' : '关键词搜索 · 切换方式';
    modeBox.classList.toggle('keyword', !type);
  }
  setMode(semantic);
  mode.onchange = () => {
    setMode(mode.value === 'semantic');
    input.focus();
  };
  const form = el(
    'form',
    'search',
    modeBox,
    input,
    btn('key-focus', `聚焦搜索 · ${chord('Mod', 'K')}`, () => focus(), el('kbd', '', keycap('Mod', 'K'))),
    small('ArrowRight', `搜索 · ${chord('Enter')}`, () => submit(input.value)),
  );
  form.onsubmit = (e) => {
    e.preventDefault();
    submit(input.value);
  };
  const prev = small('ChevronLeft', '上一次搜索', () => goto(at - 1)),
    next = small('ChevronRight', '下一次搜索', () => goto(at + 1));
  $('#finder').append(form);
  const source = el('select', 'search-source');
  source.setAttribute('aria-label', '搜索平台');
  for (const [key, label] of [
    ['github', 'GitHub'],
    ['gitee', 'Gitee'],
    ['all', '全部平台'],
  ])
    source.append(new Option(label, key));
  source.title = '搜索平台 · 仅在提交时发送搜索';
  const caption = el('span');
  const switcher = div('scope', icon('Globe', 13), caption, source, icon('ChevronDown', 12));
  function setScope(scope) {
    source.value = scope;
    caption.textContent = source.selectedOptions[0].text;
    switcher.dataset.source = scope;
  }
  setScope('github');
  source.onchange = () => {
    setScope(source.value);
    input.focus();
  };
  const tools = div('search-tools', switcher);
  heading.before(tools);
  tools.append(heading);

  function focus(clear = false) {
    reveal();
    if (clear) input.value = '';
    input.focus();
    input.select();
  }
  function goto(index) {
    if (!trail[index]) return;
    if (current()) current().y = list.scrollTop;
    at = index;
    const entry = current();
    input.value = entry.q;
    setScope(entry.source);
    setMode(entry.semantic);
    render(entry.y);
  }
  async function submit(raw, type = semantic, scope = source.value) {
    const q = raw.trim();
    if (!q) return focus();
    reveal();
    const name = target(q, scope);
    if (name) {
      // A pasted repository URL is still the user's editable draft. Opening
      // the result must not snap the field back to the previous search.
      openRepo(name);
      return;
    }
    if (current()?.busy && current().q === q && current().semantic === type && current().source === scope)
      return;
    const entry = { q, semantic: type, source: scope, busy: true, y: 0 };
    trail.splice(at + 1, Infinity, entry);
    goto(at + 1);
    if (trail.length > 10) {
      trail.shift();
      at--;
    }
    try {
      entry.data = await invoke('search', { query: q, semantic: type, source: scope });
      const items = entry.data.items || [];
      entry.picks = new Set(
        items.slice(0, Math.min(8, entry.data.rankedCount || 0)).map((r) => r.name.toLowerCase()),
      );
      entry.data.items = [];
      append(entry, items);
    } catch (e) {
      entry.error = String(e);
    }
    entry.busy = false;
    if (entry === current()) render(0);
  }
  function append(entry, items) {
    const seen = new Set(entry.data.items.map((row) => row.name.toLowerCase()));
    for (const row of items) {
      const key = row.name.toLowerCase();
      if (seen.has(key)) continue;
      entry.data.items.push(row);
      seen.add(key);
    }
  }
  function pagination(entry) {
    const cursor = entry.data.next;
    const root = div('search-pagination');
    if (entry.moreNote) root.append(muted(entry.moreNote));
    if (!cursor || (Array.isArray(cursor) && !cursor.length)) return root;
    const load = btn(
      'action more-results',
      entry.moreError ? '重试加载' : '加载更多',
      async () => {
        if (entry.loading || entry.data.next !== cursor || current() !== entry) return;
        entry.loading = true;
        load.disabled = true;
        load.replaceChildren(icon('LoaderCircle', 14), '加载中…');
        try {
          const page = await invoke('search_more', { cursor });
          append(entry, page.items || []);
          entry.moreError = false;
          entry.moreNote = page.note;
          entry.data.next = page.next;
        } catch (e) {
          entry.moreNote = String(e);
          entry.moreError = true;
        } finally {
          entry.loading = false;
          if (entry === current()) render(list.scrollTop, true);
        }
      },
      icon(entry.loading ? 'LoaderCircle' : 'ChevronDown', 14),
      entry.loading ? '加载中…' : entry.moreError ? '重试加载' : '加载更多',
    );
    load.disabled = !!entry.loading;
    root.append(load);
    return root;
  }
  function pick(r, bg = false) {
    const entry = current();
    if (entry && !entry.used) {
      track('picked');
      entry.used = true;
    }
    openRepo(r.name, bg);
  }
  function row(r, review) {
    const [owner, name] = slug(r.name).split('/');
    const body = btn(
      'result-body',
      repoLabel(r.name),
      (e) => pick(r, e.metaKey || e.ctrlKey),
      div('line', avatar(r.name), el('b', '', name), muted(owner), space(), badge(r.name)),
      el('p', 'snippet', r.reason || r.brief?.summary || r.description || '暂无项目简介'),
      info({ language: r.language, stars: r.stars }, true),
    );
    body.title = [repoLabel(r.name), r.reason, r.description, r.quote && `原文 · ${r.quote}`, r.license]
      .filter(Boolean)
      .join('\n');
    const action = btn('result-action', '后台打开', () => pick(r, !findTab(r.name)));
    const detail = review?.detail(r);
    const card = detail
      ? div('result reviewed', div('result-main', body, action), detail)
      : div('result', body, action);
    card.dataset.name = r.name;
    if (r.quote && (!detail || detail.classList.contains('review-skip'))) {
      const summary = el('summary', '', '原文');
      (card.querySelector('.result-main') || card).append(
        el('details', 'match', summary, el('p', '', r.quote)),
      );
    }
    return card;
  }
  function update() {
    for (const card of list.querySelectorAll('.result')) {
      const t = findTab(card.dataset.name),
        selected = t?.current;
      const body = card.querySelector('.result-body'),
        action = card.querySelector('.result-action');
      const [ico, label] = !t
        ? ['Plus', '后台打开']
        : t.error || t.data?.briefError
          ? ['CircleAlert', '有错误']
          : t.busy
            ? ['LoaderCircle', '解析中']
            : selected
              ? ['Eye', '阅读中']
              : t.bg && !t.seen
                ? ['', '未读']
                : ['Check', '已打开'];
      card.classList.toggle('selected', !!selected);
      body.setAttribute('aria-current', selected ? 'page' : 'false');
      action.className = `result-action ${t ? 'opened' : ''}`;
      action.title = t
        ? `${label} · 切换到 ${repoLabel(t.name)}`
        : `后台打开 · ${isMac() ? '⌘点击项目' : 'Ctrl+点击项目'}`;
      action.setAttribute('aria-label', label + ' ' + repoLabel(card.dataset.name));
      action.replaceChildren(ico ? icon(ico, 15) : el('i', 'unread'));
    }
  }
  function render(y = list.scrollTop, appendOnly = false) {
    const previous = appendOnly
      ? new Map([...list.querySelectorAll('.result')].map((card) => [card.dataset.name, card]))
      : new Map();
    const focus = appendOnly && list.contains(document.activeElement) ? document.activeElement : null;
    const entry = current();
    prev.hidden = at < 1;
    next.hidden = at >= trail.length - 1;
    if (entry?.data?.items?.length && !entry.review) {
      entry.review = candidateReview(entry, invoke, () => {
        if (entry !== current()) return;
        const focused = document.activeElement.closest('.result')?.dataset.name;
        const picker = document.activeElement.closest('.review-filters select')?.getAttribute('aria-label');
        render(0);
        if (picker)
          [...list.querySelectorAll('.review-filters select')]
            .find((s) => s.getAttribute('aria-label') === picker)
            ?.focus({ preventScroll: true });
        if (focused)
          [...list.querySelectorAll('.result')]
            .find((card) => card.dataset.name === focused)
            ?.querySelector('.result-body')
            .focus();
      });
    }
    const items = entry ? (entry.review?.results() ?? []) : recent().slice(0, 8);
    heading.hidden = !entry;
    const total = entry?.data?.items?.length;
    const count = muted(total > items.length ? `${items.length}/${total}` : String(items.length));
    heading.replaceChildren(el('b', '', '结果'), space(), prev, next);
    if (entry?.data) heading.firstChild.after(count);
    list.setAttribute('aria-label', entry ? '搜索结果' : '最近解析');
    list.replaceChildren();
    if (entry?.busy)
      list.append(busy(entry.semantic && configured() ? '正在核对候选项目…' : '正在检索仓库…'));
    else if (entry?.error)
      list.append(
        empty(
          entry.error,
          act('RefreshCw', '重试', () => submit(entry.q, entry.semantic, entry.source)),
          'CircleAlert',
        ),
      );
    else {
      if (entry?.data?.note)
        list.append(notice(entry.data.note, !configured() && btn('link', '设置', () => go('settings'))));
      if (entry?.data?.queries?.length) {
        const terms = el(
          'details',
          'menu terms',
          el('summary', '', icon('ListFilter', 15)),
          div('popup', el('b', '', '检索词'), el('p', '', entry.data.queries.join(' · '))),
        );
        terms.firstChild.setAttribute('aria-label', '查看检索词');
        count.after(terms);
      }
      if (entry?.review) list.append(entry.review.tools());
      const picks = entry?.picks;
      const grouped = picks?.size && entry.review?.ranked();
      let group;
      for (const r of items) {
        const picked = picks?.has(r.name.toLowerCase());
        if (grouped && group !== picked) {
          group = picked;
          list.append(div('result-section', picked && icon('Sparkles', 13), picked ? 'AI 精选' : '其他候选'));
        }
        const card = previous.get(r.name) || row(r, entry?.review);
        card.classList.toggle('ai-pick', !!picked && !grouped);
        list.append(card);
      }
      if (!items.length && entry?.review) {
        list.append(empty('没有符合筛选的候选', btn('link', '查看全部', entry.review.reset), 'ListFilter'));
      } else if (!items.length)
        list.append(
          entry
            ? empty(
                '没有匹配的公开项目。',
                btn('link', '修改搜索', () => focus()),
                'Search',
              )
            : div(
                'start',
                el('b', '', '从一次搜索开始'),
                el('p', '', '输入关键词、仓库链接或 owner/repo。'),
                div('hint', el('kbd', '', keycap('Mod', 'K')), '聚焦搜索'),
                div('hint', el('kbd', '', keycap('Mod', 'Enter')), '后台打开所选项目'),
                div('hint', el('kbd', '', keycap('Mod', '1–9')), '切换页签'),
              ),
        );
    }
    if (entry?.data && (entry.data.next || entry.moreNote)) list.append(pagination(entry));
    update();
    if (focus?.isConnected) focus.focus({ preventScroll: true });
    list.scrollTop = y;
  }
  function key(e) {
    const button = e.target.closest('.result-body');
    if (e.target !== input && !button) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      input.value = current()?.q || '';
      if (current()) {
        setScope(current().source);
        setMode(current().semantic);
      }
      input.blur();
      button?.blur();
      return;
    }
    if (e.key === 'ArrowDown' || (button && e.key === 'ArrowUp')) {
      e.preventDefault();
      const buttons = [...list.querySelectorAll('.result-body')];
      const index = buttons.indexOf(button) + (e.key === 'ArrowDown' ? 1 : -1);
      if (index < 0) input.focus();
      else buttons[index]?.focus();
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (button) {
        const name = button.closest('.result').dataset.name;
        if (!findTab(name)) pick({ name }, true);
      } else {
        const name = target(input.value.trim(), source.value);
        if (name) openRepo(name, true);
        else submit(input.value);
      }
    }
  }
  render();
  return {
    focus,
    submit,
    key,
    update,
    refresh() {
      if (!current()) render();
      else update();
    },
  };
}
