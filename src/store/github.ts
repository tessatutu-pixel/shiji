/**
 * 把一个文件读写到用户自己的 GitHub 私有仓库（Contents API）。
 *
 * 同步只用到三个请求：查看仓库、读文件、写文件。写入时带上读到的版本号（sha），
 * 如果这期间另一台设备已经写过，GitHub 会拒绝，调用方重新读取、合并后再写。
 * 每次写入是一次提交，所以仓库里自带全部历史版本。
 */

export interface GitHubTarget {
  /** `用户名/仓库名` */
  repo: string;
  token: string;
  /** 仓库内的文件路径。 */
  path: string;
  /** 接口地址，默认 https://api.github.com。 */
  api?: string;
}

export type SyncErrorKind =
  /** 令牌无效、过期或权限不够 */
  | 'auth'
  /** 仓库不存在或令牌看不到它 */
  | 'not-found'
  /** 仓库是公开的 */
  | 'public'
  /** 写入时发现文件已被别的设备更新 */
  | 'conflict'
  /** 网络不通 */
  | 'network'
  /** 请求太频繁 */
  | 'rate'
  /** 仓库里的文件不是时迹的数据 */
  | 'format'
  | 'server';

export class SyncError extends Error {
  constructor(
    readonly kind: SyncErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'SyncError';
  }
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_API = 'https://api.github.com';

const REPO_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;

/** 接受 `用户名/仓库名`，也接受直接粘贴的仓库网址。格式不对时返回 null。 */
export function normalizeRepo(input: string): string | null {
  const repo = input
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  return REPO_PATTERN.test(repo) ? repo : null;
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(base64: string): string {
  const binary = atob(base64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function call(target: GitHubTarget, fetchImpl: Fetch, path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(`${target.api ?? DEFAULT_API}${path}`, {
      ...init,
      // GitHub 的响应带有 60 秒的缓存期；同步需要每次都拿到最新内容。
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${target.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } catch {
    throw new SyncError('network', '现在连不上 GitHub，稍后会自动重试');
  }
  if (response.status === 401) throw new SyncError('auth', '访问令牌无效或已过期');
  if (response.status === 403 || response.status === 429) {
    if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') throw new SyncError('rate', 'GitHub 暂时限制了请求频率，稍后会自动重试');
    throw new SyncError('auth', '访问令牌没有读写这个仓库的权限（需要 Contents: Read and write）');
  }
  if (response.status >= 500) throw new SyncError('server', `GitHub 暂时不可用（${response.status}），稍后会自动重试`);
  return response;
}

const repoPath = (target: GitHubTarget) => `/repos/${target.repo}`;
const filePath = (target: GitHubTarget) => `${repoPath(target)}/contents/${target.path.split('/').map(encodeURIComponent).join('/')}`;

/** 确认仓库存在、令牌能访问，并且是私有仓库。 */
export async function checkRepo(target: GitHubTarget, fetchImpl: Fetch = fetch): Promise<void> {
  const response = await call(target, fetchImpl, repoPath(target));
  if (response.status === 404) throw new SyncError('not-found', '找不到这个仓库，或访问令牌没有被授权访问它');
  if (!response.ok) throw new SyncError('server', `GitHub 返回了意外的结果（${response.status}）`);
  const info = (await response.json()) as { private?: boolean };
  if (info.private !== true) throw new SyncError('public', '这个仓库是公开的，放进去的数据所有人都能看到。请换成私有仓库');
}

export interface RemoteFile {
  text: string;
  /** 文件当前的版本号，写入时带回去。 */
  sha: string;
  /** 这次响应的标识；下次读取时带上它，内容没变就不必再下载。 */
  etag?: string;
}

/**
 * 读取文件；文件还不存在时返回 null。
 * 给出上次读取得到的 etag 时，如果文件此后没有变化，返回 'unchanged'（不下载内容）。
 */
export async function readFile(target: GitHubTarget, fetchImpl: Fetch = fetch, etag?: string): Promise<RemoteFile | null | 'unchanged'> {
  const response = await call(target, fetchImpl, filePath(target), etag ? { headers: { 'If-None-Match': etag } } : {});
  if (response.status === 304) return 'unchanged';
  // 文件不存在、仓库还是空的，都是 404；仓库本身有没有问题由写入时的结果判断。
  if (response.status === 404) return null;
  if (!response.ok) throw new SyncError('server', `GitHub 返回了意外的结果（${response.status}）`);
  const info = (await response.json()) as { sha?: string; size?: number; content?: string; encoding?: string; type?: string };
  if (Array.isArray(info) || info.type !== 'file' || typeof info.sha !== 'string') throw new SyncError('format', '仓库里的同步文件位置被一个文件夹占用了');
  const newEtag = response.headers.get('etag') ?? undefined;
  if (info.encoding === 'base64' && typeof info.content === 'string') return { text: fromBase64(info.content), sha: info.sha, etag: newEtag };
  if (!info.size) return { text: '', sha: info.sha, etag: newEtag };
  // 超过 1 MB 的文件不随这个接口返回内容，改从 blob 接口读取。
  const blob = await call(target, fetchImpl, `${repoPath(target)}/git/blobs/${info.sha}`);
  if (!blob.ok) throw new SyncError('server', `GitHub 返回了意外的结果（${blob.status}）`);
  const data = (await blob.json()) as { content?: string; encoding?: string };
  if (data.encoding !== 'base64' || typeof data.content !== 'string') throw new SyncError('server', 'GitHub 返回的文件内容无法读取');
  return { text: fromBase64(data.content), sha: info.sha, etag: newEtag };
}

/**
 * 写入文件。sha 是上次读到的版本号（文件还不存在时为 null）。
 * 文件已被别的设备更新时抛出 kind 为 conflict 的错误。
 */
export async function writeFile(target: GitHubTarget, text: string, sha: string | null, message: string, fetchImpl: Fetch = fetch): Promise<{ sha: string }> {
  const response = await call(target, fetchImpl, filePath(target), {
    method: 'PUT',
    body: JSON.stringify({ message, content: toBase64(text), ...(sha ? { sha } : {}) }),
  });
  // 409：版本号对不上；422：文件已存在但没带版本号（另一台设备刚刚创建了它）。
  if (response.status === 409 || response.status === 422) throw new SyncError('conflict', '同步文件刚被另一台设备更新');
  if (response.status === 404) throw new SyncError('not-found', '找不到这个仓库，或访问令牌没有被授权访问它');
  if (!response.ok) throw new SyncError('server', `GitHub 返回了意外的结果（${response.status}）`);
  const result = (await response.json()) as { content?: { sha?: string } };
  if (typeof result.content?.sha !== 'string') throw new SyncError('server', 'GitHub 没有返回写入后的版本号');
  return { sha: result.content.sha };
}
