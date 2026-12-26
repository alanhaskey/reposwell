// Software update settings page: auto-check, download progress/cancel, safe
// print-free update notes, platform copy and task center integration.
// NODE_PATH must contain Playwright. Only the desktop UI directory is served in memory.
const { chromium } = require('playwright');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

const UI = path.join(__dirname, '../ui');
const FIT =
  'body,main,#content,#scroll,aside,#finder,#results,header,.result,.repo-head,.seg,.metadata,.sectionhead,.bar,.judgment,.proofs,#nav,.watch-line,.watch-panel,.notice-item,.collection,.collection-tools,.collection-row,.collection-title,.collection-actions,#reading-space,#research,.ask-thread,.ask-answer.markdown,.ask-source-list,.ask-footer,.ask-context,.ask-head,.translation-progress,.asset,.asset-action,.release-assets,.author-page,.author-open,.author-main,.maintenance,.task-row,.storage-settings,.storage-grid,.backup-row,.pref-toolbar,.update-panel,.update-group,.update-head,.update-current,.update-checkline,.update-release-head,.update-notes,.update-notes-text,.update-asset,.update-job,.update-job-head,.update-job-status,.update-meter,.update-downloaded,.update-guidance,.update-error,.update-no-asset,.update-cancelled';

const NEXT_VERSION = '1.1.1';
const ASSET = { name: 'RepoSwell-1.1.1-windows-x64-setup.exe', size: 123456 };
const NOTES = '## 更新说明\n- 新增更新中心\n- 修复窄窗布局\n- <img src=x onerror="window.__updateInjected=1">';
const RELEASE = {
  version: NEXT_VERSION,
  tag: 'v1.1.1',
  title: 'RepoSwell 1.1.1 · 仓潮',
  body: NOTES,
  url: 'https://github.com/alanhaskey/reposwell/releases/tag/v1.1.1',
  publishedAt: '2026-12-25T09:00:00Z',
  asset: ASSET,
};
const DOWNLOADED = {
  version: NEXT_VERSION,
  asset: ASSET.name,
  file: ASSET.name,
  size: ASSET.size,
  sha256: 'a'.repeat(64),
};

async function openPage(browser, os, startupUpdate) {
  const page = await browser.newPage({ viewport: { width: 1250, height: 840 }, colorScheme: 'light' });
  const errors = [];
  page.on('pageerror', (err) => {
    errors.push(err);
    console.log(err.message);
  });
  page.setDefaultTimeout(8000);
  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== 'https://desktop.invalid' || !/^\/[a-z]+\.(js|css|html)$/.test(u.pathname))
      return route.abort();
    const mime = { js: 'application/javascript', html: 'text/html', css: 'text/css' };
    await route.fulfill({
      body: await readFile(path.join(UI, u.pathname)),
      contentType: mime[u.pathname.split('.')[1]] + '; charset=utf-8',
    });
  });
  if (startupUpdate)
    await page.addInitScript((value) => (window.__TEST_UPDATE = value), startupUpdate);
  await page.addInitScript({ path: path.join(__dirname, 'fixture.js') });
  if (os) await page.addInitScript((value) => (window.__TEST_OS = value), os);
  await page.goto('https://desktop.invalid/index.html');
  await page.locator('.tile').first().waitFor();
  // Every launch starts one forced update check; let that first check settle
  // before a test exercises page-open checks or manual refreshes.
  await page.waitForFunction(() => fixture.calls.some(([key]) => key === 'update_check'));
  await page.waitForTimeout(40);
  return { page, errors };
}

const findIn = (page) => (selector) => page.locator(selector);
const calls = (page, key) =>
  page.evaluate((name) => fixture.calls.filter(([cmd]) => cmd === name).map(([, params]) => params), key);
const setUpdate = (page, patch) =>
  page.evaluate((value) => {
    fixture.update = { ...fixture.update, ...value };
  }, patch);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function fits(page) {
  assert.deepEqual(
    await page.evaluate(
      (selectors) =>
        [...document.querySelectorAll(selectors)]
          .filter((n) => n.scrollWidth > n.clientWidth + 2)
          .map((n) => [n.className || n.id, n.scrollWidth, n.clientWidth]),
      FIT,
    ),
    [],
  );
}

async function assertNoGlyphs(page) {
  const hits = await page.evaluate(() => {
    const re = /[⌘⇧↵]/;
    const found = [];
    if (re.test(document.body.innerText)) found.push('page text');
    for (const node of document.querySelectorAll('[title],[aria-label]')) {
      const label = [node.getAttribute('title'), node.getAttribute('aria-label')].filter(Boolean).join(' ');
      if (re.test(label)) found.push(label);
    }
    return found;
  });
  assert.deepEqual(hits, []);
}

async function goUpdates(page) {
  const before = (await calls(page, 'update_check')).length;
  if (!(await page.locator('.form').count())) {
    await page.locator('#nav [title="设置"]').click();
    await page.locator('.form').waitFor();
  }
  await page.locator('.pref-tabs [data-section="updates"]').click();
  await page.locator('.update-panel').waitFor();
  await page.waitForFunction(
    (n) => fixture.calls.filter(([k]) => k === 'update_check').length > n,
    before,
  );
  await page.waitForFunction(() => !document.querySelector('.update-check')?.disabled);
}

// 1) Every launch performs one forced check; opening the tab then uses the
//    cached result. The page shows up-to-date state, force re-check, a
//    discovered release, safe notes, and a failed check that can be retried.
async function scenarioCheck(browser) {
  const { page, errors } = await openPage(browser);
  const find = findIn(page);
  assert.deepEqual(await calls(page, 'update_check'), [{ force: true }], 'one forced check at boot');
  await find('#nav [title="设置"]').click();
  await find('.form').waitFor();
  const current = await find('.app-version').innerText();
  assert.equal((await calls(page, 'update_check')).length, 1, 'general tab does not check');
  assert.deepEqual(await find('.pref-tabs button').allInnerTexts(), [
    '模型与平台',
    '存储与备份',
    '动态提醒',
    '软件更新',
  ]);

  const bootChecks = (await calls(page, 'update_check')).length;
  await find('.pref-tabs [data-section="updates"]').click();
  await find('.update-panel').waitFor();
  await page.waitForFunction(
    (n) => fixture.calls.filter(([k]) => k === 'update_check').length > n,
    bootChecks,
  );
  assert.deepEqual(
    (await calls(page, 'update_check')).map((p) => p.force),
    [true, false],
  );
  await page.waitForFunction(() => document.querySelector('.update-state')?.textContent?.includes('最近检查'));
  assert.equal(await find('.update-panel').getAttribute('aria-label'), '软件更新');
  assert.equal(await find('.update-current-version').innerText(), current);
  assert.match(await find('.update-source').innerText(), /alanhaskey\/reposwell/);
  assert.match(await find('.update-source').innerText(), /GitHub Releases/);
  assert.equal(await find('.update-state').getAttribute('role'), 'status');
  assert.match(await find('.update-latest').innerText(), /已是最新版本/);
  assert.equal(await find('.update-download').count(), 0);

  // Manual re-check uses force:true and is disabled while waiting.
  await page.evaluate(() => {
    fixture.waitUpdateCheck = true;
  });
  await setUpdate(page, {
    available: true,
    latest: NEXT_VERSION,
    checkedAt: 1798173600,
    cached: false,
    release: RELEASE,
    downloaded: null,
  });
  await find('.update-check').click();
  await page.waitForFunction(() => document.querySelector('.update-check')?.disabled);
  assert.equal(await find('.update-check').getAttribute('title'), '正在检查…');
  assert.equal(await find('.update-state').innerText(), '正在检查更新…');
  assert.equal((await calls(page, 'update_check')).at(-1).force, true);
  await page.evaluate(() => {
    fixture.waitUpdateCheck = false;
    fixture.waiting.get('update-check')();
  });
  await find('.update-release-head').waitFor();
  assert.deepEqual(
    (await calls(page, 'update_check')).map((p) => p.force),
    [true, false, true],
  );
  const releaseText = await find('.update-panel').innerText();
  assert.match(releaseText, new RegExp(`发现新版本 ${escape(NEXT_VERSION)}`));
  assert.match(releaseText, /RepoSwell 1\.1\.1 · 仓潮/);
  assert.match(releaseText, /发布时间：\d{4}\/\d{1,2}\/\d{1,2}/);
  assert.match(await find('.update-notes-text').innerText(), /## 更新说明/);
  assert.ok((await find('.update-notes-text').innerText()).includes('<img src=x onerror="window.__updateInjected=1">'));
  assert.equal(await page.evaluate(() => window.__updateInjected), undefined);
  assert.equal(await find('.update-panel img').count(), 0);
  assert.match(await find('.update-asset').innerText(), new RegExp(escape(ASSET.name)));
  assert.match(await find('.update-asset').innerText(), /120\.6 KB/);
  assert.equal(await find('.update-download').getAttribute('title'), '下载更新');
  assert.equal(await find('.update-download').getAttribute('aria-label'), '下载更新');
  await fits(page);

  // A failed check is shown without dropping the last result, and the button
  // is usable again for a retry.
  await page.evaluate(() => {
    fixture.updateCheckError = '无法连接更新服务';
  });
  await find('.update-check').click();
  await page.waitForFunction(() => document.querySelector('.update-error')?.textContent?.includes('无法连接更新服务'));
  assert.match(await find('.update-error').innerText(), /检查更新失败：无法连接更新服务/);
  assert.equal(await find('.update-state').innerText(), '检查更新失败');
  assert.equal(await find('.update-check').isDisabled(), false);
  await page.evaluate(() => {
    fixture.updateCheckError = null;
  });
  const beforeRetry = (await calls(page, 'update_check')).length;
  await find('.update-check').click();
  await page.waitForFunction(
    (n) =>
      fixture.calls.filter(([k]) => k === 'update_check').length > n &&
      !document.querySelector('.update-error'),
    beforeRetry,
  );
  await page.waitForFunction(() => !document.querySelector('.update-check')?.disabled);
  assert.equal((await calls(page, 'update_check')).at(-1).force, true);
  assert.match(await find('.update-release-head').innerText(), new RegExp(escape(NEXT_VERSION)));

  await page.setViewportSize({ width: 880, height: 580 });
  await page.waitForTimeout(150);
  await fits(page);
  await find('.update-check').waitFor();
  await page.close();
  assert.deepEqual(errors, []);
}

// 1b) A startup check that finds a newer release surfaces a toast and a
//    persistent Settings indicator without downloading or opening anything.
async function scenarioStartupNotification(browser) {
  const { page, errors } = await openPage(browser, null, {
    available: true,
    latest: NEXT_VERSION,
    checkedAt: 1798173600,
    cached: false,
    release: RELEASE,
    downloaded: null,
  });
  const find = findIn(page);
  assert.deepEqual(await calls(page, 'update_check'), [{ force: true }]);
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent?.includes('发现新版本'));
  assert.match(await find('#toast').innerText(), new RegExp(`发现新版本 ${escape(NEXT_VERSION)}`));
  assert.match(await find('#toast').innerText(), /软件更新/);
  assert.equal(
    await find('#nav [data-page=settings]').evaluate((node) => node.classList.contains('has-update')),
    true,
  );
  assert.match(
    await find('#nav [data-page=settings]').getAttribute('aria-description'),
    new RegExp(escape(NEXT_VERSION)),
  );
  assert.equal((await calls(page, 'update_download')).length, 0);
  assert.equal((await calls(page, 'update_open')).length, 0);
  assert.equal((await calls(page, 'cancel_download')).length, 0);

  const beforeOpen = (await calls(page, 'update_check')).length;
  await find('#nav [title="设置"]').click();
  await find('.pref-tabs [data-section="updates"]').click();
  await find('.update-release-head').waitFor();
  await page.waitForFunction(
    (n) => fixture.calls.filter(([key]) => key === 'update_check').length > n,
    beforeOpen,
  );
  assert.equal((await calls(page, 'update_check')).at(-1).force, false);
  assert.match(await find('.update-release-head').innerText(), new RegExp(`发现新版本 ${escape(NEXT_VERSION)}`));
  assert.equal((await calls(page, 'update_download')).length, 0);
  await fits(page);
  await page.close();
  assert.deepEqual(errors, []);
}

// 2) Download lifecycle: page cancel, phase ordering, success, open, and the
//    open-failure cleanup that makes the download available again.
async function scenarioDownload(browser) {
  const { page, errors } = await openPage(browser);
  const find = findIn(page);
  await setUpdate(page, { available: true, latest: NEXT_VERSION, release: RELEASE, downloaded: null });
  await page.evaluate(() => {
    fixture.holdUpdateDownload = true;
  });
  await goUpdates(page);
  await find('.update-download').waitFor();
  assert.equal((await calls(page, 'update_check')).at(-1).force, false);

  await find('.update-download').click();
  await page.waitForFunction(() => fixture.calls.filter(([k]) => k === 'update_download').length === 1);
  let downloads = await calls(page, 'update_download');
  assert.deepEqual(downloads[0], { version: NEXT_VERSION, job: downloads[0].job });
  const job1 = downloads[0].job;
  await find('.update-job').waitFor();
  assert.equal(await find('.update-meter').getAttribute('role'), 'progressbar');
  assert.equal(await find('.update-meter').getAttribute('aria-label'), '更新包下载进度');
  assert.equal(await find('.update-phase').getAttribute('role'), 'status');
  assert.match(await find('.update-job').innerText(), /更新包/);

  await page.evaluate(
    (payload) => fixture.updateProgress({ payload }),
    { job: job1, received: 250, total: 1000, phase: 'downloading' },
  );
  await page.waitForFunction(() => document.querySelector('.update-percent')?.textContent === '25%');
  assert.match(await find('.update-job').innerText(), /正在下载更新…/);
  assert.match(await find('.update-job').innerText(), /250 B \/ 1000 B/);
  assert.equal(await find('.update-meter').getAttribute('aria-valuenow'), '25');
  assert.equal(await find('.update-meter').getAttribute('aria-valuetext'), '25%');

  // Cancel from the page; only the original promise may mark the outcome.
  await find('.update-cancel').click();
  await page.waitForFunction(() => fixture.calls.some(([k]) => k === 'cancel_download'));
  assert.deepEqual((await calls(page, 'cancel_download')).at(-1), { job: job1 });
  await page.waitForFunction(() => document.querySelector('.update-cancel')?.disabled);
  assert.match(await find('.update-job').innerText(), /取消中…/);
  await page.evaluate((job) => fixture.waiting.get('update-download-' + job)({ error: '下载已取消' }), job1);
  await find('.update-job').waitFor({ state: 'detached' });
  assert.equal(await find('.update-downloaded').count(), 0);
  assert.match(await find('.update-cancelled').innerText(), /已取消下载/);
  assert.equal(await find('.update-download').count(), 1);
  assert.equal((await calls(page, 'update_open')).length, 0);

  // A failed attempt shows the reason and a retry action, never success.
  await find('.update-download').click();
  await page.waitForFunction(() => fixture.calls.filter(([k]) => k === 'update_download').length === 2);
  downloads = await calls(page, 'update_download');
  const failedJob = downloads[1].job;
  await find('.update-job').waitFor();
  await page.evaluate(
    (job) => fixture.waiting.get('update-download-' + job)({ error: '模拟更新包下载失败' }),
    failedJob,
  );
  await page.waitForFunction(() => document.querySelector('.update-error')?.textContent?.includes('模拟更新包下载失败'));
  assert.match(await find('.update-error').innerText(), /下载更新失败：模拟更新包下载失败/);
  assert.equal(await find('.update-retry').getAttribute('title'), '重试下载');
  assert.equal(await find('.update-downloaded').count(), 0);
  assert.equal(await find('.update-download').count(), 0);

  // Retry starts a fresh job that walks downloading -> verifying -> saving.
  await find('.update-retry').click();
  await page.waitForFunction(() => fixture.calls.filter(([k]) => k === 'update_download').length === 3);
  downloads = await calls(page, 'update_download');
  const job2 = downloads[2].job;
  assert.notEqual(job2, job1);
  assert.notEqual(job2, failedJob);
  await find('.update-job').waitFor();
  await page.evaluate(
    (payload) => fixture.updateProgress({ payload }),
    { job: job2, received: 250, total: 1000, phase: 'downloading' },
  );
  await page.evaluate(
    (payload) => fixture.updateProgress({ payload }),
    { job: job2, received: 1000, total: 1000, phase: 'verifying' },
  );
  await page.waitForFunction(() => document.querySelector('.update-phase')?.textContent === '正在校验更新包…');
  assert.equal(await find('.update-percent').innerText(), '100%');
  // A progress event for another job must not touch the active one.
  await page.evaluate(
    (payload) => fixture.updateProgress({ payload }),
    { job: job2 + 100000, received: 1, total: 1000, phase: 'saving' },
  );
  await page.waitForTimeout(50);
  assert.equal(await find('.update-phase').innerText(), '正在校验更新包…');
  assert.equal(await find('.update-percent').innerText(), '100%');
  // Late progress from an earlier phase/regressive bytes must not move it back.
  await page.evaluate(
    (payload) => fixture.updateProgress({ payload }),
    { job: job2, received: 500, total: 1000, phase: 'downloading' },
  );
  await page.waitForTimeout(60);
  assert.equal(await find('.update-phase').innerText(), '正在校验更新包…');
  assert.equal(await find('.update-percent').innerText(), '100%');
  await page.evaluate(
    (payload) => fixture.updateProgress({ payload }),
    { job: job2, received: 1000, total: 1000, phase: 'saving' },
  );
  await page.waitForFunction(() => document.querySelector('.update-phase')?.textContent === '正在保存更新包…');
  assert.equal(await find('.update-cancel').isDisabled(), true);
  await page.evaluate(
    (payload) => fixture.updateProgress({ payload }),
    { job: job2, received: 1000, total: 1000, phase: 'verifying' },
  );
  await page.waitForTimeout(60);
  assert.equal(await find('.update-phase').innerText(), '正在保存更新包…');

  await page.evaluate((job) => fixture.waiting.get('update-download-' + job)({}), job2);
  await find('.update-downloaded').waitFor();
  const downloadedText = await find('.update-downloaded').innerText();
  assert.match(downloadedText, /已下载并通过校验/);
  assert.match(downloadedText, new RegExp(escape(ASSET.name)));
  assert.equal(await find('.update-open').getAttribute('title'), '打开安装包');
  assert.equal(await find('.update-job').count(), 0);

  const guide = await find('.update-guidance').innerText();
  assert.match(guide, /先退出 RepoSwell，再打开 DMG 完成更新/);
  assert.match(guide, /DMG/);
  assert.doesNotMatch(guide, /自动安装|静默安装|自动退出|已签名/);
  await find('.update-open').click();
  await page.waitForFunction(
    () => document.querySelector('#toast')?.textContent === '已打开更新安装包，请按系统提示完成更新',
  );
  assert.deepEqual(await calls(page, 'update_open'), [{}]);

  // A rejected open (tampered package) clears "downloaded" and re-checks so
  // the download button is available again.
  const beforeOpenFailChecks = (await calls(page, 'update_check')).length;
  await page.evaluate(() => {
    fixture.updateOpenError = '更新包已被修改，请重新下载';
  });
  await find('.update-open').click();
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent?.includes('请重新下载'));
  await find('.update-download').waitFor();
  await page.waitForFunction(
    (n) => fixture.calls.filter(([k]) => k === 'update_check').length > n,
    beforeOpenFailChecks,
  );
  await page.waitForFunction(() => !document.querySelector('.update-check')?.disabled);
  assert.equal((await calls(page, 'update_check')).at(-1).force, false);
  assert.equal(await find('.update-downloaded').count(), 0);
  assert.equal(await find('.update-open').count(), 0);

  await page.close();
  assert.deepEqual(errors, []);
}

// 3) A pre-existing downloaded record is shown immediately, survives section
//    switches and closing/reopening the settings tab, and an assetless release
//    only offers the Release page.
async function scenarioDownloadedAndNoAsset(browser) {
  const { page, errors } = await openPage(browser);
  const find = findIn(page);
  await setUpdate(page, { available: true, latest: NEXT_VERSION, release: RELEASE, downloaded: DOWNLOADED });
  await goUpdates(page);
  await find('.update-downloaded').waitFor();
  assert.match(await find('.update-downloaded').innerText(), /已下载并通过校验/);
  assert.match(await find('.update-downloaded').innerText(), new RegExp(escape(ASSET.name)));
  assert.equal(await find('.update-open').count(), 1);
  assert.equal(await find('.update-download').count(), 0);

  // Switch settings sections and back: state remains, cached check runs again.
  const beforeSwitch = (await calls(page, 'update_check')).length;
  await find('[data-section="general"]').click();
  await find('.general-prefs').waitFor();
  await find('[data-section="updates"]').click();
  await find('.update-downloaded').waitFor();
  await page.waitForFunction(
    (n) => fixture.calls.filter(([k]) => k === 'update_check').length > n,
    beforeSwitch,
  );
  assert.equal((await calls(page, 'update_check')).at(-1).force, false);
  assert.equal(await find('.update-downloaded').count(), 1);

  // Close the settings tab and reopen it: the module state is rebuilt from the
  // backend check and still exposes the downloaded installer.
  await find('#tabs .tabbar.on .close').click();
  await find('.form').waitFor({ state: 'detached' });
  await find('#nav [title="设置"]').click();
  await find('.form').waitFor();
  const beforeReopen = (await calls(page, 'update_check')).length;
  await find('.pref-tabs [data-section="updates"]').click();
  await find('.update-panel').waitFor();
  await page.waitForFunction(
    (n) => fixture.calls.filter(([k]) => k === 'update_check').length > n,
    beforeReopen,
  );
  await find('.update-downloaded').waitFor();
  assert.equal(await find('.update-downloaded').count(), 1);

  // No matching asset for this platform: only the Release link is offered.
  await setUpdate(page, {
    available: true,
    latest: NEXT_VERSION,
    release: { ...RELEASE, asset: null },
    downloaded: null,
  });
  await find('.update-check').click();
  await find('.update-no-asset').waitFor();
  assert.match(await find('.update-no-asset').innerText(), /当前平台没有匹配的更新包/);
  assert.equal(await find('.update-download').count(), 0);
  assert.equal(await find('.update-open').count(), 0);
  await find('.update-release-link').click();
  await page.waitForFunction(() => fixture.calls.some(([k]) => k === 'external'));
  assert.deepEqual((await calls(page, 'external')).at(-1), { url: RELEASE.url });

  await page.close();
  assert.deepEqual(errors, []);
}

// 4) Windows: task center exposes the update transfer and can cancel it;
//    section switches keep progress; platform copy and 880px layout hold.
async function scenarioWindowsTaskCenter(browser) {
  const { page, errors } = await openPage(browser, 'windows');
  const find = findIn(page);
  await setUpdate(page, { available: true, latest: NEXT_VERSION, release: RELEASE, downloaded: null });
  await page.evaluate(() => {
    fixture.holdUpdateDownload = true;
  });
  await goUpdates(page);
  await find('.update-download').waitFor();
  const checksBeforeJob = (await calls(page, 'update_check')).length;

  await find('.update-download').click();
  await page.waitForFunction(() => fixture.calls.filter(([k]) => k === 'update_download').length === 1);
  const job = (await calls(page, 'update_download'))[0].job;
  await find('.update-job').waitFor();
  await page.evaluate(
    (payload) => fixture.updateProgress({ payload }),
    { job, received: 250, total: 1000, phase: 'downloading' },
  );
  await page.waitForFunction(() => document.querySelector('.update-percent')?.textContent === '25%');

  // Leaving and returning to the section does not drop or restart the job.
  await find('[data-section="general"]').click();
  await find('.general-prefs').waitFor();
  await find('[data-section="updates"]').click();
  await find('.update-job').waitFor();
  assert.equal(await find('.update-percent').innerText(), '25%');
  assert.equal((await calls(page, 'update_check')).length, checksBeforeJob);

  // Closing and reopening the settings tab during the download rebuilds the
  // panel from module state: progress is kept, no extra check or job starts.
  await find('#tabs .tabbar.on .close').click();
  await find('.form').waitFor({ state: 'detached' });
  await find('#nav [title="设置"]').click();
  await find('.form').waitFor();
  await find('.pref-tabs [data-section="updates"]').click();
  await find('.update-panel').waitFor();
  await find('.update-job').waitFor();
  assert.equal(await find('.update-percent').innerText(), '25%');
  assert.equal((await calls(page, 'update_check')).length, checksBeforeJob);
  assert.equal((await calls(page, 'update_download')).length, 1);

  // Task center shows the download and can cancel it.
  await find('#toolbar .task-toggle').click();
  await find('.task-row[data-kind=update]').waitFor();
  const row = await find('.task-row[data-kind=update]').innerText();
  assert.match(row, /下载更新 1\.1\.1/);
  assert.match(row, new RegExp(escape(ASSET.name)));
  assert.match(row, /25%/);
  assert.match(row, /取消下载/);
  await find('.task-row[data-kind=update] .task-action').click();
  await page.waitForFunction(() => fixture.calls.some(([k]) => k === 'cancel_download'));
  assert.equal((await calls(page, 'cancel_download')).at(-1).job, job);
  await page.evaluate((id) => fixture.waiting.get('update-download-' + id)({ error: '下载已取消' }), job);
  await find('.task-row[data-kind=update]').waitFor({ state: 'detached' });

  await find('#tabs .tabbar[data-kind=settings] .switch').click();
  await find('.update-panel').waitFor();
  await find('.update-cancelled').waitFor();
  assert.equal(await find('.update-downloaded').count(), 0);
  assert.equal(await find('.update-open').count(), 0);

  // A fresh download completes immediately and shows Windows guidance.
  await page.evaluate(() => {
    fixture.holdUpdateDownload = false;
  });
  await find('.update-download').click();
  await find('.update-downloaded').waitFor();
  const guide = await find('.update-guidance').innerText();
  assert.match(guide, /先退出 RepoSwell，再运行安装程序完成更新/);
  assert.doesNotMatch(guide, /DMG|AppImage|deb/);
  assert.doesNotMatch(await find('.update-panel').innerText(), /macOS|钥匙串/);
  await assertNoGlyphs(page);

  await page.setViewportSize({ width: 880, height: 580 });
  await page.waitForTimeout(150);
  await fits(page);
  await page.close();
  assert.deepEqual(errors, []);
}

// 5) Linux copy and 880px layout.
async function scenarioLinux(browser) {
  const { page, errors } = await openPage(browser, 'linux');
  const find = findIn(page);
  await setUpdate(page, { available: true, latest: NEXT_VERSION, release: RELEASE, downloaded: null });
  await goUpdates(page);
  await find('.update-download').click();
  await find('.update-downloaded').waitFor();
  const guide = await find('.update-guidance').innerText();
  assert.match(guide, /先退出 RepoSwell，再按发行方式完成更新/);
  assert.doesNotMatch(guide, /DMG|Windows/);
  assert.doesNotMatch(await find('.update-panel').innerText(), /macOS|钥匙串/);
  await assertNoGlyphs(page);
  await page.setViewportSize({ width: 880, height: 580 });
  await page.waitForTimeout(150);
  await fits(page);
  await page.close();
  assert.deepEqual(errors, []);
}

// 6) The new update metrics have Chinese labels in the existing usage page.
async function scenarioUsageLabels(browser) {
  const { page, errors } = await openPage(browser);
  await page.evaluate(() => {
    fixture.usageExtra = {
      update_check: [2, 0],
      update_download: [1, 900],
      update_download_cancel: [1, 0],
      update_download_error: [1, 0],
      update_open: [1, 0],
    };
  });
  await page.locator('#nav [title="Token 统计"]').click();
  await page.locator('.token-table').waitFor();
  await page.locator('.other-usage summary').click();
  await page.locator('.usagegrid').waitFor();
  const grid = await page.locator('.usagegrid').innerText();
  for (const label of ['检查更新', '下载更新', '取消更新下载', '更新下载失败', '打开更新包'])
    assert.ok(grid.includes(label), label);
  for (const key of ['update_check', 'update_download', 'update_download_cancel', 'update_download_error', 'update_open'])
    assert.ok(!grid.includes(key), key);
  await page.close();
  assert.deepEqual(errors, []);
}

(async () => {
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    headless: true,
  });
  try {
    await scenarioCheck(browser);
    await scenarioDownload(browser);
    await scenarioDownloadedAndNoAsset(browser);
    await scenarioWindowsTaskCenter(browser);
    await scenarioLinux(browser);
    await scenarioStartupNotification(browser);
    await scenarioUsageLabels(browser);
    console.log(
      'PASS: update UI (startup force:true check and notice, page cache reuse, force re-check, safe notes, check failure, phase-ordered progress, page cancel, retry, opened handout, open-failure cleanup, downloaded persistence, no-asset release link, task center cancel, concise guidance, Windows/Linux copy + 880 fit, usage labels)',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
