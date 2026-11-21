import { existsSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');

/**
 * 加载 .env。放在模块顶层、且先于任何 process.env 读取——config 会在 import 时求值，
 * 晚一行就读不到。
 *
 * process.loadEnvFile 不覆盖已存在的环境变量（已实测），所以 shell 里显式 export 的值优先，
 * 这在 CI 或临时切 key 时是想要的行为。
 */
function loadDotEnv(): void {
  for (const candidate of [join(process.cwd(), '.env'), join(REPO_ROOT, '.env')]) {
    if (!existsSync(candidate)) continue;
    try {
      process.loadEnvFile(candidate);
      return;
    } catch {
      // .env 格式错误不该让整个进程挂掉——缺 key 的降级路径已经处理好了
    }
  }
}

loadDotEnv();

/**
 * 仓库根下的 contracts 目录。集中在这里解析，避免每个模块各自数 `../`——
 * 目录层级一变就集体失效，属于最难查的一类故障。
 */
export const CONTRACTS_DIR =
  process.env['GA_CONTRACTS_DIR'] ?? join(REPO_ROOT, 'contracts');

export const DEFAULT_DB_PATH = process.env['GA_DB_PATH'] ?? './data/ga.db';
