/**
 * 话题检索。
 *
 * 刻意**不**抓 `github.com/topics/<x>` 的 HTML：那个页面布局不稳定，
 * 而 Search API 是官方接口、返回 JSON、还能直接带 stars 排序。
 * 抓 HTML 只在「官方没有接口」时才用（Trending 就是那种情况，Topics 不是）。
 *
 * 注意配额：Search API 认证后 30 次/分钟，属于独立配额，不占核心 REST 的 5000/小时。
 */
export interface TopicRepo {
  fullName: string;
  description: string | null;
  language: string | null;
  stars: number | null;
  topics: string[];
  license?: string | null;
}

export interface SearchTopicOptions {
  token?: string | undefined;
  limit?: number;
  timeoutMs?: number;
}

interface SearchResponse {
  items?: {
    full_name?: string;
    private?: boolean;
    license?: { spdx_id?: string } | null;
    description?: string | null;
    language?: string | null;
    stargazers_count?: number;
    topics?: string[];
  }[];
}

export function normalizeTopic(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^#/, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '');
}

/**
 * 通用仓库检索。用于搜索框补全——用户输入的是模糊词，不是 owner/repo。
 * 走官方 Search API：普通补全按星数，跨语言召回按相关性，且只取公开项目。
 */
export async function searchRepos(query: string, opts: SearchTopicOptions & { publicBestMatch?: boolean } = {}): Promise<TopicRepo[]> {
  const q = query.trim();
  if (q === '') return [];
  // 用户可能直接输 owner/repo，这种就不再走搜索
  if (/^[\w.-]+\/[\w.-]+$/.test(q)) return [];

  const limit = Math.min(Math.max(opts.limit ?? 8, 1), 20);
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(
    opts.publicBestMatch ? `${q} is:public` : q,
  )}${opts.publicBestMatch ? '' : '&sort=stars&order=desc'}&per_page=${limit}`;

  const res = await fetch(url, {
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'reposwell/0.1',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
  });

  if (res.status === 403 || res.status === 429) throw new Error('GitHub 搜索配额已耗尽，请稍后再试');
  if (!res.ok) throw new Error(`搜索失败：HTTP ${res.status}`);

  const json = (await res.json()) as SearchResponse;
  return (json.items ?? [])
    .filter((it) => !opts.publicBestMatch || !it.private)
    .filter((it): it is Required<Pick<typeof it, 'full_name'>> & typeof it => Boolean(it.full_name))
    .map((it) => ({
      fullName: it.full_name as string,
      description: it.description ?? null,
      language: it.language ?? null,
      stars: typeof it.stargazers_count === 'number' ? it.stargazers_count : null,
      topics: it.topics ?? [],
      ...(opts.publicBestMatch ? { license: it.license?.spdx_id === 'NOASSERTION' ? null : it.license?.spdx_id ?? null } : {}),
    }));
}

export async function searchTopicRepos(topic: string, opts: SearchTopicOptions = {}): Promise<TopicRepo[]> {
  const name = normalizeTopic(topic);
  if (name === '') throw new Error('话题名不能为空');

  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(
    `topic:${name}`,
  )}&sort=stars&order=desc&per_page=${limit}`;

  const res = await fetch(url, {
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'reposwell/0.1',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  });

  if (res.status === 403 || res.status === 429) {
    throw new Error('GitHub 搜索配额已耗尽，请稍后再试');
  }
  if (!res.ok) throw new Error(`话题检索失败：HTTP ${res.status}`);

  const json = (await res.json()) as SearchResponse;
  return (json.items ?? [])
    .filter((it): it is Required<Pick<typeof it, 'full_name'>> & typeof it => Boolean(it.full_name))
    .map((it) => ({
      fullName: it.full_name as string,
      description: it.description ?? null,
      language: it.language ?? null,
      stars: typeof it.stargazers_count === 'number' ? it.stargazers_count : null,
      topics: it.topics ?? [],
    }));
}
