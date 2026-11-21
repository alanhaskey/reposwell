/**
 * 监控巡检：标星 + 收藏的并集，定期比对有没有新发布或归档。
 *
 * 关键设计：**第一次纳入监控时只建立基线，不推送**。
 * 没有基线就没法区分「它一直有 5 个 release」和「它刚发了第 5 个」，
 * 那样只会变成每次巡检都提醒一遍。
 *
 * 成本：每个仓库 1 次条件请求（304 不计配额）+ 1 次 release 查询。
 * 304 命中时连 release 都不用查——ETag 变了才说明仓库元信息有变化。
 */
import type { GhClient } from '../github/client.ts';
import type { Store, WatchRepoRow } from '../db/store.ts';
import { mapLimit } from '../util/concurrency.ts';

export interface WatchOptions {
  /** 单仓库最短复检间隔，默认 6 小时。 */
  minAgeMs?: number;
  concurrency?: number;
  limit?: number;
  now?: number;
}

export interface WatchResult {
  candidates: number;
  checked: number;
  skipped: number;
  notModified: number;
  newReleases: { fullName: string; tag: string }[];
  newlyArchived: string[];
  errors: string[];
}

const DEFAULT_MIN_AGE_MS = 6 * 60 * 60 * 1000;

export async function refreshWatch(
  client: GhClient,
  store: Store,
  opts: WatchOptions = {},
): Promise<WatchResult> {
  const now = opts.now ?? Date.now();
  const minAge = opts.minAgeMs ?? DEFAULT_MIN_AGE_MS;
  const concurrency = opts.concurrency ?? 6;

  const all = store.watchedNames();
  const candidates = opts.limit ? all.slice(0, opts.limit) : all;

  const result: WatchResult = {
    candidates: candidates.length,
    checked: 0,
    skipped: 0,
    notModified: 0,
    newReleases: [],
    newlyArchived: [],
    errors: [],
  };

  await mapLimit(candidates, concurrency, async (fullName) => {
    const [owner, name] = fullName.split('/');
    if (!owner || !name) return;

    const prev = store.getWatchRepo(fullName);
    if (prev?.last_checked_at) {
      const age = now - Date.parse(prev.last_checked_at);
      if (Number.isFinite(age) && age < minAge) {
        result.skipped++;
        return;
      }
    }

    const res = await client.getRepoConditional(owner, name, prev?.etag ?? null);
    if (!res) {
      result.errors.push(`${fullName} 拉取失败`);
      return;
    }

    const checkedAt = new Date(now).toISOString();

    if ('notModified' in res) {
      result.notModified++;
      store.touchWatchRepo(fullName, res.etag, checkedAt);
      return;
    }

    result.checked++;
    const repo = res.repo;
    const release = await client.getLatestRelease(owner, name);
    const firstTime = !prev?.baseline_at;

    const next: WatchRepoRow = {
      full_name: fullName,
      description: repo.description,
      language: repo.language,
      stars: repo.stargazers_count,
      archived: repo.archived ? 1 : 0,
      html_url: repo.html_url,
      pushed_at: repo.pushed_at,
      release_tag: release?.tag ?? prev?.release_tag ?? null,
      release_at: release?.at ?? prev?.release_at ?? null,
      etag: res.etag,
      baseline_at: prev?.baseline_at ?? checkedAt,
      last_checked_at: checkedAt,
    };
    store.upsertWatchRepo(next);

    // 首次纳入：只记基线，不推送
    if (firstTime) return;

    if (release && prev?.release_tag && release.tag !== prev.release_tag) {
      const added = store.addWatchNotification({
        kind: 'release',
        fullName,
        dedupeKey: `release:${fullName}:${release.tag}`,
        detail: release.tag,
        score: 1000,
      });
      if (added) result.newReleases.push({ fullName, tag: release.tag });
    }

    if (repo.archived && !prev?.archived) {
      const added = store.addWatchNotification({
        kind: 'archived',
        fullName,
        dedupeKey: `archived:${fullName}`,
        detail: '仓库已归档',
        score: 900,
      });
      if (added) result.newlyArchived.push(fullName);
    }
  });

  return result;
}
