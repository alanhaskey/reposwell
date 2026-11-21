import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/db/store.ts';

test('设置：写入、覆盖、清空各自生效', () => {
  const store = new Store(':memory:');

  store.setSetting('deepseek_model', 'deepseek-chat');
  assert.equal(store.getSetting('deepseek_model'), 'deepseek-chat');

  store.setSetting('deepseek_model', 'deepseek-flash');
  assert.equal(store.getSetting('deepseek_model'), 'deepseek-flash');

  // 空字符串视为清除：设置页点「清除」就是这条路
  store.setSetting('deepseek_model', '');
  assert.equal(store.getSetting('deepseek_model'), null);

  store.close();
});

test('设置：allSettings 返回全部键值，供配置解析覆盖', () => {
  const store = new Store(':memory:');
  store.setSetting('a', '1');
  store.setSetting('b', '2');
  assert.deepEqual(store.allSettings(), { a: '1', b: '2' });
  store.close();
});

test('用量：按任务/模型/天聚合，空用量返回 0 而不是崩', () => {
  const store = new Store(':memory:');

  const empty = store.usageSummary(30);
  assert.equal(empty?.total.tokens, 0);
  assert.equal(empty?.total.calls, 0);
  assert.deepEqual(empty?.byTask, []);

  store.recordUsage('analysis', 'model-a', 100, 50);
  store.recordUsage('analysis', 'model-a', 200, 60);
  store.recordUsage('tagline', 'model-b', 30, 10);

  const s = store.usageSummary(30);
  assert.equal(s?.total.calls, 3);
  assert.equal(s?.total.tokens, 450);
  assert.equal(s?.total.tokensIn, 330);
  assert.equal(s?.total.tokensOut, 120);

  const tasks = Object.fromEntries((s?.byTask ?? []).map((t) => [t.task, t.tokens]));
  assert.deepEqual(tasks, { analysis: 410, tagline: 40 });

  const models = Object.fromEntries((s?.byModel ?? []).map((m) => [m.model, m.tokens]));
  assert.deepEqual(models, { 'model-a': 410, 'model-b': 40 });

  store.close();
});

test('用量：0 token 的调用不写流水，避免噪音', () => {
  const store = new Store(':memory:');
  store.recordUsage('analysis', 'm', 0, 0);
  assert.equal(store.usageSummary(30)?.total.calls, 0);
  store.close();
});
