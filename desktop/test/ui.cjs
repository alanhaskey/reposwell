// NODE_PATH must contain Playwright. Only the desktop UI directory is served in memory.
const { chromium } = require('playwright');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1250, height: 840 }, colorScheme: 'light' }),
      errors = [];
    page.on('pageerror', (err) => {
      errors.push(err);
      console.log(err.message);
    });
    page.setDefaultTimeout(3000);
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== 'https://desktop.invalid' || !/^\/[a-z]+\.(js|css|html)$/.test(u.pathname))
        return route.abort();
      const mime = { js: 'application/javascript', html: 'text/html', css: 'text/css' };
      await route.fulfill({
        body: await readFile(path.join(__dirname, '../ui', u.pathname)),
        contentType: mime[u.pathname.split('.')[1]] + '; charset=utf-8',
      });
    });
    await page.addInitScript({ path: path.join(__dirname, 'fixture.js') });
    if (process.env.TEST_MOVIE)
      await page.addInitScript(
        (data) => (window.testMovie = data),
        (await readFile(process.env.TEST_MOVIE)).toString('base64'),
      );
    await page.goto('https://desktop.invalid/index.html');
    const find = (s) => page.locator(s),
      click = (s) => find(s).first().click(),
      press = (k) => page.keyboard.press(k),
      submit = async (q) => {
        await page.fill('#q', q);
        await press('Enter');
      },
      snap = async (name) => {
        if (process.env.SNAP_DIR) {
          fs.mkdirSync(process.env.SNAP_DIR, { recursive: true });
          await page.evaluate(
            () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
          );
          await page.screenshot({ path: path.join(process.env.SNAP_DIR, name + '.png') });
        }
      },
      current = () => find('.repo-head h1').innerText(),
      y = (s) => find(s).evaluate((n) => n.scrollTop),
      setY = (s, y) => find(s).evaluate((n, y) => (n.scrollTop = y), y),
      fits = async () =>
        assert.deepEqual(
          await page.evaluate(() =>
            [
              ...document.querySelectorAll(
                'body,main,#content,#scroll,aside,#finder,#results,header,.result,.repo-head,.seg,.metadata,.sectionhead,.bar,.judgment,.proofs,#nav,.watch-line,.watch-panel,.notice-item,.collection,.collection-tools,.collection-row,.collection-title,.collection-actions,#reading-space,#research,.ask-thread,.ask-answer.markdown,.ask-source-list,.ask-footer,.ask-context,.ask-head,.translation-progress,.asset,.asset-action,.release-assets,.author-page,.author-open,.author-main,.maintenance,.task-row,.storage-settings,.storage-grid,.backup-row,.pref-toolbar,.issue-list,.issue,.issue-main,.issue-meta,.issue-toolbar,.issue-body,.issue-batch,.issue-title,.update-panel,.update-group,.update-head,.update-current,.update-checkline,.update-release-head,.update-notes,.update-notes-text,.update-asset,.update-job,.update-job-head,.update-job-status,.update-meter,.update-downloaded,.update-guidance,.update-error,.update-no-asset,.update-cancelled',
              ),
            ]
              .filter((n) => n.scrollWidth > n.clientWidth + 2)
              .map((n) => [n.className || n.id, n.scrollWidth, n.clientWidth]),
          ),
          [],
        );
    await find('.tile').first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.os), 'macos');
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector('.brand')).paddingLeft),
      '96px',
    );
    await snap('home');
    assert.equal(await find('#resultHead').isVisible(), false);
    assert.equal(await find('#toolbar .ask-toggle').innerText(), '');
    assert.equal(await find('#toolbar .compare').count(), 0);
    assert.equal(await find('#toolbar .ask-toggle').getAttribute('aria-label'), '问项目');
    assert.doesNotMatch(await find('body').innerText(), /项目对比|加入对比|移出对比/);
    assert.equal(await find('button[title^=新搜索]').count(), 0);
    assert.equal(
      await find('#nav summary')
        .allTextContents()
        .then((a) => a.join('')),
      '',
    );
    await find('.search select').selectOption('keyword');
    await submit('search');
    assert.equal(
      await page.evaluate(() => fixture.calls.filter(([k]) => k === 'search').at(-1)[1].semantic),
      false,
    );
    await find('.search select').selectOption('semantic');
    await fits();
    await submit('慢');
    assert.equal(await find('#resultHead').innerText(), '结果');
    assert.doesNotMatch(await find('aside').innerText(), /undefined|后台打开其余|后台打开全部/);
    await submit('Mac 离线截图识字');
    await find('.result').first().waitFor();
    assert.equal(await find('#q').inputValue(), 'Mac 离线截图识字');
    await page.fill('#q', '还没提交的草稿');
    await page.evaluate(() => fixture.waiting.get('slow')());
    assert.equal(await find('#q').inputValue(), '还没提交的草稿');
    assert.equal(await find('.result').count(), 5);
    await click('[title="上一次搜索"]');
    assert.equal(await find('.result').count(), 1);
    await click('[title="下一次搜索"]');
    await click('.result-body');
    await find('.proof').first().waitFor();
    await find('.result-action').nth(1).click();
    assert.equal(await current(), 'Lenskit');
    await find('.result-body').nth(1).click();
    await click('.tabbar[data-kind=repo] .switch');
    await find('.result-action').nth(2).click();
    assert.ok(
      await page.evaluate(() => fixture.calls.some(([cmd, p]) => cmd === 'analyze' && p.background === true)),
    );
    await snap('workspace');
    assert.match(await find('.repo-about').innerText(), /框选屏幕文字/);
    assert.match(await find('.verdict time').innerText(), /解析于 2026/);
    assert.doesNotMatch(await find('.repository').innerText(), /仓库档案|说明文档|最新发布/);
    const calls = async (key) =>
      page.evaluate((k) => fixture.calls.filter(([cmd]) => cmd === k).map(([, p]) => p), key);
    await click('.author-link');
    await find('.author-page').waitFor();
    assert.equal((await calls('author_repositories')).at(-1).platform, 'github');
    assert.equal((await calls('author_repositories')).at(-1).owner, 'northlab');
    await find('.author-row').first().waitFor();
    assert.equal(await find('.author-heading h1').innerText(), 'northlab');
    assert.equal(await find('.author-heading .platform').innerText(), 'GitHub');
    assert.match(await find('.author-count').innerText(), /已加载 2 个/);
    assert.equal(await find('.author-row .author-open > svg').first().count(), 1);
    await fits();
    await snap('author-page');
    await find('.author-more').click();
    await find('.author-row').nth(2).waitFor();
    assert.equal((await calls('author_repositories')).at(-1).page, 2);
    assert.equal(await find('.author-row').count(), 3);
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await snap('author-page-narrow');
    await click('#nav [data-page=usage]');
    await find('.other-usage summary').click();
    assert.match(await find('.usagegrid').innerText(), /克隆开始.*克隆完成.*克隆取消.*克隆失败/s);
    await click('#tabs [data-kind=repo] .switch');
    await click('#tabs [data-kind=repo] .switch');
    await click('.repo-head summary');
    assert.doesNotMatch(await find('.repo-head .popup').innerText(), /打印/);
    await click('[title="导出 PDF"]');
    const report = () =>
      page.evaluate(() => fixture.calls.filter(([k]) => k === 'export_pdf').at(-1)[1].report);
    assert.equal((await report()).pane, '项目解读');
    assert.match(JSON.stringify((await report()).blocks), /README 第 38 行/);
    assert.doesNotMatch(JSON.stringify(await report()), /后台打开|Papergrid.*TextDock/);
    if (process.env.SNAP_DIR)
      fs.writeFileSync(path.join(process.env.SNAP_DIR, 'summary.json'), JSON.stringify(await report()));
    assert.doesNotMatch(await find('.judgment').innerText(), /证据充分|模型判断/);
    assert.equal(await find('.project-stats .stat').count(), 4);
    assert.equal(await find('.detailnav button').first().innerText(), '解读');
    assert.equal(
      await page.evaluate(() => fixture.calls.some(([c, p]) => c === 'repo_star' && p.desired != null)),
      false,
    );
    await click('.github-star');
    assert.equal(await find('.github-star').getAttribute('aria-pressed'), 'true');
    await click('.github-star');
    assert.equal(await find('.github-star').getAttribute('aria-pressed'), 'false');
    await page.evaluate(() => (fixture.starError = true));
    await click('.github-star');
    assert.equal(await find('.github-star').getAttribute('aria-pressed'), 'false');
    await page.evaluate(() => (fixture.starError = false));
    await click('.github-star');
    await fits();
    await click('.detailnav button:nth-child(2)');
    await snap('readme');
    await page.evaluate(() => fixture.menu({ payload: 'export' }));
    assert.equal((await report()).pane, 'README');
    assert.match(JSON.stringify(await report()), /Example paragraph 54/);
    assert.match(JSON.stringify(await report()), /\[x\]  Works offline/);
    assert.match(JSON.stringify(await report()), /\[ \]  Cloud sync/);
    if (process.env.SNAP_DIR)
      fs.writeFileSync(path.join(process.env.SNAP_DIR, 'readme.json'), JSON.stringify(await report()));
    await fits();
    assert.equal(await find('.markdown h1').innerText(), 'Lenskit');
    assert.equal(await find('.markdown table tbody tr').count(), 2);
    assert.equal(await find('.markdown .md-task').count(), 2);
    assert.equal(await find('.markdown details li li').count(), 1);
    assert.equal(await find('.markdown .codebox').count(), 2);
    assert.equal(await find('.markdown script,.markdown [id],.markdown iframe,.markdown img').count(), 0);
    assert.match(await find('.markdown pre').last().innerText(), /<h2>plain code/);
    assert.equal(await find('.markdown [role=link]').nth(1).getAttribute('title'), 'docs/setup.md');
    assert.equal(await page.evaluate(() => fixture.calls.filter(([k]) => k === 'preview_media').length), 0);
    await click('.markdown [role=link]');
    assert.ok((await y('#scroll')) > 200);
    await page.waitForFunction(() => document.querySelector('img[alt=Preview]')?.naturalWidth > 0);
    const beforeZoom = await y('#scroll');
    await click('[title="放大图片"]');
    await find('.media-viewer[open] img').waitFor();
    await click('[title="放大"]');
    assert.equal(await find('.zoom-level').innerText(), '130%');
    await press('Escape');
    await find('.media-viewer').waitFor({ state: 'detached' });
    assert.equal(await y('#scroll'), beforeZoom);
    await click('.markdown details summary');
    await find('.media-host').nth(1).scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('img[alt="演示动画"]')?.naturalWidth > 0);
    if (process.env.TEST_MOVIE) {
      await find('.media-host').nth(2).scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.querySelector('video')?.videoWidth > 0);
      assert.ok(
        await find('video')
          .first()
          .evaluate((n) => n.controls && n.paused && !n.autoplay),
      );
      await click('[title="单独查看视频"]');
      await find('.media-viewer video').waitFor();
      await snap('viewer');
      await press('Escape');
      await find('.media-viewer').waitFor({ state: 'detached' });
    }
    assert.equal(await find('.locales option').first().innerText(), '中文');
    await click('[data-doc="README_EN.md"]');
    assert.equal(await find('.markdown h1').innerText(), 'English edition');
    await find('.locales').selectOption('README_JA.md');
    assert.equal(await find('.markdown h1').innerText(), '日本語版');
    await find('.locales').selectOption('README.md');
    assert.equal(
      await page.evaluate(() => fixture.calls.some(([k]) => k === 'translate' || k === 'external')),
      false,
    );
    await click('.read [title="源码"]');
    assert.match(await find('.source-text').innerText(), /## Quick start/);
    await click('.read [title="预览"]');
    await find('.markdown table').waitFor();
    assert.equal(await find('.markdown details[open]').count(), 1);
    await click('.detailnav button:first-child');
    await click('.proof .link');
    assert.match(await find('.source-block').innerText(), /entirely on your Mac/);
    assert.equal(await find('.source-block').getAttribute('data-line'), '24');
    await setY('#scroll', 630);
    await press('Meta+3');
    assert.equal(await current(), 'Papergrid');
    await press('Meta+2');
    assert.equal(await y('#scroll'), 630);
    await click('.detailnav button');
    await click('.detailnav button:nth-child(2)');
    assert.equal(await y('#scroll'), 630);
    await press('Meta+k');
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowDown');
    await press('ArrowDown');
    await press('Meta+Enter');
    assert.equal(await find('.tabbar[data-kind=repo]').count(), 4);
    assert.equal(await y('#scroll'), 630);
    assert.equal(await find('.batch').count(), 0);
    await find('.result-action').nth(4).click();
    assert.equal(await find('.tabbar[data-kind=repo]').count(), 5);
    assert.equal(await y('#scroll'), 630);
    assert.equal(await find('#toolbar .compare').count(), 0);
    assert.equal(await find('.compare-repo').count(), 0);
    await find('.repo-head h1').waitFor();
    await snap('repo-after-search');
    await fits();
    await click('[title="切换深浅色"]');
    await setY('#scroll', 0);
    await snap('dark');
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await snap('narrow');
    await press('Meta+b');
    assert.equal(await find('aside').isVisible(), false);
    await press('Meta+t');
    assert.equal(await find('#q').inputValue(), '');
    await submit('匹配');
    await click('.terms summary');
    await find('.terms .popup').waitFor();
    await click('.match summary');
    await fits();
    await snap('semantic');
    await submit('长');
    await setY('#results', 400);
    await submit('空');
    await click('[title="上一次搜索"]');
    assert.equal(await y('#results'), 400);
    await click('.result-body');
    await fits();
    await snap('long');
    await click('.about-toggle');
    assert.equal(await find('.about-toggle').getAttribute('aria-expanded'), 'true');
    await click('.about-toggle');
    await click('.repo-topics summary');
    assert.equal(await find('.repo-topics .popup button').count(), 4);
    await press('Escape');
    await submit('错误');
    await find('#results .empty').waitFor();
    assert.doesNotMatch(await find('aside').innerText(), /undefined/);
    assert.equal(await find('#resultHead .muted').count(), 0);
    await submit('demo/error');
    await find('#content .empty').waitFor();
    await click('[title="设置"]');
    await find('.form').waitFor();
    const aboutApp = page.getByRole('button', { name: '关于 RepoSwell', exact: true });
    assert.ok(await aboutApp.isVisible());
    assert.equal(await aboutApp.locator('.app-version').innerText(), '91.82.73-test');
    assert.equal(await page.evaluate(() => fixture.calls.some(([cmd]) => cmd === 'show_about')), false);
    await fits();
    await snap('settings');
    await click('#nav [title="Token 统计"]');
    await find('.token-table').waitFor();
    assert.equal(await find('.total').innerText(), '55,630');
    assert.equal(await page.evaluate(() => fixture.calls.some(([k]) => k === 'account_balance')), false);
    await click('.balance button');
    assert.match(await find('.balance').innerText(), /CNY 42.18/);
    await fits();
    await snap('tokens');
    await click('[title="今天"]');
    assert.equal(await find('.total').innerText(), '25,890');
    await click('[title="按模型"]');
    assert.match(await find('.token-table').innerText(), /demo-main/);
    await click('[title="90 天"]');
    await click('[title="30 天"]');
    await page.evaluate(() => fixture.waiting.get('period')());
    await click('[title="按日"]');
    assert.equal(await find('.total').innerText(), '56,864');
    assert.match(await find('.token-table tbody tr:last-child').innerText(), /2026-12-01.*—/s);
    assert.equal(await find('.input sup').count(), 1);
    assert.equal(await page.evaluate(() => fixture.calls.filter(([k]) => k === 'account_balance').length), 1);
    await page.evaluate(() => (fixture.balanceError = true));
    await click('.balance button');
    assert.match(await find('.balance').innerText(), /模拟查询失败/);
    assert.doesNotMatch(await find('.usage').innerText(), /旧版/);
    await click('.other-usage summary');
    assert.match(await find('.usagegrid').innerText(), /新开项目/);
    assert.match(
      await find('.usagegrid').innerText(),
      /有据回答.*部分有据.*证据不足.*取消研究.*补查.*调用失败/s,
    );
    assert.match(
      await find('.usagegrid').innerText(),
      /开始下载.*取消下载.*下载失败.*源码索引命中.*源码索引构建.*源码按需读取/s,
    );
    await click('.usage-clear');
    assert.equal(await page.evaluate(() => !!fixture.cleared), false);
    assert.equal(await find('.usage-clear').getAttribute('title'), '确认清空全部统计');
    await click('.usage-clear');
    await find('.no-usage').waitFor();
    assert.equal(await page.evaluate(() => !!fixture.cleared), true);
    assert.equal(await find('[title="解析历史"]').count(), 1);
    await click('#nav > [title="解析历史"]');
    await find('.filter').waitFor();
    await fits();
    await page.evaluate(() => (fixture.delay = true));
    await submit('demo/pending');
    await click('.detailnav button:nth-child(2)');
    await setY('#scroll', 680);
    await page.fill('#q', 'draft');
    const paragraph = await find('.read p').first().elementHandle();
    await page.evaluate(() => fixture.waiting.get('demo/pending')());
    await find('.refresh-repo:enabled').waitFor({ state: 'attached' });
    assert.ok(await paragraph.evaluate((n) => n.isConnected));
    assert.equal(await y('#scroll'), 680);
    assert.equal(await find('#q').inputValue(), 'draft');
    await submit('demo/close');
    await press('Meta+w');
    await page.evaluate(() => fixture.waiting.get('demo/close')());
    assert.equal(await current(), 'pending');
    await click('.detailnav button:nth-child(3)');
    await click('.path');
    await find('.file-view pre').waitFor();
    const preview = await find('.file-view pre').elementHandle();
    const fileCount = await page.evaluate(() => fixture.calls.filter(([c]) => c === 'file').length);
    await click('.bell');
    await click('.tabbar[data-kind=file] .switch');
    assert.ok(await preview.evaluate((n) => n.isConnected));
    assert.equal(await page.evaluate(() => fixture.calls.filter(([c]) => c === 'file').length), fileCount);
    await click('.file-context button');
    await click('.path');
    assert.equal(await find('.tabbar[data-kind=file]').count(), 1);
    await press('Escape');
    await page.evaluate(() => fixture.menu({ payload: 'export' }));
    assert.equal((await report()).pane, '文件');
    await click('[title="sample.png"]');
    await find('.file-view img.preview-media').waitFor();
    await press('Escape');
    if (process.env.TEST_MOVIE) {
      await click('[title="sample.mp4"]');
      await page.waitForFunction(() => document.querySelector('.file-view video')?.videoWidth > 0);
      await press('Escape');
    }
    await click('[title="docs/notes.md"]');
    await find('.file-view .markdown h1').waitFor();
    assert.equal(await find('.file-view .markdown strong').innerText(), 'Nested');
    await press('Escape');
    await click('[title="README.md"]');
    await find('.read .markdown').waitFor();
    assert.equal(await find('dialog[open]').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('session').includes('离线截图')), false);
    await page.evaluate(() => fixture.menu({ payload: 'search' }));
    assert.equal(await page.evaluate(() => document.activeElement.id), 'q');
    const count = await find('.tabbar').count();
    await page.reload();
    await find('.repo-head').waitFor();
    assert.equal(await find('.tabbar').count(), count);
    assert.equal(await page.evaluate(() => fixture.calls.filter(([cmd]) => cmd === 'analyze').length), 1);
    assert.equal(await find('#q').inputValue(), '');
    await click('.detailnav button:nth-child(2)');
    await click('.read .action');
    assert.match(await find('.read').innerText(), /示例翻译/);
    assert.equal(await find('.read table td').last().innerText(), '文字');
    await click('.read .action');
    assert.match(await find('.read').innerText(), /entirely on your Mac/);
    await click('.repo-head .icon');
    await find('.repo-head .icon.active').waitFor();
    assert.equal((await calls('release_summary')).length, 0);
    await page.evaluate(() => (fixture.waitSummary = true));
    await click('.detailnav [title="发布"]');
    assert.match(await find('.release summary').first().innerText(), /v1.0/);
    assert.equal((await calls('release_summary')).length, 1);
    assert.equal((await calls('release_summary'))[0].automatic, true);
    assert.equal(await find('.original-notes[open]').count(), 0);
    assert.equal(await find('.asset .action').first().isEnabled(), true);
    await click('.detailnav button:nth-child(2)');
    await click('.detailnav [title="发布"]');
    await page.evaluate(() => {
      fixture.waitSummary = false;
      fixture.waiting.get('summary')();
    });
    await find('.change-summary li').first().waitFor();
    assert.equal((await calls('release_summary')).length, 1);
    assert.equal(await find('.release-notes .markdown').count(), 0);
    await snap('releases');
    assert.equal(await find('.release-list > .line h3').innerText(), '版本发布');
    await click('.original-notes > summary');
    assert.match(await find('.release-notes strong').first().innerText(), /中英文混合识别/);
    assert.equal(await find('.release-notes script').count(), 0);
    await find('.release > summary').nth(1).click();
    await find('.release-notes > .muted').waitFor();
    assert.equal((await calls('release_summary')).length, 1);
    await page.evaluate(() => (fixture.summaryError = true));
    await find('.release > summary').nth(2).click();
    await find('.release').nth(2).locator('.original-notes[open] .markdown').waitFor();
    await page.evaluate(() => (fixture.summaryError = false));
    await click('.change-summary .link');
    assert.match(await find('.change-summary').last().innerText(), /支持键盘/);
    await page.evaluate(() => fixture.menu({ payload: 'export' }));
    assert.equal((await report()).pane, '版本发布');
    assert.match(JSON.stringify(await report()), /中英文混合识别/);
    assert.doesNotMatch(JSON.stringify(await report()), /unsafeRelease/);
    assert.match(JSON.stringify(await report()), /AI 摘要/);
    if (process.env.SNAP_DIR)
      fs.writeFileSync(path.join(process.env.SNAP_DIR, 'releases.json'), JSON.stringify(await report()));
    await click('[title="刷新发布"]');
    await click('.release summary .link');
    assert.equal(await find('.release-assets .action:focus').count(), 1);
    assert.doesNotMatch(await find('.release-list').innerText(), /保存到「下载」/);
    await fits();
    await click('.asset .action');
    assert.match(await find('.asset-status').first().innerText(), /Lenskit.dmg/);
    assert.equal(
      await page.evaluate(() => fixture.calls.filter(([k]) => k === 'download_asset')[0][1].id),
      42,
    );
    await page.evaluate(() => (fixture.downloadError = true));
    await find('.asset .action').nth(1).click();
    assert.match(await find('.asset-status').nth(1).innerText(), /模拟下载中断/);
    assert.equal(await page.evaluate(() => fixture.calls.some(([k]) => k === 'external')), false);
    assert.equal((await calls('release_summary')).length, 3);
    await page.evaluate(() => (fixture.extraReleases = 20));
    await click('[title="刷新发布"]');
    await page.getByText('v0.10', { exact: true }).waitFor();
    assert.equal(await find('.release').count(), 15);
    assert.match(await find('.release-list .list-more .page-more').innerText(), /15 \/ 23/);
    await snap('releases-paged');
    await click('.release-list .list-more .page-more');
    assert.equal(await find('.release').count(), 23);
    await page.evaluate(() => (fixture.extraReleases = 0));
    await click('[title="刷新发布"]');
    await page.waitForFunction(() => document.querySelectorAll('.release').length === 3);
    const branch = async (name) => {
      await click('.branches > summary');
      await click(`.branch-choice[title="${name}"]`);
    };
    assert.equal((await calls('branches')).length, 0);
    await click('.detailnav button:nth-child(3)');
    await click('.branches > summary');
    await find('.branch-choice[title=develop]').waitFor();
    await fits();
    await snap('picker');
    await click('[title="加载更多分支"]');
    await find('.branch-choice[title=other]').waitFor();
    await page.fill('.branches input', 'feature/');
    await press('Enter');
    await find('[title="Package.swift"]').waitFor();
    assert.equal(await find('.branches > summary').innerText(), 'feature/ocr');
    await click('[title="Sources"]');
    await find('.file-breadcrumbs').waitFor();
    assert.match(await find('.file-breadcrumbs').innerText(), /仓库根目录[\s\S]*Sources/);
    assert.equal(await find('.file-breadcrumbs [title="返回上级"]').count(), 0);
    await snap('file-breadcrumbs');
    await click('[title="Sources/Model.swift"]');
    assert.equal(await find('.file-view pre').innerText(), 'revision:' + '3'.repeat(40));
    await press('Escape');
    await click('.file-breadcrumbs [title="仓库根目录"]');
    await find('[title="sample.png"]').waitFor();
    assert.equal(await find('.file-breadcrumbs .file-crumb.current').innerText(), '仓库根目录');
    await click('[title="sample.png"]');
    await find('.file-view img.preview-media').waitFor();
    assert.ok((await calls('preview_media')).at(-1).url.endsWith('/' + '3'.repeat(40) + '/sample.png'));
    await press('Escape');
    await click('.detailnav button:nth-child(2)');
    assert.equal(await find('.read h1').innerText(), 'feature/ocr');
    await click('[data-doc="README_EN.md"]');
    assert.equal(await find('.read h1').innerText(), 'Development README');
    await click('.detailnav button:first-child');
    assert.equal(await find('.judgment').count(), 0);
    await click('[title="生成解读"]');
    assert.match(await find('.judgment').innerText(), /分支专属解读/);
    await branch('test/slow');
    await branch('develop');
    await page.evaluate(() => fixture.waiting.get('branch')());
    assert.equal(await find('.branches > summary').innerText(), 'develop');
    await branch('test/error');
    assert.equal(await find('.branches > summary').innerText(), 'develop');
    assert.equal(await find('[title="Package.swift"]').count(), 1);
    await branch('main');
    assert.equal(await find('[title="Package.swift"]').count(), 0);
    assert.equal(await find('[title="main.js"]').count(), 1);
    await click('.detailnav button:first-child');
    assert.doesNotMatch(await find('.judgment').innerText(), /分支专属解读/);
    await click('#nav details:first-child summary');
    await click('#nav [title="趋势"]');
    await click('[title="本周"]');
    await find('.row').first().waitFor();
    await click('#nav details:first-child summary');
    await click('#nav [title="懂我"]');
    await find('.row').first().waitFor();
    await click('#nav [title="我的标星"]');
    await find('.row').first().waitFor();
    await fits();
    await click('#nav [title="设置"]');
    await page.getByLabel('展开版本时自动生成 AI 摘要').uncheck();
    await click('[title="保存设置"]');
    await submit('demo/manual');
    await click('.detailnav [title="发布"]');
    await find('.original-notes[open] .markdown').first().waitFor();
    assert.equal((await calls('release_summary')).length, 3);
    await click('[title="生成 AI 摘要"]');
    await find('.change-summary li').first().waitFor();
    assert.equal((await calls('release_summary')).length, 4);
    assert.equal((await calls('release_summary')).at(-1).automatic, false);
    await page.evaluate(() => (fixture.delay = true));
    await submit('demo/race');
    await branch('develop');
    await page.evaluate(() => fixture.waiting.get('demo/race')());
    await find('[title="Package.swift"]').waitFor();
    assert.equal(await find('.branches > summary').innerText(), 'develop');
    await branch('main');
    await click('.detailnav button:first-child');
    await find('.judgment').waitFor();
    await page.evaluate(() => (fixture.delay = false));
    await click('.bell');
    assert.equal(await find('.watch-check').isDisabled(), true);
    await click('.inbox-page [title="管理提醒"]');
    assert.ok((await calls('notification_permission')).every((p) => !p.ask));
    const opt = (name) => find(`[data-option="${name}"]`);
    assert.match(await find('.watch-panel').innerText(), /项目归档（仅 GitHub）/);
    assert.equal(await find('.watch-panel [title="查看消息"]').count(), 0);
    assert.ok(await find('#toolbar .bell').isVisible());
    assert.equal(await opt('keep_running').isChecked(), true);
    assert.equal(await opt('keep_running').getAttribute('role'), 'switch');
    assert.equal(await opt('keep_running').isDisabled(), false);
    await opt('enabled').check();
    await opt('system').check();
    await page.getByLabel('自动检查间隔').selectOption('3');
    await page.getByLabel('日榜新增星数阈值').fill('250');
    await page.evaluate(() => (fixture.permission = 'denied'));
    await click('[title="保存提醒设置"]');
    assert.equal(await opt('system').isChecked(), false);
    assert.match(await find('.watch-panel').innerText(), /系统设置/);
    assert.equal((await calls('test_notification')).length, 0);
    await page.evaluate(() => (fixture.permission = 'allowed'));
    await opt('system').check();
    await opt('sound').check();
    await click('[title="保存提醒设置"]');
    const saved = (await calls('save_notifications')).at(-1).options;
    assert.ok(saved.keep_running && saved.enabled && saved.sound && saved.system && !saved.pushes);
    assert.equal(saved.hours, 3);
    assert.equal(saved.threshold, 250);
    await click('[title="发送测试通知"]');
    assert.deepEqual(await calls('test_notification'), [{ sound: true }]);
    await click('.watch-check');
    assert.match(await find('.watch-status').innerText(), /上次检查/);
    await fits();
    await snap('notice-settings');
    await page.evaluate(() => {
      const row = { provider: 'github', created: 1797436800, seen: false };
      fixture.notices.items = [
        { ...row, id: 2, name: 'demo/updates', kind: 'release', tag: 'v0.9', detail: '发布正式版 v0.9' },
        { ...row, id: 1, name: 'demo/trending', kind: 'hot', detail: 'GitHub 日榜 · 今日新增 890 星' },
      ];
      fixture.notices.unread = 2;
      fixture['notice-change']();
    });
    await find('.bell-badge').waitFor();
    assert.equal(await find('.bell-badge').innerText(), '2');
    const before = (await calls('analyze')).length;
    await page.evaluate(() => {
      fixture.noticeClick = true;
      fixture['notice-open']();
    });
    await find('.notice-item').first().waitFor();
    assert.equal((await calls('analyze')).length, before);
    await fits();
    await snap('inbox');
    await click('.notice-item');
    await find('.release[open]').first().waitFor();
    assert.equal(await find('.release[open] summary strong').first().innerText(), 'v0.9');
    assert.equal(await find('.bell-badge').innerText(), '1');
    await click('.bell');
    await click('[title="只看未读"]');
    assert.equal(await find('.notice-item').count(), 1);
    await click('[title="全部已读"]');
    await find('.bell-badge').waitFor({ state: 'hidden' });
    assert.equal(await find('.notice-item').count(), 0);
    // Every tool and repository is a first-class tab, not a transient route.
    const tab = (kind) => click(`#tabs [data-kind="${kind}"] .switch`);
    const countCalls = async (k) => (await calls(k)).length;
    await click('#nav [title="设置"]');
    await click('[data-section="general"]');
    const model = page.getByLabel('主模型', { exact: true });
    const apiKey = page.getByLabel('模型 API Key', { exact: true });
    await model.fill('unsaved-demo-model');
    await apiKey.fill('memory-only-fixture');
    await setY('#scroll', 126);
    const prefsY = await y('#scroll');
    const draft = await model.elementHandle();
    assert.ok(prefsY > 0);
    const tabsBeforeAbout = await find('.tabbar').count();
    const savesBeforeAbout = await countCalls('save_settings');
    await aboutApp.click();
    assert.deepEqual(await calls('show_about'), [{}]);
    assert.equal(await countCalls('save_settings'), savesBeforeAbout);
    assert.equal(await find('.tabbar').count(), tabsBeforeAbout);
    assert.equal(await find('.tabbar.on').getAttribute('data-kind'), 'settings');
    assert.equal(await find('dialog[open]').count(), 0);
    assert.equal(await y('#scroll'), prefsY);
    assert.equal(await model.inputValue(), 'unsaved-demo-model');
    assert.equal(await apiKey.inputValue(), 'memory-only-fixture');
    await click('[data-section="watch"]');
    assert.equal(await aboutApp.locator('.app-version').innerText(), '91.82.73-test');
    await page.getByLabel('自动检查间隔').selectOption('12');
    await page.getByLabel('日榜新增星数阈值').fill('780');
    await click('.bell');
    await tab('settings');
    assert.equal(await page.getByLabel('自动检查间隔').inputValue(), '12');
    assert.equal(await page.getByLabel('日榜新增星数阈值').inputValue(), '780');
    await click('[data-section="general"]');
    assert.equal(await y('#scroll'), prefsY);
    await tab('usage');
    await click('[title="30 天"]');
    await click('[title="按日"]');
    await click('.other-usage summary');
    const totals = await countCalls('usage');
    await tab('trending');
    await click('[title="本周"]');
    await setY('#scroll', 130);
    const trendY = await y('#scroll');
    const trends = await countCalls('trending');
    await tab('usage');
    assert.equal(await find('.usage .seg .on').first().innerText(), '30 天');
    assert.equal(await find('.usage .seg .on').last().innerText(), '按日');
    assert.equal(await find('.other-usage[open]').count(), 1);
    assert.equal(await countCalls('usage'), totals);
    await tab('trending');
    assert.equal(await find('#content .seg .on').innerText(), '本周');
    assert.equal(await y('#scroll'), trendY);
    assert.equal(await countCalls('trending'), trends);
    await tab('taste');
    const recommendations = await countCalls('recommendations');
    await tab('history');
    await page.fill('.filter', 'pending');
    await click('#nav [title="我的收藏"]');
    await page.fill('.filter', 'saved-filter');
    await tab('history');
    assert.equal(await find('.filter').inputValue(), 'pending');
    await tab('saved');
    assert.equal(await find('.filter').inputValue(), 'saved-filter');
    await tab('taste');
    assert.equal(await countCalls('recommendations'), recommendations);
    await tab('settings');
    await click('#nav [title="设置"]');
    assert.equal(await find('#tabs [data-kind=settings]').count(), 1);
    assert.equal(await draft.evaluate((n) => n.isConnected), true);
    assert.equal(await model.inputValue(), 'unsaved-demo-model');
    assert.equal(await apiKey.inputValue(), 'memory-only-fixture');
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify(localStorage)),
      /unsaved-demo-model|memory-only-fixture|saved-filter/,
    );
    assert.equal(await find('.tabbar.dirty').count(), 1);
    await press('Meta+w');
    await click('[title="继续编辑"]');
    assert.equal(await apiKey.inputValue(), 'memory-only-fixture');
    await page.evaluate(() => (fixture.delay = true));
    await submit('fixture background');
    await find('.result-action:not(.opened)').first().click();
    await model.focus();
    const pendingRepo = await page.evaluate(() => [...fixture.waiting.keys()].at(-1));
    await page.evaluate((name) => fixture.waiting.get(name)(), pendingRepo);
    await page.waitForFunction(() => !document.querySelector('.tabbar .spin'));
    assert.ok(await draft.evaluate((n) => n === document.activeElement));
    assert.equal(await apiKey.inputValue(), 'memory-only-fixture');
    await page.evaluate(() => (fixture.delay = false));
    await press('Meta+w');
    await click('#dialog [title="放弃更改"]');
    assert.equal(await find('.tabbar[data-kind=settings]').count(), 0);
    assert.equal(await draft.evaluate((n) => n.isConnected), false);
    await click('#nav [title="设置"]');
    assert.equal(await apiKey.inputValue(), '');
    assert.notEqual(await model.inputValue(), 'unsaved-demo-model');
    await page.evaluate(() => {
      const now = Math.floor(Date.now() / 1000);
      fixture.notices.items = Array.from({ length: 25 }, (_, i) => ({
        id: 100 - i,
        name: `demo/release-${i}`,
        created: now - i * 60,
        seen: false,
        provider: 'github',
        kind: 'release',
        tag: 'v0.9',
        detail: '发布正式版 v0.9',
      }));
      fixture.notices.unread = 25;
      return fixture['notice-change']();
    });
    await click('.bell');
    await click('[title="显示全部"]');
    await find('.notice-kind').selectOption('release');
    assert.equal(await find('.notice-item').count(), 15);
    assert.match(await find('.inbox-page .list-more .page-more').innerText(), /15 \/ 25/);
    await click('.inbox-page .list-more .page-more');
    assert.equal(await find('.notice-item').count(), 25);
    await setY('#scroll', 540);
    const inboxY = await y('#scroll');
    await find('.notice-item').nth(7).click();
    await find('.release[open]').first().waitFor();
    await press('Meta+w');
    assert.equal(await find('.notice-kind').inputValue(), 'release');
    assert.equal(await y('#scroll'), inboxY);
    assert.equal(await find('.notice-item.selected').count(), 1);
    await tab('usage');
    await click('[title="90 天"]');
    await tab('inbox');
    await page.evaluate(() => fixture.waiting.get('period')());
    assert.equal(await find('.tabbar.on').getAttribute('data-kind'), 'inbox');
    await tab('usage');
    await find('.token-table').waitFor();
    assert.equal(await find('.usage .seg .on').first().innerText(), '90 天');
    await page.evaluate(() => fixture.menu({ payload: 'next-tab' }));
    await page.evaluate(() => fixture.menu({ payload: 'previous-tab' }));
    assert.equal(await find('.tabbar.on').getAttribute('data-kind'), 'usage');
    await tab('inbox');
    await click('#toolbar [aria-label="全部页签"]');
    assert.equal(await find('#toolbar .navrow').count(), await find('.tabbar').count());
    await press('Escape');
    await fits();
    // Clone jobs outlive their originating view, but never enter the saved workspace.
    await page.evaluate(() => localStorage.removeItem('session'));
    await page.goto('https://desktop.invalid/index.html?clones');
    await find('.tile').first().waitFor();
    await page.setViewportSize({ width: 1250, height: 840 });
    await submit('northlab/Lenskit');
    const cloneMenu = find('.clone-menu summary');
    const cloneStatus = find('.clone-status');
    const clonePanel = find('.clone-task-panel');
    const cloneProgress = (job, stage, percent, message) =>
      page.evaluate((payload) => fixture['clone-progress']({ payload }), { job, stage, percent, message });
    const finishClone = (job, error) =>
      page.evaluate(({ job, error }) => fixture.waiting.get('clone-' + job)({ error }), { job, error });
    const openClones = async () => {
      await cloneMenu.click();
      await clonePanel.waitFor();
      assert.ok(
        await clonePanel.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const trigger = node.previousElementSibling.getBoundingClientRect();
          return (
            rect.top >= trigger.bottom &&
            rect.bottom <= innerHeight &&
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            node.scrollWidth <= node.clientWidth + 1 &&
            node.contains(document.elementFromPoint(rect.left + 20, rect.top + 20))
          );
        }),
      );
    };
    assert.ok(await cloneMenu.isHidden());
    await page.evaluate(() => (fixture.cancelPick = true));
    await click('.clone-action');
    assert.equal(await countCalls('clone_repo'), 0);
    assert.ok(await cloneStatus.isHidden());
    assert.ok(await cloneMenu.isHidden());
    await page.evaluate(() => {
      fixture.cancelPick = false;
      fixture.holdPick = fixture.holdClone = true;
    });
    await click('.clone-action');
    assert.ok(await find('.clone-action').isDisabled());
    await find('.clone-action').evaluate((n) => n.click());
    assert.equal(await countCalls('pick_clone_dir'), 2);
    const privateDir = '/Users/fixture/Downloads/Private Repositories';
    await page.evaluate((folder) => {
      fixture.holdPick = false;
      fixture.waiting.get('pick-clone')(folder);
    }, privateDir);
    const firstClone = (await calls('clone_repo')).at(-1);
    assert.deepEqual(firstClone, {
      name: 'northlab/Lenskit',
      branch: 'main',
      folder: privateDir,
      job: firstClone.job,
    });
    const firstJob = firstClone.job;
    await cloneProgress(firstJob, 'counting', null, '统计对象');
    assert.match(await cloneStatus.innerText(), /统计对象/);
    assert.doesNotMatch(await cloneStatus.innerText(), /%/);
    assert.equal(await cloneStatus.locator('[role=progressbar]').getAttribute('aria-valuenow'), null);
    await cloneProgress(firstJob, 'compressing', 100);
    await cloneProgress(firstJob, 'receiving', 42, '接收对象');
    assert.ok(await find('.clone-action').isDisabled());
    await snap('clone-inline');
    await openClones();
    await find('.clone-panel-cancel').focus();
    await page.evaluate(() => {
      fixture.focusedStop = document.activeElement;
      fixture.cloneFill = document.querySelector('.clone-task-row .clone-progress-fill');
    });
    await cloneProgress(firstJob, 'receiving', 56);
    await cloneProgress(firstJob, 'receiving', 1);
    await cloneProgress(firstJob, 'receiving', null);
    await cloneProgress(firstJob, 'compressing', 98);
    assert.ok(
      await page.evaluate(
        () =>
          document.activeElement === fixture.focusedStop &&
          document.querySelector('.clone-task-row .clone-progress-fill') === fixture.cloneFill,
      ),
    );
    assert.match(await clonePanel.innerText(), /northlab\/Lenskit.*GitHub.*main.*接收对象.*56%/s);
    assert.equal(await cloneStatus.locator('[role=progressbar]').getAttribute('aria-valuenow'), '56');
    await snap('clone-running');
    await press('Escape');
    assert.ok(await clonePanel.isHidden());
    await click('.detailnav [title=README]');
    await setY('#scroll', 480);
    await tab('discover');
    await find('#q').focus();
    await cloneProgress(firstJob, 'receiving', 67);
    assert.ok(await find('#q').evaluate((n) => n === document.activeElement));
    await tab('repo');
    assert.equal(await y('#scroll'), 480);
    assert.match(await cloneStatus.innerText(), /67%/);
    await branch('develop');
    assert.ok(await cloneStatus.isHidden());
    await click('.clone-action');
    const secondClone = (await calls('clone_repo')).at(-1);
    assert.equal(secondClone.branch, 'develop');
    await cloneProgress(secondClone.job, 'resolving', 21);
    await branch('main');
    assert.match(await cloneStatus.innerText(), /接收对象.*67%/s);
    await press('Meta+w');
    assert.equal(await find('#tabs [data-kind=repo]').count(), 0);
    await page.setViewportSize({ width: 880, height: 580 });
    await openClones();
    const mainJobRow = find('.clone-task-row').filter({ hasText: 'main' });
    const devJobRow = find('.clone-task-row').filter({ hasText: 'develop' });
    assert.match(await mainJobRow.innerText(), /接收对象.*67%/s);
    assert.match(await devJobRow.innerText(), /解析差异.*21%/s);
    await fits();
    await snap('clone-tasks-narrow');
    await page.evaluate(() => (fixture.cancelCloneError = true));
    await mainJobRow.locator('.clone-panel-cancel').click();
    assert.match(await mainJobRow.innerText(), /接收对象.*取消未送达.*67%/s);
    assert.doesNotMatch(await devJobRow.innerText(), /取消未送达/);
    assert.ok(await mainJobRow.locator('.clone-panel-cancel').isEnabled());
    await page.evaluate(() => (fixture.cancelCloneError = false));
    await mainJobRow.locator('.clone-panel-cancel').click();
    assert.match(await mainJobRow.innerText(), /正在取消/);
    assert.doesNotMatch(await mainJobRow.innerText(), /取消未送达|%/);
    await finishClone(firstJob, '克隆已取消');
    assert.match(await mainJobRow.innerText(), /已取消/);
    assert.ok(await mainJobRow.locator('[role=progressbar]').isHidden());
    await mainJobRow.locator('.clone-retry').click();
    const retriedJob = (await calls('clone_repo')).at(-1).job;
    assert.notEqual(retriedJob, firstJob);
    await cloneProgress(firstJob, 'saving', null);
    await mainJobRow.locator('.clone-panel-cancel').click();
    assert.deepEqual(await calls('cancel_clone'), [
      { job: firstJob },
      { job: firstJob },
      { job: retriedJob },
    ]);
    await finishClone(retriedJob, '克隆已取消');
    await finishClone(secondClone.job, '磁盘空间不足，请更换文件夹');
    assert.match(await devJobRow.innerText(), /磁盘空间不足，请更换文件夹/);
    assert.equal(await clonePanel.locator('.spin,[role=progressbar]:visible').count(), 0);
    await snap('clone-retry');
    await devJobRow.locator('.clone-retry').click();
    const saveJob = (await calls('clone_repo')).at(-1).job;
    await click('.clone-clear');
    assert.equal(await find('.clone-task-row').count(), 1);
    await cloneProgress(saveJob, 'checkout', 100);
    assert.match(await devJobRow.innerText(), /检出文件.*100%/s);
    await page.evaluate(() => (fixture.waitCancelClone = true));
    await devJobRow.locator('.clone-panel-cancel').click();
    await cloneProgress(saveJob, 'saving', null, '正在保存');
    assert.match(await devJobRow.innerText(), /正在保存/);
    assert.doesNotMatch(await devJobRow.innerText(), /%|已克隆/);
    assert.ok(await devJobRow.locator('.clone-panel-cancel').isHidden());
    await finishClone(saveJob);
    await page.evaluate((job) => fixture.waiting.get('cancel-clone-' + job)(), saveJob);
    await cloneProgress(saveJob, 'receiving', 80);
    assert.match(await devJobRow.innerText(), /已克隆到 northlab-Lenskit/);
    await press('Escape');
    await submit('northlab/Lenskit');
    await branch('develop');
    assert.match(await cloneStatus.innerText(), /已克隆到 northlab-Lenskit/);
    await click('[title="切换深浅色"]');
    await snap('clone-success-narrow');
    await click('[title="切换深浅色"]');
    assert.ok(await find('.clone-action').isEnabled());
    await fits();
    await openClones();
    assert.doesNotMatch(
      await page.evaluate(() =>
        JSON.stringify([
          localStorage,
          document.body.innerHTML,
          fixture.calls.filter(([cmd]) => cmd !== 'clone_repo'),
        ]),
      ),
      /fixture\/Downloads|Private Repositories/,
    );
    await click('.clone-clear');
    assert.ok(await cloneMenu.isHidden());
    assert.ok(await cloneStatus.isHidden());
    await page.evaluate(() => {
      fixture.waitCancelClone = false;
      fixture.acceptCancelClone = false;
    });
    await click('.clone-action');
    const lateJob = (await calls('clone_repo')).at(-1).job;
    await cloneProgress(lateJob, 'receiving', 0, '本机 /Users/fixture/Downloads/Private Repositories');
    assert.match(await cloneStatus.innerText(), /接收对象.*0%/s);
    assert.doesNotMatch(await cloneStatus.innerText(), /fixture|Private/);
    await click('.clone-cancel');
    assert.match(await cloneStatus.innerText(), /正在收尾/);
    assert.ok(await find('.clone-cancel').isHidden());
    await finishClone(lateJob, '无法保存克隆结果，请检查文件夹权限');
    assert.match(await cloneStatus.innerText(), /无法保存克隆结果，请检查文件夹权限/);
    assert.ok(await cloneStatus.locator('[role=progressbar]').isHidden());
    await click('.clone-status .clone-retry');
    const finalJob = (await calls('clone_repo')).at(-1).job;
    await finishClone(finalJob, '失败 /Users/fixture/Downloads/Private Repositories');
    assert.match(await cloneStatus.innerText(), /克隆失败，请重试/);
    assert.doesNotMatch(await cloneStatus.innerText(), /fixture|Private/);
    assert.deepEqual(errors, []);
    // Exercise a clean workspace with identically named repositories on both forges.
    await page.evaluate(() => localStorage.removeItem('session'));
    await page.goto('https://desktop.invalid/index.html?platforms');
    await find('.tile').first().waitFor();
    const scope = page.getByLabel('搜索平台', { exact: true });
    const mirror = 'gitee:northlab/Lenskit';
    assert.equal(await scope.inputValue(), 'github');
    await submit('默认平台');
    assert.equal((await calls('search')).at(-1).source, 'github');
    await scope.selectOption('gitee');
    assert.equal(await countCalls('search'), 1);
    await submit('分平台提示');
    assert.match(await find('#results .notice').innerText(), /部分平台/);
    assert.deepEqual((await calls('search')).at(-1), {
      query: '分平台提示',
      semantic: true,
      source: 'gitee',
    });
    await scope.selectOption('all');
    await find('.mode select').selectOption('keyword');
    await submit('离线识字');
    assert.deepEqual((await calls('search')).at(-1), { query: '离线识字', semantic: false, source: 'all' });
    await click('[title="上一次搜索"]');
    assert.equal(await scope.inputValue(), 'gitee');
    assert.equal(await find('.mode select').inputValue(), 'semantic');
    await click('[title="下一次搜索"]');
    assert.equal(await scope.inputValue(), 'all');
    assert.equal(await find('.mode select').inputValue(), 'keyword');
    assert.deepEqual(await find('.result .platform').allTextContents(), [
      'GitHub',
      'Gitee',
      'GitHub',
      'GitHub',
    ]);
    await click('.result-body');
    await find('.result-action').nth(1).click();
    await find('#tabs [data-source=gitee] .switch').click();
    assert.equal(await find('.repo-owner .platform').innerText(), 'Gitee');
    assert.equal(await find('.github-star').count(), 0);
    assert.equal(await find('.tabbar[data-kind=repo]').count(), 2);
    assert.equal(await find('#tabs .platform').count(), 0);
    assert.deepEqual(await find('.tabbar[data-kind=repo] .switch').allTextContents(), [
      'GitHub · Lenskit',
      'Gitee · Lenskit',
    ]);
    assert.equal((await calls('analyze')).at(-1).name, mirror);
    await click('.author-link');
    await find('.author-page').waitFor();
    await find('.author-row').first().waitFor();
    assert.equal((await calls('author_repositories')).at(-1).platform, 'gitee');
    assert.equal((await calls('author_repositories')).at(-1).owner, 'northlab');
    assert.equal(await find('.author-heading h1').innerText(), 'northlab');
    assert.equal(await find('.author-heading .platform').innerText(), 'Gitee');
    assert.ok(
      (await find('.author-row').allTextContents()).every(
        (text) => !/shared\//.test(text) || /Gitee/.test(text),
      ),
    );
    await click('#tabs [data-source=gitee] .switch');
    assert.doesNotMatch(await find('body').innerText(), /gitee:/i);
    await fits();
    await snap('platforms');
    await click('.repo-head .icon');
    await find('.repo-head .icon.active').waitFor();
    assert.equal((await calls('bookmark')).at(-1).name, mirror);
    assert.equal(await find('.compare-repo').count(), 0);
    await fits();
    await click('#nav [data-page=history]');
    assert.equal(await find('.row .platform').count(), 2);
    await page.fill('.filter', 'Gitee');
    assert.equal(await find('.row').count(), 1);
    await click('.rowmain');
    await page.evaluate(() => fixture.menu({ payload: 'export' }));
    assert.equal((await report()).name, mirror);
    assert.match(JSON.stringify((await report()).blocks), /https:\/\/gitee.com\/northlab\/Lenskit/);
    assert.doesNotMatch(JSON.stringify((await report()).blocks), /gitee:/i);
    await click('.repo-head summary');
    await click('[title="在 Gitee 打开"]');
    assert.equal((await calls('external')).at(-1).url, 'https://gitee.com/northlab/Lenskit');
    await click('.detailnav button:nth-child(2)');
    await find('.read .media-host').first().scrollIntoViewIfNeeded();
    await find('.read img.preview-media').first().waitFor();
    assert.equal(
      (await calls('preview_media')).at(-1).url,
      'https://gitee.com/northlab/Lenskit/blob/main/assets/example.png',
    );
    await click('[data-doc="docs/notes.md"]');
    assert.equal((await calls('file')).at(-1).name, mirror);
    await press('Escape');
    await click('[data-doc="README_EN.md"]');
    assert.equal(await find('.read h1').innerText(), 'English edition');
    assert.equal((await calls('file')).at(-1).name, mirror);
    await click('.detailnav button:nth-child(3)');
    await page.evaluate(() => (fixture.failMedia = true));
    await click('[title="sample.png"]');
    await click('.media-fallback');
    await page.evaluate(() => (fixture.failMedia = false));
    await press('Escape');
    assert.equal(
      (await calls('external')).at(-1).url,
      'https://gitee.com/northlab/Lenskit/blob/main/sample.png',
    );
    await click('.detailnav [title="发布"]');
    await find('.change-summary li').first().waitFor();
    assert.equal((await calls('release_summary')).at(-1).name, mirror);
    assert.equal(await find('.asset').count(), 0);
    await click('[title="在 Gitee 查看版本"]');
    assert.equal(
      (await calls('external')).at(-1).url,
      'https://gitee.com/northlab/Lenskit/releases/tag/v1.0',
    );
    assert.equal(await countCalls('download_asset'), 0);
    assert.equal(await countCalls('preview_media'), 2);
    await branch('develop');
    assert.equal((await calls('branch_snapshot')).at(-1).name, mirror);
    await click('.detailnav button:nth-child(2)');
    await click('.read .action');
    assert.equal((await calls('translate')).at(-1).name, mirror);
    await scope.selectOption('gitee');
    await submit('https://github.com/northlab/Lenskit.git');
    assert.equal(await find('#q').inputValue(), 'https://github.com/northlab/Lenskit.git');
    assert.equal(await find('.repo-owner .platform').innerText(), 'GitHub');
    await submit('northlab/Lenskit');
    assert.equal(await find('#q').inputValue(), 'northlab/Lenskit');
    assert.equal(await find('.repo-owner .platform').innerText(), 'Gitee');
    await scope.selectOption('all');
    await submit('northlab/Lenskit');
    assert.equal(await find('.repo-owner .platform').innerText(), 'GitHub');
    await submit('https://gitee.com/northlab/Lenskit/tree/main');
    await submit(mirror);
    assert.equal(await countCalls('analyze'), 2);
    assert.ok((await calls('track')).every((p) => !['search_gitee', 'search_all'].includes(p.key)));
    assert.ok((await calls('repo_star')).every((p) => p.name === 'northlab/Lenskit'));
    await page.reload();
    await find('.repo-owner').waitFor();
    assert.equal(await scope.inputValue(), 'github');
    assert.equal(await find('.tabbar[data-kind=repo]').count(), 2);
    assert.equal((await calls('analyze'))[0].name, mirror);
    assert.equal(await countCalls('repo_star'), 0);
    await click('#nav [data-page=settings]');
    await find('.general-prefs').waitFor();
    assert.equal(await find('.general-prefs .pref-note').count(), 4);
    assert.equal(await find('.general-prefs .pref-note').first().getAttribute('open'), null);
    assert.equal(await find('.general-prefs .pref-note > p').first().isVisible(), false);
    await click('.general-prefs .pref-note summary');
    assert.ok(await find('.general-prefs .pref-note > p').first().isVisible());
    await click('.general-prefs .pref-note summary');
    const gitee = page.getByLabel('Gitee Token', { exact: true });
    const connection = page.getByRole('button', { name: '验证 Gitee 连接' });
    const tokenState = find('[data-provider=gitee] .connection-state');
    assert.ok(await connection.isDisabled());
    assert.equal(await countCalls('verify_gitee'), 0);
    await gitee.fill('fixture-only');
    assert.ok(await connection.isDisabled());
    await click('[title="保存设置"]');
    assert.equal((await calls('save_settings')).at(-1).values.giteeToken, 'fixture-only');
    assert.equal(await gitee.inputValue(), '');
    assert.match(await tokenState.innerText(), /已保存 · 未验证/);
    assert.equal(await countCalls('verify_gitee'), 0);
    await page.evaluate(() => (fixture.waitToken = true));
    await connection.click();
    assert.ok(await connection.isDisabled());
    await click('.bell');
    await page.evaluate(() => fixture.waiting.get('token')());
    await tab('settings');
    assert.doesNotMatch(await tokenState.innerText(), /fixture-account/);
    await connection.click();
    await gitee.fill('draft-token');
    await page.evaluate(() => fixture.waiting.get('token')());
    assert.ok(await connection.isDisabled());
    assert.doesNotMatch(await tokenState.innerText(), /fixture-account/);
    await gitee.clear();
    await connection.click();
    await click('[title="保存设置"]');
    await page.evaluate(() => {
      fixture.waitToken = false;
      fixture.waiting.get('token')();
      fixture.tokenError = true;
    });
    assert.match(await tokenState.innerText(), /未验证/);
    await connection.click();
    assert.match(await tokenState.innerText(), /Gitee Token 无效/);
    await page.evaluate(() => (fixture.tokenError = false));
    await connection.click();
    assert.match(await tokenState.innerText(), /已验证 · @fixture-account/);
    assert.ok((await calls('verify_gitee')).every((params) => !Object.keys(params).length));
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify(localStorage)),
      /fixture-account|draft-token/,
    );
    await snap('verified');
    await click('[title="保存设置"]');
    assert.equal(Object.hasOwn((await calls('save_settings')).at(-1).values, 'giteeToken'), false);
    await page.evaluate(() => (fixture.waitToken = true));
    await connection.click();
    await page.getByLabel('清除已保存的 Gitee Token').check();
    assert.ok(await connection.isDisabled());
    await page.evaluate(() => fixture.waiting.get('token')());
    assert.match(await tokenState.innerText(), /待清除/);
    await click('[title="保存设置"]');
    assert.equal((await calls('save_settings')).at(-1).values.giteeToken, '');
    assert.equal(Object.hasOwn((await calls('save_settings')).at(-1).values, 'token'), false);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /fixture-only/);
    await page.evaluate(() => {
      fixture.notices.items = [
        {
          provider: 'gitee',
          name: 'gitee:northlab/Lenskit',
          id: 90,
          created: 1797436800,
          seen: false,
          kind: 'release',
          tag: 'v1.0',
          detail: '发布正式版 v1.0',
        },
      ];
      fixture.notices.unread = 1;
      return fixture['notice-change']();
    });
    await click('.bell');
    assert.equal(await find('.notice-title .platform').innerText(), 'Gitee');
    await click('.notice-item');
    await find('.release[open]').first().waitFor();
    assert.equal(await find('.repo-owner .platform').innerText(), 'Gitee');
    assert.equal(await countCalls('repo_star'), 0);
    assert.equal(await countCalls('analyze'), 1);
    await page.setViewportSize({ width: 1250, height: 840 });
    await fits();
    await snap('gitee-release');
    await scope.selectOption('all');
    await submit('离线文字识别');
    const verify = find('.verify-candidates');
    const license = page.getByLabel('许可证', { exact: true });
    const activity = page.getByLabel('活跃度', { exact: true });
    const resultIDs = () => find('#results .result').evaluateAll((rows) => rows.map((n) => n.dataset.name));
    const order = await resultIDs();
    assert.equal(order.length, 10);
    assert.equal(await countCalls('verify_candidates'), 0);
    assert.match(await find('.requirements').innerText(), /离线/);
    assert.doesNotMatch(await find('.requirements').innerText(), /offline/);
    await page.evaluate(() => (fixture.waitCandidates = true));
    await verify.click();
    assert.ok(await verify.isDisabled());
    const request = (await calls('verify_candidates'))[0];
    assert.deepEqual(request.names, order.slice(0, 8));
    assert.equal(request.query, '离线文字识别');
    assert.deepEqual(request.constraints.aliases['文字识别'], ['OCR']);
    await submit('另一批');
    await page.fill('#q', '保留这份草稿');
    await page.evaluate(() => {
      fixture.waitCandidates = false;
      fixture.waiting.get('verify:离线文字识别')();
    });
    assert.equal(await find('.review-detail').count(), 0);
    assert.equal(await find('#q').inputValue(), '保留这份草稿');
    await click('[title="上一次搜索"]');
    assert.equal((await resultIDs())[0], mirror);
    assert.equal(await find('.review-detail').count(), 7);
    assert.equal(await find('.review-skip').count(), 3);
    await click('.evidence summary');
    assert.match(await find('.evidence[open]').innerText(), /可能镜像 · 关联仓库：GitHub · outside\/source/);
    assert.match(await find('.evidence[open]').innerText(), /Offline OCR/);
    assert.match(await find('.evidence[open]').innerText(), /未找到依据/);
    await snap('evidence');
    await find('.evidence summary').nth(1).click();
    assert.match(await find('.evidence').nth(1).innerText(), /必需项线索 1\/2/);
    assert.match(await find('.evidence').nth(1).innerText(), /否定表述/);
    assert.match(await find('.evidence').nth(1).innerText(), /OCR is not supported/);
    await license.selectOption('Apache-2.0');
    assert.ok((await resultIDs()).includes(mirror));
    assert.ok(!(await resultIDs()).includes('northlab/Lenskit'));
    await activity.selectOption('older');
    assert.equal(await find('.result').count(), 0);
    await click('[title="查看全部"]');
    assert.deepEqual(await resultIDs(), order);
    await activity.selectOption('unknown');
    assert.deepEqual(await resultIDs(), [order[2]]);
    assert.match(await find('.review-detail').innerText(), /许可未知/);
    await click('.evidence summary');
    assert.match(await find('.review-detail').innerText(), /文档暂不可用/);
    await activity.selectOption('archived');
    assert.deepEqual(await resultIDs(), [order[3]]);
    await click('[title="下一次搜索"]');
    await click('[title="上一次搜索"]');
    assert.equal(await activity.inputValue(), 'archived');
    assert.equal(await countCalls('verify_candidates'), 1);
    await click('[title="还原全部"]');
    assert.deepEqual(await resultIDs(), order);
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await find('.result-action').nth(2).click();
    assert.equal((await calls('analyze')).at(-1).name, order[2]);
    assert.equal(await find('.repo-owner .platform').innerText(), 'Gitee');
    await click('[title="下一次搜索"]');
    await page.evaluate(() => (fixture.verifyError = true));
    await verify.click();
    assert.match(await find('.candidate-tools').innerText(), /暂时无法核验/);
    assert.deepEqual((await calls('verify_candidates')).at(-1).constraints, { required: [], preferred: [] });
    await page.evaluate(() => (fixture.verifyError = false));
    await verify.click();
    assert.equal(await find('.review-detail').count(), 4);
    await fits();
    // Cached intros work offline, but missing descriptions must fall back to the
    // original without an account, after an error, or when the preference is off.
    await page.evaluate(() => localStorage.removeItem('session'));
    await page.goto('https://desktop.invalid/index.html?no-intro-key');
    await find('.tile').first().waitFor();
    assert.equal(await countCalls('project_intros'), 0);
    assert.match(await find('.intro-text').nth(1).innerText(), /Select and copy/);
    await page.goto('https://desktop.invalid/index.html?intro-error');
    await find('.tile').first().waitFor();
    assert.equal(await countCalls('project_intros'), 1);
    assert.match(await find('.intro-text').nth(1).innerText(), /Select and copy/);
    await page.goto('https://desktop.invalid/index.html?feeds');
    await find('.tile').first().waitFor();
    assert.equal(await countCalls('project_intros'), 1);
    assert.match(await find('.intro-text').first().innerText(), /框选屏幕文字/);
    assert.match(await find('.intro-text').first().getAttribute('title'), /Select and copy/);
    assert.equal(await find('.intro-manual,.intro-toggle,.intro-bar').count(), 0);
    const batch = (await calls('project_intros'))[0];
    assert.deepEqual(batch, {
      items: [{ name: 'foldwork/Papergrid', description: 'Select and copy text on your Mac.' }],
    });
    await click('#nav details:first-child summary');
    await click('#nav [title="趋势"]');
    await find('.intro-text').first().waitFor();
    await click('#nav details:first-child summary');
    await click('#nav [title="懂我"]');
    await find('.intro-text').first().waitFor();
    assert.equal(await countCalls('project_intros'), 1);
    await click('#nav [data-page=settings]');
    const autoIntro = page.getByLabel('默认显示中文简介', { exact: false });
    assert.ok(await autoIntro.isChecked());
    await autoIntro.uncheck();
    await click('[title="保存设置"]');
    assert.equal((await calls('save_settings')).at(-1).values.autoIntro, false);
    await tab('taste');
    await page.evaluate(() => {
      fixture.waitIntro = false;
      fixture.waiting.get('intro')();
    });
    for (const kind of ['taste', 'discover', 'trending']) {
      await tab(kind);
      assert.match(await find('.intro-text').first().innerText(), /Select and copy/);
      assert.match(await find('.intro-text').nth(1).innerText(), /Select and copy/);
    }
    assert.equal(await countCalls('project_intros'), 1);
    await tab('settings');
    await autoIntro.check();
    await click('[title="保存设置"]');
    for (const kind of ['taste', 'trending', 'discover']) {
      await tab(kind);
      assert.match(await find('.intro-text').first().innerText(), /框选屏幕文字/);
      assert.match(await find('.intro-text').nth(1).innerText(), /自动复制/);
      assert.match(await find('.intro-text').nth(1).getAttribute('title'), /Select and copy/);
    }
    assert.equal(await countCalls('project_intros'), 1);
    await snap('feed-home');
    await tab('trending');
    await snap('feed-cn');
    await tab('settings');
    const ghCheck = page.getByRole('button', { name: '验证 GitHub 连接' });
    const ghField = page.getByLabel('GitHub Token', { exact: true });
    const ghState = find('[data-provider=github] .connection-state');
    assert.equal(await countCalls('verify_github'), 0);
    assert.ok(await connection.isDisabled());
    await page.evaluate(() => (fixture.waitGithub = true));
    await ghCheck.click();
    await ghField.fill('temporary');
    assert.ok(await ghCheck.isDisabled());
    await page.evaluate(() => {
      fixture.waiting.get('github-token')();
      fixture.waitGithub = false;
      fixture.githubError = true;
    });
    assert.match(await ghState.innerText(), /保存后/);
    await ghField.clear();
    await ghCheck.click();
    assert.match(await ghState.innerText(), /无效/);
    await page.evaluate(() => (fixture.githubError = false));
    await ghCheck.click();
    assert.match(await ghState.innerText(), /fixture-hub/);
    assert.ok((await calls('verify_github')).every((p) => !Object.keys(p).length));
    assert.equal(await countCalls('verify_gitee'), 0);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /fixture-hub|temporary/);
    const autoMedia = page.getByLabel('自动加载 README', { exact: false });
    assert.ok(await autoIntro.isChecked());
    assert.ok(await autoMedia.isChecked());
    await autoMedia.uncheck();
    await snap('feed-settings');
    await click('[title="保存设置"]');
    const prefs = (await calls('save_settings')).at(-1).values;
    assert.equal(prefs.autoMedia, false);
    assert.equal(prefs.autoIntro, true);
    await page.evaluate(() => (fixture.longFeed = true));
    await tab('trending');
    await click('[title="本月"]');
    await page.waitForFunction(() => fixture.calls.filter(([cmd]) => cmd === 'project_intros').length === 4);
    const automatic = (await calls('project_intros')).slice(1);
    assert.deepEqual(
      automatic.map((b) => b.items.length),
      [20, 20, 2],
    );
    assert.ok(automatic.every((b) => Object.keys(b).join() === 'items'));
    await tab('taste');
    await tab('trending');
    assert.equal(await countCalls('project_intros'), 4);
    assert.equal(await find('#content .seg .on').innerText(), '本月');
    await scope.selectOption('all');
    await submit('分页');
    assert.deepEqual(await find('.result-section').allTextContents(), ['AI 精选', '其他候选']);
    assert.equal(await find('.result-action').first().innerText(), '');
    assert.match(await find('.result-action').first().getAttribute('aria-label'), /后台打开/);
    await snap('paging');
    await page.evaluate(() => (fixture.waitMore = true));
    await click('.more-results');
    assert.ok(await find('.more-results').isDisabled());
    assert.deepEqual((await calls('search_more'))[0], { cursor: [{ term: 'offline', github: 2, gitee: 2 }] });
    await submit('新请求');
    await page.fill('#q', '草稿');
    await page.evaluate(() => {
      fixture.waitMore = false;
      fixture.waiting.get('more')();
    });
    assert.equal(await find('#q').inputValue(), '草稿');
    assert.equal((await resultIDs()).length, 4);
    await click('[title="上一次搜索"]');
    assert.equal((await resultIDs()).length, 7);
    assert.equal((await resultIDs()).at(-1), 'more/new');
    assert.equal(await find('.more-results').count(), 0);
    assert.match(await find('.search-pagination').innerText(), /第二页提示/);
    await submit('空首页');
    assert.equal((await resultIDs()).length, 0);
    await page.evaluate(() => (fixture.moreError = true));
    await click('.more-results');
    assert.match(await find('.search-pagination').innerText(), /模拟分页失败/);
    await page.evaluate(() => (fixture.moreError = false));
    await click('.more-results');
    assert.equal((await resultIDs()).length, 3);
    await submit('分页');
    await verify.click();
    await license.selectOption('MIT');
    const filtered = await resultIDs();
    await click('.more-results');
    assert.equal(await license.inputValue(), 'MIT');
    assert.deepEqual(await resultIDs(), filtered);
    await click('[title="还原全部"]');
    assert.equal((await resultIDs()).length, 7);
    assert.equal(await find('.review-skip').count(), 3);
    await submit('demo/media');
    await click('.detailnav button:nth-child(2)');
    await find('.md-image').first().waitFor();
    await page.evaluate(() => fixture.menu({ payload: 'export' }));
    await snap('media-off');
    assert.equal(await countCalls('preview_media'), 0);
    await click('.md-image');
    await find('img.preview-media').first().waitFor();
    assert.equal(await countCalls('preview_media'), 1);
    await tab('settings');
    await autoMedia.check();
    await click('[title="保存设置"]');
    await page.evaluate(() => (fixture.waitMedia = true));
    await tab('repo');
    // Only zero, one, one are initially visible at 880×580. The two copies share a request.
    await page.waitForFunction(() =>
      fixture.calls.some(([cmd, p]) => cmd === 'preview_media' && p.url.endsWith('/one.png')),
    );
    assert.equal(await countCalls('preview_media'), 2);
    await find('.media-host')
      .nth(5)
      .evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => fixture.calls.filter(([cmd]) => cmd === 'preview_media').length >= 3);
    const mediaCalls = await calls('preview_media');
    assert.ok(mediaCalls.length <= 4);
    assert.ok(mediaCalls.every((p) => !p.url.endsWith('far.png')));
    await tab('settings');
    await page.evaluate(() => {
      fixture.waitMedia = false;
      for (const [k, res] of fixture.waiting) if (k.startsWith('https:')) res();
    });
    await snap('media-settings');
    assert.equal(await countCalls('preview_media'), mediaCalls.length);
    await tab('repo');
    // Restore the tab and explicitly scroll through both ends of the near group.
    await find('.media-host')
      .nth(1)
      .evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelectorAll('img[alt=one]').length === 2);
    await find('.media-host')
      .nth(5)
      .evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelectorAll('.read img.preview-media').length === 6);
    const visible = await calls('preview_media');
    assert.equal(visible.length, 5);
    assert.equal(new Set(visible.map((p) => p.url)).size, 5);
    await page.evaluate(() => fixture.menu({ payload: 'export' }));
    assert.equal(await countCalls('preview_media'), 5);
    await find('.media-host').last().scrollIntoViewIfNeeded();
    await page.waitForFunction(() =>
      fixture.calls.some(([cmd, p]) => cmd === 'preview_media' && p.url.endsWith('far.png')),
    );
    await fits();
    // Separate collection tabs search the complete local snapshot, never the public search endpoint.
    async function openCollections(scenario) {
      await page.evaluate(() =>
        localStorage.setItem('session', JSON.stringify({ tabs: ['@saved'], current: '@saved' })),
      );
      await page.goto('https://desktop.invalid/index.html?collections' + scenario);
      await find('[data-collection=saved]').waitFor();
    }
    await openCollections('-locked');
    assert.equal(await find('#nav [title="资料库"]').count(), 0);
    for (const name of ['我的收藏', '我的标星']) {
      const button = find('#nav').getByRole('button', { name, exact: true });
      assert.ok(await button.locator('svg').isVisible());
      assert.equal(await button.innerText(), '');
      assert.equal(await button.getAttribute('title'), name);
    }
    const checkNav = async () => {
      assert.equal(
        await find('#nav > [data-page=saved] + [data-page=stars] + [data-page=history]').count(),
        1,
      );
      const tops = await find('#nav > button, #nav > details > summary').evaluateAll((nodes) =>
        nodes.map((n) => n.getBoundingClientRect().top),
      );
      assert.equal(new Set(tops).size, 1);
    };
    await checkNav();
    assert.match(await find('.collection-list').innerText(), /还没有收藏项目/);
    await click('#nav [data-page=stars]');
    assert.match(await find('.collection-list').innerText(), /尚未配置 GitHub Token/);
    assert.equal(await countCalls('starred'), 0);
    await click('[title="打开设置"]');
    await find('.general-prefs').waitFor();
    await openCollections('-empty');
    await click('#nav [data-page=stars]');
    assert.match(await find('.collection-list').innerText(), /还没有公开标星项目/);
    await openCollections('');
    await page.setViewportSize({ width: 1250, height: 840 });
    if (await page.evaluate(() => document.documentElement.dataset.theme === 'dark'))
      await click('[title="切换深浅色"]');
    await page.fill('#q', '未提交的全局草稿');
    const bookmarks = page.getByLabel('搜索我的收藏', { exact: true });
    const starFilter = page.getByLabel('搜索我的标星', { exact: true });
    const collectionRows = find('.collection-row');
    const collectionCount = find('.collection-count');
    const collectionOrder = page.getByLabel('排序方式', { exact: true });
    const collectionPlatform = page.getByLabel('收藏平台', { exact: true });
    const collectionIDs = () => collectionRows.evaluateAll((nodes) => nodes.map((node) => node.dataset.repo));
    const events = async (name) => (await calls('track')).filter((p) => p.key === name).length;
    assert.equal(await collectionCount.innerText(), '1019');
    assert.equal(await collectionRows.count(), 15);
    assert.match(await find('.list-more .page-more').innerText(), /15 \/ 1019/);
    await fits();
    await snap('saved-library');
    await click('.list-more .page-more');
    assert.equal(await collectionRows.count(), 30);
    assert.match(await find('.list-more .page-more').innerText(), /30 \/ 1019/);
    await page.evaluate(() => {
      const s = document.querySelector('#scroll');
      s.scrollTop = s.scrollHeight;
    });
    await page.waitForFunction(() => document.querySelectorAll('.collection-row').length > 30);
    assert.equal((await collectionRows.count()) % 15, 0);
    await press('Meta+f');
    assert.ok(await bookmarks.evaluate((n) => n === document.activeElement));
    await bookmarks.pressSequentially('laSTlab   SwifT');
    await bookmarks.fill('LASTlab   swift  索引 archive-index multilingual');
    assert.deepEqual(await collectionIDs(), ['LASTLAB/DeepFinder']);
    assert.equal(await collectionCount.innerText(), '1 / 1019');
    assert.equal(await find('.collection-actions [title="加入对比"]').count(), 0);
    assert.equal(await find('.collection-actions [title="移出对比"]').count(), 0);
    assert.equal(await find('.collection-actions [title="后台打开"]').count(), 1);
    await click('.collection-actions [title="后台打开"]');
    assert.equal(await find('.tabbar.on').getAttribute('data-kind'), 'saved');
    assert.equal(await events('saved_search'), 1);
    assert.equal(await events('saved_pick'), 1);
    assert.equal(await find('#q').inputValue(), '未提交的全局草稿');
    await bookmarks.fill('Lenskit');
    assert.equal(await collectionRows.count(), 2);
    await collectionPlatform.selectOption('gitee');
    assert.deepEqual(await collectionIDs(), ['gitee:northlab/Lenskit']);
    await bookmarks.fill('not-in-my-library');
    assert.match(await find('.collection-list').innerText(), /没有匹配/);
    await click('[title="清除筛选"]');
    assert.equal(await collectionPlatform.inputValue(), 'all');
    await bookmarks.fill('studio');
    await collectionOrder.selectOption('name');
    await setY('#scroll', 480);
    await click('#nav [data-page=stars]');
    assert.equal(await collectionCount.innerText(), '1017');
    assert.equal(await collectionRows.count(), 15);
    assert.match(await collectionRows.first().innerText(), /中英文/);
    await starFilter.fill('浏览器插件');
    assert.equal(await collectionRows.count(), 0);
    await starFilter.fill('LASTlab  deep-search multilingual 索引');
    assert.deepEqual(await collectionIDs(), ['lastlab/deepfinder']);
    assert.equal(await collectionCount.innerText(), '1 / 1017');
    await starFilter.fill('lastlab  deep-search  匹配不到');
    assert.equal(await collectionRows.count(), 0);
    await starFilter.fill('studio tool');
    await collectionOrder.selectOption('popular');
    await setY('#scroll', 390);
    await tab('saved');
    assert.equal(await bookmarks.inputValue(), 'studio');
    assert.equal(await collectionOrder.inputValue(), 'name');
    assert.equal(await y('#scroll'), 480);
    await tab('stars');
    assert.equal(await starFilter.inputValue(), 'studio tool');
    assert.equal(await collectionOrder.inputValue(), 'popular');
    assert.equal(await y('#scroll'), 390);
    assert.equal(await countCalls('starred'), 1);
    await press('Meta+f');
    await press('Escape');
    assert.equal(await starFilter.inputValue(), '');
    await collectionOrder.selectOption('default');
    await click('[title="切换深浅色"]');
    await fits();
    await snap('github-stars');
    await page.setViewportSize({ width: 880, height: 580 });
    await starFilter.fill('ocr');
    await checkNav();
    await fits();
    await snap('stars-narrow');
    await tab('saved');
    await bookmarks.fill('lenskit');
    await fits();
    await snap('saved-narrow');
    await tab('stars');
    await page.evaluate(() => (fixture.waitStars = true));
    await click('[title="刷新标星"]');
    assert.ok(await find('[title="刷新标星"]').isDisabled());
    await starFilter.fill('nOrTHLAB  macOS 离线 Capture');
    assert.deepEqual(await collectionIDs(), ['NorthLab/LensKit']);
    await starFilter.fill('studio tool');
    await setY('#scroll', 505);
    const readingRow = collectionRows.nth(5);
    const position = () => readingRow.evaluate((n) => n.getBoundingClientRect().top);
    const beforeError = await position();
    await page.evaluate(() => {
      fixture.starListError = true;
      fixture.waitStars = false;
      fixture.waiting.get('stars')();
    });
    await find('.collection-note .notice').waitFor();
    // scrollTop rounds to whole CSS pixels; the inserted notice can have a fractional height.
    assert.ok(Math.abs((await position()) - beforeError) < 1);
    assert.equal(await starFilter.inputValue(), 'studio tool');
    await starFilter.fill('nOrTHLAB  macOS 离线 Capture');
    assert.equal(await collectionRows.count(), 1);
    assert.equal(await starFilter.inputValue(), 'nOrTHLAB  macOS 离线 Capture');
    await page.evaluate(() => {
      fixture.starListError = false;
      fixture.starNote = '仅同步了部分标星，当前为上次缓存';
    });
    await click('[title="刷新标星"]');
    assert.match(await find('.collection-note').innerText(), /仅同步了部分/);
    assert.equal(await collectionRows.count(), 1);
    await click('.collection-body');
    assert.equal(await events('stars_pick'), 1);
    await tab('stars');
    await click('[title="清空搜索"]');
    assert.equal(await collectionRows.count(), 15);
    assert.equal(await countCalls('search'), 0);
    assert.equal(await countCalls('project_intros'), 0);
    assert.equal(await countCalls('recommendations'), 0);
    assert.equal(await countCalls('trending'), 0);
    assert.equal(await countCalls('starred'), 3);
    assert.ok((await calls('track')).every((p) => Object.keys(p).join() === 'key'));
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify(localStorage)),
      /not-in-my-library|未提交的全局草稿|studio tool/,
    );
    await tab('saved');
    await collectionPlatform.selectOption('gitee');
    await click('.collection-actions [title="移出收藏"]');
    assert.equal(await collectionRows.count(), 0);
    assert.deepEqual((await calls('bookmark')).at(-1), { name: 'gitee:northlab/Lenskit', saved: false });
    assert.equal((await calls('repo_star')).filter((p) => p.desired != null).length, 0);
    await tab('stars');
    await starFilter.fill('northlab');
    await page.evaluate(() => {
      fixture.waitStars = true;
      fixture.starNote = null;
    });
    await click('[title="刷新标星"]');
    await click('#nav [data-page=settings]');
    await page.getByLabel('GitHub Token', { exact: true }).fill('fixture-new-account');
    await page.evaluate(() => {
      fixture.waitStars = false;
      fixture.starItems = [{ name: 'other/team', description: '新账号项目' }];
    });
    await click('[title="保存设置"]');
    await tab('stars');
    assert.equal(await starFilter.inputValue(), '');
    assert.deepEqual(await collectionIDs(), ['other/team']);
    await page.evaluate(() => fixture.waiting.get('stars')());
    assert.deepEqual(await collectionIDs(), ['other/team']);
    await click('#nav [data-page=settings]');
    await page.getByLabel('清除已保存的 GitHub Token').check();
    await click('[title="保存设置"]');
    await tab('stars');
    assert.equal(await collectionRows.count(), 0);
    assert.match(await find('.collection-list').innerText(), /尚未配置/);
    await fits();
    await click('#nav [data-page=history]');
    assert.equal(await find('.surface .row').count(), 15);
    assert.match(await find('.surface .list-more .page-more').innerText(), /15 \/ \d+/);
    await click('.surface .list-more .page-more');
    assert.equal(await find('.surface .row').count(), 30);
    // Transfers use the original download promise as the only terminal event.
    await page.evaluate(() => {
      localStorage.removeItem('session');
      localStorage.setItem('theme', 'light');
    });
    await page.setViewportSize({ width: 1250, height: 840 });
    await page.goto('https://desktop.invalid/index.html?downloads');
    await find('.tile').first().waitFor();
    await submit('northlab/Lenskit');
    await click('.detailnav [title="发布"]');
    await page.evaluate(() => (fixture.holdDownload = true));
    const releaseAt = (i) => find('.release').nth(i);
    const fileRow = (i, j) => releaseAt(i).locator('.asset').nth(j);
    const fileAction = (r) => r.locator('.asset-action');
    const transfer = async (r) => {
      await fileAction(r).click();
      return (await calls('download_asset')).at(-1).job;
    };
    const progressOf = (job, received, total, phase = 'downloading') =>
      page.evaluate((payload) => fixture.progress({ payload }), { job, received, total, phase });
    const finishTransfer = (job, result) =>
      page.evaluate(({ job, result }) => fixture.waiting.get('download-' + job)(result), { job, result });
    const dmg = fileRow(0, 0),
      otherDmg = fileRow(0, 1),
      zip = fileRow(0, 3),
      oldZip = fileRow(1, 0);
    const zipJob = await transfer(zip);
    await progressOf(zipJob, 2097152, null);
    assert.match(await zip.innerText(), /2.0 MB/);
    assert.doesNotMatch(await zip.innerText(), /%/);
    assert.equal(await zip.locator('.asset-meter').getAttribute('aria-valuenow'), null);
    const waitBar = await zip.locator('.asset-meter i').elementHandle();
    const width = await fileAction(dmg).evaluate((n) => n.offsetWidth);
    const dmgJob = await transfer(dmg);
    await progressOf(dmgJob, 0, 22110000);
    const fill = await dmg.locator('.asset-meter i').elementHandle();
    const originalButton = await fileAction(dmg).elementHandle();
    for (const n of [1, 9, 29, 61, 49]) {
      await progressOf(dmgJob, n * 221100, 22110000);
      assert.equal(await fileAction(dmg).evaluate((n) => n.offsetWidth), width);
      assert.ok(await originalButton.evaluate((n) => n.isConnected));
    }
    assert.equal(await fill.evaluate((n) => n.isConnected && n.style.transform), 'scaleX(0.61)');
    assert.equal(await dmg.locator('.asset-meter').getAttribute('aria-valuenow'), '61');
    await progressOf(zipJob, 3880000, null);
    assert.ok(await waitBar.evaluate((n) => n.isConnected));
    assert.equal(await fileAction(dmg).innerText(), '取消');
    assert.ok(await fileAction(dmg).evaluate((n) => n === document.activeElement));
    await click('.release summary .link');
    await fits();
    await page.waitForFunction(() => {
      const fill = document.querySelector('.asset-meter:not([hidden]):not(.unknown) i');
      return Math.abs(fill.getBoundingClientRect().width / fill.parentNode.clientWidth - 0.61) < 0.002;
    });
    await snap('downloads');
    await releaseAt(1).locator(':scope > summary').click();
    const oldZipJob = await transfer(oldZip);
    await progressOf(oldZipJob, 250, 1000);
    assert.match(await oldZip.innerText(), /25%/);
    assert.doesNotMatch(await zip.innerText(), /%/);
    await releaseAt(0).locator(':scope > summary').click();
    await progressOf(dmgJob, 14371500, 22110000);
    await releaseAt(0).locator(':scope > summary').click();
    assert.match(await dmg.innerText(), /65%/);
    await click('.detailnav [title="README"]');
    await progressOf(dmgJob, 15477000, 22110000);
    await click('.detailnav [title="发布"]');
    assert.match(await dmg.innerText(), /70%/);
    await click('[title="刷新发布"]');
    assert.match(await dmg.innerText(), /70%/);
    await submit('another/Lenskit');
    await click('.detailnav [title="发布"]');
    assert.equal(await fileAction(dmg).innerText(), '下载');
    const differentRepo = await transfer(dmg);
    await progressOf(differentRepo, 10, 100);
    await progressOf(dmgJob, 16582500, 22110000);
    assert.match(await dmg.innerText(), /10%/);
    await tab('repo');
    assert.match(await dmg.innerText(), /75%/);
    await progressOf(dmgJob, 22110000, 22110000, 'verifying');
    await progressOf(dmgJob, 22110000, 22110000, 'downloading');
    assert.match(await dmg.innerText(), /校验中/);
    assert.ok(await fileAction(dmg).isEnabled());
    await page.setViewportSize({ width: 880, height: 580 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
    assert.equal(
      await zip.locator('.asset-meter i').evaluate((n) => getComputedStyle(n).animationName),
      'none',
    );
    assert.equal(
      await dmg.locator('.asset-meter i').evaluate((n) => getComputedStyle(n).transitionDuration),
      '0s',
    );
    await fileAction(zip).click();
    assert.ok(await fileAction(zip).isDisabled());
    assert.match(await zip.innerText(), /取消中/);
    assert.deepEqual(await calls('cancel_download'), [{ job: zipJob }]);
    await click('.release summary .link');
    await fits();
    await setY('#scroll', (await y('#scroll')) + 18);
    await snap('downloads-narrow');
    await finishTransfer(zipJob, { error: '下载已取消' });
    assert.equal(await fileAction(zip).innerText(), '下载');
    assert.match(await zip.innerText(), /已取消/);
    assert.doesNotMatch(await find('#toast').textContent(), /取消/);
    const retryZip = await transfer(zip);
    assert.notEqual(retryZip, zipJob);
    await progressOf(zipJob, 100, 100, 'saving');
    await progressOf(retryZip, 42, 100);
    assert.match(await zip.innerText(), /42%/);
    await page.evaluate(() => (fixture.waitCancel = true));
    await fileAction(zip).click();
    await finishTransfer(retryZip, { error: '下载已取消' });
    const lastZip = await transfer(zip);
    await progressOf(lastZip, 18, 100);
    await page.evaluate((job) => {
      fixture.waitCancel = false;
      fixture.waiting.get('cancel-' + job)();
    }, retryZip);
    assert.match(await zip.innerText(), /18%/);
    assert.ok(await fileAction(zip).isEnabled());
    await page.evaluate(() => (fixture.acceptCancel = false));
    await fileAction(dmg).click();
    assert.ok(await fileAction(dmg).isDisabled());
    assert.doesNotMatch(await dmg.innerText(), /已取消/);
    await finishTransfer(dmgJob, { file: 'Lenskit (1).dmg' });
    assert.match(await dmg.innerText(), /Lenskit \(1\).dmg/);
    await progressOf(dmgJob, 1, 100);
    assert.equal(await fileAction(dmg).innerText(), '已下载');
    await progressOf(oldZipJob, 1000, 1000, 'saving');
    await progressOf(oldZipJob, 1000, 1000, 'verifying');
    assert.ok(await fileAction(oldZip).isDisabled());
    assert.match(await oldZip.innerText(), /保存中/);
    await finishTransfer(oldZipJob, { file: 'old.zip' });
    assert.match(await oldZip.innerText(), /old.zip/);
    await page.evaluate(() => (fixture.cancelError = true));
    await fileAction(zip).click();
    assert.equal(await fileAction(zip).innerText(), '取消');
    assert.ok(await fileAction(zip).isEnabled());
    await finishTransfer(lastZip, { file: 'new.zip' });
    assert.match(await zip.innerText(), /new.zip/);
    await finishTransfer(differentRepo, { error: '下载已取消' });
    await page.evaluate(() => {
      fixture.cancelError = false;
      fixture.acceptCancel = true;
    });
    const races = await transfer(zip);
    await fileAction(zip).click();
    await finishTransfer(races, { file: 'completed.zip' });
    assert.match(await zip.innerText(), /completed.zip/);
    assert.equal(await fileAction(zip).innerText(), '已下载');
    const broken = await transfer(otherDmg);
    await finishTransfer(broken, { error: '校验失败' });
    assert.equal(await fileAction(otherDmg).innerText(), '重试');
    assert.match(await otherDmg.innerText(), /校验失败/);
    assert.equal((await calls('track')).filter((p) => p.key.startsWith('download')).length, 0);
    assert.equal(
      await countCalls('download_asset'),
      new Set((await calls('download_asset')).map((p) => p.job)).size,
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    // Progressive profile, selection actions, research, translation and workspace recovery.
    await page.evaluate(() => {
      localStorage.removeItem('session');
      localStorage.setItem('theme', 'light');
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('https://desktop.invalid/index.html?reader');
    await find('.tile').first().waitFor();
    await page.evaluate(() => (fixture.progressive = true));
    await submit('northlab/Lenskit');
    await find('.repo-head').waitFor();
    assert.equal((await calls('analyze'))[0].background, false);
    await click('.detailnav [title=README]');
    await page.evaluate(() => fixture.waiting.get('metadata')());
    await find('.read .markdown').waitFor();
    const earlyParagraph = await find('.read .markdown p').first().elementHandle();
    await setY('#scroll', 618);
    const paragraphY = await earlyParagraph.evaluate((n) => n.getBoundingClientRect().top);
    await page.evaluate(() => {
      fixture.progressive = false;
      fixture.waiting.get('readme')();
    });
    await find('.refresh-repo:enabled').waitFor({ state: 'attached' });
    assert.ok(await earlyParagraph.evaluate((n) => n.isConnected));
    assert.ok(
      Math.abs((await earlyParagraph.evaluate((n) => n.getBoundingClientRect().top)) - paragraphY) < 1,
    );
    assert.match(await find('.metadata').innerText(), /Swift/);
    assert.match(await find('.metadata').innerText(), /创建于 2025\/2\/17/);
    const selectText = async (selector) => {
      const node = find(selector).first();
      await node.scrollIntoViewIfNeeded();
      await node.evaluate((n) => {
        const range = document.createRange();
        range.selectNodeContents(n);
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(range);
      });
      await find('.selection-tools').waitFor();
    };
    await selectText('.read .markdown p');
    await click('[title="翻译选中内容"]');
    assert.match(await find('.selection-tools').innerText(), /本机识别/);
    assert.ok((await calls('translate_selection'))[0].text.length > 0);
    await click('[title="关闭选区翻译"]');
    await selectText('.read .markdown p');
    await click('[title="用选区提问"]');
    const askInput = find('#research textarea');
    const ask = async (text) => {
      await askInput.fill(text);
      await askInput.press('Enter');
    };
    assert.ok(await find('.ask-selection').isVisible());
    assert.doesNotMatch(await find('#research').innerText(), /公开源码|消耗 Token|14 天/);
    await click('.ask-info summary');
    assert.match(await find('.ask-info .popup').innerText(), /公开源码.*Token.*14 天/s);
    await snap('research-info');
    await press('Escape');
    assert.ok(await find('.ask-info .popup').isHidden());
    assert.ok(await askInput.isVisible());
    await page.evaluate(() => {
      fixture.holdQuestion = true;
      fixture.manyCitations = true;
      fixture.streamAnswer = true;
    });
    await ask('截图里的文字是怎么识别的？会上传图片吗？');
    await find('.ask-progress').waitFor();
    await find('.ask-draft').waitFor();
    assert.match(await find('.ask-draft').innerText(), /实时预览.*实时草稿/s);
    await snap('research-stream');
    await fits();
    await snap('research-progress');
    const firstAsk = (await calls('ask_project'))[0];
    assert.equal(firstAsk.path, 'README.md');
    assert.equal(firstAsk.selection, (await calls('translate_selection'))[0].text);
    assert.equal(firstAsk.revision, null);
    assert.deepEqual(firstAsk.history, []);
    await tab('discover');
    assert.ok(await find('#research').isHidden());
    await page.evaluate((id) => {
      fixture.holdQuestion = false;
      fixture.waiting.get('ask-' + id)();
    }, firstAsk.id);
    assert.ok(await find('.home').isVisible());
    await tab('repo');
    await find('.ask-answer').waitFor();
    assert.equal(await find('.ask-draft').count(), 0);
    await page.evaluate(() => (fixture.streamAnswer = false));
    assert.equal(await find('.ask-sources').getAttribute('open'), null);
    assert.equal(await find('.ask-sources-count').innerText(), '20 项');
    assert.equal(await find('.ask-source-list').isVisible(), false);
    await snap('research-citations-collapsed');
    await click('.ask-answer .cite-ref');
    assert.notEqual(await find('.ask-sources').getAttribute('open'), null);
    const sourceListBox = await find('.ask-source-list').evaluate((n) => ({
      height: n.clientHeight,
      scroll: n.scrollHeight,
      overflow: getComputedStyle(n).overflowY,
    }));
    assert.equal(sourceListBox.overflow, 'auto');
    assert.ok(sourceListBox.height <= 320);
    assert.ok(sourceListBox.scroll > sourceListBox.height);
    assert.match(await find('.citation[open] pre').innerText(), /VNRecognizeTextRequest/);
    await click('.citation[open] .link');
    assert.match((await calls('external')).at(-1).url, /#L28-L30$/);
    await page.evaluate(() => (fixture.manyCitations = false));
    await setY('#scroll', 0);
    await fits();
    await snap('research');
    const researchWidth = await page.evaluate(
      () => document.querySelector('#research').getBoundingClientRect().width,
    );
    assert.equal(await find('.ask-wide').innerText(), '');
    assert.equal(await find('.ask-wide svg').count(), 1);
    assert.equal(await find('.ask-wide').getAttribute('aria-label'), '全宽显示问项目');
    await click('[title="全宽显示问项目"]');
    assert.equal(await page.evaluate(() => document.body.classList.contains('research-wide')), true);
    assert.ok(await find('#scroll').isHidden());
    const wideResearchWidth = await page.evaluate(
      () => document.querySelector('#research').getBoundingClientRect().width,
    );
    assert.ok(wideResearchWidth > researchWidth + 300);
    await fits();
    await snap('research-wide');
    await click('[title="返回项目页分栏"]');
    assert.equal(await page.evaluate(() => document.body.classList.contains('research-wide')), false);
    assert.ok(await find('#scroll').isVisible());
    const flag = find('.sample-toggle').first();
    assert.equal(await countCalls('save_research_sample'), 0);
    assert.equal(await flag.getAttribute('aria-pressed'), 'false');
    await flag.click();
    assert.match(await find('#dialog').innerText(), /本轮问题与回答.*本机 14 天.*不上传/);
    await snap('research-consent');
    await press('Escape');
    assert.equal(await countCalls('save_research_sample'), 0);
    await flag.click();
    await page.evaluate(() => (fixture.waitSample = true));
    await click('#dialog [title="保存本轮"]');
    await page.waitForFunction(() => fixture.waiting.has('sample'));
    assert.ok(await flag.isDisabled());
    await page.evaluate(() => {
      fixture.waitSample = false;
      fixture.waiting.get('sample')();
    });
    assert.deepEqual(await calls('save_research_sample'), [{ sampleId: 'turn-' + firstAsk.id }]);
    assert.equal(await flag.getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => (fixture.failSample = true));
    await flag.click();
    assert.equal(await flag.getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => (fixture.failSample = false));
    await flag.click();
    assert.deepEqual((await calls('remove_research_sample')).at(-1), { sampleId: 'turn-' + firstAsk.id });
    assert.equal(await flag.getAttribute('aria-pressed'), 'false');
    await flag.click();
    assert.equal(await flag.getAttribute('aria-pressed'), 'true');
    assert.ok(await find('.citation[open]').isVisible());
    await find('#toast').evaluate((n) => (n.hidden = true));
    await page.setViewportSize({ width: 880, height: 580 });
    await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
    await fits();
    await find('.ask-log').evaluate((n) => (n.scrollTop = 0));
    await snap('research-narrow');
    await press('Meta+k');
    assert.ok(await find('aside').isVisible());
    await click('.ask-toggle');
    assert.ok(await find('.citation[open]').isVisible());
    await askInput.fill('在这页里保留草稿');
    await branch('develop');
    assert.equal(await askInput.inputValue(), '');
    await branch('main');
    assert.equal(await askInput.inputValue(), '在这页里保留草稿');
    await page.evaluate(() => (fixture.evidence = 'partial'));
    await ask('从哪一行开始？');
    await fits();
    await snap('research-partial');
    assert.equal(await find('.ask-caution').last().innerText(), '部分有据');
    assert.equal(await flag.getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => (fixture.evidence = null));
    assert.equal((await calls('ask_project'))[1].history[0].question, firstAsk.question);
    assert.equal((await calls('ask_project'))[1].selection, null);
    await branch('develop');
    assert.equal(await find('.ask-answer').count(), 0);
    await page.evaluate(() => (fixture.failQuestion = true));
    await ask('检查分支代码');
    assert.equal((await calls('ask_project')).at(-1).revision, '2'.repeat(40));
    await find('.ask-error').waitFor();
    await fits();
    await snap('research-error');
    await page.evaluate(() => {
      fixture.failQuestion = false;
      fixture.holdQuestion = true;
    });
    await click('[title="重试提问"]');
    const retried = (await calls('ask_project')).at(-1);
    assert.deepEqual(retried.history, []);
    await click('[title="停止研究"]');
    assert.deepEqual((await calls('cancel_research')).at(-1), { id: retried.id });
    await page.evaluate((id) => {
      fixture.holdQuestion = false;
      fixture.waiting.get('ask-' + id)();
    }, retried.id);
    assert.equal(await find('.ask-answer').count(), 0);
    await branch('main');
    assert.equal(await find('.ask-answer').count(), 2);
    await click('.detailnav [title="文件"]');
    await click('[title="main.js"]');
    await selectText('.file-view pre');
    await click('[title="用选区提问"]');
    await ask('解释这行');
    const fileAsk = (await calls('ask_project')).at(-1);
    assert.equal(fileAsk.history.length, 2);
    assert.equal(fileAsk.selection, 'const sample = true;');
    assert.equal(fileAsk.path, 'main.js');
    await press('Meta+w');
    await press('Meta+Shift+t');
    await find('.file-view pre').waitFor();
    await press('Meta+w');
    await page.evaluate(() => (fixture.evidence = 'insufficient'));
    await ask('其他文件呢？');
    assert.equal(await find('.ask-caution').last().innerText(), '证据不足');
    assert.equal(await find('.ask-turn').last().locator('.sample-toggle,.citation').count(), 0);
    await page.evaluate(() => (fixture.evidence = null));
    await press('Meta+,');
    const metrics = page.getByLabel('记录本机用量与耗时');
    await metrics.uncheck();
    await click('[title="保存设置"]');
    await tab('repo');
    assert.ok(await find('.sample-toggle').nth(1).isDisabled());
    assert.ok(await flag.isEnabled());
    await flag.click();
    assert.ok(await flag.isDisabled());
    await tab('settings');
    await metrics.check();
    await click('[title="保存设置"]');
    await tab('repo');
    assert.ok(await flag.isHidden());
    await ask('更新后的实现呢？');
    const freshFlag = find('.sample-toggle').last();
    await freshFlag.click();
    await click('#dialog [title="保存本轮"]');
    await find('.sample-toggle[aria-pressed=true]').waitFor();
    await tab('settings');
    await find('.clear-samples').scrollIntoViewIfNeeded();
    assert.equal(await find('.clear-samples').innerText(), '');
    await fits();
    await find('#toast').evaluate((n) => (n.hidden = true));
    await snap('research-settings');
    await click('.clear-samples');
    await click('#dialog [title="取消"]');
    assert.equal(await countCalls('clear_research_samples'), 0);
    await click('.clear-samples');
    await snap('research-clear');
    await click('#dialog [title="确认清空"]');
    await page.waitForFunction(() => fixture.calls.some(([k]) => k === 'clear_research_samples'));
    assert.deepEqual(await calls('clear_research_samples'), [{}]);
    await tab('repo');
    assert.equal(await freshFlag.getAttribute('aria-pressed'), 'false');
    assert.equal(await find('.ask-answer').count(), 5);
    assert.doesNotMatch(
      await page.evaluate(() => JSON.stringify(localStorage)),
      /turn-\d+|更新后的实现呢|其他文件呢/,
    );
    await click('[title="收起问项目"]');
    await page.setViewportSize({ width: 1250, height: 840 });
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
    await click('.detailnav [title=README]');
    await page.evaluate(() => (fixture.holdTranslation = true));
    await setY('#scroll', 750);
    await click('.read [title="译成中文"]');
    await page.waitForFunction(() =>
      document.querySelector('.translation-progress')?.innerText.includes('3 / 4'),
    );
    const trans = (await calls('translate')).at(-1);
    assert.ok(trans.line > 1);
    assert.equal(trans.cachedOnly, false);
    assert.match(await find('.read').innerText(), /示例段落 12/);
    assert.match(await find('.read').innerText(), /快速开始/);
    assert.equal(await find('.read .markdown h1').count(), 1);
    await click('[title="暂停翻译"]');
    await click('[title="双语对照"]');
    assert.equal(await find('.read .bar .action.dual-toggle').getAttribute('aria-pressed'), 'true');
    assert.match(await find('.parallel-source').first().innerText(), /Quick start/);
    await setY('#scroll', 805);
    await fits();
    await snap('translation');
    await click('[title="继续翻译"]');
    await click('[title="取消翻译"]');
    assert.deepEqual(
      (await calls('translation_control')).map((p) => p.action),
      ['pause', 'resume', 'cancel'],
    );
    await page.evaluate((id) => {
      fixture.holdTranslation = false;
      fixture.waiting.get('translate-' + id)();
    }, trans.id);
    assert.equal(await find('.parallel-source').count(), 0);
    await click('[title="译成中文"]');
    await click('[title="双语对照"]');
    await find('.tabbar.on').click({ button: 'right' });
    await click('[title="固定页签"]');
    await press('Meta+b');
    await setY('#scroll', 680);
    await page.waitForFunction(() =>
      Object.values(JSON.parse(localStorage.session).views['northlab/Lenskit'].positions).includes(680),
    );
    assert.doesNotMatch(
      await page.evaluate(() => localStorage.session),
      /会上传图片吗|VNRecognize|const sample|解释这行|文字识别完全/,
    );
    const taskIds = await page.evaluate(() =>
      fixture.calls.filter(([c]) => ['analyze', 'ask_project', 'translate'].includes(c)).map(([, p]) => p.id),
    );
    assert.ok(taskIds.every((id) => Number.isInteger(id) && id > 0));
    assert.equal(new Set(taskIds).size, taskIds.length);
    await page.reload();
    await find('.read .parallel-source').first().waitFor();
    assert.deepEqual(
      (await calls('translate')).map((p) => p.cachedOnly),
      [true],
    );
    assert.equal(await countCalls('ask_project'), 0);
    assert.equal(await y('#scroll'), 680);
    assert.ok(await find('.tabbar.on.pinned').isVisible());
    assert.equal(await find('#toolbar .compare').count(), 0);
    assert.equal(await find('.compare-repo').count(), 0);
    assert.equal(await find('#tabs [data-kind=compare]').count(), 0);
    assert.doesNotMatch(await page.evaluate(() => localStorage.session), /"chosen"|@compare/);
    await click('#tabs .tabbar[data-kind=repo].pinned .switch');
    await page.goto('https://desktop.invalid/index.html?reader-miss');
    await find('.translation-progress').waitFor();
    assert.match(await find('.translation-progress').innerText(), /缓存不完整/);
    assert.deepEqual(
      (await calls('translate')).map((p) => p.cachedOnly),
      [true],
    );
    await click('.repo-head summary');
    await click('.refresh-repo');
    assert.equal((await calls('analyze')).at(-1).regenerate, false);
    await click('.repo-head summary');
    await click('.regenerate');
    assert.equal((await calls('analyze')).at(-1).regenerate, true);
    await click('[title="重试翻译"]');
    await click('[title="看原文"]');
    await page.evaluate(() => (fixture.holdTranslation = true));
    await press('Meta+k');
    await submit('demo/branch-test');
    await click('.detailnav [title=README]');
    await click('[title="译成中文"]');
    const pendingTranslation = (await calls('translate')).at(-1);
    await branch('develop');
    await page.evaluate((id) => {
      fixture.holdTranslation = false;
      fixture.waiting.get('translate-' + id)();
    }, pendingTranslation.id);
    assert.deepEqual((await calls('translation_control')).at(-1), {
      id: pendingTranslation.id,
      action: 'cancel',
    });
    assert.equal(await find('.read h1').innerText(), 'develop');
    await click('.detailnav [title="文件"]');
    await click('[title="Sources"]');
    await click('[title="Sources/Model.swift"]');
    await page.reload();
    await find('.file-view pre').waitFor();
    assert.equal(await countCalls('analyze'), 0);
    assert.equal((await calls('file'))[0].revision, '2'.repeat(40));
    await click('.file-context button');
    await find('[title="Sources/Model.swift"]').waitFor();
    assert.equal(await find('.branches > summary').innerText(), 'develop');
    await page.evaluate(() => (fixture.cachedPreview = true));
    await press('Meta+k');
    await submit('demo/old');
    await click('.detailnav [title=README]');
    assert.equal(await find('.read h1').innerText(), 'Previous README');
    await page.evaluate(() => fixture.waiting.get('cached')());
    await find('.update-document').waitFor();
    assert.equal(await find('.read h1').innerText(), 'Previous README');
    await click('.update-document');
    assert.equal(await find('.read h1').innerText(), 'Lenskit');
    await page.goto('https://desktop.invalid/index.html?no-intro-key');
    await click('.ask-toggle');
    await click('#research [title="配置模型"]');
    await find('.general-prefs').waitFor();
    assert.equal(await countCalls('ask_project'), 0);
    await page.evaluate(() =>
      localStorage.setItem(
        'session',
        JSON.stringify({ current: 'example/previous', tabs: ['example/previous'] }),
      ),
    );
    await page.goto('https://desktop.invalid/index.html?relaunch#notification-launch');
    await find('.inbox-page').waitFor();
    assert.equal((await calls('analyze')).length, 0);
    assert.equal((await calls('notification_permission')).length, 0);
    await page.evaluate(() =>
      localStorage.setItem(
        'session',
        JSON.stringify({
          tabs: ['@compare', 'northlab/Lenskit'],
          current: '@compare',
          chosen: ['northlab/Lenskit'],
        }),
      ),
    );
    await page.goto('https://desktop.invalid/index.html?removed-compare');
    await find('#tabs [data-kind=discover]').waitFor();
    assert.equal(await find('#tabs [data-kind=compare]').count(), 0);
    assert.equal(await find('#toolbar .compare').count(), 0);
    assert.equal(await find('.compare-repo').count(), 0);
    assert.equal(await find('#tabs [data-kind=repo]').count(), 1);
    const cleanedSession = await page.evaluate(() => JSON.parse(localStorage.session));
    assert.equal('chosen' in cleanedSession, false);
    assert.deepEqual(cleanedSession.tabs, ['northlab/Lenskit', '@discover']);

    // 0.8.5: the same task is visible and controllable from the task center.
    await page.evaluate(() => {
      localStorage.removeItem('session');
      localStorage.setItem('theme', 'light');
      sessionStorage.clear();
    });
    await page.setViewportSize({ width: 1250, height: 840 });
    await page.goto('https://desktop.invalid/index.html?reader-maintenance');
    await find('.tile').first().waitFor();
    assert.ok(await find('#toolbar .task-toggle').isVisible());
    assert.equal(await find('#toolbar .task-toggle + .bell').count(), 1);
    assert.equal(await find('#nav [data-page=tasks]').count(), 0);
    await submit('northlab/Lenskit');
    await find('.repo-head h1').waitFor();
    await click('.detailnav [title=README]');
    await page.evaluate(() => (fixture.holdTranslation = true));
    await click('[title="译成中文"]');
    await page.waitForFunction(() =>
      document.querySelector('.translation-progress')?.innerText.includes('3 / 4'),
    );
    const taskTrans = (await calls('translate')).at(-1);
    await click('#toolbar .task-toggle');
    await find('.maintenance').waitFor();
    await find('.task-row[data-kind=translate]').waitFor();
    let task = find('.task-row[data-kind=translate]');
    assert.match(await task.innerText(), /翻译 README/);
    assert.match(await task.innerText(), /northlab\/Lenskit/);
    assert.match(await task.innerText(), /75%/);
    assert.equal(await find('#toolbar .task-toggle').getAttribute('aria-pressed'), 'true');
    assert.ok((await find('#toolbar .task-toggle').getAttribute('class')).includes('active'));
    await click('.task-list [title="暂停翻译"]');
    await find('.task-list [title="继续翻译"]').waitFor();
    assert.equal((await calls('translation_control')).at(-1).action, 'pause');
    assert.match(await task.innerText(), /已暂停/);
    await click('.task-list [title="继续翻译"]');
    await find('.task-list [title="暂停翻译"]').waitFor();
    assert.equal((await calls('translation_control')).at(-1).action, 'resume');
    await click('.task-list [title="取消翻译"]');
    await page.waitForFunction(() => !document.querySelector('.task-row[data-kind=translate]'));
    assert.equal((await calls('translation_control')).at(-1).action, 'cancel');
    await page.evaluate((id) => fixture.waiting.get('translate-' + id)(), taskTrans.id);

    await click('#tabs [data-kind=repo] .switch');
    await page.evaluate(() => (fixture.holdQuestion = true));
    await click('.ask-toggle');
    const taskAskInput = find('#research textarea');
    await taskAskInput.fill('从哪里开始？');
    await taskAskInput.press('Enter');
    await page.waitForFunction(() => fixture.calls.some(([cmd]) => cmd === 'ask_project'));
    const taskAsk = (await calls('ask_project')).at(-1);
    await click('#tabs [data-kind=tasks] .switch');
    await find('.task-row[data-kind=research]').waitFor();
    const researchTask = find('.task-row[data-kind=research]');
    assert.match(await researchTask.innerText(), /问项目/);
    await click('.task-list [title="停止研究"]');
    await page.waitForFunction(() => !document.querySelector('.task-row[data-kind=research]'));
    assert.equal((await calls('cancel_research')).at(-1).id, taskAsk.id);
    await page.evaluate((id) => fixture.waiting.get('ask-' + id)(), taskAsk.id);

    await click('#tabs [data-kind=repo] .switch');
    await click('.detailnav [title="发布"]');
    await page.evaluate(() => (fixture.holdDownload = true));
    await click('.asset-action');
    await page.waitForFunction(() => fixture.calls.some(([cmd]) => cmd === 'download_asset'));
    const taskDownload = (await calls('download_asset')).at(-1);
    await page.evaluate(
      (payload) => fixture.progress({ payload }),
      { job: taskDownload.job, received: 50, total: 100 },
    );
    await click('#tabs [data-kind=tasks] .switch');
    await find('.task-row[data-kind=download]').waitFor();
    const downloadTask = find('.task-row[data-kind=download]');
    assert.match(await downloadTask.innerText(), /下载 Lenskit-1\.0-arm64\.dmg/);
    assert.match(await downloadTask.innerText(), /50%/);
    await click('.task-list [title="取消下载"]');
    await page.waitForFunction(
      () => document.querySelector('.task-row[data-kind=download]')?.dataset.state === 'cancelling',
    );
    await page.evaluate(
      (job) => fixture.waiting.get('download-' + job)({ error: '下载已取消' }),
      taskDownload.job,
    );
    await page.waitForFunction(() => !document.querySelector('.task-row[data-kind=download]'));

    await click('#tabs [data-kind=repo] .switch');
    await page.evaluate(() => {
      fixture.cancelPick = false;
      fixture.holdPick = fixture.holdClone = true;
    });
    await click('.clone-action');
    await page.waitForFunction(() => fixture.waiting.has('pick-clone'));
    await page.evaluate(() => {
      fixture.holdPick = false;
      fixture.waiting.get('pick-clone')('/Users/fixture/Downloads/Repositories');
    });
    await page.waitForFunction(() => fixture.calls.some(([cmd]) => cmd === 'clone_repo'));
    const taskClone = (await calls('clone_repo')).at(-1);
    await click('#tabs [data-kind=tasks] .switch');
    await find('.task-row[data-kind=clone]').waitFor();
    assert.match(
      await find('.task-row[data-kind=clone]').innerText(),
      /克隆 GitHub · northlab\/Lenskit/,
    );
    await click('.task-list [title="取消克隆"]');
    await page.waitForFunction(
      () => document.querySelector('.task-row[data-kind=clone]')?.dataset.state === 'cancelling',
    );
    await page.evaluate(
      (job) => fixture.waiting.get('clone-' + job)({ error: '克隆已取消' }),
      taskClone.job,
    );
    await page.waitForFunction(() => !document.querySelector('.task-row[data-kind=clone]'));
    await find('.task-empty').waitFor();

    assert.equal(await find('.storage-grid').count(), 0);
    assert.doesNotMatch(await find('.maintenance').innerText(), /存储与备份|本地备份|清空问项目对话/);
    await snap('task-center');
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await snap('task-center-narrow');
    await page.setViewportSize({ width: 1250, height: 840 });
    await page.evaluate(() => {
      const data = {
        v: 1,
        turns: [
          {
            question: '保留记录',
            answer: '答',
            status: 'grounded',
            revision: 'a'.repeat(40),
            files: [],
            citations: [],
            name: 'northlab/Lenskit',
          },
        ],
        dshSession: null,
        wide: false,
      };
      fixture.researchThreads['["northlab/lenskit","main",null]'] = data;
      fixture.storage.researchThreads = 1;
      fixture.storage.researchThreadBytes = JSON.stringify(data).length;
      sessionStorage.setItem('fixture-research-threads', JSON.stringify(fixture.researchThreads));
    });
    await click('#nav [data-page=settings]');
    await find('.general-prefs').waitFor();
    await click('.pref-tabs [data-section=storage]');
    await find('.storage-settings').waitFor();
    await page.waitForFunction(() => document.querySelector('.storage-grid')?.innerText.includes('12 项'));
    assert.match(await find('.storage-grid').innerText(), /可重建缓存.*12 项.*2\.2 MB/s);
    assert.match(await find('.storage-card').nth(1).innerText(), /问项目对话\s*1 条/);
    assert.equal(await find('.storage-clear').count(), 2);
    assert.equal(await find('.storage-clear').first().innerText(), '');
    assert.equal(await find('.storage-note').getAttribute('open'), null);
    assert.equal(await find('.storage-note p').first().isVisible(), false);
    await click('.storage-note summary');
    assert.ok(await find('.storage-note p').first().isVisible());
    await click('.storage-note summary');
    assert.equal(await find('.backup-row').count(), 0);
    await snap('storage-settings');
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await snap('storage-settings-narrow');
    await page.setViewportSize({ width: 1250, height: 840 });
    await click('[title="清空可重建缓存"]');
    assert.equal(await countCalls('clear_cache'), 0);
    assert.equal(await find('[title="确认清空可重建缓存"]').count(), 1);
    await click('[title="确认清空可重建缓存"]');
    await page.waitForFunction(() => document.querySelector('.storage-grid')?.innerText.includes('0 项'));
    assert.equal(await countCalls('clear_cache'), 1);
    assert.match(await find('.storage-grid').innerText(), /0 项.*0 B/s);
    assert.match(await find('.storage-card').nth(1).innerText(), /问项目对话\s*1 条/);
    assert.equal(await countCalls('clear_research_threads'), 0);
    await click('[title="清空问项目对话"]');
    assert.equal(await find('[title="确认清空问项目对话"]').count(), 1);
    await click('[title="确认清空问项目对话"]');
    await page.waitForFunction(() => document.querySelector('.storage-card:nth-child(2)')?.innerText.includes('0 条'));
    assert.equal(await countCalls('clear_research_threads'), 1);
    assert.equal(await page.evaluate(() => Object.keys(fixture.researchThreads).length), 0);
    await click('[title="立即备份"]');
    await find('.backup-row').waitFor();
    assert.equal(await countCalls('backup_now'), 1);
    assert.match(await find('.backup-row').innerText(), /RepoSwell-20261222-215500-001\.sqlite3/);
    assert.equal(await page.evaluate(() => fixture.storage.backups.length), 1);
    await click('[title="立即备份"]');
    await page.waitForFunction(() => document.querySelectorAll('.backup-row').length === 2);
    assert.equal(await countCalls('backup_now'), 2);
    assert.equal(await find('.backup-delete').first().innerText(), '');
    await click('.backup-delete');
    assert.equal(await countCalls('delete_backup'), 0);
    assert.equal(await find('.backup-delete').first().getAttribute('title'), '确认删除');
    await click('.backup-delete');
    await page.waitForFunction(() => document.querySelectorAll('.backup-row').length === 1);
    assert.equal(await countCalls('delete_backup'), 1);
    assert.match(await find('.backup-row').innerText(), /RepoSwell-20261222-215500-001\.sqlite3/);
    assert.equal(await page.evaluate(() => fixture.storage.backups.length), 1);
    await click('.backup-restore');
    assert.equal(await countCalls('restore_backup'), 0);
    assert.equal(await find('.backup-restore').getAttribute('title'), '确认恢复');
    await Promise.all([page.waitForEvent('load'), click('.backup-restore')]);
    await find('.general-prefs').waitFor();
    assert.equal(
      await page.evaluate(() => sessionStorage.getItem('fixture-restored')),
      'RepoSwell-20261222-215500-001.sqlite3',
    );

    // 0.9.0: DSH is opt-in and its session is reused for follow-up questions.
    await page.evaluate(() => {
      localStorage.removeItem('session');
      localStorage.setItem('theme', 'light');
    });
    await page.setViewportSize({ width: 1250, height: 840 });
    await page.goto('https://desktop.invalid/index.html?dsh');
    await find('.tile').first().waitFor();
    await click('#nav [data-page=settings]');
    await find('.general-prefs').waitFor();
    await page.getByLabel('问项目引擎').selectOption('dsh');
    await page.getByText('已检测到 DSH Desktop').waitFor();
    await page.getByLabel('DSH 可执行文件').fill('/opt/homebrew/bin/dsh');
    await click('[title="保存设置"]');
    await page.waitForFunction(
      () =>
        fixture.calls.filter(([key]) => key === 'save_settings').at(-1)?.[1].values
          .researchEngine === 'dsh',
    );
    const dshPrefs = (await calls('save_settings')).at(-1).values;
    assert.equal(dshPrefs.researchEngine, 'dsh');
    assert.equal(dshPrefs.dshCommand, '/opt/homebrew/bin/dsh');
    await submit('northlab/Lenskit');
    await find('.repo-head h1').waitFor();
    await click('.detailnav [title=README]');
    await click('.ask-toggle');
    await page.evaluate(() => (fixture.markdownAnswer = true));
    const dshInput = find('#research textarea');
    await dshInput.fill('从哪里开始？');
    await dshInput.press('Enter');
    await find('.ask-answer').waitFor();
    let dshAsks = await calls('ask_project');
    assert.equal(dshAsks.length, 1);
    assert.equal(dshAsks[0].dshSession, null);
    assert.equal(await find('.ask-engine').innerText(), 'DSH');
    assert.equal(await find('.ask-answer h2').innerText(), '识别路径');
    assert.equal(await find('.ask-answer strong').innerText(), 'Vision');
    assert.equal(await find('.ask-answer ol li').count(), 2);
    assert.match(await find('.ask-answer .codebox pre').innerText(), /VNRecognizeTextRequest/);
    assert.equal(await find('.ask-answer .codebox .cite-ref').count(), 0);
    assert.match(await find('.ask-answer .md-table').innerText(), /识别\s+本机/);
    assert.equal(await find('.ask-answer .cite-ref').count(), 2);
    await snap('research-markdown');
    await dshInput.fill('接着解释返回值。');
    await dshInput.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.ask-answer').length === 2);
    dshAsks = await calls('ask_project');
    assert.equal(dshAsks.at(-1).dshSession, 'session-fixture');
    assert.equal(await find('.ask-engine').count(), 2);
    await click('[title="清空对话"]');
    await dshInput.fill('新会话');
    await dshInput.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.ask-answer').length === 1);
    assert.equal((await calls('ask_project')).at(-1).dshSession, null);
    await fits();

    // 0.14.0: Codex is another optional local engine; it keeps its own thread
    // and does not use the app's model key or DSH session.
    await page.setViewportSize({ width: 1440, height: 900 });
    await click('#nav [data-page=settings]');
    await find('.general-prefs').waitFor();
    await page.getByLabel('问项目引擎').selectOption('codex');
    await page.getByText('已检测到 Codex CLI').waitFor();
    await page.getByLabel('Codex 可执行文件').fill('/opt/homebrew/bin/codex');
    assert.equal(await page.getByLabel('DSH 可执行文件').isVisible(), false);
    await page.evaluate(() => (fixture.hasKey = false));
    await click('[title="保存设置"]');
    await page.waitForFunction(
      () =>
        fixture.calls.filter(([key]) => key === 'save_settings').at(-1)?.[1].values
          .researchEngine === 'codex',
    );
    await tab('repo');
    await find('#research textarea').waitFor();
    const codexInput = find('#research textarea');
    await codexInput.fill('Codex 也会引用吗？');
    await codexInput.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.ask-answer').length === 2);
    let codexAsks = await calls('ask_project');
    assert.equal(codexAsks.at(-1).codexSession, null);
    assert.equal(await find('.ask-engine').last().innerText(), 'Codex');
    await codexInput.fill('接着解释返回值。');
    await codexInput.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.ask-answer').length === 3);
    codexAsks = await calls('ask_project');
    assert.equal(codexAsks.at(-1).codexSession, 'codex-fixture');
    await fits();

    // A repository without a description must not pass null to Element.append().
    await page.evaluate(() => localStorage.removeItem('session'));
    await page.goto('https://desktop.invalid/index.html?no-desc');
    await find('.tile').first().waitFor();
    await submit('northlab/Lenskit');
    await find('.repo-head h1').waitFor();
    assert.equal(await find('.repo-about').count(), 0);
    assert.doesNotMatch(await find('.surface.repository').innerText(), /\bnull\b/i);

    // 0.11.0: project conversations survive tab close, reload and the dialog's
    // explicit deletion. The storage switch can clear all conversations too.
    await page.evaluate(() => {
      localStorage.removeItem('session');
      sessionStorage.removeItem('fixture-research-threads');
    });
    await page.goto('https://desktop.invalid/index.html?persist');
    await find('.tile').first().waitFor();
    await submit('northlab/Lenskit');
    await find('.repo-head h1').waitFor();
    await click('.ask-toggle');
    const persistedInput = find('#research textarea');
    await persistedInput.fill('关闭页签后还记得吗？');
    await persistedInput.press('Enter');
    await find('.ask-answer').waitFor();
    await page.waitForFunction(() => fixture.calls.some(([key]) => key === 'save_research_thread'));
    await press('Meta+w');
    await press('Meta+Shift+t');
    await find('.repo-head h1').waitFor();
    await find('.ask-answer').waitFor();
    assert.match(await find('.ask-question').last().innerText(), /关闭页签后还记得吗/);
    await page.reload();
    await find('.ask-answer').waitFor();
    assert.match(await find('.ask-question').last().innerText(), /关闭页签后还记得吗/);
    await click('[title="清空对话"]');
    await page.waitForFunction(() => document.querySelectorAll('.ask-answer').length === 0);
    await page.waitForFunction(() => Object.keys(fixture.researchThreads).length === 0);
    const clearInput = find('#research textarea');
    await clearInput.fill('创建可清理的会话');
    await clearInput.press('Enter');
    await find('.ask-answer').waitFor();
    await page.waitForFunction(() => Object.keys(fixture.researchThreads).length === 1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await click('#nav [data-page=settings]');
    await find('.general-prefs').waitFor();
    await click('.pref-tabs [data-section=storage]');
    await find('.storage-settings').waitFor();
    await page.waitForFunction(() =>
      document.querySelector('.storage-card:nth-child(2)')?.innerText.includes('1 条'),
    );
    await click('[title="清空问项目对话"]');
    await click('[title="确认清空问项目对话"]');
    await page.waitForFunction(() => Object.keys(fixture.researchThreads).length === 0);
    await tab('repo');
    await page.waitForFunction(() => document.querySelectorAll('.ask-answer').length === 0);
    await fits();

    // 1.3.0: fresh users get a guide; the API key can be tested before saving;
    // an optional engine installs from the guide and appears in the task center.
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.goto('https://desktop.invalid/index.html?guide');
    await find('.guide-page').waitFor();
    assert.equal(await find('.tabbar.on').getAttribute('data-kind'), 'guide');
    assert.match(await find('.guide-page').innerText(), /欢迎使用 RepoSwell/);
    assert.equal(await find('.guide-step').count(), 4);
    await page.waitForFunction(() => document.querySelectorAll('.guide-engine .engine-install').length === 2);
    assert.match(await find('.guide-step').first().innerText(), /必填/);
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await page.setViewportSize({ width: 1440, height: 900 });
    // A user who closed the guide can reopen it from the Settings toolbar.
    await find('#tabs .tabbar.on .close').click();
    await find('.guide-page').waitFor({ state: 'detached' });
    await click('#nav [title="设置"]');
    await find('.form').waitFor();
    const settingsGuide = find('.guide-settings');
    assert.equal(await settingsGuide.innerText(), '新手引导');
    assert.equal(await settingsGuide.getAttribute('title'), '新手引导');
    assert.ok(await settingsGuide.isVisible());
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await page.setViewportSize({ width: 1440, height: 900 });
    await settingsGuide.click();
    await find('.guide-page').waitFor();
    assert.equal(await find('.tabbar.on').getAttribute('data-kind'), 'guide');
    await page.waitForFunction(() => document.querySelectorAll('.guide-engine .engine-install').length === 2);
    assert.match(await find('.guide-step').first().innerText(), /必填/);
    await click('[title="去配置模型"]');
    await find('.general-prefs').waitFor();
    const onboardingKey = page.getByLabel('模型 API Key', { exact: true });
    const verifyKey = page.getByRole('button', { name: '验证模型 API Key' });
    assert.equal(await verifyKey.isDisabled(), true);
    await onboardingKey.fill('fixture-onboard-key');
    await page.waitForFunction(() => !document.querySelector('.model-connection button')?.disabled);
    await verifyKey.click();
    await find('.model-connection .connection-state.positive').waitFor();
    assert.equal(await find('.model-connection .connection-state').innerText(), '已验证 · 模型可用');
    assert.deepEqual((await calls('verify_model')).at(-1), {
      endpoint: 'https://example.invalid',
      model: '示例模型',
      key: 'fixture-onboard-key',
    });
    await page.evaluate(() => (fixture.modelVerifyError = '模型 API Key 无效或已失效（401）'));
    await onboardingKey.fill('bad-key');
    await verifyKey.click();
    await find('.model-connection .connection-state.caution').waitFor();
    assert.match(await find('.model-connection .connection-state').innerText(), /401/);
    await page.evaluate(() => (fixture.modelVerifyError = null));
    await onboardingKey.fill('fixture-onboard-key');
    await verifyKey.click();
    await find('.model-connection .connection-state.positive').waitFor();
    await click('[title="保存设置"]');
    await page.waitForFunction(() => fixture.hasKey === true);
    await tab('guide');
    await find('.guide-page').waitFor();
    await find('.guide-step').first().locator('.guide-status.done').waitFor();
    assert.equal(await find('.guide-step').first().locator('.guide-status').innerText(), '已配置');
    assert.equal(await find('.guide-step').first().locator('[title="去配置模型"]').innerText(), '去配置模型');

    await page.evaluate(() => (fixture.holdEngineInstall = true));
    await click('.guide-engine .engine-controls[data-engine=dsh] .engine-install');
    await page.waitForFunction(() => fixture.calls.some(([key]) => key === 'engine_install'));
    await click('#toolbar .task-toggle');
    await find('.maintenance').waitFor();
    await find('.task-row[data-kind=engine]').waitFor();
    const engineTask = find('.task-row[data-kind=engine]');
    assert.match(await engineTask.innerText(), /安装 DSH 引擎/);
    assert.match(await engineTask.innerText(), /25%/);
    await click('.task-list [title="取消安装"]');
    await page.waitForFunction(() => !document.querySelector('.task-row[data-kind=engine]'));
    assert.equal((await calls('engine_install_cancel')).length, 1);
    await tab('guide');
    await find('.guide-page').waitFor();
    await page.waitForFunction(() => !document.querySelector('.engine-controls[data-engine=dsh] .busy'));
    await page.evaluate(() => (fixture.holdEngineInstall = false));
    await click('.guide-engine .engine-controls[data-engine=dsh] .engine-install');
    await page.getByText('已检测到 RepoSwell 已安装的 DSH').waitFor();
    assert.equal(await page.evaluate(() => fixture.researchEngine), 'dsh');
    assert.match(await find('.guide-engine .engine-controls[data-engine=dsh]').innerText(), /已检测到 RepoSwell 已安装的 DSH/);
    assert.match(await find('.guide-page').innerText(), /已配置/);
    await fits();

    // Issues sits between Files and Releases. Its list is loaded on demand,
    // supports open/closed filtering, renders issue bodies through the inert
    // Markdown pipeline, and offers translation without write controls.
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.setViewportSize({ width: 1250, height: 840 });
    await page.goto('https://desktop.invalid/index.html?issues');
    await find('.tile').first().waitFor();
    await submit('northlab/Lenskit');
    await find('.repo-head h1').waitFor();
    assert.deepEqual(
      await find('.detailnav .seg button').allInnerTexts(),
      ['解读', 'README', '文件', '问题', '发布'],
    );
    assert.equal((await calls('issues')).length, 0);
    await page.evaluate(() => (fixture.holdIssues = true));
    await click('.detailnav [title="问题"]');
    await find('.issue-list').waitFor();
    await page.waitForFunction(() => fixture.calls.some(([key]) => key === 'issues'));
    assert.equal((await calls('issues')).at(-1).name, 'northlab/Lenskit');
    assert.equal((await calls('issues')).at(-1).force, false);
    assert.equal(await find('.issue-list .loading-animation').count(), 1);
    assert.equal(await find('.issue-list .loading-animation').getAttribute('role'), 'status');
    assert.match(await find('.issue-list .loading-animation').innerText(), /正在读取问题…/);
    await snap('issues-loading');
    await page.evaluate(() => {
      fixture.holdIssues = false;
      fixture.waiting.get('issues')();
    });
    await find('.issue[data-issue="12"]').waitFor();
    assert.equal(await find('.issue').count(), 3);
    assert.equal(await find('.issue[data-issue="7"]').count(), 0);
    const issueText = await find('.issue-list').innerText();
    assert.deepEqual(await find('.issue-toolbar .issue-count').allTextContents(), ['3', '2', '1']);
    assert.equal(await find('.issue-list .issue-head').count(), 0);
    assert.equal(await find('.issue-toolbar .seg [aria-pressed=true]').getAttribute('data-filter'), 'all');
    assert.equal(await find('.issue-list .dual-toggle').count(), 0);
    await snap('issues');
    assert.match(issueText, /Windows 下选区复制后剪贴板为空/);
    assert.match(issueText, /Support vertical Japanese text/);
    assert.match(issueText, /旧版 0\.8 在 macOS 11 崩溃/);
    assert.doesNotMatch(issueText, /只读|在原站查看/);
    assert.equal(await find('.issue-original').count(), 0);
    assert.equal(await find('.issue textarea, .issue input, .issue form').count(), 0);
    assert.equal(await find('.issue[open]').count(), 0);
    assert.equal(await find('.issue-body .markdown').count(), 0);
    assert.equal(await find('.issue-translate-all').innerText(), '译成中文');
    assert.ok(await find('.issue-translate-all').getAttribute('title').then((s) => s.includes('3 个问题')));
    const issueToggle = find('.issue-translate-all');
    const issue9 = find('.issue[data-issue="9"]');
    const issue12 = find('.issue[data-issue="12"]');
    const issueBodies = async () => (await calls('translate_issue')).filter((p) => p.body);
    const issueTitles = async () => (await calls('translate_issue')).filter((p) => p.title);
    const actionStyle = (selector) => find(selector).first().evaluate((button) => {
      const style = getComputedStyle(button);
      return [style.color, style.backgroundColor, style.fontSize, style.padding, style.borderRadius, style.borderColor];
    });
    const issueActionStyle = await actionStyle('.issue-translate-all');
    assert.equal(await issueToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await countCalls('translate_issue'), 0);
    // Independent responses: a slow title cannot block the rest of the list.
    await page.evaluate(() => (fixture.waitIssueTitle = 'Support vertical Japanese text'));
    await issueToggle.click();
    assert.equal(await issueToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await issueToggle.getAttribute('aria-busy'), 'true');
    assert.deepEqual(await calls('translate_issue'), [
      {title: 'Windows 下选区复制后剪贴板为空', body: ''},
      {title: 'Support vertical Japanese text', body: ''},
      {title: '旧版 0.8 在 macOS 11 崩溃', body: ''},
    ]);
    assert.match(await issue12.innerText(), /Windows 选区复制后剪贴板为空/);
    assert.match(await issue9.innerText(), /Support vertical Japanese text/);
    assert.match(await find('.issue[data-issue="5"]').innerText(), /旧版 0\.8 在 macOS 11 上崩溃/);
    await page.evaluate(() => {
      fixture.waitIssueTitle = null;
      fixture.waiting.get('issue-title')();
    });
    assert.equal(await issueToggle.getAttribute('aria-busy'), 'false');
    assert.match(await issue9.innerText(), /支持竖排日文文本/);
    assert.equal((await issueBodies()).length, 0);
    await page.mouse.move(5, 5);
    await snap('issue-titles');
    await click('.issue-dual-all');
    assert.equal(await countCalls('translate_issue'), 3);
    assert.equal(await find('.issue-dual-all').getAttribute('aria-pressed'), 'true');
    assert.match(await issue9.innerText(), /支持竖排日文文本.*Support vertical Japanese text/s);
    await page.evaluate(() => (fixture.waitIssueBody = 'Vertical Japanese paragraphs are not recognized.'));
    await issue9.locator('summary').click();
    await issue9.locator('.loading-inline').waitFor();
    assert.deepEqual(await issueBodies(), [{ title: '', body: 'Vertical Japanese paragraphs are not recognized.' }]);
    assert.match(await issue9.locator('.markdown').innerText(), /Vertical Japanese paragraphs/);
    assert.equal(await find('.issue-body .translation-action').count(), 0);
    assert.equal(await find('.issue-list .spin').count(), 1);
    await page.mouse.move(5, 5);
    await issue9.locator('summary > svg').evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
    await snap('issue-translating');
    await issue9.locator('summary').click();
    await issue9.locator('summary').click();
    assert.equal((await issueBodies()).length, 1);
    await page.evaluate(() => {
      fixture.waitIssueBody = null;
      fixture.waiting.get('issue-body')();
    });
    await issue9.locator('.parallel-source').waitFor();
    assert.match(await issue9.innerText(), /竖排的日文段落目前无法识别。/);
    assert.doesNotMatch(await find('.issue-list').innerText(), /看原文|看译文/);
    await page.mouse.move(5, 5);
    await issue9.locator('summary > svg').evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
    await snap('issues-bilingual');
    await page.setViewportSize({ width: 880, height: 580 });
    await click('[title="切换深浅色"]');
    await setY('#scroll', 188);
    await fits();
    await snap('issues-bilingual-narrow');
    await click('[title="切换深浅色"]');
    await page.setViewportSize({ width: 1440, height: 900 });
    // Turning Chinese off stops further translation. Opening a row in original
    // mode does not send its body until translation is explicitly enabled again.
    await issueToggle.click();
    assert.equal(await find('.issue-list .dual-toggle').count(), 0);
    assert.doesNotMatch(await issue9.innerText(), /竖排的日文段落目前无法识别/);
    await issue12.locator('summary').click();
    await issue12.locator('.markdown').waitFor();
    assert.match(await issue12.innerText(), /复现步骤/);
    assert.equal(await page.evaluate(() => window.unsafeIssue), undefined);
    assert.equal(await countCalls('translate_issue'), 4);
    await issueToggle.click();
    await issue12.locator('.markdown').getByText('译文说明。').waitFor();
    assert.equal((await issueTitles()).length, 3);
    assert.equal((await issueBodies()).length, 2);
    assert.ok((await issueBodies()).every(({title}) => title === ''));
    assert.equal(await issueToggle.innerText(), '译成中文');
    await click('.issue-dual-all');
    const translatedCount = await countCalls('translate_issue');
    assert.equal(translatedCount, 5);
    assert.equal(await find('.issue-body .dual-toggle').count(), 0);
    await find('.issue-toolbar .seg button').filter({ hasText: '已关闭' }).click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.issue').length === 1 &&
        document.querySelector('.issue')?.dataset.issue === '5',
    );
    await find('.issue-toolbar .seg button').filter({ hasText: '开放' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.issue').length === 2);
    const issueChecks = (await calls('issues')).length;
    await page.evaluate(() => (fixture.holdIssues = true));
    await find('[title="刷新问题"]').click();
    assert.equal(await find('.issue').count(), 2);
    assert.equal(await find('.issue[open]').count(), 2);
    assert.ok(await find('[title="刷新问题"]').isDisabled());
    await page.evaluate(() => {
      fixture.holdIssues = false;
      fixture.waiting.get('issues')();
    });
    await page.waitForFunction(
      (n) => fixture.calls.filter(([key]) => key === 'issues').length > n,
      issueChecks,
    );
    await page.waitForFunction(
      () => !document.querySelector('.issue-list .loading-animation') && document.querySelectorAll('.issue').length === 2,
    );
    assert.equal((await calls('issues')).at(-1).force, true);
    assert.equal(await find('.issue-original').count(), 0);
    assert.equal(await page.getByRole('button', { name: '在原站查看', exact: true }).count(), 0);
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await page.setViewportSize({ width: 1440, height: 900 });

    // Returning from README preserves the active filter, the expanded issues
    // and the translated view. Both toolbars use the same button geometry.
    await click('.detailnav [title=README]');
    assert.deepEqual(await actionStyle('.read .translation-action'), issueActionStyle);
    await click('.detailnav [title="问题"]');
    assert.equal(await find('.issue[open]').count(), 2);
    assert.equal(await find('.issue-dual-all').getAttribute('aria-pressed'), 'true');
    assert.equal(await find('.issue-body .dual-toggle').count(), 0);
    assert.equal(await countCalls('translate_issue'), translatedCount);
    assert.equal(await countCalls('issues'), issueChecks + 1);

    // A failed translation never exposes bilingual mode. A delayed response
    // cannot overwrite a newer issue with the same number, even on another tab.
    await submit('gitee:northlab/Lenskit');
    await click('.detailnav [title="问题"]');
    await click('.issue[data-issue="IL5KF"] > summary');
    assert.equal(await find('.issue-list .dual-toggle').count(), 0);
    await page.evaluate(() => (fixture.issueTranslateError = '模拟翻译失败'));
    await issueToggle.click();
    await find('.issue-message').filter({ hasText: '模拟翻译失败' }).waitFor();
    assert.equal(await find('.issue-list .dual-toggle').count(), 0);
    assert.equal(await find('.issue-list .spin').count(), 0);
    assert.match(await find('.issue-body .markdown').innerText(), /Vertical Japanese/);
    await page.evaluate(() => {
      fixture.issueTranslateError = null;
      fixture.waitIssueBody = 'Vertical Japanese paragraphs are not recognized.';
      fixture.issueList = Array.from({ length: 21 }, (_, i) => ({
        number: i ? `I000${i}` : 'IL5KF',
        title: i ? `问题 ${i}` : '新标题 ' + 'verylongtitle'.repeat(12),
        state: i % 2 ? 'closed' : 'open',
        author: i ? 'reader' : 'verylonguser'.repeat(5),
        labels: i ? [] : ['longlabel'.repeat(6), 'Windows', 'macOS', 'Linux'],
        comments: i ? 0 : 1234,
        body: '更新后的正文',
      }));
    });
    await click('.issue-message [title="重试翻译"]');
    await find('.issue-body .loading-inline').waitFor();
    const titleCount = (await issueTitles()).length;
    const bodyCount = (await issueBodies()).length;
    await click('[title="刷新问题"]');
    await find('.issue-title').filter({ hasText: '新标题' }).waitFor();
    await page.evaluate(() => {
      fixture.waitIssueBody = null;
      fixture.waiting.get('issue-body')();
    });
    await page.waitForFunction(() => document.querySelector('.issue-translate-all').getAttribute('aria-busy') === 'false');
    assert.equal((await issueTitles()).length, titleCount + 15);
    assert.equal((await issueBodies()).length, bodyCount + 1);
    assert.match(await find('.issue-body .markdown').innerText(), /更新后的正文/);
    assert.equal(await find('.issue').count(), 15);
    await page.setViewportSize({ width: 880, height: 580 });
    await fits();
    await page.evaluate(() => (fixture.issuesError = '模拟问题刷新失败'));
    await click('[title="刷新问题"]');
    await find('.issue-feedback .notice').waitFor();
    assert.equal(await find('.issue').count(), 15);
    assert.equal(await find('.issue[open]').count(), 1);
    await page.evaluate(() => (fixture.issuesError = null));
    await click('.issue-feedback .notice button');
    await tab('discover');
    await click('#tabs [data-source=gitee] .switch');
    await setY('#scroll', 10000);
    await find('.issue').nth(20).waitFor();
    await page.waitForFunction(() => document.querySelector('.issue-translate-all').getAttribute('aria-busy') === 'false');
    assert.equal((await issueTitles()).length, titleCount + 21);
    assert.equal((await issueBodies()).length, bodyCount + 1);
    await click('.issue-toolbar [data-filter=closed]');
    assert.equal(await find('.issue').count(), 10);
    assert.ok(await find('.issue').first().evaluate((node) =>
      node.getBoundingClientRect().top >= document.querySelector('.issue-toolbar').getBoundingClientRect().bottom - 1));
    await page.setViewportSize({ width: 1440, height: 900 });

    // Off during pending work stops the queue, even when a late result arrives.
    await page.evaluate(() => {
      fixture.issueList = [{number: 'Q1', state: 'closed', title: 'Support vertical Japanese text', body: ''}];
      fixture.waitIssueTitle = 'Support vertical Japanese text';
    });
    await click('[title="刷新问题"]');
    await find('.issue[data-issue="Q1"]').waitFor();
    await page.waitForFunction(() => document.querySelector('.issue-translate-all').getAttribute('aria-busy') === 'true');
    await issueToggle.click();
    await click('.issue > summary');
    await page.evaluate(() => {
      fixture.waitIssueTitle = null;
      fixture.waiting.get('issue-title')();
    });
    assert.equal(await find('.issue-title').innerText(), 'Support vertical Japanese text');
    assert.equal(await find('.issue-list .dual-toggle').count(), 0);
    const beforeReuse = await countCalls('translate_issue');
    await issueToggle.click();
    assert.equal(await find('.issue-title').innerText(), '支持竖排日文文本');
    assert.match(await find('.issue-body').innerText(), /没有正文/);
    assert.equal(await countCalls('translate_issue'), beforeReuse);

    // The long project-loading status copy is replaced by a spinning loader
    // with a concise visible phrase and an accessible label.
    await page.evaluate(() => (fixture.delay = true));
    await submit('foldwork/Papergrid');
    await page.waitForFunction(
      () => document.querySelector('.repo-head h1')?.textContent === 'Papergrid',
    );
    await find('.repository .loading-animation').waitFor();
    assert.doesNotMatch(await find('.repository').innerText(), /基础档案已就绪/);
    assert.match(await find('.repository .loading-animation').innerText(), /正在生成项目解读…/);
    assert.match(
      await find('.repository .loading-animation').getAttribute('aria-label'),
      /正在生成项目解读/,
    );
    assert.equal(await find('.repository .loading-animation svg.spin').count(), 1);
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector('.loading-animation svg')).animationName),
      'rotate',
    );
    const navBefore = await find('.detailnav').boundingBox();
    assert.ok((await find('.repository .loading-animation').boundingBox()).y >= navBefore.y + navBefore.height);
    await snap('summary-loading');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await find('.repository .loading-animation .spin').evaluate((svg) => getComputedStyle(svg).animationName), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => fixture.waiting.get('foldwork/Papergrid')());
    await find('.judgment').waitFor();
    await page.evaluate(() => (fixture.delay = false));
    await page.waitForFunction(() => !document.querySelector('.repository .loading-animation'));
    assert.equal((await find('.detailnav').boundingBox()).y, navBefore.y);
    await fits();

    assert.deepEqual(errors, []);
    console.log(
      'PASS: Issues filtering, translation, toolbar-only bilingual mode, shared loading, clone picker, progress, cross-tab and branch isolation, cancellation, retry and task cleanup, stable download progress, cancellation and retry, concurrent transfer isolation, research disclosure, opt-in local samples, undo, pause and purge, research, selection, citations, Markdown answers, collapsed citation list, persistent research threads, wide research view, streamed research drafts, progressive translation, profile stages, session recovery, comparison removed, legacy session cleaned, task center, storage settings relocation, cache management, local backup, DSH research session, Codex research session, missing description, saved/starred local search, large collections, 15-item lazy pagination, breadcrumbs, created time, bilingual action, stale refresh and account isolation, native about IPC and version, settings draft retention, GitHub + Gitee verification, paginated search, lazy media, viewer, default Chinese feeds, disabled and failure fallback, batched intro requests, stale token guards, candidate evidence, local filters, negative quotes, partial results, GitHub + Gitee identities, scopes, tokens, previews, notifications, persistent tool tabs, draft privacy, notifications return, background focus, search, tabs, per-pane scroll, individual background open, token details, balance, themes, narrow, files, delayed IPC, Markdown, languages, media, translation, anchors, star/unstar, release summaries, opt-out, branch navigation, stale requests, native PDF payloads, notification permissions, inbox, unread, release deep link',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
