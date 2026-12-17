import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { registerInsights } from '../src/insights.ts';

test('埋点接口：只收白名单字段，坏批次整批拒绝，兼容旧记录与开关', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ga-insights-'));
  const app = Fastify();
  registerInsights(app, join(dir, 'metrics.db'));
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const post = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/track', payload });
  const get = async () => (await app.inject('/api/v1/insights?days=30')).json();
  const key = 'semantic.results';
  for (const payload of [
    { events: [{ key }, { key: 'a/repo' }] }, { events: [{ key, ms: -1 }] }, { events: [{ key, ms: 1.5 }] },
    { events: [{ key, q: '不应收集' }] }, { events: [{ key }], fullName: 'org/project' }, { events: [] },
    { view: 'constructor' }, { events: Array(49).fill({ key }) }, { events: [{ key: '__proto__' }] },
  ]) assert.equal((await post(payload)).statusCode, 400);
  assert.deepEqual((await get()).current.metrics, {});
  assert.equal((await post({ view: 'taste' })).statusCode, 200);
  assert.equal((await post({ events: [{ key, ms: 1000 }, { key: 'view.radar' }] })).statusCode, 200);
  assert.equal((await get()).current.metrics[key].avgMs, 1000);
  assert.equal((await app.inject('/api/v1/views')).json().items.length, 2);
  await app.inject({ method: 'PUT', url: '/api/v1/insights', payload: { enabled: false } });
  await post({ events: [{ key }] });
  assert.equal((await get()).current.metrics[key].count, 1);
  await app.inject({ method: 'DELETE', url: '/api/v1/insights' });
  assert.deepEqual((await get()).current.metrics, {});
  assert.deepEqual((await app.inject('/api/v1/views')).json().items, []);
});
