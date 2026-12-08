/**
 * 数据库备份。
 *
 * 这是唯一不可再生的资产：榜单快照 GitHub 不留历史，解析结论花了钱。
 * 但一张表都不备份的话，一次误删就等于全部归零。
 *
 * 用 `VACUUM INTO` 而不是复制文件：WAL 模式下直接 cp 可能拿到半写状态的副本，
 * VACUUM INTO 保证生成的是一致性快照。
 */
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './store.ts';

export interface BackupResult {
  file: string;
  sizeBytes: number;
  deleted: string[];
}

const PREFIX = 'ga-';
const SUFFIX = '.db';

/** 备份文件名带日期，同一天重复调用覆盖当天那份。 */
function backupName(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${PREFIX}${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${SUFFIX}`;
}

export function listBackups(dir: string): { file: string; sizeBytes: number; at: string }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith(SUFFIX))
    .sort()
    .reverse()
    .map((f) => {
      const full = join(dir, f);
      const st = statSync(full);
      return { file: full, sizeBytes: st.size, at: st.mtime.toISOString() };
    });
}

export function backupDatabase(store: Store, dir: string, keep = 7, now = new Date()): BackupResult {
  mkdirSync(dir, { recursive: true });

  const target = join(dir, backupName(now));
  // VACUUM INTO 不接受已存在的目标文件
  if (existsSync(target)) unlinkSync(target);

  store.vacuumInto(target);

  const deleted: string[] = [];
  const all = listBackups(dir);
  for (const old of all.slice(keep)) {
    unlinkSync(old.file);
    deleted.push(old.file);
  }

  return { file: target, sizeBytes: statSync(target).size, deleted };
}
