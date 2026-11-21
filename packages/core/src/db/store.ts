/**
 * SQLite 持久化。用 Node 内置 node:sqlite —— 官方内置、无 native 编译，
 * 换机器不装工具链也能跑，这对「单机自托管」的稳定性是实质收益。
 *
 * 缓存分两级：
 *   - exact  ：(repo, head_sha, prompt) 完全命中，成本 0
 *   - readme ：head_sha 变了但 README blob 未变 → 复用结论，只刷新客观指标
 * 第二级是最大的省钱杠杆：大量提交只改代码不动 README，而结论 90% 由 README 决定。
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Brief, BriefStatus, Profile } from '../types/domain.ts';

export interface ReusedBrief {
  brief: Brief;
  cacheKey: string;
}

interface BriefRow {
  brief_json: string;
  status: string;
  created_at: string;
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS repos (
        id             INTEGER PRIMARY KEY,
        full_name      TEXT NOT NULL UNIQUE,
        gh_id          INTEGER,
        default_branch TEXT,
        html_url       TEXT,
        first_seen_at  TEXT NOT NULL,
        last_synced_at TEXT
      );

      CREATE TABLE IF NOT EXISTS snapshots (
        id       INTEGER PRIMARY KEY,
        repo_id  INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        stars    INTEGER NOT NULL,
        taken_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS readmes (
        id         INTEGER PRIMARY KEY,
        repo_id    INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        path       TEXT NOT NULL,
        blob_sha   TEXT NOT NULL,
        lang       TEXT NOT NULL,
        bytes      INTEGER NOT NULL,
        fetched_at TEXT NOT NULL,
        UNIQUE (repo_id, blob_sha)
      );

      CREATE TABLE IF NOT EXISTS briefs (
        id              INTEGER PRIMARY KEY,
        repo_id         INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        head_sha        TEXT NOT NULL,
        readme_blob_sha TEXT,
        prompt_version  TEXT NOT NULL,
        status          TEXT NOT NULL,
        brief_json      TEXT NOT NULL,
        confidence      REAL,
        model           TEXT,
        tokens_in       INTEGER,
        tokens_out      INTEGER,
        latency_ms      INTEGER,
        created_at      TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_snapshots_repo ON snapshots(repo_id, taken_at DESC);
      CREATE INDEX IF NOT EXISTS idx_briefs_repo    ON briefs(repo_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_briefs_readme  ON briefs(repo_id, readme_blob_sha, prompt_version);
    `);
  }

  private upsertRepoRow(fullName: string, ghId: number | null, defaultBranch: string, htmlUrl: string): number {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO repos (full_name, gh_id, default_branch, html_url, first_seen_at, last_synced_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(full_name) DO UPDATE SET
           gh_id = excluded.gh_id,
           default_branch = excluded.default_branch,
           html_url = excluded.html_url,
           last_synced_at = excluded.last_synced_at`,
      )
      .run(fullName, ghId, defaultBranch, htmlUrl, now, now);
    const row = this.db.prepare('SELECT id FROM repos WHERE full_name = ?').get(fullName) as { id: number };
    return row.id;
  }

  touchRepo(profile: Profile): number {
    return this.upsertRepoRow(
      profile.subject.fullName,
      null,
      profile.subject.defaultBranch,
      profile.subject.htmlUrl,
    );
  }

  recordSnapshot(repoId: number, stars: number): void {
    const latest = this.db
      .prepare('SELECT stars FROM snapshots WHERE repo_id = ? ORDER BY taken_at DESC LIMIT 1')
      .get(repoId) as { stars: number } | undefined;
    if (latest && latest.stars === stars) return; // 星数未变不写，省空间也避免噪音
    this.db
      .prepare('INSERT INTO snapshots (repo_id, stars, taken_at) VALUES (?, ?, ?)')
      .run(repoId, stars, new Date().toISOString());
  }

  /** 取不晚于 (now - days) 的最近一次快照，用于算增速。 */
  priorSnapshot(repoId: number, days: number): { stars: number; takenAt: string } | null {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const row = this.db
      .prepare('SELECT stars, taken_at FROM snapshots WHERE repo_id = ? AND taken_at <= ? ORDER BY taken_at DESC LIMIT 1')
      .get(repoId, cutoff) as { stars: number; taken_at: string } | undefined;
    return row ? { stars: row.stars, takenAt: row.taken_at } : null;
  }

  saveReadme(repoId: number, path: string, blobSha: string, lang: string, bytes: number): void {
    this.db
      .prepare(
        `INSERT INTO readmes (repo_id, path, blob_sha, lang, bytes, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo_id, blob_sha) DO UPDATE SET fetched_at = excluded.fetched_at`,
      )
      .run(repoId, path, blobSha, lang, bytes, new Date().toISOString());
  }

  findReusableBrief(
    repoId: number,
    headSha: string,
    readmeBlobSha: string | null,
    promptVersion: string,
  ): ReusedBrief | null {
    const exact = this.db
      .prepare(
        `SELECT brief_json, status, created_at FROM briefs
         WHERE repo_id = ? AND head_sha = ? AND prompt_version = ? AND status IN ('ok','degraded','insufficient')
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(repoId, headSha, promptVersion) as BriefRow | undefined;
    if (exact) return { brief: JSON.parse(exact.brief_json) as Brief, cacheKey: 'exact' };

    if (!readmeBlobSha) return null;
    const byReadme = this.db
      .prepare(
        `SELECT brief_json, status, created_at FROM briefs
         WHERE repo_id = ? AND readme_blob_sha = ? AND prompt_version = ? AND status IN ('ok','degraded','insufficient')
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(repoId, readmeBlobSha, promptVersion) as BriefRow | undefined;
    if (byReadme) return { brief: JSON.parse(byReadme.brief_json) as Brief, cacheKey: 'readme' };
    return null;
  }

  saveBrief(repoId: number, headSha: string, brief: Brief, readmeBlobSha: string | null, promptVersion: string): void {
    const { provenance: p, content } = brief;
    this.db
      .prepare(
        `INSERT INTO briefs
           (repo_id, head_sha, readme_blob_sha, prompt_version, status, brief_json,
            confidence, model, tokens_in, tokens_out, latency_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        repoId,
        headSha,
        readmeBlobSha,
        promptVersion,
        p.status,
        JSON.stringify(brief),
        content.confidence,
        p.model ?? null,
        p.tokensIn ?? null,
        p.tokensOut ?? null,
        p.latencyMs ?? null,
        p.generatedAt,
      );
  }

  /**
   * 最近解析过的仓库。空态用它代替一句「请输入仓库地址」——
   * 用真实数据填充空白，比用文字解释界面更符合零冗余。
   */
  recent(limit = 8): { fullName: string; oneLiner: string | null; verdict: string | null; confidence: number | null; at: string }[] {
    const rows = this.db
      .prepare(
        `SELECT r.full_name, r.last_synced_at, b.brief_json
         FROM repos r
         LEFT JOIN briefs b ON b.id = (SELECT MAX(id) FROM briefs WHERE repo_id = r.id)
         ORDER BY r.last_synced_at DESC
         LIMIT ?`,
      )
      .all(limit) as { full_name: string; last_synced_at: string | null; brief_json: string | null }[];

    return rows.map((row) => {
      if (!row.brief_json) {
        return { fullName: row.full_name, oneLiner: null, verdict: null, confidence: null, at: row.last_synced_at ?? '' };
      }
      try {
        const brief = JSON.parse(row.brief_json) as {
          content?: { identity?: { oneLiner?: string }; verdict?: { label?: string }; confidence?: number };
        };
        return {
          fullName: row.full_name,
          oneLiner: brief.content?.identity?.oneLiner ?? null,
          verdict: brief.content?.verdict?.label ?? null,
          confidence: brief.content?.confidence ?? null,
          at: row.last_synced_at ?? '',
        };
      } catch {
        return { fullName: row.full_name, oneLiner: null, verdict: null, confidence: null, at: row.last_synced_at ?? '' };
      }
    });
  }

  countBriefs(repoId: number): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM briefs WHERE repo_id = ?').get(repoId) as { n: number };
    return row.n;
  }

  close(): void {
    this.db.close();
  }
}

export type { BriefStatus };
