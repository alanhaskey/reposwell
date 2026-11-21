/**
 * 极简 Markdown 渲染器。
 *
 * 为什么自己写而不引 marked/markdown-it：
 *   - README 来自 GitHub，属于不可信输入，用 innerHTML 注入必然要配 DOMPurify，
 *     两个依赖 + 一套清洗规则，比这里 200 行更难审计。
 *   - 这里全部用 createElement / textContent 构造，**结构上不存在注入面**。
 *
 * 支持范围按"读 README 需要什么"裁剪：标题、段落、列表、代码块、行内代码、
 * 粗体斜体、链接、引用、分隔线。表格与图片从略——表格在窄栏里读不了，
 * 图片多数是徽章。
 */

const LINK_SAFE = /^https?:\/\//i;

function inline(doc, target, text) {
  // 行内元素顺序敏感：先切行内代码，避免其中的 ** 被当成粗体
  const parts = text.split(/(`[^`]+`)/g);

  for (const part of parts) {
    if (part === '') continue;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      const code = doc.createElement('code');
      code.textContent = part.slice(1, -1);
      target.append(code);
      continue;
    }
    appendEmphasis(doc, target, part);
  }
}

function appendEmphasis(doc, target, text) {
  // 图片必须先于链接匹配：![alt](src) 里的 [alt](src) 否则会被当成链接，留下一个孤零零的 !
  const pattern = /(!\[[^\]]*\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const idx = m.index ?? 0;
    if (idx > last) target.append(doc.createTextNode(text.slice(last, idx)));
    const token = m[0];

    if (token.startsWith('![')) {
      const imgMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(token);
      const src = imgMatch?.[2]?.trim() ?? '';
      if (imgMatch && LINK_SAFE.test(src)) {
        const img = doc.createElement('img');
        img.src = src;
        img.alt = imgMatch[1] ?? '';
        img.loading = 'lazy';
        img.className = 'md-img';
        target.append(img);
      }
      // 非 http 图片（data:、相对路径残留）直接丢弃，不生成破损图
    } else if (token.startsWith('**')) {
      const strong = doc.createElement('strong');
      strong.textContent = token.slice(2, -2);
      target.append(strong);
    } else if (token.startsWith('*')) {
      const em = doc.createElement('em');
      em.textContent = token.slice(1, -1);
      target.append(em);
    } else {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const href = linkMatch?.[2]?.trim() ?? '';
      if (linkMatch && LINK_SAFE.test(href)) {
        const a = doc.createElement('a');
        a.textContent = linkMatch[1];
        a.href = href;
        a.target = '_blank';
        a.rel = 'noreferrer noopener';
        target.append(a);
      } else {
        // 非 http 链接（javascript: 等）只留文字，不生成链接
        target.append(doc.createTextNode(linkMatch?.[1] ?? token));
      }
    }
    last = idx + token.length;
  }
  if (last < text.length) target.append(doc.createTextNode(text.slice(last)));
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const UL_ITEM = /^\s{0,3}[-*+]\s+(.*)$/;
const OL_ITEM = /^\s{0,3}\d+[.)]\s+(.*)$/;
const HR = /^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

/**
 * @param {string} md markdown 原文
 * @param {{ headingAlias?: Map<string,string>, doc?: Document }} [opts]
 *   headingAlias：显示文本 → 锚点文本。译文里的标题被翻译过，
 *   而目录里存的是原文标题，靠这张表把两者对上，否则点击目录会跳不动。
 */
export function renderMarkdown(md, opts = {}) {
  const doc = opts.doc ?? document;
  const headingAlias = opts.headingAlias ?? null;
  const frag = doc.createDocumentFragment();
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  const isBlockStart = (line) =>
    HEADING.test(line) || UL_ITEM.test(line) || OL_ITEM.test(line) || HR.test(line) ||
    QUOTE.test(line) || /^\s*```/.test(line);

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*```/.test(line)) {
      const lang = line.replace(/^\s*```/, '').trim();
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++; // 跳过结束围栏
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      if (lang) code.dataset.lang = lang;
      code.textContent = body.join('\n');
      pre.append(code);
      frag.append(pre);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const el = doc.createElement(`h${Math.min(heading[1].length + 1, 6)}`);
      inline(doc, el, heading[2]);
      // 记住原始标题，供「导读章节 → 原文位置」跳转时按标题文本定位。
      // 译文模式下用 headingAlias 还原成原文标题，保证目录锚点仍然有效。
      const shown = heading[2].trim();
      el.dataset.heading = headingAlias?.get(shown) ?? shown;
      frag.append(el);
      i++;
      continue;
    }

    if (HR.test(line)) {
      frag.append(doc.createElement('hr'));
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const quote = doc.createElement('blockquote');
      while (i < lines.length && QUOTE.test(lines[i])) {
        const p = doc.createElement('p');
        inline(doc, p, QUOTE.exec(lines[i])[1]);
        quote.append(p);
        i++;
      }
      frag.append(quote);
      continue;
    }

    if (UL_ITEM.test(line) || OL_ITEM.test(line)) {
      const ordered = OL_ITEM.test(line);
      const list = doc.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const m = (ordered ? OL_ITEM : UL_ITEM).exec(lines[i]);
        if (!m) break;
        const li = doc.createElement('li');
        inline(doc, li, m[1]);
        list.append(li);
        i++;
        // 允许列表项之间的空行
        if (i < lines.length && lines[i].trim() === '' && (ordered ? OL_ITEM : UL_ITEM).test(lines[i + 1] ?? '')) i++;
      }
      frag.append(list);
      continue;
    }

    if (line.trim() === '') {
      i++;
      continue;
    }

    // 段落：收拢到下一个块起始或空行
    const para = [];
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    // 防御：如果第一行本身就是块起始却没被上面接住，避免死循环
    if (para.length === 0) {
      para.push(lines[i]);
      i++;
    }
    const p = doc.createElement('p');
    inline(doc, p, para.join(' '));
    frag.append(p);
  }

  return frag;
}
