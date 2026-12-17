/** 页签只用 owner/repo 作为身份。URL、大小写和同一仓库的文件链接不另开解析。 */
export function repoName(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s?#]+)\S*$/i.exec(raw);
  const name = match ? `${match[1]}/${match[2].replace(/\.git$/i, '')}` : raw;
  return /^[a-z\d][a-z\d-]*\/[\w.-]+$/i.test(name) ? name : null;
}

const SESSION_KEY = 'ga.repo-tabs.v1';

/** 只保存名字和顺序。刷新后未选中的页签不发请求，也不重新消耗模型额度。 */
export function restoreTabs() {
  try {
    const names = JSON.parse(sessionStorage.getItem(SESSION_KEY) || '[]');
    if (!Array.isArray(names)) return [];
    const tabs = [];
    for (const name of names) {
      if (typeof name !== 'string' || repoName(name) !== name) continue;
      if (!tabs.some(t => t.name.toLowerCase() === name.toLowerCase())) tabs.push(newTab(name));
    }
    return tabs;
  } catch {
    return [];
  }
}

export function saveTabs(tabs) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(tabs.map(t => t.name)));
  } catch { /* 禁用站点存储时仍然可以在当前页面切换。 */ }
}

export function newTab(name) {
  return {
    name, chip: null, label: null, view: null, error: null, raw: false, scrollY: 0,
    loading: false, stage: null, request: null,
    background: false, shown: false, rendered: null,
    tree: null, treeOpen: new Set(), treeScroll: 0,
    readmeOpen: false, readmeScroll: 0, translation: null, showZh: false, translating: false,
    pdfLoading: null,
  };
}
