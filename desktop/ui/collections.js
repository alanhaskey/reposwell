import {
  act,
  avatar,
  btn,
  busy,
  div,
  el,
  empty,
  head,
  icon,
  info,
  muted,
  notice,
  small,
} from './elements.js';
import { badge, platform, provider, repoLabel, slug } from './platform.js';

const batch = 40;
const normalize = (text) => text.normalize('NFKC').toLowerCase().trim();
const termsFor = (text) => normalize(text).split(/\s+/).filter(Boolean);
const identity = (name) => name.toLowerCase(); // includes the platform namespace
const orderByName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
function selector(label, options) {
  const select = el('select');
  select.setAttribute('aria-label', label);
  for (const [value, title] of Object.entries(options)) select.append(new Option(title, value));
  return select;
}
// Only public card fields + summaries already on the device. Build one full index
// per snapshot; rendering a batch must not limit which projects can be found.
function indexFor(saved, library, items) {
  const local = new Map(library.map((r) => [identity(r.name), r]));
  const rows = saved ? library.filter((r) => r.saved) : items;
  return rows.map((row) => {
    const card = local.get(identity(row.name));
    const topics = [...new Set([...(row.topics || []), ...(card?.topics || [])])];
    const intro = card?.brief?.summary || card?.intro || row.intro;
    const description = row.description || card?.description;
    const language = row.language || card?.language;
    const license = row.license || card?.license;
    const pushed = row.pushed || card?.pushed;
    const search = normalize(
      [
        row.name,
        platform(row.name),
        description,
        card?.description,
        card?.language,
        language,
        license,
        intro,
        card?.intro,
        row.intro,
        ...topics,
      ]
        .filter(Boolean)
        .join(' '),
    );
    return { row, card, topics, intro, description, language, license, pushed, search };
  });
}

export function collectionPage({
  kind,
  read,
  scroll,
  go,
  openRepo,
  track,
  refresh,
  chosen,
  toggleCompare,
  saveRepo,
}) {
  const saved = kind === 'saved';
  const title = saved ? '我的收藏' : '我的标星';
  const root = div('surface collection');
  root.dataset.collection = kind;
  const input = el('input', 'filter');
  input.type = 'search';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.placeholder = '搜索名称、作者、简介、语言或话题';
  input.setAttribute('aria-label', `搜索${title}`);
  const clear = small('X', '清空搜索', () => {
    input.value = '';
    search();
    input.focus();
  });
  const field = div('collection-search', icon('Search', 16), input, clear);
  const source = selector('收藏平台', { all: '全部平台', github: 'GitHub', gitee: 'Gitee' });
  const order = selector('排序方式', {
    default: saved ? '最近浏览' : '最近标星',
    pushed: '最近推送',
    popular: '星数最多',
    name: '名称排序',
  });
  const counter = el('span', 'collection-count');
  counter.setAttribute('role', 'status');
  const status = el('span', 'collection-status');
  const reload = small('RefreshCw', '刷新标星', () => refresh(true));
  const tools = div('collection-tools', field, saved && source, order);
  const notes = div('collection-note');
  const list = div('collection-list');
  const more = btn('action', '显示更多', () => {
    limit += batch;
    append();
  });
  const header = head(title, saved ? muted('本机收藏') : div('collection-sync', status, reload));
  header.firstChild.after(counter);
  root.append(header, tools, notes, list, div('collection-more', more));
  let index = [],
    matches = [],
    limit = batch,
    shown = 0,
    lastLibrary,
    lastItems,
    lastCompared,
    pending = false,
    terms = [],
    query = '',
    recorded = false,
    picked = false,
    timer;
  function record() {
    clearTimeout(timer);
    if (query && !recorded) {
      recorded = true;
      track(kind + '_search');
    }
  }
  function search() {
    clear.hidden = !input.value;
    terms = termsFor(input.value);
    const next = terms.join(' ');
    if (next === query) return;
    query = next;
    recorded = picked = false;
    clearTimeout(timer);
    if (query) timer = setTimeout(record, 550);
    filter();
  }
  function reset() {
    input.value = '';
    source.value = 'all';
    if (query) search();
    else {
      clear.hidden = true;
      filter();
    }
    input.focus();
  }
  function pick(entry, background) {
    if (query) {
      record();
      if (!picked) {
        picked = true;
        track(kind + '_pick');
      }
    }
    openRepo(entry.row.name, background);
  }
  function renderRow(entry) {
    const { row, card, language, license, pushed, description, intro, topics } = entry;
    const [owner, name] = slug(row.name).split('/');
    const tags = topics.filter((topic) => terms.some((t) => normalize(topic).includes(t))).slice(0, 2);
    const matchingDescription = [description, card?.description, card?.intro, row.intro].find(
      (text) => text && terms.some((t) => !normalize(intro || '').includes(t) && normalize(text).includes(t)),
    );
    const text = matchingDescription || intro || description || '暂无项目简介';
    const details = info({ language, license, stars: row.stars ?? card?.stars });
    if (pushed && Number.isFinite(Date.parse(pushed)))
      details.append(
        el('span', 'push-date', icon('Clock3', 13), new Date(pushed).toLocaleDateString('zh-CN') + ' 推送'),
      );
    if (row.archived) details.append(el('span', 'caution', '已归档'));
    const body = btn(
      'collection-body',
      repoLabel(row.name),
      (e) => pick(entry, e.metaKey || e.ctrlKey),
      div(
        'collection-title',
        el('b', '', name),
        muted(owner),
        saved && badge(row.name),
        !saved && card?.saved && el('span', 'saved-flag', icon('Bookmark', 13), '已收藏'),
      ),
      el('p', '', text),
      tags.length > 0 &&
        div(
          'collection-tags',
          tags.map((tag) => el('span', '', `#${tag}`)),
        ),
      details,
    );
    body.title = [repoLabel(row.name), description, intro, topics.join(' · ')].filter(Boolean).join('\n');
    body.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        pick(entry, true);
      }
    };
    const actions = div(
      'collection-actions',
      small('Plus', '后台打开', () => pick(entry, true)),
    );
    // Only a library record can be compared or bookmarked. Neither action writes a GitHub Star.
    if (card) {
      const selected = chosen.has(card.name);
      const compare = small(
        'Scale',
        selected ? '移出对比' : '加入对比',
        () => toggleCompare(card.name),
        `icon ${selected ? 'active' : ''}`,
      );
      compare.setAttribute('aria-pressed', String(selected));
      actions.append(compare);
      if (saved)
        actions.append(small('BookMarked', '移出收藏', () => saveRepo(card.name), 'icon saved-bookmark'));
    }
    const node = div('row collection-row', avatar(row.name), body, actions);
    node.dataset.repo = row.name;
    return node;
  }
  function append() {
    const fragment = document.createDocumentFragment();
    while (shown < Math.min(limit, matches.length)) fragment.append(renderRow(matches[shown++]));
    list.append(fragment);
    more.hidden = shown >= matches.length;
    more.textContent = `显示更多 · ${shown} / ${matches.length}`;
  }
  function filter(resetPosition = true) {
    if (resetPosition) {
      limit = batch;
      if (root.isConnected) scroll.scrollTop = 0;
    }
    matches = index.filter(
      (e) =>
        (source.value === 'all' || provider(e.row.name) === source.value) &&
        terms.every((word) => e.search.includes(word)),
    );
    if (order.value === 'popular') matches.sort((a, b) => (b.row.stars ?? -1) - (a.row.stars ?? -1));
    if (order.value === 'pushed')
      matches.sort((a, b) => (Date.parse(b.pushed) || 0) - (Date.parse(a.pushed) || 0));
    if (order.value === 'name')
      matches.sort((a, b) =>
        orderByName.compare(slug(a.row.name).split('/')[1], slug(b.row.name).split('/')[1]),
      );
    const narrowed = !!query || source.value !== 'all';
    counter.textContent = narrowed ? `${matches.length} / ${index.length}` : String(index.length);
    list.replaceChildren();
    shown = 0;
    if (!matches.length) {
      more.hidden = true;
      if (!index.length && !narrowed)
        list.append(
          empty(
            saved ? '还没有收藏项目' : '还没有公开标星项目',
            act('Compass', '去发现', () => go('discover')),
            saved ? 'Bookmark' : 'Star',
          ),
        );
      else list.append(empty('没有匹配的项目', btn('link', '清除筛选', reset), 'Search'));
    } else append();
  }
  let anchor;
  function capture() {
    if (!root.isConnected || !scroll.scrollTop) return null;
    const top = tools.getBoundingClientRect().bottom;
    const node = [...list.children].find((n) => n.dataset.repo && n.getBoundingClientRect().bottom > top);
    return node && { name: node.dataset.repo, offset: node.getBoundingClientRect().top };
  }
  function restore() {
    if (!anchor || !root.isConnected) return;
    const node = [...list.children].find((n) => n.dataset.repo === anchor.name);
    if (node) scroll.scrollTop += node.getBoundingClientRect().top - anchor.offset;
    anchor = null;
  }
  function update() {
    const { library, stars, hasToken } = read();
    const items = saved ? undefined : stars?.items;
    if (root.isConnected) anchor ??= capture();
    const available = saved || !!(hasToken && items);
    reload.disabled = !hasToken || !!stars?.busy;
    reload.firstChild.classList.toggle('spin', !!stars?.busy);
    status.textContent = stars?.busy
      ? '同步中…'
      : stars?.at
        ? `GitHub · ${new Date(stars.at * 1000).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 同步`
        : 'GitHub';
    notes.replaceChildren();
    if (!saved && hasToken && items && (stars.note || stars.error))
      notes.append(notice(stars.error ? `同步失败，保留上次结果。${stars.error}` : stars.note));
    tools.hidden = counter.hidden = !available;
    reload.hidden = !hasToken;
    clear.hidden = !input.value;
    if (!available) {
      list.replaceChildren(
        !hasToken
          ? empty(
              '尚未配置 GitHub Token',
              btn('action', '打开设置', () => go('settings').view.section('general')),
              'LockKeyhole',
            )
          : stars?.error
            ? empty(
                stars.error,
                btn('action', '重试', () => refresh(true)),
                'CircleAlert',
              )
            : busy('正在同步 GitHub 标星…'),
      );
      more.hidden = true;
      return;
    }
    if (lastLibrary !== library || lastItems !== items) {
      lastLibrary = library;
      lastItems = items;
      index = indexFor(saved, library, items);
    } else if (lastCompared === [...chosen].join(',')) {
      // Sync progress/errors only change the header. Keep focused rows mounted.
      restore();
      return;
    }
    lastCompared = [...chosen].join(',');
    filter(false);
    restore();
  }
  input.oninput = (e) => {
    if (!e.isComposing) search();
  };
  input.oncompositionend = search;
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      input.value = '';
      search();
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      list.querySelector('.collection-body')?.focus();
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      record();
      if (matches.length) pick(matches[0], e.metaKey || e.ctrlKey);
    }
  };
  order.onchange = source.onchange = () => filter();
  root.focusSearch = () => {
    input.focus({ preventScroll: true });
    input.select();
  };
  root.refreshList = () => {
    // Several background analyses can complete before the user returns to this tab.
    if (root.isConnected) update();
    else pending = true;
  };
  root.suspend = () => {
    anchor = capture();
    record();
  };
  root.resume = () => {
    if (pending) {
      pending = false;
      update();
    } else restore();
  };
  root.dispose = () => clearTimeout(timer);
  update();
  return root;
}
