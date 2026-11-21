import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/db/store.ts';
import { setStar } from '../src/pipeline/stars.ts';
import { normalizeTopic } from '../src/github/search.ts';
import type { GhClient } from '../src/github/client.ts';
import { makeProfile } from './fixtures.ts';

const noopClient = {} as unknown as GhClient;

function star(fullName: string, over: Partial<{ language: string; stars: number; starredAt: string }> = {}) {
  return {
    fullName,
    starredAt: over.starredAt ?? '2026-11-01T00:00:00Z',
    description: `${fullName} 描述`,
    language: over.language ?? 'TypeScript',
    stars: over.stars ?? 100,
    topics: ['demo'],
    archived: false,
    htmlUrl: `https://github.com/${fullName}`,
  };
}

test('收藏：写入、查询、删除各自生效', () => {
  const store = new Store(':memory:');
  store.upsertStars([star('a/one'), star('a/two')]);

  assert.equal(store.countStars(), 2);
  assert.equal(store.isStarred('a/one'), true);
  assert.equal(store.isStarred('a/none'), false);

  store.removeStar('a/one');
  assert.equal(store.countStars(), 1);
  assert.equal(store.isStarred('a/one'), false, '取消收藏后本地必须同步移除');

  store.close();
});

test('收藏：同步时删掉远端已不存在的项，且不误删保留项', () => {
  const store = new Store(':memory:');
  store.upsertStars([star('a/keep'), star('a/gone')]);

  const pruned = store.pruneStars(new Set(['a/keep']));
  assert.equal(pruned, 1);
  assert.equal(store.isStarred('a/keep'), true);
  assert.equal(store.isStarred('a/gone'), false);

  store.close();
});

test('收藏：重复 upsert 是更新而非插入', () => {
  const store = new Store(':memory:');
  store.upsertStars([star('a/one', { stars: 100 })]);
  store.upsertStars([star('a/one', { stars: 200 })]);
  assert.equal(store.countStars(), 1);
  assert.equal(store.listStars()[0]?.stars, 200);

  store.close();
});

test('收藏：未开启写开关时拒绝写操作，并明确说明原因', async () => {
  const store = new Store(':memory:');
  const res = await setStar(noopClient, store, { owner: 'a', name: 'one' }, true, false);

  assert.equal(res.ok, false);
  assert.match(res.error ?? '', /GA_ALLOW_WRITE/);
  assert.equal(store.recentStarActions().length, 0, '被拒绝的请求不该写审计');

  store.close();
});

test('话题：名称归一化能吃掉常见噪音', () => {
  assert.equal(normalizeTopic('  Rust '), 'rust');
  assert.equal(normalizeTopic('#TypeScript'), 'typescript');
  assert.equal(normalizeTopic('machine learning'), 'machine-learning');
  assert.equal(normalizeTopic('vue.js'), 'vue.js');
  assert.equal(normalizeTopic('!!!'), '');
});


test('标星：只更新时间戳，不清空已有的本地元数据', () => {
  const store = new Store(':memory:');
  store.upsertStars([star('a/one', { stars: 1234, language: 'Rust' })]);

  store.markStarred('a/one', '2026-11-21T06:00:00Z');

  const row = store.listStars()[0];
  assert.equal(row?.stars, 1234, '标星不该把星数清成 null');
  assert.equal(row?.language, 'Rust');
  assert.equal(row?.starredAt, '2026-11-21T06:00:00Z');
  store.close();
});

test('标星：写操作后抓取缓存立即失效，不必等 30 分钟 TTL', () => {
  const store = new Store(':memory:');
  const profile = makeProfile();
  const repoId = store.touchRepo(profile);
  store.putFetchCache(repoId, 'sha', { hello: 'world' });
  assert.ok(store.getFetchCache(repoId, 60_000), '前提：缓存先存在');

  const hit = store.invalidateFetchCache(profile.subject.fullName);
  assert.equal(hit, true);
  assert.equal(store.getFetchCache(repoId, 60_000), null, '写入后应已失效');

  assert.equal(store.invalidateFetchCache('nope/none'), false, '未知仓库返回 false');
  store.close();
});

test('标星：成功写入会同步本地状态并清缓存', async () => {
  const store = new Store(':memory:');
  const profile = makeProfile();
  store.touchRepo(profile);
  const okClient = { setStar: async () => ({ ok: true }) } as unknown as GhClient;

  const res = await setStar(okClient, store, { owner: 'acme', name: 'widget' }, true, true);

  assert.equal(res.ok, true);
  assert.equal(res.starred, true);
  assert.equal(store.isStarred('acme/widget'), true);
  assert.equal(store.recentStarActions()[0]?.action, 'star');
  store.close();
});
