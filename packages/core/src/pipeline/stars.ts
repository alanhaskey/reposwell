/**
 * 收藏（stars）管理。
 *
 * 权限口径：**默认只读**。同步只调 `GET /user/starred`，不需要任何写权限。
 * 写操作（标星/取消）需要 token 具备 public_repo 或 repo——那等于「你所有公开仓库的读写权」，
 * 所以必须由使用者显式打开开关，并且每次写都落审计表、可回溯。
 */
import type { GhClient } from '../github/client.ts';
import type { Store } from '../db/store.ts';

export interface StarSyncResult {
  total: number;
  added: number;
  pruned: number;
  pages: number;
  notes: string[];
}

const MAX_PAGES = 30; // 3000 个收藏封顶，避免超大账号把同步拖成几分钟

export async function syncStars(client: GhClient, store: Store): Promise<StarSyncResult> {
  const notes: string[] = [];
  const before = store.countStars();
  const seen = new Set<string>();
  let pages = 0;

  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await client.getStarred(page, 100);
    if (!res) {
      notes.push(`第 ${page} 页拉取失败，已保留此前的结果`);
      break;
    }
    pages++;
    if (res.items.length === 0) break;

    store.upsertStars(
      res.items.map(({ starredAt, repo }) => ({
        fullName: repo.full_name,
        starredAt: starredAt || null,
        description: repo.description,
        language: repo.language,
        stars: repo.stargazers_count,
        topics: repo.topics ?? [],
        archived: repo.archived,
        htmlUrl: repo.html_url,
      })),
    );
    for (const { repo } of res.items) seen.add(repo.full_name);

    if (!res.hasMore) break;
    if (page === MAX_PAGES) notes.push(`收藏超过 ${MAX_PAGES * 100} 个，只同步了前 ${MAX_PAGES * 100} 个`);
  }

  const pruned = seen.size > 0 ? store.pruneStars(seen) : 0;
  const total = store.countStars();

  return {
    total,
    added: Math.max(0, total - before + pruned),
    pruned,
    pages,
    notes,
  };
}

export interface StarSetResult {
  ok: boolean;
  starred: boolean;
  error?: string;
}

/**
 * 标星 / 取消标星。
 * `allowWrite` 为 false 时直接拒绝——把「没开开关」做成明确错误，而不是静默失败。
 */
export async function setStar(
  client: GhClient,
  store: Store,
  target: { owner: string; name: string },
  starred: boolean,
  allowWrite: boolean,
): Promise<StarSetResult> {
  const fullName = `${target.owner}/${target.name}`;

  if (!allowWrite) {
    return {
      ok: false,
      starred: store.isStarred(fullName),
      error: '写操作未启用：需设置 GA_ALLOW_WRITE=1（会使用你账号的公开仓库读写权限）',
    };
  }

  const res = await client.setStar(target.owner, target.name, starred);
  store.recordStarAction(starred ? 'star' : 'unstar', fullName, res.ok, res.error);

  if (!res.ok) {
    return { ok: false, starred: store.isStarred(fullName), ...(res.error ? { error: res.error } : {}) };
  }

  // 本地状态跟着改：不必为了看见变化再全量同步一次
  if (starred) {
    store.upsertStars([
      {
        fullName,
        starredAt: new Date().toISOString(),
        description: null,
        language: null,
        stars: null,
        topics: [],
        archived: false,
        htmlUrl: `https://github.com/${fullName}`,
      },
    ]);
  } else {
    // 只删这一条：早先写成 pruneStars(new Set()) 会把全部收藏清空
    store.removeStar(fullName);
  }

  return { ok: true, starred };
}
