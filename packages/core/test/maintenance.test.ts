import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/db/store.ts';
import { runMaintenance } from '../src/pipeline/maintenance.ts';
import { makeProfile } from './fixtures.ts';

const OLD = new Date(Date.now() - 120 * 86_400_000).toISOString();

test('维护：榜单明细降采样后删除，聚合表保留信息', () => {
  const store = new Store(':memory:');

  // 手工灌一条 120 天前的明细
  store.saveTrendBatch('daily', '', [
    { fullName: 'a/one', description: null, primaryLanguage: null, stars: 1, forks: 1, starsPeriod: 100 },
  ]);
  const db = (store as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => unknown } } }).db;
  db.prepare('UPDATE trend_snapshots SET taken_at = ?').run(OLD);

  const res = runMaintenance(store, { trendKeepDays: 90 });

  assert.equal(res.trendDeleted, 1, '超期明细应被删除');
  assert.equal(res.trendRolledUp, 1, '删除前应先落一张聚合');

  const stats = Object.fromEntries(store.storageStats().map((t) => [t.table, t.rows]));
  assert.equal(stats['trend_snapshots'], 0);
  assert.equal(stats['trend_daily_rollup'], 1, '聚合数据不能丢');
  store.close();
});

test('维护：90 天内的明细不动', () => {
  const store = new Store(':memory:');
  store.saveTrendBatch('daily', '', [
    { fullName: 'a/one', description: null, primaryLanguage: null, stars: 1, forks: 1, starsPeriod: 10 },
  ]);

  const res = runMaintenance(store, { trendKeepDays: 90 });
  assert.equal(res.trendDeleted, 0);
  store.close();
});

test('维护：只删已读的旧通知，未读的一条都不碰', () => {
  const store = new Store(':memory:');
  store.addWatchNotification({ kind: 'release', fullName: 'a/one', dedupeKey: 'r1', detail: 'v1', score: 1 });
  store.addWatchNotification({ kind: 'release', fullName: 'a/two', dedupeKey: 'r2', detail: 'v2', score: 1 });

  const db = (store as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => unknown } } }).db;
  db.prepare("UPDATE notifications SET read_at = ?, created_at = ? WHERE dedupe_key = 'r1'").run(OLD, OLD);

  const res = runMaintenance(store, { notificationKeepDays: 30 });
  assert.equal(res.notificationsDeleted, 1);

  const left = store.listNotifications(10);
  assert.equal(left.length, 1);
  assert.equal(left[0]?.read_at, null, '未读通知必须保留');
  store.close();
});

test('维护：过期的抓取缓存被清掉', () => {
  const store = new Store(':memory:');
  const profile = makeProfile();
  const repoId = store.touchRepo(profile);
  store.putFetchCache(repoId, 'sha', { big: 'x'.repeat(100) });

  const db = (store as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => unknown } } }).db;
  db.prepare('UPDATE fetch_cache SET fetched_at = ?').run(OLD);

  const res = runMaintenance(store, { fetchCacheTtlMs: 30 * 60_000 });
  assert.equal(res.fetchCacheDeleted, 1);
  assert.equal(store.getFetchCache(repoId, 30 * 60_000), null);
  store.close();
});

test('维护：每仓只保留最近 N 份解析', () => {
  const store = new Store(':memory:');
  const profile = makeProfile();
  const repoId = store.touchRepo(profile);

  const brief = (tag: string) => ({
    schemaVersion: 'brief/1' as const,
    provenance: { status: 'ok' as const, promptVersion: tag, generatedAt: new Date().toISOString() },
    content: {
      identity: { oneLiner: '一句话定位', about: null, summary: '总结', kind: 'library' as const, problemsSolved: ['a'], notFor: [] },
      capabilities: [], stack: { languages: ['TS'] },
      adoption: { entryCost: 'low' as const, docsQuality: 'ok' as const, breakingChangeRisk: 'low' as const },
      alternatives: [], verdict: { label: 'watch' as const, reason: 'r' }, warnings: [], citations: [], confidence: 0.5,
    },
  });

  for (const v of ['v1', 'v2', 'v3', 'v4', 'v5']) {
    store.saveBrief(repoId, `sha-${v}`, brief(v) as never, 'blob', v);
  }
  assert.equal(store.countBriefs(repoId), 5);

  const res = runMaintenance(store, { briefVersionsPerRepo: 3 });
  assert.equal(res.briefsDeleted, 2);
  assert.equal(store.countBriefs(repoId), 3);
  store.close();
});
