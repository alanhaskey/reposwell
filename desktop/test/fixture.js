// UI-only fixture: no real IPC, user settings, network or filesystem access.
(() => {
  const projects = [
    ['northlab/Lenskit', '框选屏幕文字，离线识别后直接复制。', 'Swift', 8400],
    ['foldwork/Papergrid', '批量处理扫描件，保留表格与段落结构。', 'Python', 5200],
    ['smallbay/TextDock', '菜单栏常驻，自动整理最近识别的文字。', 'Swift', 3100],
    ['glyphworks/Glyphline', '命令行识别图片，输出纯文本或 JSON。', 'Rust', 2600],
    ['dawnkit/Snapling', '选区取词，支持中英文对照翻译。', 'Swift', 1900],
  ].map(([name, description, language, stars]) => ({
    name,
    description,
    language,
    stars,
    license: 'MIT',
    topics: ['ocr', 'macos'],
    pushed: '2026-12-14',
    created: '2025-02-17',
    fetched: 1797385000,
  }));
  const cards = new Map(),
    calls = [],
    waiting = new Map();
  let profile;
  const deferred = (key) => new Promise((resolve) => waiting.set(key, resolve));
  const testOS = () => (['macos', 'windows', 'linux'].includes(window.__TEST_OS) ? window.__TEST_OS : 'macos');
  const fixtureVersion = '91.82.73-test';
  const quote =
    'Text recognition runs entirely on your Mac. No images or recognized text are sent to a server.';
  const copy = 'Press ⌥ Space, drag to select a region and the text is copied to your clipboard.';
  function data(name) {
    const item = projects.find((r) => r.name === name) || { ...projects[0], name };
    const lens = name === projects[0].name;
    const brief = {
      model: '示例模型',
      generated: 1797385000,
      verdict: 'worth',
      confidence: 0.88,
      cached: true,
      reason: lens ? '只想从截图里复制文字，优先试它。' : item.description,
      summary: lens
        ? '识别在 Mac 上完成，截图和文字都不会上传。按下快捷键框选一段文字，识别结果会直接复制到剪贴板，不用再打开一个窗口。'
        : item.description,
      notFor: lens
        ? '要识别整批扫描件或按行列导出表格，逐个框选就很费事。可以先试 Papergrid。'
        : '不适合只需要临时框选一段文字的人。',
      capabilities: [
        {
          title: '本地识别，不上传截图',
          detail: '无需联网即可识别选区内容。',
          line: 24,
          quote: 'entirely on your Mac',
        },
        { title: '快捷键框选并复制', detail: '识别后直接复制到剪贴板。', line: 38, quote: copy },
      ],
      alternatives: [],
      warnings: [],
      sections: [{ heading: 'Usage', guide: '操作方式' }],
    };
    const intro = [
      '<h1 align="center">Lenskit</h1>',
      '<p align="center"><strong>Copy text from anywhere on your Mac.</strong><br>Local processing · No account required</p>',
      '',
      '## Quick start',
      '',
      'Press **⌥ Space** and drag to select text. [Jump to usage](#usage) · [Setup guide](docs/setup.md)',
      '',
      '```sh',
      'brew install --cask lenskit',
      '```',
      '',
      '| Input | Recognition | Output |',
      '| :--- | :--- | :--- |',
      '| Screen region | On device | Clipboard |',
      '| PNG or JPEG | On device | Plain text |',
      '',
      '> Screenshots are discarded after recognition.',
      '',
      '## Privacy',
      '',
      '- [x] Works offline',
      '- [ ] Cloud sync',
      '',
      quote,
      '',
      '<details><summary>Keyboard shortcuts</summary>',
      '',
      '- **Capture**',
      '  - Use <kbd>Option</kbd> + <kbd>Space</kbd>',
      '',
      '</details>',
      '',
      '## Usage',
      '',
      '![Preview](./docs/preview.png)',
      '',
      '',
      copy,
      '',
      '~~~js',
      'const example = "<h2>plain code</h2>";',
      '~~~',
      '',
      '<p style="color:orange" id="tabs">Safe text</p>',
      '',
      '<script type="text/plain">This is not visible</script>',
      '',
      '![Build status](https://example.invalid/badge.svg)',
      '',
      '<p align="right">🌐 <b>中文</b> · <a href="README_EN.md"><b>English README →</b></a> · <a href="README_JA.md">日本語</a></p>',
      '',
      '<img src="assets/hero.gif" alt="演示动画" />',
      '',
      '<video controls src="demo.mp4"></video>',
      '',
      '[Watch](https://github.com/user-attachments/assets/demo)',
      '',
    ];
    const readme = [
      ...intro,
      ...Array.from({ length: 56 }, (_, i) =>
        i % 2 ? '' : `Example paragraph ${i} — local documentation for the sample repository.`,
      ),
    ].join('\n');
    const giteeIssue = name.startsWith('gitee:');
    const issueUrl = (number) =>
      `${giteeIssue ? `https://gitee.com/${name.slice(6)}` : `https://github.com/${name}`}/issues/${number}`;
    const issueNumbers = giteeIssue ? ['IL7YF', 'IL5KF', 'IL2AB'] : [12, 9, 5];
    const issueList = [
      {
        number: issueNumbers[0],
        title: 'Windows 下选区复制后剪贴板为空',
        state: 'open',
        author: 'northlab',
        labels: ['bug', 'Windows'],
        comments: 2,
        created: '2026-12-20T08:00:00Z',
        updated: '2026-12-21T09:00:00Z',
        body: '## 复现步骤\n\n1. 框选一段文字\n2. 按 `Ctrl+C`\n\n<script>window.unsafeIssue=1</script>',
        truncated: false,
        url: issueUrl(issueNumbers[0]),
      },
      {
        number: issueNumbers[1],
        title: 'Support vertical Japanese text',
        state: 'open',
        author: 'hanako',
        labels: ['enhancement'],
        comments: 0,
        created: '2026-12-18T10:30:00Z',
        updated: '2026-12-19T11:00:00Z',
        body: 'Vertical Japanese paragraphs are not recognized.',
        truncated: false,
        url: issueUrl(issueNumbers[1]),
      },
      {
        number: issueNumbers[2],
        title: '旧版 0.8 在 macOS 11 崩溃',
        state: 'closed',
        author: 'retro-user',
        labels: [],
        comments: 4,
        created: '2026-11-02T07:15:00Z',
        updated: '2026-11-12T09:40:00Z',
        body: '已在 0.9 修复。',
        truncated: false,
        url: issueUrl(issueNumbers[2]),
      },
    ];
    return {
      ...item,
      brief,
      readme,
      branch: 'main',
      forks: 467,
      contributors: 35,
      commits90: 42,
      watchers: 129,
      issueList,
      readmePath: 'README.md',
      blob: 'sample',
      files: [
        { name: 'sample.png', path: 'sample.png', size: 441 },
        { name: 'sample.mp4', path: 'sample.mp4', size: 5000 },
        { name: 'main.js', path: 'main.js', size: 20 },
        { name: 'README.md', path: 'README.md', size: 1445 },
        { name: 'notes.md', path: 'docs/notes.md', size: 99 },
      ],
      releases: [
        {
          tag: 'v1.0',
          date: '2026-10-01',
          title: 'Lenskit 1.0',
          body: '## 本次更新\n- 新增 **中英文混合识别**，支持离线处理。\n- 修复多显示器下选区偏移的问题。\n- 可在设置中自定义 `⌥ Space` 快捷键。\n\n<script>window.unsafeRelease=1</script>',
          assets: [
            {
              name: 'Lenskit-1.0-arm64.dmg',
              size: 22110000,
              id: 42,
              url: 'https://github.com/northlab/Lenskit/releases/download/v1.0/app.dmg',
            },
            {
              name: 'Lenskit-1.0-x64.dmg',
              size: 25170000,
              id: 43,
              url: 'https://github.com/northlab/Lenskit/releases/download/v1.0/x64.dmg',
            },
            {
              name: 'checksums.txt',
              size: 264,
              id: 44,
              url: 'https://github.com/northlab/Lenskit/releases/download/v1.0/checksums.txt',
            },
          ],
        },
        { tag: 'v0.9', date: '2026-09-12', body: '', assets: [] },
        { tag: 'v0.8', date: '2026-09-01', body: 'Support keyboard access.', assets: [] },
      ],
    };
  }
  const state = (window.fixture = { calls, waiting, delay: false, hasKey: true });
  const scenario = location.search;
  if (scenario === '?guide') {
    state.hasKey = false;
    state.hasToken = false;
    state.hasGiteeToken = false;
    state.dshStatus = { available: false, message: '未找到 DSH' };
    state.codexStatus = { available: false, message: '未找到 Codex CLI' };
    localStorage.removeItem('reposwell-guide-v1');
  } else {
    localStorage.setItem('reposwell-guide-v1', '1');
  }
  if (scenario.startsWith('?collections')) {
    state.hasKey = false;
    state.hasToken = scenario !== '?collections-locked';
    state.starItems = [];
    if (scenario === '?collections') {
      const featured = [
        [
          'northlab/Lenskit',
          'Swift',
          8400,
          'Screen text recognition on macOS',
          '离线识别屏幕上的中英文，框选后直接复制到剪贴板。',
          ['macos', 'capture', 'local-ocr'],
        ],
        [
          'foldwork/Papergrid',
          'Python',
          5200,
          'Scan documents with tables',
          '批量处理扫描文档，提取表格和段落，导出为可编辑文件。',
          ['pdf', 'ocr', 'tables'],
        ],
        [
          'gitee:pinewood/Inkstone',
          'Rust',
          2150,
          'Local-first Markdown notebook',
          '轻量的本地笔记工具，支持 Markdown 双向链接和全文检索。',
          ['markdown', 'notes'],
        ],
        [
          'smallbay/TextDock',
          'Swift',
          3100,
          'Clipboard organizer for Mac',
          '菜单栏剪贴板管理器，按来源整理文字与图片。',
          ['clipboard', 'macos'],
        ],
        [
          'glyphworks/Glyphline',
          'Rust',
          2600,
          'Extract text from image files',
          '在命令行中识别图片，支持纯文本与 JSON 输出。',
          ['ocr', 'cli'],
        ],
        [
          'gitee:northlab/Lenskit',
          'TypeScript',
          630,
          'Browser screenshot controls',
          '浏览器插件，截取网页长图并自动添加标注。',
          ['web-capture', 'browser'],
        ],
        [
          'dawnkit/Snapling',
          'Swift',
          1900,
          'Translation and OCR',
          '选区取词，支持本地识别和中英文对照翻译。',
          ['translation', 'ocr'],
        ],
        [
          'seacrest/ArchiveBox',
          'Go',
          1360,
          'Personal document archive',
          '为个人档案生成索引，支持标签与模糊搜索。',
          ['archive', 'index'],
        ],
      ].map(([name, language, stars, description, summary, topics], i) => ({
        name,
        language,
        stars,
        description,
        brief: { summary },
        topics,
        pushed: `2026-12-${17 - i}`,
        license: i % 3 === 1 ? 'Apache-2.0' : 'MIT',
        saved: true,
      }));
      const extra = Array.from({ length: 1010 }, (_, i) => ({
        ...projects[i % 5],
        name: `studio/tool-${i}`,
        description: `Utility ${i}`,
        topics: ['tools', 'studio'],
        saved: true,
      }));
      const last = {
        ...projects[0],
        name: 'LASTLAB/DeepFinder',
        description: 'Scan a multilingual archive',
        topics: ['archive-index'],
        brief: { summary: '离线索引工具，支持批量检索。' },
        saved: true,
      };
      for (const item of [...featured, ...extra, last].reverse()) cards.set(item.name, item);
      state.starItems = [
        ...featured.filter((r) => !r.name.startsWith('gitee:')).map(({ brief, ...r }) => r),
        ...extra,
        {
          ...last,
          name: 'lastlab/deepfinder',
          brief: null,
          topics: ['deep-search'],
          description: 'Fast document matching',
        },
      ];
      state.starItems[0] = { ...state.starItems[0], name: 'NorthLab/LensKit' };
    }
  }
  if (scenario === '?no-intro-key') state.hasKey = false;
  if (scenario === '?no-desc') state.noDescription = true;
  if (scenario === '?intro-error') state.introError = true;
  if (scenario === '?feeds') state.waitIntro = true;
  state.notices = {
    options: {
      enabled: false,
      system: false,
      sound: false,
      keep_running: true,
      saved: true,
      stars: true,
      releases: true,
      archived: true,
      pushes: false,
      hot: true,
      threshold: 500,
      hours: 6,
    },
    busy: false,
    unread: 0,
    items: [],
    report: { at: 0, checked: 0, total: 0, failed: 0, added: 0, notes: [] },
  };
  state.permission = 'undecided';
  state.noticeClick = location.hash === '#notification-launch';
  state.storage = {
    databaseBytes: 4800000,
    cacheEntries: 12,
    cacheBytes: 2300000,
    backupKeep: 7,
    backupDir: '/Users/fixture/Library/Application Support/local.ga.github-assistant/backups',
    backups: [],
  };
  state.update = {
    current: fixtureVersion,
    latest: fixtureVersion,
    available: false,
    checkedAt: 1798170000,
    cached: false,
    release: {
      version: fixtureVersion,
      tag: 'v' + fixtureVersion,
      title: `RepoSwell ${fixtureVersion} · 仓潮`,
      body: '## 更新说明\n- 当前版本已是最新。',
      url: `https://github.com/alanhaskey/reposwell/releases/tag/v${fixtureVersion}`,
      publishedAt: '2026-12-20T08:00:00Z',
      asset: { name: `RepoSwell-${fixtureVersion}-windows-x64-setup.exe`, size: 98000000 },
    },
    downloaded: null,
  };
  if (window.__TEST_UPDATE && typeof window.__TEST_UPDATE === 'object')
    state.update = { ...state.update, ...structuredClone(window.__TEST_UPDATE) };
  state.updateCheckError = null;
  state.updateOpenError = null;
  state.updateDownloadError = null;
  state.holdUpdateDownload = false;
  state.waitUpdateCheck = false;
  const currentUpdate = () => ({
    ...state.update,
    ...(window.__TEST_UPDATE && typeof window.__TEST_UPDATE === 'object' ? window.__TEST_UPDATE : {}),
  });
  const rememberDownloaded = (value) => {
    state.update = { ...state.update, downloaded: value };
    if (window.__TEST_UPDATE && typeof window.__TEST_UPDATE === 'object') window.__TEST_UPDATE.downloaded = value;
  };
  let researchThreads = {};
  try {
    researchThreads = JSON.parse(sessionStorage.getItem('fixture-research-threads') || '{}');
  } catch {}
  state.researchThreads = researchThreads;
  function threadStats() {
    state.storage.researchThreads = Object.keys(researchThreads).length;
    state.storage.researchThreadBytes = Object.values(researchThreads).reduce(
      (total, data) => total + JSON.stringify(data).length,
      0,
    );
  }
  threadStats();
  const invoke = async (cmd, params = {}) => {
    calls.push([cmd, params]);
    switch (cmd) {
      case 'notification_state':
        return structuredClone(state.notices);
      case 'notification_permission':
        return state.permission;
      case 'save_notifications':
        state.notices.options = structuredClone(params.options);
        return;
      case 'test_notification':
        return;
      case 'take_notice_open': {
        const click = !!state.noticeClick;
        state.noticeClick = false;
        return click;
      }
      case 'check_notifications':
        state.notices.report.at = 1797436800;
        return;
      case 'mark_notices':
        for (const row of state.notices.items)
          if (params.id === null || row.id === params.id) row.seen = true;
        state.notices.unread = state.notices.items.filter((row) => !row.seen).length;
        return;
      case 'verify_model': {
        if (state.waitModelVerify) await deferred('model-verify');
        if (state.modelVerifyError) throw state.modelVerifyError;
        if (!params.key && !state.hasKey) throw '请先填写模型 API Key';
        if (!params.endpoint || !params.model) throw '请检查接口地址和模型名';
        return { model: params.model };
      }
      case 'verify_github': {
        if (state.waitGithub) await deferred('github-token');
        if (state.githubError) throw 'GitHub Token 无效';
        return { login: 'fixture-hub' };
      }
      case 'verify_gitee': {
        if (state.waitToken) await deferred('token');
        if (state.tokenError) throw 'Gitee Token 无效，请更新或清除';
        return { login: 'fixture-account' };
      }
      case 'verify_candidates': {
        if (state.waitCandidates) await deferred('verify:' + params.query);
        if (state.verifyError) throw '暂时无法核验';
        return {
          items: params.names
            .map((name, i) => ({
              name,
              license: ['MIT', 'Apache-2.0', null, 'GPL-3.0'][i % 4],
              pushed: i === 2 ? null : i === 0 ? '2020-01-01' : new Date().toISOString(),
              archived: i === 3 ? true : i === 2 ? null : false,
              readme: i !== 2,
              readmeError: i === 2 ? '文档暂不可用' : null,
              mirrorOf: i === 1 ? 'outside/source' : null,
              error: i === 4 ? '获取失败' : null,
              checks: [
                ...params.constraints.required.map((label, j) => ({
                  label,
                  required: true,
                  negative: i === 0 && j === 1,
                  quote:
                    i === 0 && j === 1
                      ? 'OCR is not supported'
                      : i === 1 || (i === 0 && j === 0)
                        ? 'Offline OCR on macOS'
                        : null,
                })),
                ...params.constraints.preferred.map((label) => ({ label, required: false, quote: null })),
              ],
            }))
            .reverse(),
        };
      }
      case 'external':
        return;
      case 'save_settings':
        state.metrics = params.values.metrics;
        if (params.values.key != null) state.hasKey = !!params.values.key;
        if (params.values.giteeToken != null) state.hasGiteeToken = !!params.values.giteeToken;
        if (params.values.token != null) state.hasToken = !!params.values.token;
        state.autoMedia = params.values.autoMedia;
        state.autoIntro = params.values.autoIntro;
        state.autoRelease = params.values.autoRelease;
        if (params.values.researchEngine != null)
          state.researchEngine = params.values.researchEngine;
        if (params.values.dshCommand != null) state.dshCommand = params.values.dshCommand;
        if (params.values.codexCommand != null) state.codexCommand = params.values.codexCommand;
        return invoke('settings');
      case 'show_about':
        return;
      case 'settings':
        return {
          version: fixtureVersion,
          os: testOS(),
          autoRelease: state.autoRelease ?? true,
          hasKey: state.hasKey,
          hasToken: state.hasToken ?? true,
          autoMedia: state.autoMedia ?? true,
          autoIntro: state.autoIntro ?? true,
          hasGiteeToken: !!state.hasGiteeToken,
          metrics: state.metrics ?? true,
          canQueryBalance: true,
          model: '示例模型',
          endpoint: 'https://example.invalid',
          researchEngine: state.researchEngine || 'builtin',
          dshCommand: state.dshCommand || '',
          codexCommand: state.codexCommand || '',
        };
      case 'dsh_status':
        return state.dshStatus || { available: true, label: 'DSH Desktop' };
      case 'codex_status':
        return state.codexStatus || { available: true, label: 'Codex CLI' };
      case 'engine_install': {
        const { engine, job } = params;
        const emit = (payload) =>
          state['engine-progress']?.({ payload: { job, engine, ...payload } });
        emit({
          phase: 'downloading',
          message: engine === 'dsh' ? '正在下载 Node.js 26.15.1…' : '正在下载 Codex…',
          received: 250,
          total: 1000,
        });
        if (state.holdEngineInstall) {
          const outcome = await new Promise((resolve) => {
            state.engineInstallResolve = resolve;
          });
          state.engineInstallResolve = null;
          if (outcome?.error) throw outcome.error;
        }
        if (state.engineInstallError) {
          const error = state.engineInstallError;
          state.engineInstallError = null;
          throw error;
        }
        emit({ phase: 'installing', message: '正在安装…', received: 0, total: 0 });
        if (engine === 'dsh')
          state.dshStatus = {
            available: true,
            label: 'RepoSwell 已安装的 DSH',
            managed: true,
            version: '0.3.0-rc.4',
          };
        else
          state.codexStatus = {
            available: true,
            label: 'RepoSwell 已安装的 Codex',
            managed: true,
            version: '0.180.0',
          };
        state.researchEngine = engine;
        return { engine, version: 'test-version', researchEngine: engine };
      }
      case 'engine_install_cancel': {
        if (state.engineInstallResolve) {
          state.engineInstallResolve({ error: '安装已取消' });
          return true;
        }
        return false;
      }
      case 'library':
        return [...cards.values()].reverse();
      case 'bookmark':
        cards.get(params.name).saved = params.saved;
        return;
      case 'account_balance':
        if (state.balanceError) throw Error('模拟查询失败');
        return {
          available: true,
          accounts: [{ currency: 'CNY', total: '42.18', paid: '40.00', grant: '2.18' }],
        };
      case 'clear_usage':
        state.cleared = true;
        return;
      case 'usage': {
        if (state.cleared) return { events: {}, rows: [] };
        const rows = [
          {
            day: '2026-12-17',
            task: 'brief',
            model: 'demo-main',
            n: 6,
            input: 20820,
            output: 2260,
            total: 23080,
            hit: 8400,
            miss: 12420,
            reasoning: 310,
          },
          {
            day: '2026-12-17',
            task: 'plan',
            model: 'demo-fast',
            n: 4,
            input: 2480,
            output: 330,
            total: 2810,
            hit: 0,
            miss: 2480,
            reasoning: 0,
          },
          {
            day: '2026-12-16',
            task: 'brief',
            model: 'demo-main',
            n: 3,
            input: 11500,
            output: 950,
            total: 12450,
            hit: 3680,
            miss: 7820,
            reasoning: 150,
          },
          {
            day: '2026-12-16',
            task: 'rank',
            model: 'demo-fast',
            n: 4,
            input: 8720,
            output: 1100,
            total: 9820,
            hit: 0,
            miss: 8720,
            reasoning: 0,
          },
          {
            day: '2026-12-15',
            task: 'translate',
            model: 'demo-main',
            n: 2,
            input: 4130,
            output: 3340,
            total: 7470,
            hit: 560,
            miss: 3570,
            reasoning: 240,
          },
        ];
        if (params.days === 30)
          rows.push({ day: '2026-12-01', task: 'translate', model: 'demo-main', n: 1, total: 1234 });
        if (params.days === 90) await deferred('period');
        return {
          events: {
            front: [3, 0],
            background: [2, 0],
            tokens: [19, 55630],
            research: [3, 0],
            research_grounded: [1, 0],
            research_partial: [1, 0],
            research_insufficient: [1, 0],
            research_cancel: [1, 0],
            research_retry: [1, 0],
            research_incomplete: [1, 0],
            download_start: [3, 0],
            download_cancel: [1, 0],
            download_error: [1, 0],
            source_index_hit: [1, 0],
            source_index_build: [1, 0],
            source_index_fallback: [1, 0],
            clone_start: [1, 0],
            clone: [1, 0],
            clone_cancel: [1, 0],
            clone_error: [1, 0],
            ...(state.usageExtra || {}),
          },
          rows: params.days === 1 ? rows.slice(0, 2) : rows,
        };
      }
      case 'storage_overview':
        if (state.storageError) throw '无法读取存储信息';
        return structuredClone(state.storage);
      case 'clear_cache':
        if (state.clearCacheError) throw '无法清空缓存';
        state.clearedCache = true;
        state.storage.cacheEntries = 0;
        state.storage.cacheBytes = 0;
        return structuredClone(state.storage);
      case 'clear_research_threads':
        state.clearedThreads = true;
        for (const key of Object.keys(researchThreads)) delete researchThreads[key];
        sessionStorage.setItem('fixture-research-threads', JSON.stringify(researchThreads));
        threadStats();
        return structuredClone(state.storage);
      case 'backup_now': {
        if (state.backupError) throw '模拟备份失败';
        state.backupSeq = (state.backupSeq || 0) + 1;
        const file = `RepoSwell-20261222-215500-${String(state.backupSeq).padStart(3, '0')}.sqlite3`;
        state.storage.backups.unshift({ name: file, bytes: 4800000, at: 1797390000 + state.backupSeq });
        state.storage.backups = state.storage.backups.slice(0, state.storage.backupKeep);
        return { ...structuredClone(state.storage), file };
      }
      case 'restore_backup':
        if (state.restoreError) throw '模拟恢复失败';
        state.restoredBackup = params.file;
        sessionStorage.setItem('fixture-restored', params.file);
        return structuredClone(state.storage);
      case 'delete_backup':
        if (state.deleteBackupError) throw '模拟删除备份失败';
        state.deletedBackup = params.file;
        state.storage.backups = state.storage.backups.filter((b) => b.name !== params.file);
        return structuredClone(state.storage);
      case 'project_intros':
        if (state.waitIntro) await deferred('intro');
        if (state.introError) throw '简介生成失败';
        return {
          items: params.items
            .map((r) => ({ name: r.name, intro: '可离线识别屏幕文字并自动复制。' }))
            .reverse(),
        };
      case 'trending':
      case 'recommendations':
        if (state.longFeed)
          return {
            items: Array.from({ length: 42 }, (_, i) => ({
              ...projects[i % 5],
              name: `feed/demo-${i}`,
              description: `sample tool ${i}`,
            })),
            topics: [],
            at: 1797385000,
          };
        return {
          items: projects.map((r, i) => ({
            ...r,
            description: i < 2 ? 'Select and copy text on your Mac.' : r.description,
            intro: i === 0 ? '框选屏幕文字并复制。' : null,
          })),
          topics: [],
          at: 1797385000,
        };
      case 'starred': {
        const items = state.starItems || projects;
        if (state.waitStars) await deferred('stars');
        if (state.starListError) throw '模拟同步失败';
        return { items: structuredClone(items), note: state.starNote, at: 1797385000 };
      }
      case 'search_more': {
        if (state.waitMore) await deferred('more');
        if (state.moreError) throw '模拟分页失败';
        return {
          items: [
            { ...projects[0], name: 'Northlab/LENSKIT' },
            { ...projects[0], name: 'gitee:northlab/Lenskit' },
            { ...projects[1], name: 'more/new' },
          ],
          next: null,
          note: '第二页提示',
        };
      }
      case 'search': {
        if (params.query === '分页' || params.query === '空首页')
          return {
            rankedCount: params.query === '分页' ? 2 : 0,
            items:
              params.query === '分页'
                ? projects.map((r, i) => (i < 2 ? { ...r, reason: '适合离线识别', quote: 'offline OCR' } : r))
                : [],
            next: [{ term: 'offline', github: 2, gitee: 2 }],
          };
        if (params.query === '离线文字识别' && params.source === 'all')
          return {
            items: [
              projects[0],
              { ...projects[0], name: 'gitee:northlab/Lenskit' },
              ...projects.slice(1),
              ...projects.slice(0, 4).map((p, i) => ({ ...p, name: `extra/item-${i}` })),
            ],
            constraints: {
              required: ['离线', '文字识别'],
              preferred: ['快捷键'],
              aliases: { 离线: ['offline'], 文字识别: ['OCR'] },
            },
          };
        if (params.source === 'gitee' || params.source === 'all') {
          const mirror = {
            ...projects[0],
            name: 'gitee:northlab/Lenskit',
            description: '适用于中文环境的离线识别工具。',
            stars: 1250,
          };
          return {
            items: params.source === 'all' ? [projects[0], mirror, ...projects.slice(1, 3)] : [mirror],
            note: params.query === '分平台提示' ? '部分平台暂不可用' : null,
          };
        }
        if (params.query === 'fixture background')
          return { items: [{ ...projects[0], name: 'demo/background' }] };
        if (params.query === '慢') await deferred('slow');
        if (params.query === '错误') throw Error('模拟搜索失败');
        if (params.query === '匹配')
          return {
            queries: ['ocr offline', 'screen selection'],
            items: projects.map((p) => ({
              ...p,
              quote: 'recognize text locally',
              reason: p.description.repeat(4),
            })),
          };
        if (params.query === '空') return { items: [] };
        if (params.query === '长')
          return {
            items: Array.from({ length: 14 }, (_, i) => ({
              ...projects[i % 5],
              name: `long-organization-name/very-long-project-name-${i}`,
              description: '示例描述'.repeat(23),
            })),
          };
        return { items: params.query === '慢' ? projects.slice(0, 1) : projects };
      }
      case 'analyze': {
        const { name, id } = params;
        if (name === 'demo/error') throw Error('模拟解析失败');
        const full = data(name);
        if (state.noDescription) full.description = null;
        if (scenario === '?collections' && cards.has(name)) {
          const { brief, ...card } = cards.get(name);
          Object.assign(full, card);
          Object.assign(full.brief, brief);
        }
        if (name === 'demo/media')
          full.readme =
            '# 媒体测试\n\n' +
            ['zero', 'one', 'one', 'two', 'three', 'four'].map((n) => `![${n}](${n}.png)`).join('\n\n') +
            '\n\n' +
            '示例段落\n\n'.repeat(80) +
            '![far](far.png)';
        if (name.startsWith('gitee:')) {
          full.readme =
            '# Lenskit\n\n[English](README_EN.md) · [使用指南](docs/notes.md)\n\n![演示](assets/example.png)\n\n[更新记录](CHANGELOG.txt)';
          full.description = '适用于中文环境的离线识别工具。';
          full.stars = 1250;
          full.releases = [
            {
              tag: 'v1.0',
              date: '2026-12-16',
              title: 'Lenskit 1.0',
              body: '修复多显示器下选区偏移的问题',
              url: 'https://gitee.com/northlab/Lenskit/releases/tag/v1.0',
            },
          ];
        }
        if (name.startsWith('long-')) {
          full.brief.reason =
            '适合在本地整理多份扫描文档。' + '支持按目录处理图片和 PDF，导出纯文本并保留表格结构。'.repeat(3);
          full.description = '这是很长的项目简介。'.repeat(24);
          full.topics = ['topic-one', 'topic-two', 'topic-three', 'topic-four'];
          full.brief.summary = '先框选要识别的区域，结果会直接进入剪贴板。'.repeat(9);
        }
        full.saved = cards.get(name)?.saved;
        const base = { ...full, brief: null };
        if (state.cachedPreview) {
          state['repo-preview']({
            payload: {
              id,
              stage: 'cached',
              view: { ...base, readme: '# Previous README\n\nStill readable.', blob: 'older' },
            },
          });
          await deferred('cached');
        }
        if (state.progressive) {
          const early = (stage, view) => state['repo-preview']({ payload: { id, stage, view } });
          const metadata = { name, branch: 'main', description: base.description, stars: base.stars };
          early('metadata', metadata);
          await deferred('metadata');
          early('readme', { ...metadata, readme: base.readme, readmePath: base.readmePath, blob: base.blob });
          early('metadata', metadata);
          await deferred('readme');
        }
        cards.set(name, base);
        profile({ payload: { id, view: base } });
        if (state.delay) await deferred(name);
        full.saved = base.saved;
        cards.set(name, full);
        return full;
      }
      case 'repo_star': {
        if (state.starError) throw Error('模拟权限不足');
        if (params.desired != null) state.starred = params.desired;
        return !!state.starred;
      }
      case 'export_pdf':
        return !state.cancelExport;
      case 'update_check': {
        if (state.updateCheckError) throw state.updateCheckError;
        if (state.waitUpdateCheck) await deferred('update-check');
        return structuredClone(currentUpdate());
      }
      case 'update_download': {
        if (state.updateDownloadError) throw state.updateDownloadError;
        const info = currentUpdate();
        const release = info.release || {};
        const asset = release.asset || null;
        const defaultResult = {
          version: release.version || info.latest,
          asset: asset?.name || '',
          file: asset?.name || `RepoSwell-${release.version || info.latest}-update`,
          size: asset?.size || 0,
          sha256: 'a'.repeat(64),
        };
        const settle = (override) => {
          const result = structuredClone(override || state.updateDownloadResult || defaultResult);
          rememberDownloaded(structuredClone(result));
          return result;
        };
        if (!state.holdUpdateDownload) return settle();
        return new Promise((resolve, reject) => {
          waiting.set('update-download-' + params.job, ({ error, result } = {}) => {
            waiting.delete('update-download-' + params.job);
            if (error) reject(error);
            else resolve(settle(result));
          });
        });
      }
      case 'update_open':
        if (state.updateOpenError) {
          rememberDownloaded(null);
          throw state.updateOpenError;
        }
        return true;
      case 'release_summary':
        if (state.waitSummary) await deferred('summary');
        if (state.summaryError) throw Error('模拟摘要失败');
        return {
          changes:
            params.tag === 'v1.0'
              ? [
                  { text: '离线识别支持中英文混排，可自定义快捷键。', quote: '中英文混合识别' },
                  { text: '修复多屏环境下的选区偏移。', quote: '修复多显示器下选区偏移的问题' },
                ]
              : [{ text: '支持键盘操作。', quote: 'Support keyboard access.' }],
        };
      case 'branches':
        return {
          items: (params.page === 1
            ? ['main', 'develop', 'feature/ocr', 'test/slow', 'test/error']
            : ['other']
          ).map((name, i) => ({ name, sha: String(i + 1).repeat(40) })),
          more: params.page === 1,
        };
      case 'branch_snapshot':
        if (params.branch === 'test/slow') await deferred('branch');
        if (params.branch === 'test/error') throw Error('模拟分支不存在');
        return {
          branch: params.branch,
          revision: params.sha,
          readme: '# ' + params.branch + '\n\n[English](README_EN.md)\n\n![sample](sample.png)',
          readmePath: 'README.md',
          blob: params.sha,
          files: [
            { name: 'Sources', path: 'Sources', kind: 'dir' },
            { name: 'README.md', path: 'README.md', size: 441 },
            { name: 'sample.png', path: 'sample.png', size: 441 },
            { name: 'Package.swift', path: 'Package.swift', size: 1500 },
          ],
          brief: null,
          briefError: null,
          notes: [],
          commits90: 8,
        };
      case 'branch_brief':
        return { ...data(params.name).brief, reason: '分支专属解读' };
      case 'releases': {
        const base = data(params.name).releases;
        if (!state.extraReleases) return base;
        return [
          ...base,
          ...Array.from({ length: state.extraReleases }, (_, i) => ({
            tag: `v0.${i + 10}`,
            date: '2026-08-01',
            body: '',
            assets: [],
          })),
        ];
      }
      case 'issues': {
        if (state.issuesError) throw state.issuesError;
        if (state.holdIssues) await deferred('issues');
        return structuredClone(state.issueList || data(params.name).issueList || []);
      }
      case 'translate_issue': {
        if (state.waitIssueTitle === params.title && params.title) await deferred('issue-title');
        if (state.waitIssueBody === params.body && params.body) await deferred('issue-body');
        if (state.issueTranslateError) throw state.issueTranslateError;
        const titles = {
          'Windows 下选区复制后剪贴板为空': 'Windows 选区复制后剪贴板为空',
          'Support vertical Japanese text': '支持竖排日文文本',
          '旧版 0.8 在 macOS 11 崩溃': '旧版 0.8 在 macOS 11 上崩溃',
        };
        const bodies = {
          '## 复现步骤\n\n1. 框选一段文字\n2. 按 `Ctrl+C`\n\n<script>window.unsafeIssue=1</script>':
            '## 复现步骤\n\n1. 框选一段文字\n2. 按 `Ctrl+C`\n\n译文说明。',
          'Vertical Japanese paragraphs are not recognized.': '竖排的日文段落目前无法识别。',
          '已在 0.9 修复。': '已在 0.9 修复。',
        };
        return {
          title: titles[params.title] || params.title,
          body: bodies[params.body] || params.body,
          failed: 0,
        };
      }
      case 'cancel_download':
        if (state.waitCancel) await deferred('cancel-' + params.job);
        if (state.cancelError) throw '模拟取消请求未送达';
        return state.acceptCancel !== false;
      case 'pick_clone_dir':
        if (state.cancelPick) return null;
        if (state.pickError) throw state.pickError;
        if (state.holdPick) return deferred('pick-clone');
        return '/Users/fixture/Downloads/Repositories';
      case 'clone_repo': {
        const folder = params.name.replace(/^gitee:/, '').replace('/', '-');
        if (state.holdClone) {
          const result = await deferred('clone-' + params.job);
          waiting.delete('clone-' + params.job);
          if (result?.error) throw result.error;
        }
        return { path: `${params.folder}/${folder}`, folder, branch: params.branch };
      }
      case 'cancel_clone':
        if (state.waitCancelClone) await deferred('cancel-clone-' + params.job);
        if (state.cancelCloneError) throw '模拟取消失败';
        return state.acceptCancelClone !== false;
      case 'author_repositories': {
        if (state.authorError) throw '模拟作者接口失败';
        if (state.waitAuthor) await deferred(`author:${params.platform}:${params.page}`);
        const all = [
          {
            name: params.platform === 'gitee' ? 'gitee:shared/first' : 'shared/first',
            description: '作者的第一个工具',
            language: 'Rust',
            stars: 120,
            topics: ['cli'],
          },
          {
            name: params.platform === 'gitee' ? 'gitee:shared/second' : 'shared/second',
            description: '作者的第二个工具',
            language: 'Go',
            stars: 80,
          },
          {
            name: params.platform === 'gitee' ? 'gitee:shared/third' : 'shared/third',
            description: '作者的第三个工具',
            language: 'Swift',
            stars: 40,
          },
        ];
        const slice = all.slice((params.page - 1) * 2, params.page * 2);
        return {
          owner: params.owner,
          platform: params.platform,
          items: slice,
          page: params.page,
          more: params.page < 2,
          note: state.authorNote,
        };
      }
      case 'download_asset': {
        if (state.holdDownload) {
          return new Promise((resolve, reject) => {
            waiting.set('download-' + params.job, ({ error, file }) => {
              waiting.delete('download-' + params.job);
              if (error) reject(error);
              else resolve(file);
            });
          });
        }
        if (state.downloadError) throw Error('模拟下载中断');
        state.progress?.({ payload: { job: params.job, received: 500, total: 1000 } });
        return params.id ? 'Lenskit.dmg' : 'source.zip';
      }
      case 'preview_media': {
        if (state.waitMedia) await deferred(params.url);
        if (state.failMedia) throw '模拟媒体错误';
        const movie = params.url.endsWith('.mp4') || params.url.includes('user-attachments');
        const gif = params.url.endsWith('.gif');
        const mime = movie ? 'video/mp4' : gif ? 'image/gif' : 'image/png';
        const bytes = atob(
          movie
            ? window.testMovie || 'AAAAIGZ0eXBpc29t'
            : gif
              ? 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
              : 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        );
        const payload = new Uint8Array((gif ? 9936198 : bytes.length) + mime.length + 1);
        payload.set(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
        payload.set(new TextEncoder().encode(mime), payload.length - mime.length - 1);
        payload[payload.length - 1] = mime.length;
        return payload.buffer;
      }
      case 'file':
        if (params.path === 'Sources')
          return { files: [{ name: 'Model.swift', path: 'Sources/Model.swift', size: 86 }] };
        if (params.path === 'Sources/Model.swift') return { text: 'revision:' + params.revision };
        if (params.revision?.length === 40 && params.path === 'README_EN.md')
          return { text: '# Development README' };
        if (params.path === 'README_EN.md') return { text: '# English edition\n\n[中文](README.md)' };
        if (params.path === 'README_JA.md') return { text: '# 日本語版' };
        return {
          text: params.path.endsWith('.md')
            ? '# Notes\n\n**Nested** [Guide](setup.md)'
            : 'const sample = true;',
        };
      case 'ask_project': {
        const { id, name, revision, question } = params;
        state['research-progress']({ payload: { id, message: '阅读 Sources/Recognition.swift' } });
        if (state.streamAnswer)
          state['research-stream']?.({ payload: { id, text: '实时草稿：正在核对实现。' } });
        if (state.holdQuestion) await deferred('ask-' + id);
        if (state.failQuestion) throw '模拟研究失败';
        const sha = revision || 'a49bc12'.padEnd(40, '0');
        const path = 'Sources/Recognition.swift';
        if (state.evidence === 'insufficient')
          return {
            status: 'insufficient',
            answer: '当前文件未包含这段实现。',
            citations: [],
            revision: sha,
            files: [path],
          };
        const answer = state.markdownAnswer
          ? [
              '## 识别路径',
              '',
              '框选结束后：',
              '',
              '1. 应用把截图交给 **Vision** 框架 [1]。',
              '2. 识别结果写入 `剪贴板` [2]。',
              '',
              '```swift',
              'let request = VNRecognizeTextRequest() // [1] stays literal',
              '```',
              '',
              '| 阶段 | 位置 |',
              '| --- | --- |',
              '| 识别 | 本机 |',
              '',
              '没有看到上传图片的调用。',
            ].join('\n')
          : question === '从哪一行开始？'
            ? '识别请求从第 28 行开始。'
            : '框选结束后，应用把截图交给系统的 Vision 框架，在本机识别文字 [1]。识别结果随后写入剪贴板 [2]。\n\n在这条处理路径里，没有看到上传图片的调用。';
        const citations = [
          {
            path,
            line: 28,
            end: 30,
            quote:
              'let request = VNRecognizeTextRequest()\nrequest.recognitionLevel = .accurate\ntry handler.perform([request])',
            url: `https://github.com/${name}/blob/${sha}/${path}#L28-L30`,
          },
          {
            path: 'Sources/Clipboard.swift',
            line: 12,
            end: 12,
            quote: 'pasteboard.setString(text, forType: .string)',
            url: `https://github.com/${name}/blob/${sha}/Sources/Clipboard.swift#L12`,
          },
        ];
        if (state.manyCitations) {
          for (let i = 0; i < 18; i++) {
            const extra = String(i + 1).padStart(2, '0');
            citations.push({
              path: `Sources/Extra${extra}.swift`,
              line: 1,
              end: 2,
              quote: `let value${i + 1} = ${i + 1}`,
              url: `https://github.com/${name}/blob/${sha}/Sources/Extra${extra}.swift#L1-L2`,
            });
          }
        }
        return {
          status: state.evidence || 'grounded',
          sampleId: state.omitSample || state.metrics === false ? undefined : 'turn-' + id,
          revision: sha,
          files: ['README.md', path, 'Sources/Clipboard.swift'],
          ...(state.researchEngine === 'dsh'
            ? { engine: 'dsh', sessionId: params.dshSession || 'session-fixture' }
            : state.researchEngine === 'codex'
              ? { engine: 'codex', sessionId: params.codexSession || 'codex-fixture' }
            : {}),
          answer,
          citations,
        };
      }
      case 'save_research_sample':
      case 'remove_research_sample':
      case 'clear_research_samples':
        if (state.waitSample) await deferred('sample');
        if (state.failSample) throw '模拟样本操作失败';
        return;
      case 'cancel_research':
      case 'translation_control':
        return;
      case 'research_threads':
        return Object.entries(researchThreads).map(([key, data]) => ({ key, data: structuredClone(data) }));
      case 'save_research_thread':
        researchThreads[params.key] = structuredClone(params.data);
        sessionStorage.setItem('fixture-research-threads', JSON.stringify(researchThreads));
        threadStats();
        return;
      case 'delete_research_thread':
        delete researchThreads[params.key];
        sessionStorage.setItem('fixture-research-threads', JSON.stringify(researchThreads));
        threadStats();
        return;
      case 'translate_selection':
        return { text: '在本机识别屏幕上的文字。' };
      case 'translate':
        if (scenario.startsWith('?reader')) {
          if (params.cachedOnly && scenario === '?reader-miss') throw '译文缓存不完整，已保留原文';
          const original = data(params.name).readme;
          const pairs = [
            ['Quick start', '快速开始'],
            [quote, '文字识别完全在 Mac 上进行，图片和识别出的文字都不会发送到服务器。'],
            [copy, '按下 ⌥ 空格键，拖动框选，识别出的文字会直接复制到剪贴板。'],
            ['Example paragraph 12', '示例段落 12'],
          ];
          if (!params.cachedOnly && state.holdTranslation) {
            const push = ([part, text], done) => {
              const start = original.indexOf(part);
              state['translation-progress']({
                payload: { id: params.id, start, end: start + part.length, done, total: 4, failed: 0, text },
              });
            };
            push(pairs[3], 1);
            push(pairs[1], 2);
            push(pairs[0], 3);
            await deferred('translate-' + params.id);
          }
          return { text: pairs.reduce((s, [a, b]) => s.replace(a, b), original), failed: 0 };
        }
        return { text: '## 译文\n示例翻译\n\n|输入|输出|\n|---|---|\n|图片|文字|' };
      case 'track':
        return;
      default:
        throw Error(`未模拟的 IPC: ${cmd}`);
    }
  };
  window.__TAURI__ = {
    core: { invoke },
    window: {
      getCurrentWindow: () => ({
        minimize: async () => (state.windowCalls ||= []).push('minimize'),
        toggleMaximize: async () => {
          state.maximized = !state.maximized;
          (state.windowCalls ||= []).push('toggle-maximize');
        },
        isMaximized: async () => !!state.maximized,
        close: async () => (state.windowCalls ||= []).push('close'),
      }),
    },
    event: {
      listen: async (event, handler) => {
        if (event === 'repo-profile') profile = handler;
        else if (event === 'download-progress') state.progress = handler;
        else if (event === 'update-progress') state.updateProgress = state['update-progress'] = handler;
        else if (event === 'clone-progress') state['clone-progress'] = handler;
        else if (event === 'workspace-action') state.menu = handler;
        else state[event] = handler;
      },
    },
  };
})();
