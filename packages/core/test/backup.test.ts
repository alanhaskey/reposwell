import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/db/store.ts';
import { makeProfile } from './fixtures.ts';
import { backupDatabase, listBackups } from '../src/db/backup.ts';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'ga-backup-'));
}

test('备份：生成可用副本，且内容与源库一致', () => {
  const dir = tmp();
  const src = join(dir, 'source.db');
  const store = new Store(src);
  store.setSetting('k', 'v');
  store.trackView('repo');

  const res = backupDatabase(store, join(dir, 'backups'), 7);
  assert.ok(res.sizeBytes > 0);

  // 用副本另开一个库读，验证是完整可用的数据库而不是半截文件
  const copy = new Store(res.file);
  assert.equal(copy.getSetting('k'), 'v');
  assert.equal(copy.viewStats()[0]?.view, 'repo');
  copy.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test('备份：同一天重复备份覆盖当日那份，不会无限增长', () => {
  const dir = tmp();
  const store = new Store(join(dir, 'source.db'));
  const backups = join(dir, 'backups');

  backupDatabase(store, backups, 7);
  backupDatabase(store, backups, 7);
  backupDatabase(store, backups, 7);

  assert.equal(listBackups(backups).length, 1, '同一天应只有一份');
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test('备份：超过保留份数时删除最旧的', () => {
  const dir = tmp();
  const store = new Store(join(dir, 'source.db'));
  const backups = join(dir, 'backups');

  // 造 3 个不同日期的历史备份
  for (const d of [1, 2, 3]) {
    backupDatabase(store, backups, 7, new Date(2026, 0, d));
  }
  const before = readdirSync(backups).length;
  assert.equal(before, 3);

  // 保留 2 份 → 新增第 4 份时应删掉最旧的
  const res = backupDatabase(store, backups, 2, new Date(2026, 0, 4));
  assert.equal(listBackups(backups).length, 2);
  assert.equal(res.deleted.length, 2);
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test('埋点：同一视图累加，且只记录视图名', () => {
  const store = new Store(':memory:');
  store.trackView('repo');
  store.trackView('repo');
  store.trackView('settings');

  const stats = store.viewStats();
  assert.equal(stats[0]?.view, 'repo');
  assert.equal(stats[0]?.count, 2);
  assert.equal(stats.length, 2);
  store.close();
});

test('巡检基线：取消关注后清理，仍被另一种方式关注时保留', () => {
  const store = new Store(':memory:');
  store.upsertStars([
    { fullName: 'a/one', starredAt: null, description: null, language: null, stars: null, topics: [], archived: false, htmlUrl: '' },
  ]);
  store.upsertWatchRepo({
    full_name: 'a/one', description: null, language: null, stars: null, archived: 0,
    html_url: null, pushed_at: null, release_tag: 'v1', release_at: null, etag: null,
    baseline_at: new Date().toISOString(), last_checked_at: new Date().toISOString(),
  });

  // 还在标星里 → 不能删
  assert.equal(store.dropWatchIfUnwatched('a/one'), false);
  assert.ok(store.getWatchRepo('a/one'));

  // 取消标星后 → 可以删
  store.removeStar('a/one');
  assert.equal(store.dropWatchIfUnwatched('a/one'), true);
  assert.equal(store.getWatchRepo('a/one'), null);
  store.close();
});

test('巡检基线：孤儿数据可批量清理', () => {
  const store = new Store(':memory:');
  for (const name of ['a/keep', 'a/orphan']) {
    store.upsertWatchRepo({
      full_name: name, description: null, language: null, stars: null, archived: 0,
      html_url: null, pushed_at: null, release_tag: null, release_at: null, etag: null,
      baseline_at: null, last_checked_at: null,
    });
  }
  store.upsertStars([
    { fullName: 'a/keep', starredAt: null, description: null, language: null, stars: null, topics: [], archived: false, htmlUrl: '' },
  ]);

  assert.equal(store.pruneOrphanWatchRepos(), 1);
  assert.ok(store.getWatchRepo('a/keep'));
  assert.equal(store.getWatchRepo('a/orphan'), null);
  store.close();
});

test('雷达：每个仓库只取最新一份解析，且可搜索与按结论筛选', () => {
  const store = new Store(':memory:');
  const profile = makeProfile();
  const repoId = store.touchRepo(profile);

  const mk = (label: string, oneLiner: string) => ({
    schemaVersion: 'brief/1' as const,
    provenance: { status: 'ok' as const, promptVersion: 'v1', generatedAt: new Date().toISOString() },
    content: {
      identity: { oneLiner, about: null, summary: '介绍', kind: 'library' as const, problemsSolved: [], notFor: [] },
      capabilities: [], stack: { languages: ['TS'] },
      adoption: { entryCost: 'low' as const, docsQuality: 'ok' as const, breakingChangeRisk: 'low' as const },
      alternatives: [], verdict: { label: label as never, reason: '理由' }, warnings: [], citations: [], confidence: 0.5,
    },
  });

  store.saveBrief(repoId, 'sha1', mk('watch', '第一版定位') as never, 'blob', 'v1');
  store.saveBrief(repoId, 'sha2', mk('worth', '浏览器里的轻量框架') as never, 'blob', 'v1');

  const all = store.listAnalyses();
  assert.equal(all.length, 1, '同一仓库只应出现一次');
  assert.equal(all[0]?.oneLiner, '浏览器里的轻量框架', '应取最新一版');
  assert.equal(all[0]?.label, 'worth');

  assert.equal(store.listAnalyses({ q: '浏览器' }).length, 1, '应能按定位搜索');
  assert.equal(store.listAnalyses({ q: '不存在的词' }).length, 0);
  assert.equal(store.listAnalyses({ label: 'skip' }).length, 0);
  assert.equal(store.listAnalyses({ label: 'worth' }).length, 1);
  store.close();
});
