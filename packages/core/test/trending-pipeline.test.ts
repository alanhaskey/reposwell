/**
 * 差分是 Phase 1 的核心价值：列表本身没有信息量，变化才有。
 * 这些用例锁住「新进 / 上升 / 下降 / 掉出」的判定，避免逻辑漂移。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/db/store.ts';
import { buildTrendingView } from '../src/pipeline/trending.ts';

/** 同一毫秒内连写两批会让 previousTrendBatch 找不到前一批，需要拉开时间。 */
const tick = () => new Promise((r) => setTimeout(r, 8));

function item(fullName: string, starsPeriod = 100) {
  return {
    fullName,
    description: `${fullName} desc`,
    primaryLanguage: 'TypeScript',
    stars: 1000,
    forks: 10,
    starsPeriod,
  };
}

test('趋势差分：新进 / 上升 / 下降 / 掉出 各自判定正确', async () => {
  const store = new Store(':memory:');

  // 第一批
  store.saveTrendBatch('daily', '', [item('a/one'), item('a/two'), item('a/three')]);
  await tick();

  // 第二批：three 掉出，four 新进，two 从 #2 升到 #1，one 从 #1 降到 #2
  store.saveTrendBatch('daily', '', [item('a/two'), item('a/one'), item('a/four')]);

  const view = await buildTrendingView(store, { period: 'daily', taglineProvider: null, baselineGapMs: 0 });

  assert.equal(view.items.length, 3);
  assert.ok(view.previousAt, '应能找到上一批次');

  const byName = new Map(view.items.map((i) => [i.fullName, i]));
  assert.equal(byName.get('a/two')?.change, 'up');
  assert.equal(byName.get('a/two')?.prevRank, 2);
  assert.equal(byName.get('a/one')?.change, 'down');
  assert.equal(byName.get('a/four')?.change, 'new');
  assert.equal(byName.get('a/four')?.prevRank, null);

  assert.deepEqual(view.dropped, [{ fullName: 'a/three', prevRank: 3 }]);

  store.close();
});

test('趋势差分：首次抓取没有基线，全部按 new 处理且 dropped 为空', async () => {
  const store = new Store(':memory:');
  store.saveTrendBatch('daily', '', [item('a/one'), item('a/two')]);

  const view = await buildTrendingView(store, { period: 'daily', taglineProvider: null, baselineGapMs: 0 });

  assert.equal(view.previousAt, null);
  assert.ok(view.items.every((i) => i.change === 'new'));
  assert.deepEqual(view.dropped, []);

  store.close();
});

test('趋势差分：不同周期互不干扰', async () => {
  const store = new Store(':memory:');
  store.saveTrendBatch('daily', '', [item('a/one')]);
  await tick();
  store.saveTrendBatch('weekly', '', [item('b/other')]);

  const weekly = await buildTrendingView(store, { period: 'weekly', taglineProvider: null });
  const daily = await buildTrendingView(store, { period: 'daily', taglineProvider: null, baselineGapMs: 0 });

  assert.deepEqual(weekly.items.map((i) => i.fullName), ['b/other']);
  assert.deepEqual(daily.items.map((i) => i.fullName), ['a/one']);
  assert.equal(weekly.previousAt, null, '周榜不应把日榜批次当成自己的上一条');

  store.close();
});


test('趋势差分：默认门槛下，几分钟前的批次不作为基线（避免假 0）', async () => {
  const store = new Store(':memory:');
  store.saveTrendBatch('daily', '', [item('a/one'), item('a/two')]);
  await tick();
  store.saveTrendBatch('daily', '', [item('a/one'), item('a/two')]);

  // 不传 baselineGapMs → 日榜默认 6 小时
  const view = await buildTrendingView(store, { period: 'daily', taglineProvider: null });

  assert.equal(view.previousAt, null, '刚抓完又抓一次，不应拿几分钟前的榜当基线');
  assert.ok(view.items.every((i) => i.change === 'new'), '没有基线时全部算新进，而不是伪造 0 变化');

  store.close();
});
