/**
 * SQLite 持久化。用 Node 内置 node:sqlite —— 官方内置、无 native 编译，
 * 换机器不装工具链也能跑，这对「单机自托管」的稳定性是实质收益。
 *
 * 缓存分两级：
 *   - exact  ：(repo, head_sha, prompt) 完全命中，成本 0
 *   - readme ：head_sha 变了但 README blob 未变 → 复用结论，只刷新客观指标
 * 第二级是最大的省钱杠杆：大量提交只改代码不动 README，而结论 90% 由 README 决定。
 */
import { recordMetrics, readInsights, pruneMetrics, VIEW_NAMES, type Metric } from './insights.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Brief, BriefStatus, Profile } from '../types/domain.ts';
import { FETCH_CACHE_VERSION } from '../config.ts';

function safeParseArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export interface AnalysisRow {
  fullName: string;
  oneLiner: string;
  summary: string | null;
  kind: string | null;
  label: string;
  reason: string | null;
  analyzedAt: string;
  promptVersion: string;
  confidence: number | null;
  tokens: number;
}

export interface WatchRepoRow {
  full_name: string;
  description: string | null;
  language: string | null;
  stars: number | null;
  archived: number;
  html_url: string | null;
  pushed_at: string | null;
  release_tag: string | null;
  release_at: string | null;
  etag: string | null;
  baseline_at: string | null;
  last_checked_at: string | null;
}

export interface NotificationRow {
  id: number;
  created_at: string;
  kind: string;
  period: string;
  full_name: string;
  rank: number | null;
  stars_period: number | null;
  tagline: string | null;
  score: number;
  read_at: string | null;
  detail?: string | null;
}

export interface TrendRow {
  rank: number;
  full_name: string;
  description: string | null;
  primary_language: string | null;
  stars: number | null;
  forks: number | null;
  stars_period: number | null;
}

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
    this.addMissingColumns();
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

      -- 整份抓取结果缓存：命中时一次 GitHub 请求都不发
      CREATE TABLE IF NOT EXISTS fetch_cache (
        repo_id     INTEGER PRIMARY KEY REFERENCES repos(id) ON DELETE CASCADE,
        head_sha    TEXT,
        payload_json TEXT NOT NULL,
        fetched_at  TEXT NOT NULL
      );

      -- Trending 快照：GitHub 不提供历史，只能自己存
      CREATE TABLE IF NOT EXISTS trend_snapshots (
        id             INTEGER PRIMARY KEY,
        batch_id       TEXT NOT NULL,
        taken_at       TEXT NOT NULL,
        period         TEXT NOT NULL,
        language       TEXT NOT NULL,
        rank           INTEGER NOT NULL,
        full_name      TEXT NOT NULL,
        description    TEXT,
        primary_language TEXT,
        stars          INTEGER,
        forks          INTEGER,
        stars_period   INTEGER
      );

      -- 快照级中文定位（一句话）。按描述哈希缓存，描述不变就不重复花 token
      CREATE TABLE IF NOT EXISTS taglines (
        full_name  TEXT PRIMARY KEY,
        src_hash   TEXT NOT NULL,
        text       TEXT NOT NULL,
        model      TEXT,
        created_at TEXT NOT NULL
      );

      -- 通知收件箱。dedupe_key 保证同一仓库同一类型一天只提醒一次
      CREATE TABLE IF NOT EXISTS notifications (
        id           INTEGER PRIMARY KEY,
        created_at   TEXT NOT NULL,
        kind         TEXT NOT NULL,
        period       TEXT NOT NULL,
        full_name    TEXT NOT NULL,
        dedupe_key   TEXT NOT NULL UNIQUE,
        rank         INTEGER,
        stars_period INTEGER,
        tagline      TEXT,
        score        REAL NOT NULL,
        read_at      TEXT
      );

      -- README 导读独立缓存：它与 brief 是两个并行任务，各自失效
      CREATE TABLE IF NOT EXISTS readme_digests (
        id              INTEGER PRIMARY KEY,
        repo_id         INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        readme_blob_sha TEXT NOT NULL,
        prompt_version  TEXT NOT NULL,
        digest_json     TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        UNIQUE (repo_id, readme_blob_sha, prompt_version)
      );

      CREATE INDEX IF NOT EXISTS idx_trend_batch ON trend_snapshots(period, language, taken_at DESC);
      -- 收藏的仓库。与 repos 表分开：不是每个收藏都会被解析成 profile
      CREATE TABLE IF NOT EXISTS stars (
        full_name    TEXT PRIMARY KEY,
        starred_at   TEXT,
        description  TEXT,
        language     TEXT,
        stars        INTEGER,
        topics_json  TEXT,
        archived     INTEGER NOT NULL DEFAULT 0,
        html_url     TEXT,
        synced_at    TEXT NOT NULL
      );

      -- 写操作审计。标星会改动用户真实账号，必须可回溯
      CREATE TABLE IF NOT EXISTS star_actions (
        id        INTEGER PRIMARY KEY,
        at        TEXT NOT NULL,
        action    TEXT NOT NULL,
        full_name TEXT NOT NULL,
        ok        INTEGER NOT NULL,
        note      TEXT
      );

      -- 本地收藏（关注）。与 stars 表刻意分开：
      --   stars    = 我 GitHub 账号标星的仓库（远端状态）
      --   bookmarks = 我只在这个工具里关注的仓库（本地状态，不影响 GitHub）
      CREATE TABLE IF NOT EXISTS bookmarks (
        full_name  TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        note       TEXT
      );

      -- README 译文缓存：按 blob sha 存，原文没变就不重复翻译
      CREATE TABLE IF NOT EXISTS readme_translations (
        id              INTEGER PRIMARY KEY,
        repo_id         INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        readme_blob_sha TEXT NOT NULL,
        prompt_version  TEXT NOT NULL,
        text            TEXT NOT NULL,
        model           TEXT,
        created_at      TEXT NOT NULL,
        UNIQUE (repo_id, readme_blob_sha, prompt_version)
      );

      -- 运行时配置。优先级：DB > .env。界面改的东西落这里，不必重启进程
      CREATE TABLE IF NOT EXISTS settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- 每次模型调用的用量流水，用于统计
      CREATE TABLE IF NOT EXISTS usage (
        id         INTEGER PRIMARY KEY,
        at         TEXT NOT NULL,
        task       TEXT NOT NULL,
        model      TEXT,
        tokens_in  INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0
      );

      -- 被监控仓库的基线。标星与收藏的并集都在这里，
      -- 关键在于 baseline_at：首次纳入时不推送，只记录当前状态当基线。
      CREATE TABLE IF NOT EXISTS watch_repos (
        full_name       TEXT PRIMARY KEY,
        description     TEXT,
        language        TEXT,
        stars           INTEGER,
        archived        INTEGER NOT NULL DEFAULT 0,
        html_url        TEXT,
        pushed_at       TEXT,
        release_tag     TEXT,
        release_at      TEXT,
        etag            TEXT,
        baseline_at     TEXT,
        last_checked_at TEXT
      );

      -- trend_snapshots 的长期降采样：明细只保 90 天，按天聚合永久保留
      CREATE TABLE IF NOT EXISTS trend_daily_rollup (
        day               TEXT NOT NULL,
        period            TEXT NOT NULL,
        language          TEXT NOT NULL,
        full_name         TEXT NOT NULL,
        best_rank         INTEGER NOT NULL,
        appearances       INTEGER NOT NULL,
        last_stars_period INTEGER,
        PRIMARY KEY (day, period, language, full_name)
      );

      -- GitHub 精选话题/集合的本地缓存（一天一刷）
      CREATE TABLE IF NOT EXISTS curated (
        kind        TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        fetched_at  TEXT NOT NULL,
        PRIMARY KEY (kind)
      );

      -- 界面视图使用次数：用于判断哪些功能真的有人用
      CREATE TABLE IF NOT EXISTS view_stats (
        view    TEXT PRIMARY KEY,
        count   INTEGER NOT NULL DEFAULT 0,
        last_at TEXT NOT NULL
      );

      -- 产品统计只存自然日聚合，与按仓库计算的口味行为分开。
      CREATE TABLE IF NOT EXISTS metrics_daily (
        day TEXT NOT NULL, event TEXT NOT NULL, n INTEGER NOT NULL,
        timed INTEGER NOT NULL, total_ms INTEGER NOT NULL, slow INTEGER NOT NULL,
        PRIMARY KEY (day, event)
      );

      -- 行为流水：口味的原料。只记「对哪个仓库做了什么」，不记停留时长之类的隐性采集
      CREATE TABLE IF NOT EXISTS interactions (
        id        INTEGER PRIMARY KEY,
        full_name TEXT NOT NULL,
        kind      TEXT NOT NULL,
        at        TEXT NOT NULL
      );

      -- 仓库元信息缓存：话题/语言。口味画像需要「被判不建议的仓库有哪些话题」，
      -- 而这类仓库通常没被标星过，光靠 stars 表查不到。
      CREATE TABLE IF NOT EXISTS repo_meta (
        full_name   TEXT PRIMARY KEY,
        topics_json TEXT NOT NULL DEFAULT '[]',
        language    TEXT,
        updated_at  TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_interactions_at ON interactions(at);
      CREATE INDEX IF NOT EXISTS idx_interactions_repo ON interactions(full_name);

      CREATE INDEX IF NOT EXISTS idx_notify_created ON notifications(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_snapshots_repo ON snapshots(repo_id, taken_at DESC);
      CREATE INDEX IF NOT EXISTS idx_briefs_repo    ON briefs(repo_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_briefs_readme  ON briefs(repo_id, readme_blob_sha, prompt_version);
    `);
  }

  /** 轻量迁移：给老库补新列，避免为用户已有数据写一次性脚本。 */
  private addMissingColumns(): void {
    const addIfMissing = (table: string, column: string, ddl: string) => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
      if (cols.some((c) => c.name === column)) return;
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    };
    addIfMissing('notifications', 'detail', 'detail TEXT');

    // 回填元信息缓存：老库里的标星数据从未写过 repo_meta，
    // 不补的话「被判不建议的仓库有什么话题」这类负向信号永远算不出来。
    this.db.exec(`
      INSERT OR IGNORE INTO repo_meta (full_name, topics_json, language, updated_at)
      SELECT full_name, COALESCE(topics_json, '[]'), language, datetime('now')
      FROM stars
    `);

    // 历史脏数据修复：旧解析器把星标图标 SVG 路径里的数字当成了星数，
    // 存进了 1e+296 这种不可能的值。真实仓库不会有上亿星，直接置空。
    this.db.exec('UPDATE trend_snapshots SET stars = NULL WHERE stars > 100000000');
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
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(repoId, headSha, promptVersion) as BriefRow | undefined;
    if (exact) return { brief: JSON.parse(exact.brief_json) as Brief, cacheKey: 'exact' };

    if (!readmeBlobSha) return null;
    const byReadme = this.db
      .prepare(
        `SELECT brief_json, status, created_at FROM briefs
         WHERE repo_id = ? AND readme_blob_sha = ? AND prompt_version = ? AND status IN ('ok','degraded','insufficient')
         ORDER BY created_at DESC, id DESC LIMIT 1`,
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

  repoIdByName(fullName: string): number | null {
    const row = this.db.prepare('SELECT id FROM repos WHERE full_name = ?').get(fullName) as { id: number } | undefined;
    return row?.id ?? null;
  }

  getFetchCache(repoId: number, maxAgeMs: number): { payload: unknown; headSha: string | null; ageMs: number } | null {
    const row = this.db
      .prepare('SELECT head_sha, payload_json, fetched_at FROM fetch_cache WHERE repo_id = ?')
      .get(repoId) as { head_sha: string | null; payload_json: string; fetched_at: string } | undefined;
    if (!row) return null;
    const ageMs = Date.now() - Date.parse(row.fetched_at);
    if (!Number.isFinite(ageMs) || ageMs >= maxAgeMs) return null;
    try {
      const parsed = JSON.parse(row.payload_json) as { v?: number; payload?: unknown };
      // 版本不符视为未命中：宁可多打一次接口，也不能把旧结构当新结构用
      if (parsed.v !== FETCH_CACHE_VERSION) return null;
      return { payload: parsed.payload, headSha: row.head_sha, ageMs };
    } catch {
      return null;
    }
  }

  putFetchCache(repoId: number, headSha: string | null, payload: unknown): void {
    this.db
      .prepare(
        `INSERT INTO fetch_cache (repo_id, head_sha, payload_json, fetched_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(repo_id) DO UPDATE SET
           head_sha = excluded.head_sha,
           payload_json = excluded.payload_json,
           fetched_at = excluded.fetched_at`,
      )
      .run(repoId, headSha, JSON.stringify({ v: FETCH_CACHE_VERSION, payload }), new Date().toISOString());
  }

  /** 最近一次 trending 批次的时间戳，用于判断是否需要重新抓。 */
  latestTrendBatch(period: string, language: string): { batchId: string; takenAt: string } | null {
    const row = this.db
      .prepare(
        'SELECT batch_id, taken_at FROM trend_snapshots WHERE period = ? AND language = ? ORDER BY taken_at DESC LIMIT 1',
      )
      .get(period, language) as { batch_id: string; taken_at: string } | undefined;
    return row ? { batchId: row.batch_id, takenAt: row.taken_at } : null;
  }

  saveTrendBatch(
    period: string,
    language: string,
    items: readonly {
      fullName: string;
      description: string | null;
      primaryLanguage: string | null;
      stars: number | null;
      forks: number | null;
      starsPeriod: number | null;
    }[],
  ): string {
    const takenAt = new Date().toISOString();
    const batchId = `${period}:${language || 'all'}:${takenAt}`;
    const stmt = this.db.prepare(
      `INSERT INTO trend_snapshots
         (batch_id, taken_at, period, language, rank, full_name, description, primary_language, stars, forks, stars_period)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    items.forEach((item, i) => {
      stmt.run(
        batchId,
        takenAt,
        period,
        language,
        i + 1,
        item.fullName,
        item.description,
        item.primaryLanguage,
        item.stars,
        item.forks,
        item.starsPeriod,
      );
    });
    return batchId;
  }

  trendBatchRows(batchId: string): TrendRow[] {
    return this.db
      .prepare(
        `SELECT rank, full_name, description, primary_language, stars, forks, stars_period
         FROM trend_snapshots WHERE batch_id = ? ORDER BY rank ASC`,
      )
      .all(batchId) as unknown as TrendRow[];
  }

  /** 同一 (period, language) 的上一个批次，用于算差分。 */
  /**
   * 上一个「有意义的」批次。
   *
   * minGapMs 是刻意的：抓取可能几分钟内触发两次（手动刷新 + 定时），
   * 拿几分钟前的榜做对比几乎必然得出「0 变化」，那不是数据，是噪音。
   * 因此只接受比当前批次早至少 minGapMs 的批次；找不到就返回 null，
   * 界面显示「无对比基准」——比给一个假的 0 诚实。
   */
  previousTrendBatch(
    period: string,
    language: string,
    before: string,
    minGapMs = 0,
  ): { batchId: string; takenAt: string } | null {
    const cutoff = new Date(Date.parse(before) - minGapMs).toISOString();
    const row = this.db
      .prepare(
        `SELECT batch_id, taken_at FROM trend_snapshots
         WHERE period = ? AND language = ? AND taken_at < ?
         ORDER BY taken_at DESC LIMIT 1`,
      )
      .get(period, language, cutoff) as { batch_id: string; taken_at: string } | undefined;
    return row ? { batchId: row.batch_id, takenAt: row.taken_at } : null;
  }

  /**
   * 写入通知，按 dedupe_key 去重。返回真正新增的条数——
   * 重复触发（手动刷新、调度器、重启后补跑）不该制造重复提醒。
   */
  addNotifications(
    items: readonly {
      kind: string;
      period: string;
      fullName: string;
      dedupeKey: string;
      rank: number | null;
      starsPeriod: number | null;
      tagline: string | null;
      score: number;
    }[],
  ): number {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO notifications
         (created_at, kind, period, full_name, dedupe_key, rank, stars_period, tagline, score)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const now = new Date().toISOString();
    let added = 0;
    for (const item of items) {
      const res = stmt.run(now, item.kind, item.period, item.fullName, item.dedupeKey, item.rank, item.starsPeriod, item.tagline, item.score);
      added += Number(res.changes ?? 0);
    }
    return added;
  }

  listNotifications(limit = 30): NotificationRow[] {
    return this.db
      .prepare(
        `SELECT id, created_at, kind, period, full_name, rank, stars_period, tagline, score, read_at, detail
         FROM notifications ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(limit) as unknown as NotificationRow[];
  }

  unreadCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get() as { n: number };
    return row.n;
  }

  markAllRead(): number {
    const res = this.db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL').run(new Date().toISOString());
    return Number(res.changes ?? 0);
  }

  /** 全量替换收藏列表里的一批记录。 */
  upsertStars(
    items: readonly {
      fullName: string;
      starredAt: string | null;
      description: string | null;
      language: string | null;
      stars: number | null;
      topics: string[];
      archived: boolean;
      htmlUrl: string;
    }[],
  ): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO stars (full_name, starred_at, description, language, stars, topics_json, archived, html_url, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(full_name) DO UPDATE SET
         starred_at = excluded.starred_at,
         description = excluded.description,
         language = excluded.language,
         stars = excluded.stars,
         topics_json = excluded.topics_json,
         archived = excluded.archived,
         html_url = excluded.html_url,
         synced_at = excluded.synced_at`,
    );
    for (const it of items) {
      stmt.run(
        it.fullName,
        it.starredAt,
        it.description,
        it.language,
        it.stars,
        JSON.stringify(it.topics),
        it.archived ? 1 : 0,
        it.htmlUrl,
        now,
      );
    }
  }

  /** 同步后删除本地已不存在的收藏（用户在别处取消 star）。 */
  pruneStars(keepFullNames: ReadonlySet<string>): number {
    const rows = this.db.prepare('SELECT full_name FROM stars').all() as unknown as { full_name: string }[];
    const drop = rows.filter((r) => !keepFullNames.has(r.full_name));
    const stmt = this.db.prepare('DELETE FROM stars WHERE full_name = ?');
    for (const r of drop) stmt.run(r.full_name);
    return drop.length;
  }

  listStars(limit = 500): {
    fullName: string;
    starredAt: string | null;
    description: string | null;
    language: string | null;
    stars: number | null;
    topics: string[];
    archived: boolean;
    htmlUrl: string;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT full_name, starred_at, description, language, stars, topics_json, archived, html_url
         FROM stars ORDER BY starred_at DESC LIMIT ?`,
      )
      .all(limit) as unknown as {
      full_name: string;
      starred_at: string | null;
      description: string | null;
      language: string | null;
      stars: number | null;
      topics_json: string | null;
      archived: number;
      html_url: string;
    }[];

    return rows.map((r) => ({
      fullName: r.full_name,
      starredAt: r.starred_at,
      description: r.description,
      language: r.language,
      stars: r.stars,
      topics: safeParseArray(r.topics_json),
      archived: r.archived === 1,
      htmlUrl: r.html_url,
    }));
  }

  /**
   * 只更新标星状态，不动其它字段。
   * 之前的写法是 upsertStars 传一堆 null，结果「标星」会把自己本地记录的
   * description/language/stars 全部清空——列表里那行就变成了空白。
   */
  markStarred(fullName: string, starredAt: string | null): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO stars (full_name, starred_at, synced_at)
         VALUES (?, ?, ?)
         ON CONFLICT(full_name) DO UPDATE SET starred_at = excluded.starred_at, synced_at = excluded.synced_at`,
      )
      .run(fullName, starredAt ?? now, now);
  }

  /** 写操作后让抓取缓存失效：否则星数要等 30 分钟 TTL 才更新。 */
  invalidateFetchCache(fullName: string): boolean {
    const row = this.db.prepare('SELECT id FROM repos WHERE full_name = ?').get(fullName) as { id: number } | undefined;
    if (!row) return false;
    this.db.prepare('DELETE FROM fetch_cache WHERE repo_id = ?').run(row.id);
    return true;
  }

  removeStar(fullName: string): void {
    this.db.prepare('DELETE FROM stars WHERE full_name = ?').run(fullName);
  }

  // ── 监控基线 ──────────────────────────────────────────────
  watchedNames(): string[] {
    const rows = this.db
      .prepare(
        `SELECT full_name FROM stars
         UNION
         SELECT full_name FROM bookmarks
         ORDER BY full_name`,
      )
      .all() as unknown as { full_name: string }[];
    return rows.map((r) => r.full_name);
  }

  getWatchRepo(fullName: string): WatchRepoRow | null {
    const row = this.db.prepare('SELECT * FROM watch_repos WHERE full_name = ?').get(fullName) as
      | WatchRepoRow
      | undefined;
    return row ?? null;
  }

  listWatchRepos(): WatchRepoRow[] {
    return this.db
      .prepare('SELECT * FROM watch_repos ORDER BY last_checked_at DESC NULLS LAST')
      .all() as unknown as WatchRepoRow[];
  }

  upsertWatchRepo(row: WatchRepoRow): void {
    this.db
      .prepare(
        `INSERT INTO watch_repos
           (full_name, description, language, stars, archived, html_url, pushed_at,
            release_tag, release_at, etag, baseline_at, last_checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(full_name) DO UPDATE SET
           description = excluded.description,
           language = excluded.language,
           stars = excluded.stars,
           archived = excluded.archived,
           html_url = excluded.html_url,
           pushed_at = excluded.pushed_at,
           release_tag = excluded.release_tag,
           release_at = excluded.release_at,
           etag = excluded.etag,
           baseline_at = COALESCE(watch_repos.baseline_at, excluded.baseline_at),
           last_checked_at = excluded.last_checked_at`,
      )
      .run(
        row.full_name,
        row.description,
        row.language,
        row.stars,
        row.archived,
        row.html_url,
        row.pushed_at,
        row.release_tag,
        row.release_at,
        row.etag,
        row.baseline_at,
        row.last_checked_at,
      );
  }

  /** 只更新检查时间与 ETag（304 命中时用，避免覆盖已有元数据）。 */
  touchWatchRepo(fullName: string, etag: string | null, checkedAt: string): void {
    this.db
      .prepare('UPDATE watch_repos SET etag = ?, last_checked_at = ? WHERE full_name = ?')
      .run(etag, checkedAt, fullName);
  }

  /**
   * 通知。dedupe_key 保证同一事件只提醒一次：
   *   release 用「仓库+tag」，archived 用「仓库」，榜单用「周期+仓库+类型+日期」。
   */
  addWatchNotification(item: {
    kind: string;
    fullName: string;
    dedupeKey: string;
    detail: string | null;
    score: number;
  }): boolean {
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO notifications
           (created_at, kind, period, full_name, dedupe_key, rank, stars_period, tagline, score, detail)
         VALUES (?, ?, 'watch', ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(new Date().toISOString(), item.kind, item.fullName, item.dedupeKey, item.score, item.detail);
    return Number(res.changes ?? 0) > 0;
  }

  addBookmark(fullName: string, note?: string): void {
    this.db
      .prepare(
        `INSERT INTO bookmarks (full_name, created_at, note) VALUES (?, ?, ?)
         ON CONFLICT(full_name) DO UPDATE SET note = excluded.note`,
      )
      .run(fullName, new Date().toISOString(), note ?? null);
  }

  removeBookmark(fullName: string): void {
    this.db.prepare('DELETE FROM bookmarks WHERE full_name = ?').run(fullName);
  }

  isBookmarked(fullName: string): boolean {
    return this.db.prepare('SELECT 1 AS x FROM bookmarks WHERE full_name = ?').get(fullName) !== undefined;
  }

  listBookmarks(): { fullName: string; createdAt: string; note: string | null }[] {
    const rows = this.db
      .prepare('SELECT full_name, created_at, note FROM bookmarks ORDER BY created_at DESC')
      .all() as unknown as { full_name: string; created_at: string; note: string | null }[];
    return rows.map((r) => ({ fullName: r.full_name, createdAt: r.created_at, note: r.note }));
  }

  /** 按仓库名取最新一份解析结论（对比视图用，零模型调用）。 */
  latestAnalysesBy(fullNames: readonly string[]): Map<
    string,
    { content: unknown | null; analyzedAt: string; degraded: boolean }
  > {
    const out = new Map<string, { content: unknown | null; analyzedAt: string; degraded: boolean }>();
    if (fullNames.length === 0) return out;

    const stmt = this.db.prepare(
      `SELECT b.brief_json, b.created_at, b.status
       FROM repos r JOIN briefs b ON b.id = (SELECT MAX(id) FROM briefs b2 WHERE b2.repo_id = r.id)
       WHERE r.full_name = ? COLLATE NOCASE`,
    );

    for (const name of fullNames) {
      const row = stmt.get(name) as { brief_json: string; created_at: string; status: string } | undefined;
      if (!row) {
        out.set(name, { content: null, analyzedAt: '', degraded: false });
        continue;
      }
      try {
        const parsed = JSON.parse(row.brief_json) as { content?: unknown };
        out.set(name, {
          content: parsed.content ?? null,
          analyzedAt: row.created_at,
          degraded: row.status !== 'ok',
        });
      } catch {
        out.set(name, { content: null, analyzedAt: row.created_at, degraded: true });
      }
    }
    return out;
  }

  // ── 仓库元信息缓存 ─────────────────────────────────────────
  rememberRepoMeta(items: { fullName: string; topics: string[]; language?: string | null }[]): void {
    if (items.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO repo_meta (full_name, topics_json, language, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(full_name) DO UPDATE SET
         topics_json = excluded.topics_json,
         language = COALESCE(excluded.language, repo_meta.language),
         updated_at = excluded.updated_at`,
    );
    const now = new Date().toISOString();
    for (const it of items) {
      if (it.topics.length === 0 && !it.language) continue;
      stmt.run(it.fullName, JSON.stringify(it.topics), it.language ?? null, now);
    }
  }

  repoMetaMap(): Map<string, { topics: string[]; language: string | null }> {
    const rows = this.db.prepare('SELECT full_name, topics_json, language FROM repo_meta').all() as unknown as {
      full_name: string;
      topics_json: string;
      language: string | null;
    }[];
    const out = new Map<string, { topics: string[]; language: string | null }>();
    for (const r of rows) {
      out.set(r.full_name, { topics: safeParseArray(r.topics_json), language: r.language });
    }
    return out;
  }

  // ── 行为流水（口味画像的原料）───────────────────────────────
  recordInteraction(fullName: string, kind: string): void {
    this.db
      .prepare('INSERT INTO interactions (full_name, kind, at) VALUES (?, ?, ?)')
      .run(fullName, kind, new Date().toISOString());
  }

  interactionCounts(): { kind: string; n: number }[] {
    return this.db
      .prepare('SELECT kind, COUNT(*) AS n FROM interactions GROUP BY kind')
      .all() as unknown as { kind: string; n: number }[];
  }

  /** 每个仓库的行为汇总，供口味计算使用。 */
  interactionByRepo(): { full_name: string; opens: number; dismisses: number; analyzed: number }[] {
    const rows = this.db
      .prepare(
        `SELECT full_name,
                SUM(kind = 'open')     AS opens,
                SUM(kind = 'dismiss')  AS dismisses,
                SUM(kind = 'analyze')  AS analyzed
         FROM interactions GROUP BY full_name`,
      )
      .all() as unknown as { full_name: string; opens: number; dismisses: number; analyzed: number }[];
    return rows;
  }

  dismissedNames(limit = 200): string[] {
    return (
      this.db
        .prepare("SELECT DISTINCT full_name FROM interactions WHERE kind = 'dismiss' ORDER BY at DESC LIMIT ?")
        .all(limit) as unknown as { full_name: string }[]
    ).map((r) => r.full_name);
  }

  // ── 使用埋点 ───────────────────────────────────────────────
  metricsEnabled(): boolean {
    return this.getSetting('metrics_disabled') !== '1';
  }

  trackMetrics(events: Metric[]): void {
    if (!this.metricsEnabled()) return;
    recordMetrics(this.db, events);
  }

  insights(days: 7 | 30 = 7) {
    return { enabled: this.metricsEnabled(), ...readInsights(this.db, days) };
  }

  pruneMetrics() { pruneMetrics(this.db); }

  clearMetrics() {
    this.db.exec('DELETE FROM metrics_daily; DELETE FROM view_stats;');
  }

  trackView(view: string): void {
    if (VIEW_NAMES.includes(view)) this.trackMetrics([{ key: `view.${view}` }]);
  }

  viewStats(): { view: string; count: number; lastAt: string }[] {
    const rows = this.db
      .prepare('SELECT view, count, last_at FROM view_stats ORDER BY count DESC')
      .all() as unknown as { view: string; count: number; last_at: string }[];
    return rows.map((r) => ({ view: r.view, count: r.count, lastAt: r.last_at }));
  }

  // ── 技术雷达：把历史解析变成可检索的资产 ─────────────────────
  /**
   * 每个仓库取最新一份解析结论。
   * 之前这些结论只存在于「再点开一次那个仓库」这一条路径上，
   * 解析 35 个项目花的钱，等于花完就散。
   */
  listAnalyses(opts: { q?: string; label?: string; sort?: 'recent' | 'stars' } = {}): AnalysisRow[] {
    const rows = this.db
      .prepare(
        `SELECT r.full_name, b.brief_json, b.prompt_version, b.created_at, b.confidence, b.model,
                b.tokens_in, b.tokens_out
         FROM repos r
         JOIN briefs b ON b.id = (SELECT MAX(id) FROM briefs b2 WHERE b2.repo_id = r.id)
         ORDER BY b.created_at DESC`,
      )
      .all() as unknown as {
      full_name: string;
      brief_json: string;
      prompt_version: string;
      created_at: string;
      confidence: number | null;
      model: string | null;
      tokens_in: number | null;
      tokens_out: number | null;
    }[];

    const out: AnalysisRow[] = [];
    for (const row of rows) {
      let brief: {
        content?: {
          identity?: { oneLiner?: string; kind?: string; summary?: string };
          verdict?: { label?: string; reason?: string };
        };
      };
      try {
        brief = JSON.parse(row.brief_json);
      } catch {
        continue;
      }
      const c = brief.content;
      if (!c?.identity?.oneLiner || !c.verdict?.label) continue;

      out.push({
        fullName: row.full_name,
        oneLiner: c.identity.oneLiner,
        summary: c.identity.summary ?? null,
        kind: c.identity.kind ?? null,
        label: c.verdict.label,
        reason: c.verdict.reason ?? null,
        analyzedAt: row.created_at,
        promptVersion: row.prompt_version,
        confidence: row.confidence,
        tokens: (row.tokens_in ?? 0) + (row.tokens_out ?? 0),
      });
    }

    const q = opts.q?.trim().toLowerCase() ?? '';
    const filtered = q
      ? out.filter(
          (a) =>
            a.fullName.toLowerCase().includes(q) ||
            a.oneLiner.toLowerCase().includes(q) ||
            (a.summary ?? '').toLowerCase().includes(q) ||
            (a.reason ?? '').toLowerCase().includes(q),
        )
      : out;

    const labeled = opts.label ? filtered.filter((a) => a.label === opts.label) : filtered;

    if (opts.sort === 'stars') {
      return labeled; // 星数不在 brief 里，交给调用方按需排序
    }
    return labeled.sort((a, b) => Date.parse(b.analyzedAt) - Date.parse(a.analyzedAt));
  }

  // ── 备份 ───────────────────────────────────────────────────
  /** VACUUM INTO 生成一致性快照：比复制文件安全（WAL 模式下直接 cp 可能拿到半写状态）。 */
  vacuumInto(target: string): void {
    this.db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  }

  // ── 保留策略：降采样 + 清理 ─────────────────────────────────
  /**
   * 榜单明细保 N 天，超出部分先按天聚合再删除。
   * 降采样而不是直接删：长期趋势（某仓 30 天轨迹）仍然查得到，只是丢了精确到批次的粒度。
   */
  rollupAndPruneTrend(keepDays: number): { rolledUp: number; deleted: number } {
    const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString();

    const inserted = this.db
      .prepare(
        `INSERT INTO trend_daily_rollup (day, period, language, full_name, best_rank, appearances, last_stars_period)
         SELECT substr(taken_at,1,10), period, language, full_name, MIN(rank), COUNT(*), MAX(stars_period)
         FROM trend_snapshots WHERE taken_at < ?
         GROUP BY substr(taken_at,1,10), period, language, full_name
         ON CONFLICT(day, period, language, full_name) DO UPDATE SET
           best_rank = MIN(trend_daily_rollup.best_rank, excluded.best_rank),
           appearances = trend_daily_rollup.appearances + excluded.appearances,
           last_stars_period = COALESCE(excluded.last_stars_period, trend_daily_rollup.last_stars_period)`,
      )
      .run(cutoff);

    const deleted = this.db.prepare('DELETE FROM trend_snapshots WHERE taken_at < ?').run(cutoff);
    return { rolledUp: Number(inserted.changes ?? 0), deleted: Number(deleted.changes ?? 0) };
  }

  pruneExpiredFetchCache(ttlMs: number): number {
    const cutoff = new Date(Date.now() - ttlMs).toISOString();
    return Number(this.db.prepare('DELETE FROM fetch_cache WHERE fetched_at < ?').run(cutoff).changes ?? 0);
  }

  pruneOldNotifications(days: number): number {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    return Number(
      this.db.prepare('DELETE FROM notifications WHERE read_at IS NOT NULL AND created_at < ?').run(cutoff)
        .changes ?? 0,
    );
  }

  /**
   * 不再关注的仓库，删掉它的巡检基线。
   * 不删的话：重新关注时会继承一个很旧的基线，可能一口气补发一批过期 release 通知。
   */
  dropWatchIfUnwatched(fullName: string): boolean {
    const still =
      this.db.prepare('SELECT 1 FROM stars WHERE full_name = ? UNION SELECT 1 FROM bookmarks WHERE full_name = ?').get(fullName, fullName) as
        | unknown
        | undefined;
    if (still) return false;
    const res = this.db.prepare('DELETE FROM watch_repos WHERE full_name = ?').run(fullName);
    return Number(res.changes ?? 0) > 0;
  }

  /** 兜底：清理所有已不在关注列表里的基线（历史遗留孤儿）。 */
  pruneOrphanWatchRepos(): number {
    const res = this.db
      .prepare(
        `DELETE FROM watch_repos WHERE full_name NOT IN (
           SELECT full_name FROM stars UNION SELECT full_name FROM bookmarks
         )`,
      )
      .run();
    return Number(res.changes ?? 0);
  }

  /** 每仓只保留最近 N 个 prompt 版本的解析结果。 */
  pruneOldBriefs(keepPerRepo: number): number {
    const sql = `
      DELETE FROM briefs
      WHERE id NOT IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY repo_id ORDER BY id DESC) AS rn
          FROM briefs
        ) WHERE rn <= ?
      )`;
    return Number(this.db.prepare(sql).run(keepPerRepo).changes ?? 0);
  }

  /** 设置页「存储」区块用：各表行数。 */
  storageStats(): { table: string; rows: number }[] {
    const tables = [
      'repos', 'briefs', 'readmes', 'readme_digests', 'readme_translations',
      'trend_snapshots', 'trend_daily_rollup', 'notifications', 'stars', 'bookmarks',
      'watch_repos', 'taglines', 'usage', 'snapshots', 'fetch_cache', 'star_actions', 'metrics_daily',
    ];
    return tables.map((table) => {
      try {
        const row = this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
        return { table, rows: row.n };
      } catch {
        return { table, rows: 0 };
      }
    });
  }

  getCurated<T>(kind: string, maxAgeMs: number): { items: T[]; fetchedAt: string } | null {
    const row = this.db.prepare('SELECT payload_json, fetched_at FROM curated WHERE kind = ?').get(kind) as
      | { payload_json: string; fetched_at: string }
      | undefined;
    if (!row) return null;
    const age = Date.now() - Date.parse(row.fetched_at);
    if (!Number.isFinite(age) || age >= maxAgeMs) return null;
    try {
      return { items: JSON.parse(row.payload_json) as T[], fetchedAt: row.fetched_at };
    } catch {
      return null;
    }
  }

  setCurated(kind: string, items: unknown): void {
    this.db
      .prepare(
        `INSERT INTO curated (kind, payload_json, fetched_at) VALUES (?, ?, ?)
         ON CONFLICT(kind) DO UPDATE SET payload_json = excluded.payload_json, fetched_at = excluded.fetched_at`,
      )
      .run(kind, JSON.stringify(items), new Date().toISOString());
  }

  /** 你标星仓库里出现最多的话题——比 GitHub 的通用推荐更贴你。 */
  topicFrequency(limit = 12): { topic: string; count: number }[] {
    const rows = this.db.prepare('SELECT topics_json FROM stars WHERE topics_json IS NOT NULL').all() as unknown as {
      topics_json: string;
    }[];
    const counts = new Map<string, number>();
    for (const row of rows) {
      for (const t of safeParseArray(row.topics_json)) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, limit);
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string | null): void {
    if (value === null || value === '') {
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, new Date().toISOString());
  }

  allSettings(): Record<string, string> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as unknown as { key: string; value: string }[];
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  recordUsage(task: string, model: string | null, tokensIn: number, tokensOut: number): void {
    if (!tokensIn && !tokensOut) return;
    this.db
      .prepare('INSERT INTO usage (at, task, model, tokens_in, tokens_out) VALUES (?, ?, ?, ?, ?)')
      .run(new Date().toISOString(), task, model, tokensIn, tokensOut);
  }

  /** 用量汇总：总量、今日、按任务、按模型。 */
  usageSummary(days = 30):
    | {
        total: { calls: number; tokensIn: number; tokensOut: number; tokens: number };
        today: { calls: number; tokens: number };
        byTask: { task: string; calls: number; tokens: number }[];
        byModel: { model: string; calls: number; tokens: number }[];
        byDay: { day: string; tokens: number }[];
      }
    | null {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const agg = (where: string, param?: string) => {
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS calls, COALESCE(SUM(tokens_in),0) AS tin, COALESCE(SUM(tokens_out),0) AS tout
           FROM usage WHERE ${where}`,
        )
        .get(...(param ? [param] : [])) as { calls: number; tin: number; tout: number };
      return { calls: row.calls, tokensIn: row.tin, tokensOut: row.tout, tokens: row.tin + row.tout };
    };

    const total = agg('at >= ?', since);
    const today = agg('at >= ?', todayStart.toISOString());

    const byTask = (
      this.db
        .prepare(
          `SELECT task, COUNT(*) AS calls, COALESCE(SUM(tokens_in+tokens_out),0) AS tokens
           FROM usage WHERE at >= ? GROUP BY task ORDER BY tokens DESC`,
        )
        .all(since) as unknown as { task: string; calls: number; tokens: number }[]
    );

    const byModel = (
      this.db
        .prepare(
          `SELECT COALESCE(model,'(未知)') AS model, COUNT(*) AS calls, COALESCE(SUM(tokens_in+tokens_out),0) AS tokens
           FROM usage WHERE at >= ? GROUP BY model ORDER BY tokens DESC`,
        )
        .all(since) as unknown as { model: string; calls: number; tokens: number }[]
    );

    const byDay = (
      this.db
        .prepare(
          `SELECT substr(at,1,10) AS day, COALESCE(SUM(tokens_in+tokens_out),0) AS tokens
           FROM usage WHERE at >= ? GROUP BY day ORDER BY day ASC`,
        )
        .all(since) as unknown as { day: string; tokens: number }[]
    );

    return {
      total,
      today: { calls: today.calls, tokens: today.tokens },
      byTask,
      byModel,
      byDay,
    };
  }

  countBookmarks(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM bookmarks').get() as { n: number };
    return row.n;
  }

  countStars(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM stars').get() as { n: number };
    return row.n;
  }

  isStarred(fullName: string): boolean {
    const row = this.db.prepare('SELECT 1 AS x FROM stars WHERE full_name = ?').get(fullName);
    return row !== undefined;
  }

  recordStarAction(action: 'star' | 'unstar', fullName: string, ok: boolean, note?: string): void {
    this.db
      .prepare('INSERT INTO star_actions (at, action, full_name, ok, note) VALUES (?, ?, ?, ?, ?)')
      .run(new Date().toISOString(), action, fullName, ok ? 1 : 0, note ?? null);
  }

  recentStarActions(limit = 20): { at: string; action: string; full_name: string; ok: number; note: string | null }[] {
    return this.db
      .prepare('SELECT at, action, full_name, ok, note FROM star_actions ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as { at: string; action: string; full_name: string; ok: number; note: string | null }[];
  }

  getTagline(fullName: string, srcHash: string): string | null {
    const row = this.db
      .prepare('SELECT text FROM taglines WHERE full_name = ? AND src_hash = ?')
      .get(fullName, srcHash) as { text: string } | undefined;
    return row?.text ?? null;
  }

  putTagline(fullName: string, srcHash: string, text: string, model: string | null): void {
    this.db
      .prepare(
        `INSERT INTO taglines (full_name, src_hash, text, model, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(full_name) DO UPDATE SET
           src_hash = excluded.src_hash, text = excluded.text,
           model = excluded.model, created_at = excluded.created_at`,
      )
      .run(fullName, srcHash, text, model, new Date().toISOString());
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

  getTranslation(repoId: number, blobSha: string, promptVersion: string): { text: string; model: string | null } | null {
    const row = this.db
      .prepare(
        'SELECT text, model FROM readme_translations WHERE repo_id = ? AND readme_blob_sha = ? AND prompt_version = ? LIMIT 1',
      )
      .get(repoId, blobSha, promptVersion) as { text: string; model: string | null } | undefined;
    return row ?? null;
  }

  saveTranslation(repoId: number, blobSha: string, promptVersion: string, text: string, model: string | null): void {
    this.db
      .prepare(
        `INSERT INTO readme_translations (repo_id, readme_blob_sha, prompt_version, text, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(repo_id, readme_blob_sha, prompt_version) DO UPDATE SET
           text = excluded.text, model = excluded.model, created_at = excluded.created_at`,
      )
      .run(repoId, blobSha, promptVersion, text, model, new Date().toISOString());
  }

  findReadmeDigest(repoId: number, blobSha: string, promptVersion: string): unknown | null {
    const row = this.db
      .prepare(
        'SELECT digest_json FROM readme_digests WHERE repo_id = ? AND readme_blob_sha = ? AND prompt_version = ? LIMIT 1',
      )
      .get(repoId, blobSha, promptVersion) as { digest_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.digest_json);
    } catch {
      return null;
    }
  }

  saveReadmeDigest(repoId: number, blobSha: string, promptVersion: string, digest: unknown): void {
    this.db
      .prepare(
        `INSERT INTO readme_digests (repo_id, readme_blob_sha, prompt_version, digest_json, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(repo_id, readme_blob_sha, prompt_version) DO UPDATE SET
           digest_json = excluded.digest_json, created_at = excluded.created_at`,
      )
      .run(repoId, blobSha, promptVersion, JSON.stringify(digest), new Date().toISOString());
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
