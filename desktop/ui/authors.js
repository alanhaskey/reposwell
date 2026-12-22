import { avatar, btn, div, el, empty, icon, info, small } from './elements.js';
import { badge, provider, slug } from './platform.js';

const keyFor = (source, owner) => `${source}:${owner.trim().toLowerCase()}`;

export function authorPage({ tab, invoke, openRepo }) {
  const root = div('surface author-page');
  const state =
    tab.authorState ??
    (tab.authorState = {
      items: [],
      page: 1,
      more: true,
      busy: false,
      error: null,
      note: null,
      loaded: false,
    });
  const list = div('author-list');
  const message = div('author-note');
  const count = el('span', 'author-count');
  const loadMore = btn('action author-more', '加载更多', () => load(true));
  const refresh = small('RefreshCw', '刷新作者仓库', () => load(false));
  const authorId = `${tab.source}:${tab.owner}`;

  function updateCount() {
    count.textContent = state.items.length ? `已加载 ${state.items.length} 个` : '公开仓库';
  }

  function tile(item) {
    const repo = slug(item.name).split('/').at(-1);
    const open = btn(
      'author-open',
      `打开 ${repo}`,
      () => openRepo(item.name),
      avatar(item.name),
      div(
        'author-main',
        div('author-title', el('b', '', repo), badge(item.name)),
        el('p', '', item.description || '暂无项目简介'),
        info({ language: item.language, stars: item.stars, license: item.license }),
      ),
      icon('ChevronRight', 17),
    );
    open.dataset.repo = item.name;
    return div('row author-row', open);
  }

  function render() {
    updateCount();
    message.replaceChildren();
    if (state.note) message.append(el('div', 'notice', icon('Info', 15), state.note));
    if (state.error)
      message.append(
        el(
          'div',
          'notice author-error',
          icon('CircleAlert', 15),
          state.error,
          btn('link', '重试', () => load(state.page > 1)),
        ),
      );
    list.replaceChildren(...state.items.map(tile));
    loadMore.hidden = state.busy || state.error || !state.more || !state.items.length;
    loadMore.disabled = state.busy;
    if (state.busy && !state.items.length)
      list.append(
        el(
          'div',
          'author-loading',
          icon('LoaderCircle', 18),
          state.page > 1 ? '正在加载更多…' : '正在读取公开仓库…',
        ),
      );
    else if (!state.items.length && !state.busy)
      list.append(empty(state.loaded ? '这个作者还没有公开仓库' : '暂无项目', null, 'FolderGit2'));
    refresh.disabled = state.busy;
  }

  async function load(more) {
    if (state.busy) return;
    const page = more ? state.page + 1 : 1;
    const previous = { items: state.items, page: state.page, more: state.more, loaded: state.loaded };
    state.busy = true;
    state.error = null;
    render();
    try {
      const result = await invoke('author_repositories', { owner: tab.owner, platform: tab.source, page });
      if (keyFor(result.platform, result.owner) !== keyFor(tab.source, tab.owner))
        throw Error('平台返回的作者不匹配');
      const seen = new Set((more ? previous.items : []).map((r) => r.name.toLowerCase()));
      const additions = result.items.filter(
        (r) =>
          provider(r.name) === tab.source &&
          !seen.has(r.name.toLowerCase()) &&
          seen.add(r.name.toLowerCase()),
      );
      state.items = more ? previous.items.concat(additions) : additions;
      state.owner = result.owner;
      state.page = result.page;
      state.more = !!result.more;
      state.note = result.note || null;
      state.loaded = true;
    } catch (e) {
      state.error = String(e);
      state.items = previous.items;
      state.page = previous.page;
      state.more = previous.more;
      state.loaded = previous.loaded;
    } finally {
      state.busy = false;
      render();
    }
  }

  root.append(
    div(
      'author-hero',
      avatar(authorId),
      div(
        'author-identity',
        div('author-kicker', '作者'),
        div('author-heading', el('h1', '', tab.owner), badge(authorId)),
        div('author-subtitle', '公开仓库', count),
      ),
      refresh,
    ),
    message,
    list,
    div('author-more-wrap', loadMore),
  );
  render();
  if (!state.loaded && !state.busy) void load(false);
  root.refreshList = render;
  return root;
}

export function authorIdentity(name) {
  const owner = slug(name).split('/')[0];
  return { owner, source: provider(name) };
}
export { keyFor as authorKey };
