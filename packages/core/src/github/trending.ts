/**
 * GitHub Trending 抓取。
 *
 * 官方没有 API（社区讨论 #161519 已确认），页面是服务端渲染的 HTML，
 * 所以纯 fetch + 解析即可，不需要无头浏览器——上 Playwright 只会更慢更不稳。
 *
 * 解析策略刻意"贴着特征而不是贴着 class 名"：
 *   - 星标数锚定 `href=".../stargazers"`，语言锚定 `itemprop="programmingLanguage"`
 *   - 涨幅锚定 `N stars today` 这类文案
 * 这样 GitHub 改版调整 className 时不会整块失效。真失效时宁可抛错（返回 0 条），
 * 也不能静默写入一份空榜单——那会让下游以为"今天没有热门项目"。
 */

export type TrendPeriod = 'daily' | 'weekly' | 'monthly';

export interface TrendItem {
  fullName: string;
  description: string | null;
  primaryLanguage: string | null;
  stars: number | null;
  forks: number | null;
  starsPeriod: number | null;
}

const PERIOD_PARAM: Record<TrendPeriod, string> = {
  daily: 'daily',
  weekly: 'weekly',
  monthly: 'monthly',
};

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
  '#x27': "'",
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, code: string) => {
    if (code.startsWith('#x') || code.startsWith('#X')) {
      const n = Number.parseInt(code.slice(2), 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    if (code.startsWith('#')) {
      const n = Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code] ?? whole;
  });
}

function stripTags(input: string): string {
  return input.replace(/<[^>]*>/g, ' ');
}

function toInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, '');
  if (digits === '') return null;
  const n = Number.parseInt(digits, 10);
  return Number.isFinite(n) ? n : null;
}

function clean(text: string): string {
  return decodeEntities(stripTags(text)).replace(/\s+/g, ' ').trim();
}

/** 纯函数：给 HTML 返回条目。导出以便单测不必联网。 */
export function parseTrending(html: string): TrendItem[] {
  const blocks = [...html.matchAll(/<article class="Box-row">([\s\S]*?)<\/article>/g)].map((m) => m[1] ?? '');
  const items: TrendItem[] = [];

  for (const block of blocks) {
    // 仓库全名：h2 里第一个指向 /owner/repo 的链接
    const h2 = /<h2[^>]*>([\s\S]*?)<\/h2>/.exec(block)?.[1] ?? '';
    const link = /href="\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)"/.exec(h2);
    if (!link?.[1] || !link[2]) continue;

    const fullName = `${link[1]}/${link[2]}`;

    // 描述：h2 之后第一个 <p>
    const afterH2 = block.slice(block.indexOf('</h2>') + 5);
    const descMatch = /<p[^>]*>([\s\S]*?)<\/p>/.exec(afterH2);
    const description = descMatch?.[1] ? clean(descMatch[1]) : null;

    const langRaw = /itemprop="programmingLanguage"[^>]*>([\s\S]*?)<\/span>/.exec(block)?.[1];
    const primaryLanguage = langRaw ? clean(langRaw) : null;

    // 星标/叉标链接里内联了 SVG 图标，路径坐标全是数字。
    // 不先剥掉的话，toInt 会把 "M8 .25a.75.75..." 里的数字当成星数——
    // 实测解析出 1.6e+296，而且因为图标不变，这个垃圾值在每批快照里都一样。
    const noSvg = block.replace(/<svg[\s\S]*?<\/svg>/g, '');
    const starsRaw = new RegExp(`href="/${escapeRe(fullName)}/stargazers"[^>]*>([\\s\\S]*?)</a>`).exec(noSvg)?.[1];
    const forksRaw = new RegExp(`href="/${escapeRe(fullName)}/forks"[^>]*>([\\s\\S]*?)</a>`).exec(noSvg)?.[1];

    // 涨幅文案随周期变化：today / this week / this month
    const periodRaw = /([\d,]+)\s+stars\s+(?:today|this\s+(?:week|month))/i.exec(block)?.[1];

    items.push({
      fullName,
      description: description && description !== '' ? description : null,
      primaryLanguage,
      stars: toInt(starsRaw),
      forks: toInt(forksRaw),
      starsPeriod: toInt(periodRaw),
    });
  }

  return items;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface FetchTrendingOptions {
  period?: TrendPeriod;
  /** 空字符串 = 全语言。 */
  language?: string;
  token?: string | undefined;
  timeoutMs?: number;
}

export async function fetchTrending(opts: FetchTrendingOptions = {}): Promise<TrendItem[]> {
  const period = opts.period ?? 'daily';
  const language = opts.language ?? '';
  const path = language ? `/trending/${encodeURIComponent(language)}` : '/trending';
  const url = `https://github.com${path}?since=${PERIOD_PARAM[period]}`;

  const res = await fetch(url, {
    headers: {
      accept: 'text/html,application/xhtml+xml',
      'accept-language': 'en',
      'user-agent': 'github-assistant/0.1 (+local personal use)',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
  });

  if (!res.ok) throw new Error(`抓取 Trending 失败：HTTP ${res.status}（${url}）`);

  const html = await res.text();
  const items = parseTrending(html);

  // 0 条几乎一定是解析器失效，而不是「今天没有热门项目」
  if (items.length === 0) {
    throw new Error(`Trending 解析出 0 条（HTTP 200）。GitHub 页面结构可能已变更，需检查 parseTrending`);
  }
  return items;
}
