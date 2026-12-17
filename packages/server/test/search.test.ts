import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MockProvider } from '@ga/core';
import { buildServer } from '../src/index.ts';

test('语义搜索：拒绝空或超长描述、普通补全零模型、合并同一描述的并发请求', async (t) => {
  let calls = 0;
  const app = buildServer({ token: '', llm: new MockProvider(() => {
    calls++;
    return { queries: ['video editor'] };
  }) });
  t.after(() => app.close());
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    await new Promise((resolve) => setTimeout(resolve, 30));
    return Response.json({ items: [] });
  });
  const post = (q: unknown) => app.inject({ method: 'POST', url: '/api/v1/search/semantic', payload: { q } });
  for (const q of [5, '', '  ', 'a'.repeat(401)]) assert.equal((await post(q)).statusCode, 400);
  const ordinary = await app.inject('/api/v1/search?q=topic%3Avideo-editor');
  assert.equal(ordinary.statusCode, 200);
  assert.match(urls[0]!, /sort=stars/);
  assert.equal(calls, 0);
  const both = await Promise.all([post('剪视频'), post('剪视频')]);
  assert.equal(both[0].statusCode, 200);
  assert.deepEqual(both[0].json().queries, ['video editor']);
  assert.deepEqual(both[0].json(), both[1].json());
  assert.equal(urls.length, 2);
  assert.equal(calls, 1);
});
