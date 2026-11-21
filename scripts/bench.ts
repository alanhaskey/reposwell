/**
 * 批量验收：按验收门跑一组仓库，输出可对照的表格。
 * 用法：node scripts/bench.ts [repo ...]
 */
import { run, DeepSeekProvider } from '../packages/core/src/index.ts';

const DEFAULT_REPOS = [
  'honojs/hono',
  'sindresorhus/p-limit',
  'chalk/chalk',
  'tj/commander.js',
  'microsoft/TypeScript',
  'oven-sh/bun',
  'facebook/react',
  'jesseduffield/lazygit',
];

const repos = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_REPOS;
const apiKey = process.env['DEEPSEEK_API_KEY'];
if (!apiKey) throw new Error('缺少 DEEPSEEK_API_KEY');

const provider = new DeepSeekProvider({
  apiKey,
  ...(process.env['DEEPSEEK_BASE_URL'] ? { baseUrl: process.env['DEEPSEEK_BASE_URL'] } : {}),
  ...(process.env['DEEPSEEK_MODEL'] ? { model: process.env['DEEPSEEK_MODEL'] } : {}),
});

interface Row {
  repo: string;
  status: string;
  conf: string;
  attempts: string;
  caps: string;
  cites: string;
  ms: string;
  skip: string;
  issues: number;
}

const rows: Row[] = [];
const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length));

for (const repo of repos) {
  const started = Date.now();
  try {
    const view = await run(repo, {
      token: process.env['GITHUB_TOKEN'],
      llm: provider,
      noCache: true, // 必须绕过缓存：否则测的是旧闸门下的历史产物
    });
    const brief = view.brief;
    rows.push({
      repo,
      status: brief?.provenance.status ?? '—',
      conf: brief ? brief.content.confidence.toFixed(2) : '—',
      attempts: brief ? String(brief.provenance.attempts ?? 1) : '—',
      caps: brief ? String(brief.content.capabilities.length) : '—',
      cites: brief ? String(brief.content.citations.length) : '—',
      ms: String(Date.now() - started),
      skip: view.skipReason ?? '',
      issues: view.notes.length,
    });
  } catch (err) {
    rows.push({
      repo,
      status: 'ERROR',
      conf: '—', attempts: '—', caps: '—', cites: '—',
      ms: String(Date.now() - started),
      skip: (err as Error).message.slice(0, 40),
      issues: 0,
    });
  }
  const r = rows[rows.length - 1]!;
  console.log(`${pad(r.repo, 26)} ${pad(r.status, 12)} conf=${pad(r.conf, 5)} try=${pad(r.attempts, 2)} cap=${pad(r.caps, 2)} cite=${pad(r.cites, 2)} ${pad(r.ms, 6)}ms ${r.skip}`);
}

const ok = rows.filter((r) => r.status === 'ok').length;
const degraded = rows.filter((r) => r.status === 'degraded').length;
const insufficient = rows.filter((r) => r.status === 'insufficient').length;
const failed = rows.filter((r) => r.status === 'failed' || r.status === 'ERROR').length;
const retries = rows.filter((r) => Number(r.attempts) > 1).length;

console.log('\n汇总');
console.log(`  ok ${ok} / degraded ${degraded} / insufficient ${insufficient} / failed ${failed} / 需重试 ${retries}`);
console.log(`  平均置信 ${(rows.filter((r) => r.conf !== '—').reduce((s, r) => s + Number(r.conf), 0) / Math.max(1, rows.length - failed)).toFixed(2)}`);
