// IPC and session keys are opaque. Only convert them at a presentation or URL boundary.
import { el } from './elements.js';
export const isGitee = (id) => /^gitee:/i.test(id);
export const provider = (id) => (isGitee(id) ? 'gitee' : 'github');
export const platform = (id) => (isGitee(id) ? 'Gitee' : 'GitHub');
export const slug = (id) => id.replace(/^gitee:/i, '');
export const repoLabel = (id) => `${platform(id)} · ${slug(id)}`;
export const badge = (id) => el('span', `platform ${provider(id)}`, platform(id));
export const repoUrl = (id) => `https://${provider(id)}.com/${slug(id)}`;
export const refPath = (repo) =>
  (repo.revision || repo.branch || 'HEAD').split('/').map(encodeURIComponent).join('/');
export const treeUrl = (repo) => repoUrl(repo.name) + (repo.revision ? `/tree/${refPath(repo)}` : '');
export const blobBase = (repo) => `${repoUrl(repo.name)}/blob/${refPath(repo)}/`;
export const fileUrl = (repo, path) => blobBase(repo) + path.split('/').map(encodeURIComponent).join('/');
export function target(raw, source = 'github') {
  const q = raw.trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?(github|gitee)\.com\/([\w.-]+\/[\w.-]+)(?:[/?#].*)?$/i.exec(q);
  const explicit = /^(github|gitee):([\w.-]+\/[\w.-]+)$/i.exec(q);
  const host = (url?.[1] || explicit?.[1] || source).toLowerCase();
  const name = url ? url[2].replace(/\.git$/i, '') : explicit?.[2] || q;
  if (!/^[\w.-]+\/[\w.-]+$/.test(name) || name.split('/').some((s) => s === '.' || s === '..')) return null;
  return host === 'gitee' ? 'gitee:' + name : name;
}
