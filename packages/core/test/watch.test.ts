import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/db/store.ts';
import { refreshWatch } from '../src/pipeline/watch.ts';
import type { GhClient, GhRepoResponse } from '../src/github/client.ts';

function repo(over: Partial<GhRepoResponse> = {}): GhRepoResponse {
  return {
    id: 1,
    full_name: 'a/one',
    name: 'one',
    owner: { login: 'a' },
    description: 'desc',
    homepage: null,
    language: 'TypeScript',
    size: 100,
    stargazers_count: 10,
    forks_count: 1,
    open_issues_count: 0,
    default_branch: 'main',
    pushed_at: '2026-11-20T00:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
    archived: false,
    fork: false,
    html_url: 'https://github.com/a/one',
    topics: [],
    license: null,
    ...over,
  };
}

/** 可控的假客户端：repo 变化与 release 变化都通过参数控制。 */
function fakeClient(state: {
  repo?: GhRepoResponse;
  tag?: string | null;
  notModified?: boolean;
}): GhClient {
  return {
    async getRepoConditional() {
      if (state.notModified) return { notModified: true, etag: 'etag-1' };
      return { repo: state.repo ?? repo(), etag: 'etag-1' };
    },
    async getLatestRelease() {
      return state.tag === null ? null : { tag: state.tag ?? 'v1.0.0', at: '2026-11-01T00:00:00Z' };
    },
  } as unknown as GhClient;
}

function seed(store: Store) {
  store.upsertStars([
    {
      fullName: 'a/one',
      starredAt: '2026-11-01T00:00:00Z',
      description: null,
      language: null,
      stars: null,
      topics: [],
      archived: false,
      htmlUrl: 'https://github.com/a/one',
    },
  ]);
}

test('巡检：首次只建基线，不推送（否则每次巡检都会喊一遍）', async () => {
  const store = new Store(':memory:');
  seed(store);

  const res = await refreshWatch(fakeClient({ tag: 'v1.0.0' }), store, { minAgeMs: 0 });

  assert.equal(res.checked, 1);
  assert.equal(res.newReleases.length, 0, '第一次不应产生提醒');
  const row = store.getWatchRepo('a/one');
  assert.equal(row?.release_tag, 'v1.0.0', '应把当前 tag 记成基线');
  assert.ok(row?.baseline_at, '应记录基线时间');
  store.close();
});

test('巡检：新 tag 触发一次 release 提醒，且不会重复提醒', async () => {
  const store = new Store(':memory:');
  seed(store);

  await refreshWatch(fakeClient({ tag: 'v1.0.0' }), store, { minAgeMs: 0 });
  const second = await refreshWatch(fakeClient({ tag: 'v1.1.0' }), store, { minAgeMs: 0 });

  assert.equal(second.newReleases.length, 1);
  assert.equal(second.newReleases[0]?.tag, 'v1.1.0');

  const third = await refreshWatch(fakeClient({ tag: 'v1.1.0' }), store, { minAgeMs: 0 });
  assert.equal(third.newReleases.length, 0, '同一个 tag 不应重复提醒');
  assert.equal(store.listNotifications(10).filter((n) => n.kind === 'release').length, 1);
  store.close();
});

test('巡检：归档会单独提醒一次', async () => {
  const store = new Store(':memory:');
  seed(store);

  await refreshWatch(fakeClient({ repo: repo({ archived: false }), tag: 'v1.0.0' }), store, { minAgeMs: 0 });
  const res = await refreshWatch(fakeClient({ repo: repo({ archived: true }), tag: 'v1.0.0' }), store, { minAgeMs: 0 });

  assert.deepEqual(res.newlyArchived, ['a/one']);
  store.close();
});

test('巡检：304 命中只更新时间，不覆盖已有元数据', async () => {
  const store = new Store(':memory:');
  seed(store);
  await refreshWatch(fakeClient({ tag: 'v1.0.0' }), store, { minAgeMs: 0 });
  const before = store.getWatchRepo('a/one');

  const res = await refreshWatch(fakeClient({ notModified: true }), store, { minAgeMs: 0 });

  assert.equal(res.notModified, 1);
  assert.equal(res.checked, 0);
  const after = store.getWatchRepo('a/one');
  assert.equal(after?.release_tag, before?.release_tag, '304 不该改动 release 基线');
  assert.equal(after?.description, before?.description);
  store.close();
});

test('巡检：未到复检间隔的仓库会被跳过', async () => {
  const store = new Store(':memory:');
  seed(store);
  await refreshWatch(fakeClient({ tag: 'v1.0.0' }), store, { minAgeMs: 0 });

  const res = await refreshWatch(fakeClient({ tag: 'v9.9.9' }), store, { minAgeMs: 6 * 3600_000 });
  assert.equal(res.skipped, 1);
  assert.equal(res.checked, 0);
  store.close();
});
