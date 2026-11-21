import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/db/store.ts';
import { searchRepos, normalizeTopic } from '../src/github/search.ts';

test('收藏：加入、判断、移出、列出各自生效，且与标星互不影响', () => {
  const store = new Store(':memory:');

  store.addBookmark('a/one');
  store.addBookmark('a/two');
  assert.equal(store.isBookmarked('a/one'), true);
  assert.equal(store.countBookmarks(), 2);
  assert.equal(store.countStars(), 0, '本地收藏不应污染 GitHub 标星表');

  store.removeBookmark('a/one');
  assert.equal(store.isBookmarked('a/one'), false);
  assert.equal(store.countBookmarks(), 1);

  assert.deepEqual(store.listBookmarks().map((b) => b.fullName), ['a/two']);
  store.close();
});

test('收藏：重复加入是幂等更新，不产生重复行', () => {
  const store = new Store(':memory:');
  store.addBookmark('a/one');
  store.addBookmark('a/one', '备注');
  assert.equal(store.countBookmarks(), 1);
  assert.equal(store.listBookmarks()[0]?.note, '备注');
  store.close();
});

test('搜索：owner/repo 形态不走搜索（避免为已明确的目标浪费配额）', async () => {
  assert.deepEqual(await searchRepos('honojs/hono'), []);
  assert.deepEqual(await searchRepos('   '), []);
});

test('话题归一化对搜索同样适用', () => {
  assert.equal(normalizeTopic('Machine Learning'), 'machine-learning');
});
