import { platform, slug, repoUrl } from './platform.js';
import { renderMarkdown } from './markdown.js';
import { toast, verdicts } from './elements.js';
import { isMac } from './os.js';

// Export an immutable snapshot of this tab, never the window, sidebar or controls.
// Use the reader's sanitized text, including off-screen content, not innerText
// of the scrolling viewport. Avoid requesting images, translations or new data.
function documentText(root, add) {
  function plain(node) {
    if (node.nodeType === 3) return node.data;
    if (node.matches('button,svg,video,audio,.media-host,.bar')) return '';
    if (node.localName === 'br') return '\n';
    return [...node.childNodes].map(plain).join('');
  }
  function walk(node) {
    const tag = node.localName;
    if (node.nodeType === 3) return add('body', node.data);
    if (node.matches('button,svg,video,audio,.media-host,.bar')) return;
    if (/^h[1-6]$/.test(tag)) return add('heading', plain(node));
    if (tag === 'pre') return add('code', plain(node));
    if (tag === 'tr') return add('body', [...node.cells].map(plain).join('   ·   '));
    if (tag === 'blockquote') return add('quote', plain(node));
    if (tag === 'li') {
      const bullet =
        node.dataset.checked != null
          ? node.dataset.checked === 'true'
            ? '[x]'
            : '[ ]'
          : node.parentElement.localName === 'ol'
            ? `${node.parentElement.start + [...node.parentElement.children].indexOf(node)}.`
            : '•';
      const children = [...node.childNodes];
      const list = (child) => ['ul', 'ol'].includes(child.localName);
      add(
        'body',
        bullet +
          '  ' +
          children
            .filter((c) => !list(c))
            .map(plain)
            .join('')
            .trim(),
      );
      children.filter(list).forEach(walk);
      return;
    }
    if (tag === 'p' || tag === 'summary') return add('body', plain(node));
    for (const child of node.childNodes) walk(child);
  }
  walk(root);
}
function report(t, date) {
  const r = t.data,
    b = r.brief;
  const pane = { summary: '项目解读', readme: 'README', files: '文件', releases: '版本发布' }[t.pane];
  const blocks = [];
  function add(style, text) {
    if (text?.trim()) blocks.push([style, style === 'code' ? text.trimEnd() : text.trim()]);
  }
  add('title', slug(r.name));
  add('body', r.description);
  add(
    'meta',
    [
      platform(r.name),
      r.language,
      r.license,
      r.stars != null && `Star ${r.stars}`,
      r.forks != null && `Fork ${r.forks}`,
      r.branch,
    ]
      .filter(Boolean)
      .join('    /    '),
  );
  if (t.pane === 'summary') {
    if (!b) throw Error(t.busy ? '请等解读完成后再导出' : '暂无可导出的解读');
    add('heading', [verdicts[b.verdict], b.generated && date(b.generated)].filter(Boolean).join('   ·   '));
    add('lead', b.reason);
    add('body', b.summary);
    if (b.notFor) add('body', '使用限制：' + b.notFor);
    if (b.capabilities.length) add('heading', '核对证据');
    for (const c of b.capabilities) {
      add('label', `${c.title}    ·    README 第 ${c.line} 行`);
      add('quote', c.quote);
      add('body', c.detail);
    }
    if (b.alternatives.length) add('heading', '同类项目');
    for (const a of b.alternatives) add('body', `${slug(a.name)}    ${a.when}`);
    if (b.warnings.length) add('heading', '注意事项');
    for (const w of b.warnings) add('body', w);
    if (b.sections.length) add('heading', 'README 导读');
    for (const s of b.sections) add('body', `${s.heading}    ${s.guide}`);
  } else if (t.pane === 'readme') {
    const root = document.querySelector('.read > .markdown,.read > .source-text');
    if (!root) throw Error('暂无可导出的 README');
    add('heading', (t.language || r.readmePath || 'README') + (t.showZh ? ' · 中文译文' : ''));
    documentText(root, add);
  } else if (t.pane === 'releases') {
    const items = t.versions ?? r.releases ?? [];
    if (!items.length || t.releaseBusy) throw Error('暂无可导出的版本');
    for (const v of items) {
      add('heading', `${v.tag}    ·    ${date(v.date)}`);
      if (v.title !== v.tag) add('label', v.title);
      const summary = t.summaries?.get(v.tag);
      if (summary?.data && summary.body === v.body) {
        add('label', 'AI 摘要');
        for (const point of summary.data.changes) add('body', '•  ' + point.text);
        add('label', '原始更新日志');
      }
      if (v.body) documentText(renderMarkdown(v.body, { repo: r, path: 'RELEASES.md' }), add);
      for (const a of v.assets || []) add('meta', a.name);
    }
  } else {
    const files = t.files?.files || r.files || [];
    if (!files.length) throw Error('暂无可导出的文件列表');
    add('heading', t.files?.path || '仓库根目录');
    for (const f of files) add('code', f.name + (f.kind === 'dir' ? '/' : ''));
  }
  add('meta', repoUrl(r.name));
  return { name: r.name, pane, blocks };
}
const printTags = {
  title: 'h1',
  heading: 'h2',
  lead: 'p',
  label: 'h3',
  meta: 'p',
  quote: 'blockquote',
  code: 'pre',
  body: 'p',
};
// Build the print-only DOM from the same typed text blocks as the macOS PDF.
// Only textContent is used: repository content never reaches innerHTML.
function printView(data) {
  const root = document.createElement('article');
  root.id = 'print-report';
  for (const [style, text] of data.blocks) {
    const node = document.createElement(printTags[style] || 'p');
    node.className = `print-${printTags[style] ? style : 'body'}`;
    if (style === 'code') {
      const code = document.createElement('code');
      code.textContent = text;
      node.append(code);
    } else node.textContent = text;
    root.append(node);
  }
  return root;
}
let printing = false;
function printReport(data) {
  if (printing) return;
  printing = true;
  document.querySelector('#print-report')?.remove();
  const view = printView(data);
  document.documentElement.dataset.printReport = 'true';
  document.body.append(view);
  let timer;
  const cleanup = () => {
    if (!printing) return;
    printing = false;
    clearTimeout(timer);
    window.removeEventListener('afterprint', cleanup);
    delete document.documentElement.dataset.printReport;
    view.remove();
  };
  window.addEventListener('afterprint', cleanup);
  // Fallback for engines that never deliver afterprint after dismissing the dialog.
  // Timers do not run while a blocking print dialog is open, so they cannot race it.
  timer = setTimeout(cleanup, 60000);
  toast('请在打印对话框选择「另存为 PDF」或「打印为 PDF」');
  try {
    window.print();
  } catch (error) {
    cleanup();
    throw error;
  }
}
let saving = false;
export async function exportPdf(t, invoke, date) {
  if (saving) return;
  saving = true;
  try {
    const data = report(t, date);
    if (!isMac()) {
      printReport(data);
      return;
    }
    const saved = await invoke('export_pdf', { report: data });
    if (saved) toast('PDF 已导出');
  } finally {
    saving = false;
  }
}
