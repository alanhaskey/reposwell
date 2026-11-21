import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractImages, prepareReadmeMarkdown, readmeBaseUrl, resolveImageUrl, rewriteImageUrls } from '../src/github/images.ts';

const BASE = readmeBaseUrl('owner', 'repo', 'abc123', 'docs/README.md');

test('图片：相对路径按 README 所在目录解析到固定 commit', () => {
  assert.equal(BASE, 'https://raw.githubusercontent.com/owner/repo/abc123/docs/');
  assert.equal(
    resolveImageUrl('./shot.png', BASE),
    'https://raw.githubusercontent.com/owner/repo/abc123/docs/shot.png',
  );
  assert.equal(
    resolveImageUrl('img/demo.gif', BASE),
    'https://raw.githubusercontent.com/owner/repo/abc123/docs/img/demo.gif',
  );
});

test('图片：../ 不会逃出仓库根（GitHub 渲染也是这样裁的）', () => {
  const root = readmeBaseUrl('owner', 'repo', 'abc123', 'README.md');
  assert.equal(
    resolveImageUrl('../assets/a.png', root),
    'https://raw.githubusercontent.com/owner/repo/abc123/assets/a.png',
    '根目录下的 ../ 应夹在仓库根，不能把 sha 吃掉',
  );
  const nested = readmeBaseUrl('owner', 'repo', 'abc123', 'docs/sub/README.md');
  assert.equal(
    resolveImageUrl('../../img/x.png', nested),
    'https://raw.githubusercontent.com/owner/repo/abc123/img/x.png',
  );
});

test('图片：根路径、绝对地址、协议相对地址各自处理', () => {
  assert.equal(
    resolveImageUrl('/assets/a.png', BASE),
    'https://raw.githubusercontent.com/owner/repo/abc123/assets/a.png',
  );
  assert.equal(resolveImageUrl('https://cdn.example.com/x.png', BASE), 'https://cdn.example.com/x.png');
  assert.equal(resolveImageUrl('//cdn.example.com/y.png', BASE), 'https://cdn.example.com/y.png');
});

test('图片：data URI 与空地址不渲染（体积不可控且可能是追踪像素）', () => {
  assert.equal(resolveImageUrl('data:image/png;base64,AAAA', BASE), null);
  assert.equal(resolveImageUrl('', BASE), null);
});

test('图片：图集排除徽章，去重并限制数量', () => {
  const md = [
    '![build](https://img.shields.io/badge/build-pass-green)',
    '![截图](./shot.png)',
    '![截图2](./shot.png)',
    '![other](https://example.com/x.png)',
  ].join('\n');

  const images = extractImages(md, BASE);
  assert.equal(images.length, 2, '徽章不进图集，重复地址去重');
  assert.equal(images[0]?.alt, '截图');
  assert.match(images[0]?.src ?? '', /raw\.githubusercontent\.com\/owner\/repo\/abc123\/docs\/shot\.png$/);
});

test('图片：重写后 markdown 里是绝对地址，渲染器可直接用', () => {
  const out = rewriteImageUrls('![a](./a.png)', BASE);
  assert.match(out, /!\[a\]\(https:\/\/raw\.githubusercontent\.com\/owner\/repo\/abc123\/docs\/a\.png\)/);
});

test('图片：HTML 排版会被归一成 markdown 并解析为绝对地址', () => {
  const md = [
    '<!-- sponsors --><a href="https://github.com/x"><img src="https://github.com/x.png" alt="x"></a><!-- sponsors -->',
    '<div align="center"><img width="536" src="shot.webp"></div>',
    "[<img src='https://i.imgur.com/abc.png'>](https://youtu.be/xxx)",
    '<details><summary>更多</summary>正文</details>',
  ].join('\n');

  const out = prepareReadmeMarkdown(md, BASE);

  assert.ok(!out.includes('<!--'), '注释块应被去掉');
  assert.ok(!out.includes('<img'), '不应残留 HTML img');
  assert.ok(!out.includes('<div') && !out.includes('<details'), '剩余标签不应以字面形式出现在页面上');
  assert.match(out, /!\[\]\(https:\/\/raw\.githubusercontent\.com\/owner\/repo\/abc123\/docs\/shot\.webp\)/);
  assert.match(out, /!\[\]\(https:\/\/i\.imgur\.com\/abc\.png\)/, '嵌套在链接里的图应降为纯图片');
  assert.ok(!out.includes('youtu.be'), '外层链接应被剥掉');
  assert.match(out, /更多/, '<details> 里的文字应保留');
});

test('图片：围栏代码块里的标签原样保留（那是内容不是标签）', () => {
  const md = ['```html', '<div class="demo">hello</div>', '```', '<div>外面</div>'].join('\n');
  const out = prepareReadmeMarkdown(md, BASE);
  assert.match(out, /<div class="demo">hello<\/div>/, '代码块内不得清洗');
  assert.ok(!out.includes('<div>外面</div>'), '代码块外要清洗');
});
