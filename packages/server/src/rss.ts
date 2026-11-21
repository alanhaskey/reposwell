/**
 * RSS 2.0 输出。
 *
 * 为什么是 RSS 而不是先接 IM：自托管工具里 RSS 是零配置、零密钥、任何阅读器都能订阅的通道，
 * 而且天然带历史、可回溯。IM 适配作为 Webhook 的外部中转更合适。
 */
import type { NotificationRow } from '@ga/core';

const KIND_LABEL: Record<string, string> = {
  new_entrant: '新进榜',
  surge: '涨幅异常',
};

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface RssOptions {
  title: string;
  link: string;
  selfUrl: string;
  description: string;
}

export function buildRss(items: readonly NotificationRow[], opts: RssOptions): string {
  const entries = items
    .map((item) => {
      const label = KIND_LABEL[item.kind] ?? item.kind;
      const title = `【${label} #${item.rank ?? '?'}】${item.full_name}`;
      const repoUrl = `https://github.com/${item.full_name}`;
      const detail = [
        item.tagline ?? '',
        item.stars_period !== null ? `当日新增 ${item.stars_period} star` : '',
        repoUrl,
      ]
        .filter(Boolean)
        .join('\n');

      return `    <item>
      <title>${esc(title)}</title>
      <link>${esc(`${opts.link}?repo=${encodeURIComponent(item.full_name)}`)}</link>
      <guid isPermaLink="false">${esc(`ga:${item.id}`)}</guid>
      <pubDate>${new Date(item.created_at).toUTCString()}</pubDate>
      <description>${esc(detail)}</description>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${esc(opts.title)}</title>
    <link>${esc(opts.link)}</link>
    <description>${esc(opts.description)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${esc(opts.selfUrl)}" rel="self" type="application/rss+xml"/>
${entries}
  </channel>
</rss>
`;
}
