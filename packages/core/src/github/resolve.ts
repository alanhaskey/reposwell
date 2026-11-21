/**
 * 目标解析。刻意不接受「关键词自动猜第一个结果」——错解析比不解析更伤信任。
 */

export interface ResolvedTarget {
  owner: string;
  name: string;
}

const OWNER_REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/;

export function resolveTarget(raw: string): ResolvedTarget {
  const input = raw.trim();
  if (input === '') throw new Error('目标为空');

  // https://github.com/owner/repo(/tree/main/...) 以及裸 github.com 写法
  const urlMatch = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s?#]+)/i.exec(input);
  if (urlMatch?.[1] && urlMatch[2]) {
    const name = urlMatch[2].replace(/\.git$/i, '');
    return assertPair(urlMatch[1], name);
  }

  const pair = OWNER_REPO.exec(input);
  if (pair?.[1] && pair[2]) return assertPair(pair[1], pair[2]);

  throw new Error(
    `无法识别目标：${input}\n支持 owner/repo 或 https://github.com/owner/repo。关键词搜索尚未实现，不做自动猜测。`,
  );
}

function assertPair(owner: string, name: string): ResolvedTarget {
  if (!OWNER_REPO.test(`${owner}/${name}`)) throw new Error(`非法的 owner/repo：${owner}/${name}`);
  return { owner, name };
}
