import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCollectionRepos, parseExploreGrid } from '../src/github/explore.ts';
import { Store } from '../src/db/store.ts';

const FIX = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

test('精选：话题页能解析出标题与描述', () => {
  const items = parseExploreGrid(FIX('topics.html'), 'topics');
  assert.ok(items.length >= 10, `应解析出多条，实际 ${items.length}`);

  const npm = items.find((i) => i.slug === 'npm');
  assert.ok(npm, '应包含 npm 话题');
  assert.equal(npm!.name, 'npm');
  assert.match(npm!.description ?? '', /package manager/i);
});

test('精选：集合页混排两种布局也能全部解析', () => {
  const items = parseExploreGrid(FIX('collections.html'), 'collections');
  // 前几个是网格卡，后面是列表项，两种都要抓到
  assert.ok(items.length >= 15, `应解析出全部集合，实际 ${items.length}`);

  const byName = new Map(items.map((i) => [i.slug, i.name]));
  assert.equal(byName.get('game-engines'), 'Game Engines');
  assert.ok(
    byName.get('choosing-projects')?.length,
    '列表布局的条目也要有标题（曾因取到下一项的标题而错位）',
  );
  assert.match(byName.get('choosing-projects') ?? '', /choose/i);
});

test('精选：集合内仓库的星数不会被 SVG 路径数字污染', () => {
  const repos = parseCollectionRepos(FIX('collection.html'));
  assert.ok(repos.length >= 10);

  for (const r of repos) {
    assert.ok(r.stars === null || r.stars < 1e9, `${r.fullName} 星数异常：${r.stars}`);
    assert.match(r.fullName, /^[^/]+\/[^/]+$/);
  }
  const godot = repos.find((r) => r.fullName === 'godotengine/godot');
  assert.equal(godot?.language, 'C++');
  assert.equal(godot?.stars, 120504);
});

test('精选：缓存命中后不再重复抓取，零有效期在写入当毫秒即失效', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const store = new Store(':memory:');
  assert.equal(store.getCurated('topics', 1000), null);

  store.setCurated('topics', [{ slug: 'a', name: 'A', description: null, avatar: null }]);
  const hit = store.getCurated<{ slug: string }>('topics', 60_000);
  assert.equal(hit?.items[0]?.slug, 'a');

  // 固定时间，确保不是恰好跨过毫秒边界才通过
  assert.equal(store.getCurated('topics', 0), null);
  store.close();
});

test('精选：高频话题来自本地标星数据', () => {
  const store = new Store(':memory:');
  store.upsertStars([
    { fullName: 'a/1', starredAt: null, description: null, language: null, stars: null, topics: ['rust', 'cli'], archived: false, htmlUrl: '' },
    { fullName: 'a/2', starredAt: null, description: null, language: null, stars: null, topics: ['rust'], archived: false, htmlUrl: '' },
    { fullName: 'a/3', starredAt: null, description: null, language: null, stars: null, topics: ['web'], archived: false, htmlUrl: '' },
  ]);

  const freq = store.topicFrequency(5);
  assert.deepEqual(freq[0], { topic: 'rust', count: 2 });
  assert.equal(freq.length, 3);
  store.close();
});
