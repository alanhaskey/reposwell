/**
 * 中文纯度规则 —— 单一真源。
 *
 * 同一张表同时喂给两处：
 *   1. 生成时：拼进 system prompt，让模型一开始就别写英文词
 *   2. 校验时：gate() 用它判定"英文混杂"
 *
 * 分成两档是刻意的判断：
 *   - TERM_MAP 里的通用名词必须中文化（framework→框架）。它们在句子里当普通词用，
 *     夹英文会显著降低中文可读性，这正是用户抱怨的那种混杂。
 *   - KEEP_TERMS 里的缩写与专有名词保留原样。把 API 写成"应用程序编程接口"、
 *     GitHub 写成"某代码托管平台"只会更难读——那不是中文化，是翻译腔。
 */

export const TERM_MAP: Record<string, string> = {
  framework: '框架',
  frameworks: '框架',
  library: '库',
  libraries: '库',
  runtime: '运行时',
  runtimes: '运行时',
  toolkit: '工具集',
  tools: '工具',
  tool: '工具',
  servers: '服务端',
  server: '服务端',
  clients: '客户端',
  client: '客户端',
  plugins: '插件',
  plugin: '插件',
  compiler: '编译器',
  database: '数据库',
  middleware: '中间件',
  deployment: '部署',
  benchmark: '基准测试',
  engine: '引擎',
  bundle: '打包产物',
  boilerplate: '样板代码',
  scaffold: '脚手架',
  extension: '扩展',
  ecosystem: '生态',
  registry: '仓库源',
};

/** 允许保留的缩写与专有名词——强行翻译反而更难读。 */
export const KEEP_TERMS = new Set([
  'api', 'sdk', 'cli', 'ai', 'llm', 'gpu', 'cpu', 'ui', 'ux', 'orm', 'sql', 'json', 'yaml',
  'http', 'https', 'url', 'html', 'css', 'js', 'ts', 'wasm', 'rpc', 'grpc', 'rest', 'sse',
  'github', 'gitlab', 'gitee', 'mit', 'apache', 'gpl', 'agpl', 'lgpl', 'bsd', 'isc', 'mpl',
  'unlicense', 'copyleft', 'saas', 'npm', 'pnpm', 'yarn', 'deno', 'bun', 'node', 'deno',
  'typescript', 'javascript', 'python', 'rust', 'golang', 'java', 'kotlin', 'swift', 'ruby',
  'php', 'c', 'cpp', 'csharp', 'react', 'vue', 'svelte', 'angular', 'next', 'nuxt', 'astro',
  'docker', 'kubernetes', 'linux', 'windows', 'macos', 'ios', 'android', 'openai', 'claude',
  'cursor', 'deepseek', 'copilot', 'vscode', 'obsidian', 'notion', 'figma', 'blender',
  'markdown', 'mcp', 'rag', 'embedding', 'token', 'tokens', 'sdk',
]);

export interface ChineseLintHit {
  term: string;
  suggestion: string;
}

/**
 * 找出句子里的英文混杂。只报 TERM_MAP 命中的词，专有名词与缩写放过。
 * 全大写缩写（CLI/API）不报——它们在中文技术写作里是常用词。
 */
export function lintChinese(text: string): ChineseLintHit[] {
  const hits: ChineseLintHit[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9+#.\-]*/g)) {
    const raw = match[0];
    const lower = raw.toLowerCase();
    if (seen.has(lower)) continue;
    if (KEEP_TERMS.has(lower)) continue;

    // 全大写且长度 ≤ 5 的按缩写处理（含 2-3 个字母的生态缩写）
    if (raw === raw.toUpperCase() && raw.length <= 5) continue;

    const suggestion = TERM_MAP[lower];
    if (suggestion) {
      hits.push({ term: raw, suggestion });
      seen.add(lower);
    }
  }

  return hits;
}

/** 供 prompt 使用的映射表文本。 */
export function termMapPrompt(): string {
  return Object.entries(TERM_MAP)
    .filter(([k]) => !k.endsWith('s'))
    .map(([en, zh]) => `${en}→${zh}`)
    .join('、');
}
