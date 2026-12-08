/**
 * 用本机 Chrome 把 HTML 渲染成 PDF。
 *
 * 为什么不引 puppeteer：它会带一个 ~300MB 的 Chromium，而用户机器上本来就有 Chrome；
 * 更关键的是，这个项目的运行时依赖刻意只有 ajv + fastify。
 * Node 25 自带 WebSocket，直连 CDP 调试端口就够了，大约两百行。
 *
 * 关键参数是 generateDocumentOutline：它让 PDF 里出现真正的大纲书签
 * （从 h1/h2/h3 生成，阅读器侧栏可直接跳转）。这是实验特性，
 * 所以渲染完会检查 PDF 里是否真的有 /Outlines，没有就如实记一条告警。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface RenderOptions {
  /** 生成 PDF 字面大纲（书签）。默认 true。 */
  outline?: boolean;
  timeoutMs?: number;
  headerTemplate?: string;
  footerTemplate?: string;
}

export interface RenderResult {
  pdf: Buffer;
  /** 是否成功写入大纲；false 时前端/日志应知道书签缺失。 */
  hasOutline: boolean;
  warnings: string[];
}

const CANDIDATES = [
  // macOS
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  // Linux
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  // Windows
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

/** 找一个可用的 Chromium 内核浏览器；找不到返回 null（调用方据此降级）。 */
export function findChrome(): string | null {
  const fromEnv = process.env['GA_CHROME_PATH'];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  for (const p of CANDIDATES) {
    if (existsSync(p)) return p;
  }
  return null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Cdp {
  send: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<any>;
  close: () => void;
}

/**
 * 启动 Chrome 并从 stderr 里解析 DevTools 地址。
 * 用随机端口而不是固定端口：固定端口在多实例/上次没杀干净时会直接起不来。
 */
async function launch(chromePath: string, timeoutMs: number): Promise<{ cdp: Cdp; proc: ChildProcess; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'ga-pdf-'));

  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${dir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--hide-scrollbars',
      '--mute-audio',
      '--font-render-hinting=none',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  const wsUrl = await new Promise<string>((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome 启动超时')), Math.min(15_000, timeoutMs));
    proc.stderr?.on('data', (chunk: Buffer) => {
      buf += chunk.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]!);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome 退出（code ${code}）`));
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('CDP 连接失败'));
  });

  let id = 0;
  const pending = new Map<number, (v: any) => void>();
  ws.onmessage = (e: MessageEvent) => {
    const msg = JSON.parse(String(e.data)) as { id?: number };
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)!(msg);
      pending.delete(msg.id);
    }
  };

  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<any>((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  return {
    cdp: { send, close: () => ws.close() },
    proc,
    dir,
  };
}

export async function htmlToPdf(html: string, opts: RenderOptions = {}): Promise<RenderResult> {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('未找到 Chrome / Chromium，无法生成 PDF');

  const timeoutMs = opts.timeoutMs ?? 60_000;
  const warnings: string[] = [];
  const { cdp, proc, dir } = await launch(chromePath, timeoutMs);

  try {
    const target = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const targetId = target.result?.targetId;
    if (!targetId) throw new Error('无法创建渲染目标');

    const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const sid = attached.result?.sessionId;
    if (!sid) throw new Error('无法附着渲染目标');

    await cdp.send('Page.enable', {}, sid);

    // 用 data: URL 会撞长度上限（README 全文+内联图片很容易超），
    // 所以直接把 HTML 作为文档写入
    await cdp.send('Page.navigate', { url: 'about:blank' }, sid);
    await cdp.send('Runtime.evaluate', { expression: 'document.open()' }, sid);
    await cdp.send('Runtime.evaluate', { expression: `document.write(${JSON.stringify(html)})` }, sid);
    await cdp.send('Runtime.evaluate', { expression: 'document.close()' }, sid);

    // 等字体与图片就绪：document.fonts.ready 比固定 sleep 可靠
    await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(async () => {
          if (document.fonts && document.fonts.ready) await document.fonts.ready;
          await Promise.all([...document.images].map(img => img.complete ? null : new Promise(r => { img.onload = r; img.onerror = r; })));
          return 1;
        })()`,
        awaitPromise: true,
      },
      sid,
    );

    const res = await cdp.send(
      'Page.printToPDF',
      {
        printBackground: true,
        generateDocumentOutline: opts.outline !== false,
        preferCSSPageSize: true,
        displayHeaderFooter: Boolean(opts.headerTemplate ?? opts.footerTemplate),
        headerTemplate: opts.headerTemplate ?? '<div></div>',
        footerTemplate: opts.footerTemplate ?? '<div></div>',
        // 页边距必须由打印参数给：CSS 的 @page margin 在这条链路上不生效，
        // 而页眉页脚模板正是渲染在这块边距区域里。单位是英寸。
        marginTop: 0.98, // 25mm
        marginBottom: 0.87, // 22mm
        marginLeft: 0.87, // 22mm
        marginRight: 0.87, // 22mm
      },
      sid,
    );

    if (res.error) throw new Error(`打印失败：${res.error.message ?? JSON.stringify(res.error)}`);
    const b64 = res.result?.data;
    if (!b64) throw new Error('Chrome 未返回 PDF 数据');

    const pdf = Buffer.from(b64, 'base64');
    const hasOutline = pdf.toString('latin1').includes('/Outlines');
    if (opts.outline !== false && !hasOutline) {
      warnings.push('PDF 未生成大纲书签（Chrome 的 generateDocumentOutline 是实验特性，可能被禁用）');
    }

    return { pdf, hasOutline, warnings };
  } finally {
    try {
      cdp.close();
    } catch {
      /* 忽略 */
    }
    try {
      proc.kill('SIGKILL');
    } catch {
      /* 忽略 */
    }
    // 等进程真的退出再删目录，否则 Chrome 还在写 profile 会删不干净
    await sleep(80);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
