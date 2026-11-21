/**
 * README 图片地址解析。
 *
 * GitHub 的 README 里绝大多数图片是相对路径（`./docs/a.png`、`assets/b.gif`）。
 * 浏览器直接渲染会 404，所以必须在服务端把它们解析成绝对地址——指向固定 commit 的
 * raw 地址，而不是分支名，避免内容随分支漂移。
 */
export interface ReadmeImage {
  src: string;
  alt: string;
}

const IMAGE_RE = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;

/** 该 README 所在目录的 raw 基准地址。 */
export function readmeBaseUrl(owner: string, name: string, sha: string, readmePath: string): string {
  const dir = readmePath.includes('/') ? readmePath.slice(0, readmePath.lastIndexOf('/') + 1) : '';
  return `https://raw.githubusercontent.com/${owner}/${name}/${sha}/${dir}`;
}

/**
 * 从 README 目录基准里取回仓库根基准。
 * GitHub README 里的 `/assets/x.png` 指的是**仓库根**，不是主机根——
 * 早期版本按主机根解析，结果丢成 raw.githubusercontent.com/assets/x.png。
 */
function repoRootOf(baseUrl: string): string {
  const m = /^(https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/)/.exec(baseUrl);
  return m?.[1] ?? baseUrl;
}

/** 在仓库内解析相对路径，`..` 最多退到仓库根——GitHub 也是这样裁的。 */
function resolveInRepo(dir: string, src: string): string {
  const out: string[] = [];
  for (const part of `${dir}${src}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

export function resolveImageUrl(src: string, baseUrl: string): string | null {
  const raw = src.trim();
  if (raw === '') return null;
  // data: 内联图片体积不可控，且可能是追踪像素，直接不渲染
  if (/^data:/i.test(raw)) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return `https:${raw}`;

  const root = repoRootOf(baseUrl);
  const dir = baseUrl.startsWith(root) ? baseUrl.slice(root.length) : '';
  const relative = raw.startsWith('/') ? raw.slice(1) : raw;
  const path = resolveInRepo(raw.startsWith('/') ? '' : dir, relative);
  return path === '' ? null : `${root}${path}`;
}

export function extractImages(markdown: string, baseUrl: string): ReadmeImage[] {
  const out: ReadmeImage[] = [];
  const seen = new Set<string>();

  for (const match of markdown.matchAll(IMAGE_RE)) {
    const alt = (match[1] ?? '').trim();
    const src = resolveImageUrl(match[2] ?? '', baseUrl);
    if (!src || seen.has(src)) continue;
    // 徽章类图片（shields.io）大多是无信息量的构建状态，不进图集
    if (/img\.shields\.io|badge|badgen\.net/i.test(src)) continue;
    // 赞助商头像常以注释块形式塞在 README 末尾，是噪音不是内容
    if (/avatar/i.test(alt)) continue;
    if (/^https:\/\/github\.com\/[^/]+\.(png|jpe?g|webp)$/i.test(src)) continue;
    seen.add(src);
    out.push({ src, alt });
    if (out.length >= 6) break;
  }
  return out;
}

/** 把 markdown 里的图片地址重写为绝对地址，供渲染器直接使用。 */
export function rewriteImageUrls(markdown: string, baseUrl: string): string {
  return markdown.replace(IMAGE_RE, (whole, alt: string, src: string) => {
    const resolved = resolveImageUrl(src, baseUrl);
    return resolved ? `![${alt}](${resolved})` : whole;
  });
}

function readAttr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

/**
 * 把 README 变成「渲染器能安全读懂」的 markdown。
 *
 * 现实情况：大量热门 README 靠 HTML 排版——`<img>` 控制截图尺寸、`<div align="center">`
 * 做居中、`<details>` 折叠长内容、`<a>` 包住图片做跳转。只认 markdown 语法的话，
 * 要么一张图都抓不到（实测 lazygit），要么页面上直接显示 `<div align="center">` 这种字面标签。
 *
 * 处理顺序刻意如此：
 *   1. 去注释（赞助商头像等噪音都藏在注释块里）
 *   2. `<img>` → `![]()`（先于单元格/标签清洗，否则图会连同标签一起被抹掉）
 *   3. `<a href>x</a>` → `[x](href)`
 *   4. 去掉剩余标签，只留文字
 *   5. 图片地址解析为绝对地址
 *
 * 全程跳过围栏代码块：代码里的 `<div>` 是内容，不是标签。
 */
export function prepareReadmeMarkdown(markdown: string, baseUrl: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    let text = line.replace(/<!--[\s\S]*?-->/g, '');

    // <img> → markdown 图片
    text = text.replace(/<img\b[^>]*>/gi, (tag) => {
      const src = readAttr(tag, 'src');
      if (!src) return '';
      return `![${readAttr(tag, 'alt') ?? ''}](${src})`;
    });

    // <a href="x">inner</a> → [inner](x)；href 非 http 时只留文字
    text = text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_whole, attrs: string, inner: string) => {
      const href = readAttr(`<a ${attrs}>`, 'href') ?? '';
      const label = inner.replace(/<[^>]*>/g, '').trim();
      if (!/^https?:\/\//i.test(href) || label === '') return label || inner;
      return `[${label}](${href})`;
    });

    // <br> 保留为换行，其余标签直接删掉
    text = text.replace(/<br\s*\/?>/gi, ' ');
    text = text.replace(/<\/?[a-zA-Z][^>]*>/g, '');

    out.push(text);
  }

  let joined = out.join('\n');

  // [![alt](src)](链接) → ![alt](src)，避免嵌套链接把渲染器绕晕
  joined = joined.replace(/\[(!\[[^\]]*\]\([^)]*\))\]\([^)]*\)/g, '$1');

  return rewriteImageUrls(joined, baseUrl);
}

/** 兼容旧名。 */
export const normalizeReadmeImages = prepareReadmeMarkdown;
