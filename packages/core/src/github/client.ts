/**
 * GitHub 只读客户端。
 *
 * 选 REST 而非 GraphQL：GraphQL 强制要求认证，而 Phase 0 必须能在匿名（60 次/小时）下跑通。
 * 等 Phase 1 需要批量拉 Trending 时再引入 GraphQL 做合并查询，届时改这一层即可。
 *
 * 所有可选端点失败都不抛异常——按「绝对稳定」的降级矩阵，缺字段好过整页挂掉。
 */

const API = 'https://api.github.com';

export interface GhRepoResponse {
  id: number;
  full_name: string;
  name: string;
  owner: { login: string };
  description: string | null;
  homepage: string | null;
  language: string | null;
  size: number;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  subscribers_count?: number;
  default_branch: string;
  pushed_at: string | null;
  created_at: string | null;
  archived: boolean;
  fork: boolean;
  html_url: string;
  topics?: string[];
  license: { spdx_id: string | null; key: string } | null;
}

export interface GhReadmeResponse {
  path: string;
  sha: string;
  size: number;
  content: string;
  encoding: string;
  download_url: string | null;
}

export interface GhContentEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  sha: string;
  size: number;
}

export interface GhReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
}

export interface GhRelease {
  tag_name: string;
  published_at: string | null;
  html_url?: string;
  zipball_url?: string | null;
  tarball_url?: string | null;
  draft: boolean;
  prerelease: boolean;
  assets?: GhReleaseAsset[];
}

export interface GhTreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  size?: number;
}

export interface GhTree {
  entries: GhTreeEntry[];
  truncated: boolean;
}

export interface RateLimitInfo {
  remaining: number | null;
  limit: number | null;
  resetAt: string | null;
}

export interface ClientOptions {
  token?: string | undefined;
  /** 单请求超时，默认 15s。 */
  timeoutMs?: number;
  userAgent?: string;
}

export class RateLimitError extends Error {
  readonly info: RateLimitInfo;
  constructor(info: RateLimitInfo) {
    super(
      `GitHub 配额已耗尽（${info.remaining ?? '?'}/${info.limit ?? '?'}），重置于 ${info.resetAt ?? '未知'}`,
    );
    this.name = 'RateLimitError';
    this.info = info;
  }
}

export class GhClient {
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly opts: ClientOptions;
  lastRateLimit: RateLimitInfo = { remaining: null, limit: null, resetAt: null };

  constructor(opts: ClientOptions = {}) {
    this.opts = opts;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.headers = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': opts.userAgent ?? 'github-assistant/0.1',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    };
  }

  get authenticated(): boolean {
    return Boolean(this.opts.token);
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: { ...this.headers, ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const remaining = res.headers.get('x-ratelimit-remaining');
    const limit = res.headers.get('x-ratelimit-limit');
    const reset = res.headers.get('x-ratelimit-reset');
    this.lastRateLimit = {
      remaining: remaining === null ? null : Number(remaining),
      limit: limit === null ? null : Number(limit),
      resetAt: reset === null ? null : new Date(Number(reset) * 1000).toISOString(),
    };
    return res;
  }

  /** 必需端点：失败即抛，由调用方决定降级。 */
  async getRepo(owner: string, name: string): Promise<GhRepoResponse> {
    const res = await this.request(`/repos/${owner}/${name}`);
    if (res.status === 403 || res.status === 429) throw new RateLimitError(this.lastRateLimit);
    if (res.status === 404) throw new Error(`仓库不存在或无权访问：${owner}/${name}`);
    if (!res.ok) throw new Error(`GitHub ${res.status}：${await safeText(res)}`);
    return (await res.json()) as GhRepoResponse;
  }

  private async optional<T>(
    path: string,
    parse: (res: Response) => Promise<T>,
    extraHeaders?: Record<string, string>,
  ): Promise<T | null> {
    try {
      const res = await this.request(path, extraHeaders ? { headers: extraHeaders } : {});
      if (res.status === 202) return null; // stats 端点在计算中
      if (!res.ok) return null;
      return await parse(res);
    } catch {
      return null;
    }
  }

  async getReadme(owner: string, name: string): Promise<GhReadmeResponse | null> {
    return this.optional(`/repos/${owner}/${name}/readme`, async (res) => (await res.json()) as GhReadmeResponse);
  }

  async getRootContents(owner: string, name: string, ref: string): Promise<GhContentEntry[] | null> {
    return this.optional(`/repos/${owner}/${name}/contents/?ref=${encodeURIComponent(ref)}`, async (res) => {
      const json = (await res.json()) as unknown;
      return Array.isArray(json) ? (json as GhContentEntry[]) : null;
    });
  }

  async getFileText(owner: string, name: string, path: string, ref: string): Promise<{ sha: string; text: string } | null> {
    return this.optional(
      `/repos/${owner}/${name}/contents/${encodeURI(path)}?ref=${encodeURIComponent(ref)}`,
      async (res) => {
        const json = (await res.json()) as GhReadmeResponse;
        const text = decodeContent(json);
        return text === null ? null : { sha: json.sha, text };
      },
    );
  }

  /** 近 52 周每周提交数（52 项，最后一项是当周）。202 时重试，仍不可用返回 null。 */
  async getParticipation(owner: string, name: string): Promise<number[] | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await this.request(`/repos/${owner}/${name}/stats/participation`);
        if (res.status === 202) {
          await sleep(1200 * (attempt + 1));
          continue;
        }
        if (!res.ok) return null;
        const json = (await res.json()) as { all?: number[] };
        if (Array.isArray(json.all) && json.all.length > 0) return json.all;
        return null;
      } catch {
        return null;
      }
    }
    return null;
  }

  /** 回退：直接数 since 之后的提交（上限 100，超出则记 100+）。 */
  async countCommitsSince(owner: string, name: string, sinceIso: string): Promise<number | null> {
    return this.optional(
      `/repos/${owner}/${name}/commits?since=${encodeURIComponent(sinceIso)}&per_page=100`,
      async (res) => {
        const json = (await res.json()) as unknown[];
        return Array.isArray(json) ? json.length : null;
      },
    );
  }

  async getReleases(owner: string, name: string, perPage = 5): Promise<GhRelease[] | null> {
    return this.optional(`/repos/${owner}/${name}/releases?per_page=${perPage}`, async (res) => {
      const json = (await res.json()) as GhRelease[];
      return Array.isArray(json) ? json : null;
    });
  }

  /** 默认分支 HEAD sha。拿不到返回 null —— 缓存会退化到 README 级命中，不影响正确性。 */
  async getHeadSha(owner: string, name: string, branch: string): Promise<string | null> {
    return this.optional(`/repos/${owner}/${name}/commits/${encodeURIComponent(branch)}?per_page=1`, async (res) => {
      const json = (await res.json()) as { sha?: string };
      return json.sha ?? null;
    });
  }

  /** 递归文件树。仓库很大时 GitHub 自己会标记 truncated。 */
  async getTree(owner: string, name: string, ref: string, maxEntries = 6000): Promise<GhTree | null> {
    return this.optional(
      `/repos/${owner}/${name}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
      async (res) => {
        const json = (await res.json()) as { tree?: GhTreeEntry[]; truncated?: boolean };
        const entries = (json.tree ?? []).filter((e) => e.type === 'blob' || e.type === 'tree');
        const cut = entries.length > maxEntries;
        return {
          entries: cut ? entries.slice(0, maxEntries) : entries,
          truncated: Boolean(json.truncated) || cut,
        };
      },
    );
  }

  /** 单文件内容。超过 1MB 或非文本时返回 null，由调用方降级。 */
  async getFileContent(
    owner: string,
    name: string,
    path: string,
    ref: string,
  ): Promise<{ text: string; sizeKb: number } | null> {
    return this.optional(
      `/repos/${owner}/${name}/contents/${encodeURI(path)}?ref=${encodeURIComponent(ref)}`,
      async (res) => {
        const json = (await res.json()) as {
          content?: string;
          encoding?: string;
          size?: number;
        };
        if (json.encoding !== 'base64' || !json.content) return null;
        if ((json.size ?? 0) > 1_000_000) return null;
        return {
          text: Buffer.from(json.content, 'base64').toString('utf8'),
          sizeKb: Math.round((json.size ?? 0) / 1024),
        };
      },
    );
  }

  /**
   * 当前账号的收藏列表。`star+json` 媒体类型会额外返回 starred_at，
   * 用于按收藏时间排序——普通 JSON 拿不到这个时间。
   */
  async getStarred(
    page: number,
    perPage = 100,
  ): Promise<{ items: { starredAt: string; repo: GhRepoResponse }[]; hasMore: boolean } | null> {
    return this.optional(
      `/user/starred?per_page=${perPage}&page=${page}&sort=created&direction=desc`,
      async (res) => {
        const json = (await res.json()) as { starred_at?: string; repo?: GhRepoResponse }[];
        if (!Array.isArray(json)) return null;
        const items = json
          .filter((it) => it.repo?.full_name)
          .map((it) => ({ starredAt: it.starred_at ?? '', repo: it.repo as GhRepoResponse }));
        return { items, hasMore: json.length === perPage };
      },
      { accept: 'application/vnd.github.star+json' },
    );
  }

  /** 代表用户标星 / 取消标星。需要 token 具备 public_repo（或 repo）。 */
  async setStar(owner: string, name: string, starred: boolean): Promise<{ ok: boolean; error?: string }> {
    if (!this.opts.token) return { ok: false, error: '未配置 GITHUB_TOKEN' };
    const res = await this.request(`/user/starred/${owner}/${name}`, {
      method: starred ? 'PUT' : 'DELETE',
      headers: { 'content-length': '0' },
    });
    if (res.ok || res.status === 204) return { ok: true };
    const text = (await res.text()).slice(0, 200);
    return { ok: false, error: `HTTP ${res.status}：${text}` };
  }

  /**
   * 条件请求：带 If-None-Match，304 直接返回 notModified。
   * GitHub 明确规定 304 不计入配额，这是把「定期巡检几百个仓库」做成近乎零成本的关键。
   */
  async getRepoConditional(
    owner: string,
    name: string,
    etag: string | null,
  ): Promise<{ notModified: true; etag: string | null } | { repo: GhRepoResponse; etag: string | null } | null> {
    try {
      const res = await this.request(`/repos/${owner}/${name}`, {
        ...(etag ? { headers: { 'if-none-match': etag } } : {}),
      });
      const nextEtag = res.headers.get('etag');
      if (res.status === 304) return { notModified: true, etag: nextEtag ?? etag };
      if (!res.ok) return null;
      return { repo: (await res.json()) as GhRepoResponse, etag: nextEtag };
    } catch {
      return null;
    }
  }

  /** 最新正式发布；没有 release 时退回最新的 tag。 */
  async getLatestRelease(
    owner: string,
    name: string,
  ): Promise<{ tag: string; at: string | null } | null> {
    const latest = await this.optional(`/repos/${owner}/${name}/releases/latest`, async (res) => {
      const json = (await res.json()) as { tag_name?: string; published_at?: string | null };
      return json.tag_name ? { tag: json.tag_name, at: json.published_at ?? null } : null;
    });
    if (latest) return latest;

    return this.optional(`/repos/${owner}/${name}/tags?per_page=1`, async (res) => {
      const json = (await res.json()) as { name?: string }[];
      const first = Array.isArray(json) ? json[0] : undefined;
      return first?.name ? { tag: first.name, at: null } : null;
    });
  }

  /** 用 Link 头取总页数，比全量拉取省配额。 */
  async getContributorCount(owner: string, name: string): Promise<number | null> {
    return this.optional(`/repos/${owner}/${name}/contributors?per_page=1&anon=1`, async (res) => {
      const link = res.headers.get('link');
      if (link === null) {
        const json = (await res.json()) as unknown[];
        return Array.isArray(json) ? json.length : null;
      }
      const match = /[?&]page=(\d+)>;\s*rel="last"/.exec(link);
      return match?.[1] ? Number(match[1]) : null;
    });
  }
}

function decodeContent(file: GhReadmeResponse): string | null {
  if (file.encoding === 'base64' && file.content) {
    return Buffer.from(file.content, 'base64').toString('utf8');
  }
  return null;
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return '';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
