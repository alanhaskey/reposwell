/**
 * 编排入口。决策顺序刻意如此：
 *
 *   profile 先成 → 再判断要不要解析
 *
 * 这样即使 LLM 挂了、或用户选择跳过，也总能立刻给出一个可用视图。
 * 反过来（先解析再兜底）会让"没有结论"变成空白页，违反降级矩阵。
 */
import { GhClient } from '../github/client.ts';
import { resolveTarget } from '../github/resolve.ts';
import { Store } from '../db/store.ts';
import { buildProfile, type ProfileBuildResult } from './profile.ts';
import { analyze } from './analyze.ts';
import { PROMPT_VERSION } from '../validate/contracts.ts';
import { DEFAULT_DB_PATH, DEFAULT_FETCH_TTL_MS } from '../config.ts';
import { extractImages, prepareReadmeMarkdown, readmeBaseUrl } from '../github/images.ts';
import { analyzeReadme, README_PROMPT_VERSION } from './readme-digest.ts';
import type { LlmProvider } from '../llm/provider.ts';
import type { Profile, ReadmeView, RepoView } from '../types/domain.ts';

/** 管线阶段。前端用它显示真实进度，而不是靠定时器假装。 */
export type RunStage = 'resolve' | 'fetch' | 'profile' | 'skip' | 'cache' | 'analyze' | 'done';

export interface RunOptions {
  dbPath?: string;
  token?: string | undefined;
  llm?: LlmProvider | null;
  /** 需要 profile 才能构造的 provider（如离线 mock）。优先于 llm。 */
  llmFactory?: (profile: Profile) => LlmProvider | null;
  /** 跳过抓取、判断和导读的缓存读取，用新结果更新缓存。 */
  force?: boolean;
  /** 兼容旧调用方：等价于 force。 */
  noCache?: boolean;
  /** 抓取结果缓存有效期；0 表示不缓存。默认 30 分钟。 */
  fetchTtlMs?: number;
  now?: number;
  /** 阶段回调。任何阶段抛错都不应影响主流程。 */
  onStage?: (stage: RunStage) => void;
  /**
   * 半成品回调：抓取 + 客观指标就绪、模型还没跑时先交付一次。
   * 前端据此先把「这是什么」和文件/发布画出来，模型结果随后补充，
   * 而不是让用户对着骨架屏等十几秒。
   */
  onPartial?: (view: RepoView) => void;
}

export async function run(input: string, opts: RunOptions = {}): Promise<RepoView> {
  const emit = (stage: RunStage) => {
    try {
      opts.onStage?.(stage);
    } catch {
      // 观察者出错不能拖垮解析本身
    }
  };

  emit('resolve');
  const target = resolveTarget(input);
  const client = new GhClient({ token: opts.token });
  const store = new Store(opts.dbPath ?? DEFAULT_DB_PATH);

  const refresh = opts.force || opts.noCache;
  const ttlMs = opts.fetchTtlMs ?? DEFAULT_FETCH_TTL_MS;

  try {
    // 先查整份抓取缓存。命中时一次 GitHub 请求都不发——这是把重复浏览的成本清零的关键，
    // 也是日后批量抓 Trending 时不被配额卡死的必要条件。
    const wantedName = `${target.owner}/${target.name}`;
    const knownId = store.repoIdByName(wantedName);
    const cached = knownId !== null && !refresh ? store.getFetchCache(knownId, ttlMs) : null;

    let built: ProfileBuildResult;
    let repoId: number;

    if (cached) {
      emit('cache');
      built = cached.payload as ProfileBuildResult;
      repoId = knownId as number;
    } else {
      emit('fetch');
      built = await buildProfile(client, target);
      repoId = store.touchRepo(built.profile);
      store.putFetchCache(repoId, built.profile.subject.headSha, built);
    }

    emit('profile');
    const notes = [...built.notes];
    const profile = built.profile;

    // 星标增速依赖历史快照，必须在上一次快照被覆盖前算好
    const prior = store.priorSnapshot(repoId, 30);
    if (prior) {
      const days = (Date.now() - Date.parse(prior.takenAt)) / 86_400_000;
      const rate = Number(((profile.health.stars - prior.stars) / days).toFixed(2));
      profile.health.starsPerDay30 = Number.isFinite(rate) ? rate : null;
    }
    store.recordSnapshot(repoId, profile.health.stars);

    if (built.readme) {
      store.saveReadme(
        repoId,
        built.readme.path,
        profile.subject.readmeBlobSha ?? `${built.readme.path}:${built.readme.text.length}`,
        built.readme.lang,
        profile.quality.readmeBytes,
      );
    }

    // README 一律以「主 README」为准来展示与分析：
    // 导读里的章节标题必须能对上原文，否则中文译本 + 英文标题会互相打架。
    const baseUrl = readmeBaseUrl(
      profile.subject.owner ?? target.owner,
      profile.subject.name ?? target.name,
      profile.subject.headSha || profile.subject.defaultBranch,
      built.readme?.path ?? 'README.md',
    );

    let readme: ReadmeView | null = null;
    if (built.readme) {
      // 先归一化（HTML img → markdown、相对路径 → 绝对），再同时供渲染与图集使用
      const normalized = prepareReadmeMarkdown(built.readme.text, baseUrl);
      readme = {
        path: built.readme.path,
        text: normalized,
        lang: built.readme.lang,
        baseUrl,
        images: extractImages(normalized, baseUrl),
        digest: null,
      };
    }
    const base = {
      profile,
      readme,
      notes,
      starred: store.isStarred(profile.subject.fullName),
      bookmarked: store.isBookmarked(profile.subject.fullName),
    };

    // 先把「抓到的部分」交付出去。观察者出错不能影响后续解析。
    try {
      opts.onPartial?.({ ...base, brief: null, skipReason: null, partial: true });
    } catch {
      // 忽略
    }

    const provider = opts.llmFactory ? opts.llmFactory(profile) : (opts.llm ?? null);
    if (!provider) {
      emit('done');
      return { ...base, brief: null, skipReason: 'no_llm' };
    }

    const blobSha = profile.subject.readmeBlobSha;

    // 两份缓存各自独立：brief 只依赖 README 内容，导读只依赖章节结构，
    // 它们可以分别失效、分别命中。
    const cachedBrief =
      !refresh
        ? store.findReusableBrief(repoId, profile.subject.headSha, blobSha, PROMPT_VERSION)
        : null;
    const cachedDigest =
      !refresh && blobSha && readme
        ? store.findReadmeDigest(repoId, blobSha, README_PROMPT_VERSION)
        : null;

    if (cachedBrief) {
      cachedBrief.brief.provenance.cacheHit = true;
      cachedBrief.brief.provenance.cacheKey = cachedBrief.cacheKey;
    }
    if (cachedDigest && readme) {
      readme.digest = cachedDigest as ReadmeView['digest'];
    }

    if (cachedBrief) emit('cache');

    // 必须在 jobs 之前声明：闭包里要赋值给它，晚于 await 声明会撞 TDZ
    let brief = cachedBrief?.brief ?? null;

    // 只有真需要跑的任务才进并发池；两个任务输入不相交，可并行
    const jobs: Promise<void>[] = [];

    if (!cachedBrief && readme) {
      jobs.push(
        analyze(profile, built.readme!, {
          provider,
          client,
          target,
          manifestCandidates: built.manifestCandidates,
        }).then((outcome) => {
          notes.push(...outcome.issues);
          if (outcome.brief) {
            brief = outcome.brief;
            store.saveBrief(repoId, profile.subject.headSha, outcome.brief, blobSha, PROMPT_VERSION);
          }
        }),
      );
    }

    if (!cachedDigest && readme && built.readme) {
      jobs.push(
        analyzeReadme(profile, built.readme, { provider }).then((outcome) => {
          notes.push(...outcome.issues);
          if (outcome.digest) {
            readme!.digest = outcome.digest;
            if (blobSha) store.saveReadmeDigest(repoId, blobSha, README_PROMPT_VERSION, outcome.digest);
          }
        }),
      );
    }

    if (jobs.length > 0) {
      emit('analyze');
      await Promise.all(jobs);
    }

    emit('done');
    return { ...base, brief, skipReason: null };
  } finally {
    store.close();
  }
}
