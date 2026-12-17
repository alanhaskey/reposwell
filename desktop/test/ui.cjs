// NODE_PATH must contain Playwright. Only the desktop UI directory is served in memory.
const { chromium } = require('playwright');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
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
                'body,main,#content,#scroll,aside,#finder,#results,header,.result,.repo-head,.seg,.metadata,.sectionhead,.bar,.judgment,.proofs,#nav,.watch-line,.watch-panel,.notice-item',
              ),
            ]
              .filter((n) => n.scrollWidth > n.clientWidth + 2)
              .map((n) => [n.className || n.id, n.scrollWidth, n.clientWidth]),
          ),
          [],
        );
    await find('.tile').first().waitFor();
    await snap('home');
    assert.equal(await find('#resultHead').isVisible(), false);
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
    await page.fill('#q', '还没提交的草稿');
    await page.evaluate(() => fixture.waiting.get('slow')());
    assert.equal(await find('#q').inputValue(), '还没提交的草稿');
    assert.equal(await find('.result').count(), 5);
    await click('[title="上一次搜索"]');
    assert.equal(await find('.result').count(), 1);
    await click('[title="下一次搜索"]');
    await click('.result-body');
    await find('.proof').first().waitFor();
    await click('.repo-head .action');
    await find('.result-action').nth(1).click();
    assert.equal(await current(), 'Lenskit');
    await find('.result-body').nth(1).click();
    await click('.repo-head .action');
    await click('.tabbar[data-kind=repo] .switch');
    await find('.result-action').nth(2).click();
    await snap('workspace');
    assert.match(await find('.repo-about').innerText(), /框选屏幕文字/);
    assert.match(await find('.verdict time').innerText(), /解析于 2026/);
    assert.doesNotMatch(await find('.repository').innerText(), /仓库档案|说明文档|最新发布/);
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
    await click('.compare');
    await find('table').waitFor();
    await snap('compare');
    await fits();
    await click('td .inline');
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
    await click('.usage-footer .link');
    assert.equal(await page.evaluate(() => !!fixture.cleared), false);
    await click('.usage-footer .link');
    await find('.no-usage').waitFor();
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
    const calls = (key) =>
      page.evaluate((k) => fixture.calls.filter(([cmd]) => cmd === k).map(([, p]) => p), key);
    assert.equal((await calls('release_summary')).length, 0);
    await page.evaluate(() => (fixture.waitSummary = true));
    await click('.detailnav button:nth-child(4)');
    assert.match(await find('.release summary').first().innerText(), /v1.0/);
    assert.equal((await calls('release_summary')).length, 1);
    assert.equal((await calls('release_summary'))[0].automatic, true);
    assert.equal(await find('.original-notes[open]').count(), 0);
    assert.equal(await find('.asset .action').first().isEnabled(), true);
    await click('.detailnav button:nth-child(2)');
    await click('.detailnav button:nth-child(4)');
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
    await click('[title="Sources/Model.swift"]');
    assert.equal(await find('.file-view pre').innerText(), 'revision:' + '3'.repeat(40));
    await press('Escape');
    await click('[title="返回根目录"]');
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
    await click('#nav details:nth-child(2) summary');
    await click('#nav [title="GitHub 标星"]');
    await find('.row').first().waitFor();
    await fits();
    await click('#nav [title="设置"]');
    await page.getByLabel('展开版本时自动生成 AI 摘要').uncheck();
    await click('[title="保存设置"]');
    await submit('demo/manual');
    await click('.detailnav button:nth-child(4)');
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
    await opt('background').check();
    await click('[title="保存提醒设置"]');
    const saved = (await calls('save_notifications')).at(-1).options;
    assert.ok(saved.background && saved.enabled && saved.sound && saved.system && !saved.pushes);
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
    await click('#nav details:nth-child(2) summary');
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
    await click('.repo-head .action');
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
    assert.doesNotMatch(await find('body').innerText(), /gitee:/i);
    await fits();
    await snap('platforms');
    await click('.repo-head .action');
    await click('.repo-head .icon');
    await find('.repo-head .icon.active').waitFor();
    assert.equal((await calls('bookmark')).at(-1).name, mirror);
    await click('.compare');
    assert.deepEqual(await find('.tablewrap th .platform').allTextContents(), ['GitHub', 'Gitee']);
    assert.doesNotMatch(await find('#content').innerText(), /gitee:/i);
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
    await click('.detailnav button:nth-child(4)');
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
    assert.equal(await find('.repo-owner .platform').innerText(), 'GitHub');
    await submit('northlab/Lenskit');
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
    await fits();
    assert.deepEqual(errors, []);
    console.log(
      'PASS: native about IPC and version, settings draft retention, GitHub + Gitee verification, paginated search, lazy media, viewer, default Chinese feeds, disabled and failure fallback, batched intro requests, stale token guards, candidate evidence, local filters, negative quotes, partial results, GitHub + Gitee identities, scopes, tokens, previews, notifications, persistent tool tabs, draft privacy, notifications return, background focus, search, tabs, per-pane scroll, individual background open, token details, balance, compare, themes, narrow, files, delayed IPC, Markdown, languages, media, translation, anchors, star/unstar, release summaries, opt-out, branch navigation, stale requests, native PDF payloads, notification permissions, inbox, unread, release deep link',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
