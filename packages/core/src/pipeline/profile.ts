/**
 * 构建客观档案 profile。零 LLM、零判断，只做搬运与算术。
 *
 * 配额意识：必需调用 2 次（repo + readme），根目录清单 1 次，其余（参与度/发版/贡献者）
 * 全部可失败可缺席。匿名 60 次/小时下这样一次解析约 6 次，够跑十来个仓库。
 */
import type { GhClient } from '../github/client.ts';
import type { ResolvedTarget } from '../github/resolve.ts';
import { assessBusFactor, assessLicense } from '../rules/license.ts';
import {
  commitPerWeek90,
  commitPerWeekFromCount,
  releaseCadenceDays,
  starsPerDay30,
} from '../health/compute.ts';
import { detectReadmeLang } from '../normalize/readme.ts';
import type { Facts, Health, Profile, ReadmeLang, Release } from '../types/domain.ts';

const MANIFEST_PRIORITY = [
  'package.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'requirements.txt',
  'composer.json',
  'Gemfile',
  'pom.xml',
  'build.gradle',
  'Dockerfile',
];

const ZH_README_RE = /^readme[.\-_]?(zh|cn|zh[-_]?cn|zh[-_]?hans|chinese)/i;

export interface ProfileBuildResult {
  profile: Profile;
  readme: { path: string; text: string; lang: ReadmeLang } | null;
  /** 仅记录中文译本的路径，不再抓正文——分析统一针对主 README。 */
  zhReadmePath: string | null;
  /** 可选的 manifest 路径（按优先级），由解析阶段按需拉取，避免跳过时浪费配额。 */
  manifestCandidates: string[];
  notes: string[];
}

export async function buildProfile(
  client: GhClient,
  target: ResolvedTarget,
): Promise<ProfileBuildResult> {
  const notes: string[] = [];

  const repo = await client.getRepo(target.owner, target.name);
  const fullName = repo.full_name;
  const branch = repo.default_branch || 'main';

  const [readme, rootEntries, participation, releases, contributors] = await Promise.all([
    client.getReadme(target.owner, target.name),
    client.getRootContents(target.owner, target.name, branch),
    client.getParticipation(target.owner, target.name),
    client.getReleases(target.owner, target.name, 5),
    client.getContributorCount(target.owner, target.name),
  ]);

  const entries = rootEntries ?? [];
  if (rootEntries === null) notes.push('根目录清单获取失败，manifest 与中文 README 检测已跳过');

  const zhEntry = entries.find((e) => e.type === 'file' && (ZH_README_RE.test(e.name) || /中文/.test(e.name)));
  const manifestCandidates = MANIFEST_PRIORITY.filter((name) => entries.some((e) => e.name === name));

  // 提交频率：优先用官方参与度统计，失败才退回「数 90 天内提交」
  let perWeek: number | null = commitmentFromParticipation(participation);
  let participationAvailable = perWeek !== null;
  if (perWeek === null) {
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const count = await client.countCommitsSince(target.owner, target.name, since);
    perWeek = commitPerWeekFromCount(count);
    participationAvailable = false;
    if (perWeek === null) {
      perWeek = 0;
      notes.push('提交活跃度无法获取，commitPerWeek90 置 0（不代表无提交）');
    } else {
      notes.push('参与度统计不可用，提交频率由 90 天内提交数折算（上限 100，可能低估）');
    }
  }

  const releaseList: Release[] = (releases ?? [])
    .filter((r) => !r.draft && r.published_at !== null)
    .map((r) => ({
      tag: r.tag_name,
      publishedAt: r.published_at as string,
      assets: [
        ...(r.assets ?? [])
          .filter((a) => a.browser_download_url)
          .map((a) => ({
            name: a.name,
            sizeKb: a.size ? Math.max(1, Math.round(a.size / 1024)) : null,
            downloadUrl: a.browser_download_url,
          })),
        // 很多仓库不发预编译产物，只提供源码包。用 github.com/archive 而不是 api.github.com，
        // 后者匿名访问会 302 到 codeload，浏览器直接点会显得莫名奇妙。
        {
          name: '源码 (.zip)',
          sizeKb: null,
          downloadUrl: `https://github.com/${fullName}/archive/refs/tags/${r.tag_name}.zip`,
        },
        {
          name: '源码 (.tar.gz)',
          sizeKb: null,
          downloadUrl: `https://github.com/${fullName}/archive/refs/tags/${r.tag_name}.tar.gz`,
        },
      ].slice(0, 12),
    }));

  const bus = assessBusFactor(contributors, perWeek);
  const license = assessLicense(repo.license?.spdx_id ?? null);

  const health: Health = {
    stars: repo.stargazers_count,
    forks: repo.forks_count,
    watchers: repo.subscribers_count ?? null,
    openIssues: repo.open_issues_count,
    contributors: contributors ?? null,
    createdAt: repo.created_at,
    pushedAt: repo.pushed_at,
    commitPerWeek90: perWeek,
    participationAvailable,
    starsPerDay30: null, // 由 run() 依据历史快照回填，这里不做估算
    releaseCadenceDays: releaseCadenceDays(releaseList),
    latestReleaseAt: releaseList[0]?.publishedAt ?? null,
    busFactorRisk: bus.busFactorRisk,
    busFactorNote: bus.note,
  };

  const facts: Facts = {
    description: repo.description,
    topics: repo.topics ?? [],
    homepage: repo.homepage,
    language: repo.language,
    sizeKb: repo.size,
    releases: releaseList,
  };

  let readmeInfo: ProfileBuildResult['readme'] = null;
  let zhReadmePath: string | null = null;
  let readmeBlobSha: string | null = null;
  let readmePath: string | null = null;
  let readmeBytes = 0;
  let readmeLang: ReadmeLang = 'none';

  if (readme) {
    const text = Buffer.from(readme.content, 'base64').toString('utf8');
    readmeBytes = Buffer.byteLength(text, 'utf8');
    readmeLang = detectReadmeLang(readme.path, text);
    readmePath = readme.path;
    readmeBlobSha = readme.sha;
    readmeInfo = { path: readme.path, text, lang: readmeLang };
  } else {
    notes.push('仓库没有 README，无法生成解析结论');
  }

  if (zhEntry) {
    zhReadmePath = zhEntry.path;
    if (readmeLang !== 'zh') {
      // 社区译文常滞后于原文。既然现在一律解析主 README，这里只需提示译本存在，
      // 不必也不该把用户引向可能过期的中文版。
      notes.push(`另有中文译本 ${zhEntry.path}，可能滞后于主 README`);
    }
  }

  const profile: Profile = {
    schemaVersion: 'profile/1',
    subject: {
      fullName,
      owner: repo.owner.login,
      name: repo.name,
      defaultBranch: branch,
      headSha: (await client.getHeadSha(target.owner, target.name, branch)) ?? '',
      readmeBlobSha,
      htmlUrl: repo.html_url,
      archived: repo.archived,
      isFork: repo.fork,
      pushedAt: repo.pushed_at,
    },
    fetchedAt: new Date().toISOString(),
    quality: {
      readmeBytes,
      readmePath,
      readmeLang,
      hasZhReadme: zhEntry !== undefined,
      zhReadmePath: zhEntry?.path ?? null,
      manifestFiles: manifestCandidates,
      topLevelFileCount: entries.length,
    },
    health,
    license,
    facts,
  };

  return { profile, readme: readmeInfo, zhReadmePath, manifestCandidates, notes };
}

function commitmentFromParticipation(participation: number[] | null): number | null {
  return commitPerWeek90(participation);
}

