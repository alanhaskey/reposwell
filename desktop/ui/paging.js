import { btn, div } from './elements.js';

export const PAGE_SIZE = 15;

// Local lists only mount their first page. The remaining rows stay in memory
// (or in the fetched star/notification snapshot) until the reader asks for more.
export function createPager(load) {
  const button = btn('action page-more', '加载更多', load);
  const node = div('list-more', button);
  node.hidden = true;
  let observer;
  if (typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver(
      (entries) => {
        if (!node.isConnected) {
          observer.disconnect();
          return;
        }
        if (!node.hidden && entries.some((entry) => entry.isIntersecting)) load();
      },
      { root: document.querySelector('#scroll'), rootMargin: '80px 0px' },
    );
    observer.observe(node);
  }
  return {
    node,
    update(shown, total) {
      node.hidden = shown >= total;
      if (!node.hidden) {
        button.textContent = `加载更多 · ${shown} / ${total}`;
        button.title = '加载更多';
        button.setAttribute('aria-label', `加载更多（已显示 ${shown} / ${total} 条）`);
      }
    },
    resume() {
      observer?.observe(node);
    },
    disconnect() {
      observer?.disconnect();
    },
  };
}
