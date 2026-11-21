import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeEntities, parseTrending } from '../src/github/trending.ts';

const FIXTURE = readFileSync(join(import.meta.dirname, 'fixtures', 'trending.html'), 'utf8');

test('trending：能解析真实页面片段', () => {
  const items = parseTrending(FIXTURE);
  assert.ok(items.length >= 3, `应解析出多条，实际 ${items.length}`);

  for (const item of items) {
    assert.match(item.fullName, /^[^/]+\/[^/]+$/, `全名格式异常：${item.fullName}`);
    assert.ok(item.description === null || item.description.length > 0);
    assert.ok(item.stars === null || item.stars > 0, `星数异常：${item.fullName} ${item.stars}`);
  }

  const first = items[0]!;
  assert.equal(first.fullName, 'elementalsouls/Claude-BugHunter');
  assert.equal(first.primaryLanguage, 'Python');
  assert.ok(first.stars !== null && first.stars > 1000);
  assert.ok(first.starsPeriod !== null && first.starsPeriod > 0, '应解析出「N stars today」');
});

test('trending：实体与标签被正确清理', () => {
  assert.equal(decodeEntities('a &amp; b'), 'a & b');
  assert.equal(decodeEntities('&lt;div&gt;'), '<div>');
  assert.equal(decodeEntities('&#39;x&#x27;'), "'x'");

  const html = `<article class="Box-row">
    <h2><a href="/a/b">a / b</a></h2>
    <p class="col-9">A &amp; B <b>tool</b>
       for testing</p>
    <div><span itemprop="programmingLanguage">Go</span>
    <a href="/a/b/stargazers"><svg></svg> 1,234</a>
    <a href="/a/b/forks"> 56</a>
    <span>1,000 stars today</span></div>
  </article>`;
  const [item] = parseTrending(html);
  assert.equal(item?.fullName, 'a/b');
  assert.equal(item?.description, 'A & B tool for testing', '实体要解码、标签要剥离、空白要折叠');
  assert.equal(item?.primaryLanguage, 'Go');
  assert.equal(item?.stars, 1234);
  assert.equal(item?.forks, 56);
  assert.equal(item?.starsPeriod, 1000);
});

test('trending：缺字段时返回 null 而不是 0 或 NaN', () => {
  const html = `<article class="Box-row">
    <h2><a href="/x/y">x / y</a></h2>
  </article>`;
  const [item] = parseTrending(html);
  assert.equal(item?.description, null);
  assert.equal(item?.primaryLanguage, null);
  assert.equal(item?.stars, null, '缺失不能伪造成 0——0 星和未知是两回事');
  assert.equal(item?.starsPeriod, null);
});

test('trending：无匹配内容时返回空数组，由调用方判定为失败', () => {
  assert.deepEqual(parseTrending('<html><body>nothing</body></html>'), []);
});
