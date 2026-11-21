import { join } from 'node:path';

/**
 * 仓库根下的 contracts 目录。集中在这里解析，避免每个模块各自数 `../`——
 * 目录层级一变就集体失效，属于最难查的一类故障。
 */
export const CONTRACTS_DIR =
  process.env.GA_CONTRACTS_DIR ?? join(import.meta.dirname, '..', '..', '..', 'contracts');

export const DEFAULT_DB_PATH = process.env.GA_DB_PATH ?? './data/ga.db';
