/**
 * GitHub 的「精选话题」与「集合」。
 *
 * 这两者都**没有官方 API**，只能解析服务端渲染的 HTML——和 Trending 是同一类情况。
 * 因此解析规则贴特征而非 class 全名：找 `href="/topics/x"` 或 `href="/collections/x"`，
 * 再在邻近窗口里取标题（`f3 ... Link--primary`）与描述（`f5 color-fg-mute`）。
 *
 * 返回 0 条时抛错，绝不静默返回空列表——那样界面上会误显示「GitHub 没有推荐」。
 */

export interface CuratedEntry {
  slug: string;
  name: string;
  description: string | null;
  avatar: string | null;
}

function decode(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function clean(html: string): string {
  return decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * 解析 explore 风格的网格（topics 与 collections 共用）。
 * 先定位每个 slug 第一次出现的位置，把 HTML 切成窗口，再从窗口里取标题与描述。
 */
export function parseExploreGrid(html: string, prefix: 'topics' | 'collections'): CuratedEntry[] {
  const anchor = new RegExp(`href="/${prefix}/([a-z0-9._-]+)"`, 'gi');
  const hits: { slug: string; index: number }[] = [];
  for (const m of html.matchAll(anchor)) {
    const slug = m[1] ?? '';
    if (slug) hits.push({ slug, index: m.index ?? 0 });
  }
  if (hits.length === 0) return [];

  // 同一个 slug 会出现多次（图片链接 + 文字链接），只保留第一次
  const firstIndex = new Map<string, number>();
  for (const hit of hits) {
    if (!firstIndex.has(hit.slug)) firstIndex.set(hit.slug, hit.index);
  }

  const ordered = [...firstIndex.entries()].sort((a, b) => a[1] - b[1]);
  const out: CuratedEntry[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const [slug, start] = ordered[i]!;
    const end = i + 1 < ordered.length ? ordered[i + 1]![1] : html.length;
    const window = html.slice(start, Math.min(end, start + 2000));

    // 同一页里常混着两种布局：
    //   网格卡  <p class="f3 ... Link--primary">名称</p>
    //   列表项  <h2 class="h3"><a ...>名称</a></h2> 紧跟一段纯文本描述
    // 列表布局里名字就在 href 之后的锚点内文本中；直接按 slug 精确取，
    // 不要用宽泛的 <h2> 匹配——窗口末尾会包含下一项的标题，取错人。
    const anchorName = new RegExp(`href="/${prefix}/${slug}"[^>]*>([^<]{1,140})<\\/a>`).exec(window)?.[1];

    const name = /<p[^>]*class="[^"]*f3[^"]*Link--primary[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(window)?.[1]
      ?? anchorName
      ?? /<p[^>]*class="[^"]*Link--primary[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(window)?.[1];

    const desc = /<p[^>]*class="[^"]*f5[^"]*color-fg-mute[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(window)?.[1]
      ?? /<\/h2>\s*([^<]{10,400})/.exec(window)?.[1];

    const img = /<img[^>]+src="([^"]+)"/.exec(window)?.[1];

    const cleanName = name ? clean(name) : '';
    if (!cleanName) continue; // 没有标题的链接多为导航噪音

    out.push({
      slug,
      name: cleanName,
      description: desc ? clean(desc) : null,
      avatar: img ? decode(img) : null,
    });
  }

  return out;
}

export interface CollectionRepo {
  fullName: string;
  description: string | null;
  language: string | null;
  stars: number | null;
}

/** 解析集合详情页里的仓库卡片。 */
export function parseCollectionRepos(html: string): CollectionRepo[] {
  const blocks = [...html.matchAll(/<article class="height-full[^"]*">([\s\S]*?)<\/article>/g)].map((m) => m[1] ?? '');
  const out: CollectionRepo[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    const link = /<a href="\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)"/.exec(block);
    if (!link?.[1] || !link[2]) continue;
    const fullName = `${link[1]}/${link[2]}`;
    if (seen.has(fullName)) continue;
    seen.add(fullName);

    // 星数必须先把内联 SVG 剥掉：路径里的数字会被当成星数（曾解析出 1.6e+299）
    const noSvg = block.replace(/<svg[\s\S]*?<\/svg>/g, '');
    const desc = /<div class="color-fg-muted[^"]*">([\s\S]*?)<\/div>/.exec(noSvg)?.[1];
    const lang = /itemprop="programmingLanguage"[^>]*>([\s\S]*?)<\/span>/.exec(noSvg)?.[1];
    const starsRaw = new RegExp(`href="/${fullName}/stargazers"[^>]*>([\\s\\S]*?)</a>`).exec(noSvg)?.[1];

    out.push({
      fullName,
      description: desc ? clean(desc) : null,
      language: lang ? clean(lang) : null,
      stars: starsRaw ? Number(starsRaw.replace(/[^\d]/g, '')) || null : null,
    });
  }
  return out;
}

const UA = { 'user-agent': 'github-assistant/0.1 (+local personal use)', 'accept-language': 'en' };

async function getHtml(url: string, timeoutMs = 20_000): Promise<string> {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`抓取失败：HTTP ${res.status}（${url}）`);
  return res.text();
}

export async function fetchCuratedTopics(): Promise<CuratedEntry[]> {
  const items = parseExploreGrid(await getHtml('https://github.com/topics'), 'topics');
  if (items.length === 0) throw new Error('没解析出任何推荐话题，GitHub 页面结构可能已变更');
  return items;
}

export async function fetchCollections(): Promise<CuratedEntry[]> {
  const items = parseExploreGrid(await getHtml('https://github.com/collections'), 'collections');
  if (items.length === 0) throw new Error('没解析出任何集合，GitHub 页面结构可能已变更');
  return items;
}

export async function fetchCollectionRepos(slug: string): Promise<CollectionRepo[]> {
  const safe = slug.replace(/[^a-z0-9._-]/gi, '');
  if (!safe) throw new Error('非法集合名');
  const items = parseCollectionRepos(await getHtml(`https://github.com/collections/${safe}`));
  if (items.length === 0) throw new Error(`集合 ${safe} 没解析出仓库`);
  return items;
}
