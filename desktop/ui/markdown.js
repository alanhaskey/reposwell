import { isGitee, blobBase, refPath, repoUrl } from './platform.js';
import { mediaPreview } from './media.js';
import { mediaPath } from './resources.js';
import MarkdownIt from './markdownit.js';
import { div, el, icon, btn, toast } from './elements.js';

// Markdown and embedded HTML are both untrusted. Parse in a disconnected, inert
// template. Only copy text and explicitly supported structures to the live DOM.
const parser = new MarkdownIt({ html: true, linkify: true });
const lineBreakParser = new MarkdownIt({ html: true, linkify: true, breaks: true });
const allowed = new Set(
  'h1 h2 h3 h4 h5 h6 p br hr ul ol li dl dt dd blockquote pre code em strong del s b i u a img table caption thead tbody tfoot tr th td details summary div span sub sup kbd samp var ins mark small ruby rt abbr'.split(
    ' ',
  ),
);
const discard = new Set(
  'script style title iframe object embed audio video svg math template textarea noscript select button head'.split(
    ' ',
  ),
);
const slug = (value) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\-\s]/gu, '')
    .replace(/\s+/g, '-');

function markdown(source, lineBreaks = false) {
  const md = lineBreaks ? lineBreakParser : parser;
  const env = {},
    tokens = md.parse(source, env);
  for (const token of tokens) {
    if (!token.map) continue;
    const line = String(token.map[0] + 1);
    if (token.nesting === 1 || ['fence', 'code_block', 'hr'].includes(token.type))
      token.attrSet('data-line', line);
    if (token.type === 'html_block')
      token.content = token.content.replace(/^(\s*<[a-z][\w-]*)\b/i, `$1 data-line="${line}"`);
  }
  return md.renderer.render(tokens, md.options, env);
}
function resolve(raw, repo, path, media = false) {
  if (!raw || raw.length > 2048 || raw.includes('\\')) return;
  const branch = refPath(repo);
  const base = blobBase(repo);
  const file = path.split('/').map(encodeURIComponent).join('/');
  let url;
  try {
    url = new URL(/^\/(?!\/)/.test(raw) ? base + raw.slice(1) : raw, base + file);
  } catch {
    return;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  if (!media) return ['github.com', 'gitee.com'].includes(url.hostname) ? url.href : null;
  if (isGitee(repo.name)) {
    const base = repoUrl(repo.name).toLowerCase();
    const href = (url.origin + url.pathname).toLowerCase();
    return href.startsWith(base + '/raw/') || href.startsWith(base + '/blob/')
      ? url.origin + url.pathname
      : null;
  }
  if (
    (url.hostname === 'github.com' && url.pathname.startsWith('/user-attachments/assets/')) ||
    url.hostname === 'user-images.githubusercontent.com'
  )
    return url.origin + url.pathname;
  if (url.hostname === 'github.com' && url.pathname.startsWith(`/${repo.name}/raw/`))
    return 'https://raw.githubusercontent.com' + url.pathname.replace(`/${repo.name}/raw/`, `/${repo.name}/`);
  if (url.href.startsWith(base))
    return `https://raw.githubusercontent.com/${repo.name}/${branch}/${url.pathname.slice(new URL(base).pathname.length)}`;
  if (
    url.hostname === 'raw.githubusercontent.com' &&
    url.pathname.toLowerCase().startsWith(`/${repo.name.toLowerCase()}/`)
  )
    return url.origin + url.pathname;
}
function repoPath(raw, ctx) {
  const url = resolve(raw, ctx.repo, ctx.path, true);
  const prefix = isGitee(ctx.repo.name)
    ? blobBase(ctx.repo)
    : `https://raw.githubusercontent.com/${ctx.repo.name}/${refPath(ctx.repo)}/`;
  if (!url?.startsWith(prefix)) return null;
  try {
    return decodeURIComponent(url.slice(prefix.length).split(/[?#]/, 1)[0]);
  } catch {
    return null;
  }
}
function picture(src, ctx) {
  const raw =
    src.getAttribute('src') || src.querySelector('source')?.getAttribute('src') || src.getAttribute('href');
  const url = resolve(raw, ctx.repo, ctx.path, true);
  const alt =
    src.getAttribute('alt')?.trim() || src.getAttribute('title') || src.textContent.trim() || '媒体预览';
  if (!ctx.loadMedia || !url || /\.svg$/i.test(url)) return el('span', 'md-badge', alt);
  const fallback = url.startsWith('https://raw.githubusercontent.com/')
    ? url.replace(
        'https://raw.githubusercontent.com/' + ctx.repo.name + '/',
        repoUrl(ctx.repo.name) + '/blob/',
      )
    : url.startsWith('https://user-images.githubusercontent.com/')
      ? repoUrl(ctx.repo.name) + '#readme'
      : url;
  return mediaPreview(url, alt, ctx.loadMedia, () => ctx.external(fallback));
}
function link(src, node, ctx) {
  const raw = src.getAttribute('href');
  const bookmark = src.getAttribute('id') || src.getAttribute('name');
  if (bookmark) ctx.anchors.set(bookmark, node);
  if (!raw) return;
  let open;
  if (raw.startsWith('#')) {
    open = () => {
      let id = raw.slice(1);
      try {
        id = decodeURIComponent(id);
      } catch {}
      const target = ctx.anchors.get(id) || ctx.anchors.get(slug(id));
      if (!target) return toast('没有找到对应章节');
      revealBlock(target);
    };
  } else {
    const relative = repoPath(raw, ctx);
    if (relative && /\.(md|mdown|markdown)$/i.test(relative)) {
      node.dataset.doc = relative;
      node.title = relative;
      open = () => ctx.openDocument(relative, raw.split('#')[1]);
    } else {
      const url = resolve(raw, ctx.repo, ctx.path);
      if (!url) return;
      node.title = url;
      open = () => ctx.external(url).catch(toast);
    }
  }
  node.tabIndex = 0;
  node.setAttribute('role', 'link');
  node.onclick = (e) => {
    if (!e.target.closest('button,.media-host')) open();
  };
  node.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target === node) open();
  };
}
export function revealBlock(node, block = 'start') {
  for (let p = node; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
  node.scrollIntoView({ block });
}
function copy(src, parent, ctx) {
  if (src.nodeType === 3) {
    parent.append(src.data);
    return;
  }
  if (src.nodeType !== 1 || src.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
  const tag = src.localName;
  if (
    ['img', 'video', 'audio'].includes(tag) ||
    (tag === 'a' &&
      !src.querySelector('img') &&
      ((mediaPath.test(src.getAttribute('href')?.split('?')[0]) &&
        resolve(src.getAttribute('href'), ctx.repo, ctx.path, true)) ||
        src.getAttribute('href')?.startsWith('https://github.com/user-attachments/assets/')))
  ) {
    parent.append(picture(src, ctx));
    return;
  }
  if (discard.has(tag)) return;
  if (!allowed.has(tag)) {
    for (const child of src.childNodes) copy(child, parent, ctx);
    return;
  }
  const n = el(tag, '');
  const line = Number(src.getAttribute('data-line'));
  if (Number.isInteger(line) && line > 0 && line <= ctx.lines.length) n.dataset.line = String(line);
  const align = src.getAttribute('align') || src.style.textAlign;
  if (['left', 'center', 'right'].includes(align)) n.style.textAlign = align;
  if (tag === 'ol' && src.hasAttribute('start')) n.start = src.start;
  if (tag === 'details') n.open = src.open;
  if (tag === 'th' || tag === 'td') n.colSpan = Math.min(32, src.colSpan);
  if (tag === 'a') link(src, n, ctx);
  for (const child of src.childNodes) copy(child, n, ctx);
  if (/^h[1-6]$/.test(tag)) {
    const title = n.textContent.trim();
    n.dataset.heading = ctx.lines[line - 1]?.match(/^#{1,6}\s+(.+)$/)?.[1].trim() || title;
    const base = slug(title);
    let id = base,
      index = 1;
    while (ctx.anchors.has(id)) id = `${base}-${index++}`;
    ctx.anchors.set(id, n);
    if (src.id) ctx.anchors.set(src.id, n);
  }
  if (tag === 'li') {
    const text = n.querySelector(':scope > p')?.firstChild || n.firstChild;
    const task = text?.nodeType === 3 && text.data.match(/^\[([ xX])\]\s+/);
    if (task) {
      n.className = 'md-task';
      n.dataset.checked = String(task[1] !== ' ');
      text.data = text.data.slice(task[0].length);
      text.before(icon(task[1] === ' ' ? 'ScanLine' : 'CircleCheck', 16));
    }
  }
  if (tag === 'pre') {
    const code = n.querySelector('code');
    if (code?.dataset.line) n.dataset.line = code.dataset.line;
    if (code) delete code.dataset.line;
    const lang = src.querySelector('code')?.className.match(/\blanguage-([\w.+#-]{1,30})/)?.[1];
    const button = btn(
      'link',
      '复制代码',
      async () => {
        try {
          await navigator.clipboard.writeText(n.textContent);
        } catch {
          const selection = window.getSelection();
          selection.selectAllChildren(n);
          if (!document.execCommand('copy')) return toast('代码已选中，请按 ⌘C 复制');
          selection.removeAllRanges();
        }
        button.replaceChildren(icon('Check', 14), '已复制');
        setTimeout(() => button.replaceChildren(icon('Copy', 14), '复制'), 1500);
      },
      icon('Copy', 14),
      '复制',
    );
    parent.append(div('codebox', div('bar', lang || '代码', div('space'), button), n));
    return;
  }
  if (tag === 'table') {
    parent.append(div('md-table', n));
    return;
  }
  parent.append(n);
}
export function renderMarkdown(
  source,
  { repo, path = repo.readmePath || 'README.md', external, loadMedia, openDocument, lineBreaks = false },
) {
  const root = el('article', 'markdown');
  try {
    const text = source.replace(/^\uFEFF/, '');
    const ctx = {
      repo,
      path,
      external,
      loadMedia,
      openDocument,
      lines: text.split(/\r?\n/),
      anchors: new Map(),
    };
    const template = document.createElement('template');
    template.innerHTML = markdown(text, lineBreaks);
    for (const child of template.content.childNodes) copy(child, root, ctx);
    if (!root.textContent.trim() && !root.querySelector('img'))
      root.append(el('p', 'muted', '这份文档没有可显示的正文。'));
  } catch {
    root.replaceChildren(el('p', 'muted', '文档排版失败，已切换为源码。'), el('pre', '', source));
  }
  return root;
}
