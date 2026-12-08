/**
 * 极简 Markdown → HTML。
 *
 * 为什么不引 markdown 库：运行时依赖只有 ajv + fastify 是这个项目「零构建、秒启动」的根基，
 * 为导出 PDF 引一个 markdown 解析器不划算。README 用到的语法子集很小，
 * 自己写一百来行反而更可控——也更容易保证输出结构适合分页（标题层级、代码块不跨页）。
 *
 * 支持：ATX 标题、围栏代码、有序/无序列表、引用块、分隔线、GFM 表格、
 *      行内代码/加粗/斜体/链接/图片。
 * 不支持的语法按普通文本输出，绝不吞内容。
 */

export interface MarkdownOptions {
  /** 图片地址 → 最终地址（通常是 data URI）。返回 null 表示丢弃该图片。 */
  resolveImage?: (src: string) => string | null;
  /** 起始标题层级，避免 README 的 h1 与文档标题打架。 */
  headingShift?: number;
  /** 收集渲染出的标题，供生成目录。 */
  onHeading?: (level: number, text: string, id: string) => void;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let uniq = 0;
function slug(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  uniq += 1;
  return `h-${base || 'sec'}-${uniq}`;
}

/** 行内语法。先转义再替换，保证用户内容里的尖括号不会变成标签。 */
function inline(text: string, opts: MarkdownOptions): string {
  let out = escapeHtml(text);

  // 行内代码优先：它的内容不该再参与其它替换
  const codes: string[] = [];
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => {
    codes.push(code);
    return `\u0000CODE${codes.length - 1}\u0000`;
  });

  // 图片先于链接，避免 ![alt](url) 被链接规则吃掉
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, src: string) => {
    const resolved = opts.resolveImage ? opts.resolveImage(src) : src;
    if (!resolved) return '';
    return `<img class="md-img" src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}">`;
  });

  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label: string, href: string) => {
    return `<a href="${escapeHtml(href)}">${label}</a>`;
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');

  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => `<code>${codes[Number(i)] ?? ''}</code>`);
  return out;
}

export function renderMarkdown(md: string, opts: MarkdownOptions = {}): string {
  const shift = opts.headingShift ?? 1;
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];

  let i = 0;
  let listOpen: 'ul' | 'ol' | null = null;
  let para: string[] = [];

  const closeList = () => {
    if (listOpen) {
      out.push(`</${listOpen}>`);
      listOpen = null;
    }
  };
  const flushPara = () => {
    if (para.length > 0) {
      out.push(`<p>${inline(para.join(' '), opts)}</p>`);
      para = [];
    }
  };
  const closeAll = () => {
    flushPara();
    closeList();
  };

  while (i < lines.length) {
    const line = lines[i] ?? '';

    // 围栏代码块：原样保留，不做任何行内替换
    const fence = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      closeAll();
      const mark = fence[1]!;
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${mark[0] === '`' ? '```' : '~~~'}+\\s*$`).test(lines[i] ?? '')) {
        body.push(lines[i] ?? '');
        i += 1;
      }
      i += 1;
      out.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    // 标题
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      closeAll();
      const level = Math.min(6, Math.max(2, heading[1]!.length + shift - 1));
      const text = heading[2]!;
      const id = slug(text);
      opts.onHeading?.(level, text, id);
      out.push(`<h${level} id="${id}">${inline(text, opts)}</h${level}>`);
      i += 1;
      continue;
    }

    // 分隔线
    if (/^\s*([-*_])\s*\1\s*\1[\s-*_]*$/.test(line)) {
      closeAll();
      out.push('<hr>');
      i += 1;
      continue;
    }

    // GFM 表格：至少两行，第二行是分隔行
    if (/\|/.test(line) && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] ?? '')) {
      closeAll();
      const rows: string[][] = [];
      const parseRow = (r: string) =>
        r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      rows.push(parseRow(line));
      i += 2;
      while (i < lines.length && /\|/.test(lines[i] ?? '') && (lines[i] ?? '').trim() !== '') {
        rows.push(parseRow(lines[i]!));
        i += 1;
      }
      const head = rows[0] ?? [];
      out.push('<table class="md-table">');
      out.push(`<thead><tr>${head.map((c) => `<th>${inline(c, opts)}</th>`).join('')}</tr></thead><tbody>`);
      for (const row of rows.slice(1)) {
        out.push(`<tr>${head.map((_, idx) => `<td>${inline(row[idx] ?? '', opts)}</td>`).join('')}</tr>`);
      }
      out.push('</tbody></table>');
      continue;
    }

    // 引用块
    if (/^\s*>\s?/.test(line)) {
      closeAll();
      const body: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? '')) {
        body.push((lines[i] ?? '').replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${inline(body.join(' '), opts)}</blockquote>`);
      continue;
    }

    // 列表
    const ul = /^\s*[-*+]\s+(.+)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const kind = ul ? 'ul' : 'ol';
      if (listOpen !== kind) {
        closeList();
        out.push(`<${kind}>`);
        listOpen = kind;
      }
      out.push(`<li>${inline((ul ?? ol)![1]!, opts)}</li>`);
      i += 1;
      continue;
    }

    // 空行
    if (line.trim() === '') {
      closeAll();
      i += 1;
      continue;
    }

    // 普通段落行
    closeList();
    para.push(line.trim());
    i += 1;
  }

  closeAll();
  return out.join('\n');
}
