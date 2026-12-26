// Windows/Linux UI adaptation checks plus a macOS default regression.
// NODE_PATH must contain Playwright. Only the desktop UI directory is served in memory.
const { chromium } = require('playwright');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

const UI = path.join(__dirname, '../ui');
const FIT =
  'body,main,#content,#scroll,aside,#finder,#results,header,.result,.repo-head,.seg,.metadata,.sectionhead,.bar,.judgment,.proofs,#nav,.watch-line,.watch-panel,.notice-item,.collection,.collection-tools,.collection-row,.collection-title,.collection-actions,#reading-space,#research,.ask-thread,.ask-answer.markdown,.ask-source-list,.ask-footer,.ask-context,.ask-head,.translation-progress,.asset,.asset-action,.release-assets,.author-page,.author-open,.author-main,.maintenance,.task-row,.storage-settings,.storage-grid,.backup-row,.pref-toolbar,.issue-toolbar,.issue,.issue-main,.issue-body,.update-panel,.update-group,.update-head,.update-current,.update-checkline,.update-release-head,.update-notes,.update-notes-text,.update-asset,.update-job,.update-job-head,.update-job-status,.update-meter,.update-downloaded,.update-guidance,.update-error,.update-no-asset,.update-cancelled';

async function openPage(browser, os) {
  const page = await browser.newPage({ viewport: { width: 1250, height: 840 }, colorScheme: 'light' });
  const errors = [];
  page.on('pageerror', (err) => {
    errors.push(err);
    console.log(err.message);
  });
  page.setDefaultTimeout(6000);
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
  await page.addInitScript({ path: path.join(__dirname, 'fixture.js') });
  // Default (no __TEST_OS) is macos; fixture settings echoes window.__TEST_OS.
  if (os) await page.addInitScript((value) => (window.__TEST_OS = value), os);
  await page.goto('https://desktop.invalid/index.html');
  await page.locator('.tile').first().waitFor();
  return { page, errors };
}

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

async function openLenskit(page) {
  const press = (k) => page.keyboard.press(k);
  await page.fill('#q', 'northlab/Lenskit');
  await press('Enter');
  await page.locator('.result').first().waitFor();
  await page.locator('.result-body').first().click();
  await page.locator('.repo-head h1').waitFor();
}

async function openMediaViewer(page) {
  await page.locator('.detailnav [title=README]').click();
  await page.locator('.read .markdown').waitFor();
  // The README pane can repaint once after the first render; let it settle so
  // the preview button is not detached between Playwright's hit test and click.
  await page.locator('.md-image[title="预览：Preview"]').waitFor();
  await page.waitForTimeout(150);
  await page.locator('.md-image[title="预览：Preview"]').click();
  await page.waitForFunction(() => document.querySelector('img[alt=Preview]')?.naturalWidth > 0);
  await page.locator('img[alt=Preview]').scrollIntoViewIfNeeded();
  await page.locator('[title="放大图片"]').first().click();
  await page.locator('.media-viewer[open] img').waitFor();
}

async function runMac(browser) {
  const { page, errors } = await openPage(browser);
  const find = (s) => page.locator(s);
  const click = (s) => find(s).first().click();
  const press = (k) => page.keyboard.press(k);
  const calls = (name) => page.evaluate((key) => fixture.calls.filter(([cmd]) => cmd === key).length, name);

  assert.equal(await page.evaluate(() => document.documentElement.dataset.os), 'macos');
  assert.equal(await find('#window-controls').isVisible(), false);
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('.brand')).paddingLeft),
    '96px',
  );
  assert.equal(await find('.key-focus').innerText(), '⌘ K');
  assert.equal(await find('.key-focus').getAttribute('title'), '聚焦搜索 · ⌘K');
  assert.deepEqual(await find('#results .hint').allInnerTexts(), [
    '⌘ K\n聚焦搜索',
    '⌘ ↵\n后台打开所选项目',
    '⌘ 1–9\n切换页签',
  ]);

  // macOS keeps the traffic-light inset in both folded and inquiring layouts.
  await page.evaluate(() => document.body.classList.add('folded'));
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('header')).paddingLeft),
    '94px',
  );
  await page.evaluate(() => document.body.classList.remove('folded'));
  await page.evaluate(() => document.body.classList.add('inquiring'));
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('header')).paddingLeft),
    '94px',
  );
  await page.evaluate(() => document.body.classList.remove('inquiring'));

  // macOS copy and credentials stay verbatim.
  await click('#nav [title="设置"]');
  await find('.form').waitFor();
  const credential = (await find('.general-prefs .pref-note').allTextContents()).find((text) =>
    text.includes('凭据说明'),
  );
  assert.ok(credential.includes('macOS 钥匙串'));
  await page.evaluate(() => (fixture.permission = 'denied'));
  await click('[data-section="watch"]');
  await find('.watch-panel').waitFor();
  await page.waitForFunction(() => document.querySelector('.permission')?.dataset.state === 'denied');
  const watch = await find('.watch-panel').innerText();
  assert.ok(watch.includes('macOS 系统通知'));
  assert.ok(watch.includes('⌘Q 完全退出'));
  assert.ok(watch.includes('系统设置 → 通知 → RepoSwell'));
  await click('[data-section="storage"]');
  await find('.storage-settings').waitFor();
  await click('.storage-note > summary');
  assert.match(await find('.storage-note').textContent(), /钥匙串凭据与窗口布局/);

  await find('#tabs .tabbar').first().locator('.switch').click();
  await openLenskit(page);
  const tabCount = await find('.tabbar').count();
  const activeTab = () => page.evaluate(() => document.querySelector('.tabbar.on .switch')?.getAttribute('title'));

  // The extra Windows/Linux shortcuts must stay inactive on macOS (the menu owns them).
  await page.evaluate(() => {
    window.__printCalls = 0;
    window.print = () => {
      window.__printCalls += 1;
    };
  });
  const beforeShortcut = await activeTab();
  await press('Control+Shift+E');
  await press('Control+Shift+BracketRight');
  await page.waitForTimeout(150);
  assert.equal(await find('#print-report').count(), 0);
  assert.equal(await page.evaluate(() => window.__printCalls), 0);
  assert.equal(await activeTab(), beforeShortcut);
  assert.equal(await calls('export_pdf'), 0);

  // Cmd+W still closes the media viewer without closing the repository tab.
  await openMediaViewer(page);
  assert.equal(await find('.tabbar').count(), tabCount);
  await press('Meta+w');
  await find('.media-viewer').waitFor({ state: 'detached' });
  assert.equal(await find('.repo-head h1').innerText(), 'Lenskit');
  assert.equal(await find('.tabbar').count(), tabCount);

  // Unknown OS values fall back to macOS.
  const fallback = await page.evaluate(async () => {
    const { setOS } = await import('/os.js');
    setOS('plan9');
    return document.documentElement.dataset.os;
  });
  assert.equal(fallback, 'macos');

  assert.deepEqual(errors, []);
  await page.close();
}

async function runNonMac(browser, os) {
  const { page, errors } = await openPage(browser, os);
  const find = (s) => page.locator(s);
  const click = (s) => find(s).first().click();
  const press = (k) => page.keyboard.press(k);
  const calls = (name) => page.evaluate((key) => fixture.calls.filter(([cmd]) => cmd === key).length, name);
  const repoTitle = () => find('.repo-head h1').innerText();

  assert.equal(await page.evaluate(() => document.documentElement.dataset.os), os);
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('.brand')).paddingLeft),
    '16px',
  );
  assert.equal(await find('.key-focus').getAttribute('title'), '聚焦搜索 · Ctrl+K');
  assert.equal(await find('.key-focus').innerText(), 'Ctrl+K');
  if (os === 'windows') {
    assert.equal(await find('#window-controls').isVisible(), true);
    assert.deepEqual(
      await find('#window-controls button').evaluateAll((nodes) => nodes.map((n) => n.title)),
      ['最小化', '最大化', '关闭'],
    );
    await click('.window-min');
    await click('.window-max');
    await page.waitForFunction(() => document.querySelector('.window-max')?.title === '还原');
    assert.deepEqual(await page.evaluate(() => [...fixture.windowCalls]), [
      'minimize',
      'toggle-maximize',
    ]);
    await click('.window-max');
    await page.waitForFunction(() => document.querySelector('.window-max')?.title === '最大化');
    await click('.window-close');
    assert.equal((await page.evaluate(() => fixture.windowCalls)).at(-1), 'close');
  } else {
    assert.equal(await find('#window-controls').isVisible(), false);
    assert.equal(await find('.window-control').count(), 0);
  }
  assert.deepEqual(await find('#results .hint').allInnerTexts(), [
    'Ctrl+K\n聚焦搜索',
    'Ctrl+Enter\n后台打开所选项目',
    'Ctrl+1–9\n切换页签',
  ]);
  await assertNoGlyphs(page);

  // Folded header drops the macOS traffic-light inset (15px at this width).
  await press('Control+b');
  assert.equal(await page.evaluate(() => document.body.classList.contains('folded')), true);
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('header')).paddingLeft),
    '15px',
  );
  await press('Control+b');
  assert.equal(await page.evaluate(() => document.body.classList.contains('folded')), false);

  // Real Control shortcuts: focus, new search, open.
  await press('Control+k');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'q');
  await page.fill('#q', 'draft text');
  await press('Control+t');
  assert.equal(await page.locator('#q').inputValue(), '');
  await page.fill('#q', 'northlab/Lenskit');
  await press('Enter');
  await find('.result').first().waitFor();
  await find('.result-body').first().click();
  await find('.repo-head h1').waitFor();
  assert.equal(await repoTitle(), 'Lenskit');

  // Ctrl+1/2 and Ctrl+Shift+[ ] switch tabs (e.code handles shifted braces).
  await press('Control+1');
  assert.equal(await find('.repo-head h1').count(), 0);
  await press('Control+2');
  await find('.repo-head h1').waitFor();
  assert.equal(await repoTitle(), 'Lenskit');
  await press('Control+Shift+BracketRight');
  assert.equal(await find('.repo-head h1').count(), 0);
  await press('Control+Shift+BracketLeft');
  await find('.repo-head h1').waitFor();

  // Tab context menu uses Ctrl copy and no macOS glyphs.
  await find('.tabbar[data-kind=repo]').first().click({ button: 'right' });
  const menu = await find('.tab-options').innerText();
  assert.match(menu, /Ctrl\+W/);
  assert.match(menu, /Ctrl\+Shift\+T/);
  assert.doesNotMatch(menu, /[⌘⇧↵]/);
  await press('Escape');
  await find('.tab-options').waitFor({ state: 'hidden' });

  // Ctrl+W closes the tab; Ctrl+Shift+T restores it.
  const beforeClose = await find('.tabbar').count();
  await press('Control+w');
  await page.waitForFunction((n) => document.querySelectorAll('.tabbar').length === n - 1, beforeClose);
  await press('Control+Shift+t');
  await page.waitForFunction((n) => document.querySelectorAll('.tabbar').length === n, beforeClose);
  await find('#tabs .tabbar[data-kind=repo] .switch[title*="northlab/Lenskit"]').click();
  await find('.repo-head h1').waitFor();

  // Ctrl+Enter opens the typed owner/repo in a background tab.
  await page.fill('#q', 'northlab/Papergrid');
  await press('Control+Enter');
  await page.waitForFunction((n) => document.querySelectorAll('.tabbar').length === n + 1, beforeClose);
  assert.equal(await repoTitle(), 'Lenskit');
  assert.equal(await find('.tabbar[data-kind=repo]').count(), 2);

  // Ctrl+, opens settings; credentials and notifications are platformized.
  await press('Control+,');
  await find('.form').waitFor();
  const credential = (await find('.general-prefs .pref-note').allTextContents()).find((text) =>
    text.includes('凭据说明'),
  );
  assert.ok(credential.includes(os === 'windows' ? 'Windows 凭据管理器' : '系统凭据存储'));
  assert.doesNotMatch(credential, /macOS|钥匙串/);

  await page.evaluate(() => (fixture.permission = 'denied'));
  await click('[data-section="watch"]');
  await find('.watch-panel').waitFor();
  await page.waitForFunction(() => document.querySelector('.permission')?.dataset.state === 'denied');
  const watch = await find('.watch-panel').innerText();
  assert.doesNotMatch(watch, /macOS|钥匙串|⌘|⇧|↵/);
  assert.ok(watch.includes('系统通知'));
  assert.ok(watch.includes('托盘菜单'));
  const keepRunning = find('.watch-panel [data-option=keep_running]');
  assert.equal(await keepRunning.count(), 1);
  assert.equal(await keepRunning.isChecked(), true);
  assert.equal(await keepRunning.getAttribute('role'), 'switch');
  assert.match(watch, /关闭窗口时保持运行/);
  assert.match(watch, /托盘菜单退出/);
  assert.match(
    watch,
    os === 'windows' ? /「设置 → 系统 → 通知」/ : /桌面环境的通知设置/,
  );
  assert.equal(
    await find('.permission').innerText(),
    os === 'windows'
      ? '请在「设置 → 系统 → 通知」中允许 RepoSwell 通知。'
      : '请在桌面环境的通知设置中允许 RepoSwell 通知。',
  );
  await fits(page);

  // Authorization + test notification copy.
  await page.evaluate(() => (fixture.permission = 'allowed'));
  await find('[data-option="enabled"]').check();
  await find('[data-option="system"]').check();
  await click('[title="发送测试通知"]');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent === '测试通知已提交');
  assert.equal(await find('.permission').innerText(), '已授权');
  assert.equal(await calls('test_notification'), 1);

  // Backup copy says "system credentials" instead of the macOS keychain.
  await click('[data-section="storage"]');
  await find('.storage-settings').waitFor();
  await click('.storage-note > summary');
  const storage = await find('.storage-note').textContent();
  assert.match(storage, /不含系统凭据与窗口布局/);
  assert.doesNotMatch(storage, /钥匙串|macOS/);
  await page.setViewportSize({ width: 880, height: 580 });
  await fits(page);
  await page.setViewportSize({ width: 1250, height: 840 });

  await find('#tabs .tabbar[data-kind=repo] .switch[title*="northlab/Lenskit"]').click();
  await find('.repo-head h1').waitFor();

  // Media viewer Ctrl+W closes only the viewer, not the repository tab.
  await openMediaViewer(page);
  const tabsBeforeViewer = await find('.tabbar').count();
  await press('Control+w');
  await find('.media-viewer').waitFor({ state: 'detached' });
  assert.equal(await find('.tabbar').count(), tabsBeforeViewer);
  assert.equal(await repoTitle(), 'Lenskit');

  // Windows/Linux export builds a safe print view instead of calling export_pdf.
  await page.evaluate(() => {
    window.__printCalls = 0;
    window.print = () => {
      window.__printCalls += 1;
    };
  });
  assert.equal(await calls('export_pdf'), 0);

  // README print: text-only DOM, even when README text looks like HTML.
  await press('Control+Shift+E');
  await page.waitForFunction(() => window.__printCalls === 1 && !!document.querySelector('#print-report'));
  assert.equal(await calls('export_pdf'), 0);
  assert.equal(await page.evaluate(() => window.__printCalls), 1);
  const readmePrint = await find('#print-report').textContent();
  assert.ok(readmePrint.includes('<h2>plain code</h2>'));
  assert.ok((await find('#print-report .print-code').count()) > 0);
  assert.equal(
    await find('#print-report script, #print-report img, #print-report iframe, #print-report [id]').count(),
    0,
  );
  const printToast = await find('#toast').innerText();
  assert.match(printToast, /另存为 PDF/);
  assert.match(printToast, /打印为 PDF/);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await find('#print-report').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.printReport), undefined);

  // The summary pane's "导出 PDF" button takes the same print path.
  await find('.detailnav button').first().click();
  await find('.judgment').waitFor();
  await click('.repo-head summary');
  await click('[title="导出 PDF"]');
  await page.waitForFunction(() => window.__printCalls === 2 && !!document.querySelector('#print-report'));
  assert.equal(await calls('export_pdf'), 0);
  assert.equal(await find('#print-report .print-title').innerText(), 'northlab/Lenskit');
  assert.equal(await find('#print-report .print-lead').count(), 1);
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('main')).display), 'none');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('aside')).display), 'none');
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('#print-report')).display),
    'block',
  );
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await find('#print-report').waitFor({ state: 'detached' });
  // Cancelling the print dialog never reports a macOS-style save and leaves no IPC call.
  assert.doesNotMatch(await find('#toast').innerText(), /PDF 已导出/);
  assert.equal(await calls('export_pdf'), 0);

  // A print failure cleans the view instead of leaving a stale overlay.
  await page.evaluate(() => {
    window.print = () => {
      throw '模拟打印失败';
    };
  });
  await click('.repo-head summary');
  await click('[title="导出 PDF"]');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent === '模拟打印失败');
  assert.equal(await find('#print-report').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.printReport), undefined);

  // The Issues toolbar has no bilingual command until there is a translated row.
  await click('.detailnav [title="问题"]');
  await find('.issue').first().waitFor();
  assert.equal(await find('.issue-list .dual-toggle').count(), 0);
  await click('.issue[data-issue="9"] > summary');
  await click('.issue-translate-all');
  await click('.issue-toolbar .dual-toggle');
  await find('.issue .parallel-source').first().waitFor();
  assert.equal(await find('.issue-body .dual-toggle').count(), 0);
  assert.equal(await calls('translate_issue'), 4);
  assert.doesNotMatch(await find('.issue-list').innerText(), /看原文/);
  await page.setViewportSize({ width: 880, height: 580 });
  await fits(page);
  await page.setViewportSize({ width: 1250, height: 840 });

  // Download copy: no hard-coded "下载/" path on Windows/Linux.
  await click('.detailnav [title="发布"]');
  await find('.release').first().waitFor();
  await click('.release .asset-action');
  await page.waitForFunction(() =>
    /^系统下载文件夹：/.test(document.querySelector('.asset-status')?.textContent || ''),
  );
  const status = await find('.asset-status').first().innerText();
  assert.match(status, /^系统下载文件夹：.+\.(dmg|zip)$/);
  assert.doesNotMatch(status, /下载\//);
  const assetTitle = await find('.asset-action').first().getAttribute('title');
  assert.match(assetTitle, /^已保存到系统下载文件夹：.+，再次下载$/);
  assert.doesNotMatch(assetTitle, /下载\//);
  const downloadToast = await find('#toast').innerText();
  assert.match(downloadToast, /^已保存到「系统下载文件夹」：/);
  assert.doesNotMatch(downloadToast, /下载\//);

  // Clipboard rejection/missing API falls back; failure is toasted, never rejected.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    document.execCommand = () => true;
  });
  await click('.copy-asset');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent === '已复制附件链接');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('denied')) },
      configurable: true,
    });
    document.execCommand = () => false;
  });
  await click('.copy-asset');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent === '无法复制附件链接');

  // 880x580 fits, and the traffic-light inset is gone while folded/inquiring.
  await page.setViewportSize({ width: 880, height: 580 });
  await fits(page);
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('.brand')).paddingLeft),
    '16px',
  );
  await press('Control+b');
  assert.equal(await page.evaluate(() => document.body.classList.contains('folded')), true);
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('header')).paddingLeft),
    '10px',
  );
  await press('Control+b');
  await page.locator('.ask-toggle').click();
  await page.waitForFunction(() => document.body.classList.contains('inquiring'));
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('header')).paddingLeft),
    '10px',
  );
  await fits(page);

  await assertNoGlyphs(page);
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    headless: true,
  });
  try {
    await runMac(browser);
    for (const os of ['windows', 'linux']) await runNonMac(browser, os);
    console.log(
      'PASS: platform UI (macOS default regression; Windows/Linux Control shortcuts, no macOS copy, traffic-light insets, media Ctrl+W, notifications/credentials/download copy, Windows custom window controls, safe print view + afterprint cleanup, 880x580 fit)',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
