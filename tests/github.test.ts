import { describe, expect, it } from 'vitest';
import { emptyDatabase } from '../src/domain/db';
import { stampChanges, type SyncState } from '../src/domain/sync';
import type { Database } from '../src/domain/types';
import { SyncError, checkRepo, normalizeRepo, readFile, writeFile, type Fetch, type GitHubTarget } from '../src/store/github';
import { syncOnce } from '../src/store/sync';
import { at, log, names } from './helpers';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** GitHub 返回的 base64 每 60 个字符换一行。 */
const wrapped = (text: string) => Buffer.from(text, 'utf8').toString('base64').replace(/(.{60})/g, '$1\n');

/** 内存里的 GitHub：一个仓库 me/data，行为按 Contents API 的文档实现。 */
function fakeGitHub(options: { isPrivate?: boolean } = {}) {
  const files = new Map<string, { text: string; sha: string }>();
  const calls: Array<{ method: string; path: string; init: RequestInit }> = [];
  let counter = 0;

  const fetchImpl: Fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const method = init.method ?? 'GET';
    calls.push({ method, path: pathname, init });
    if ((init.headers as Record<string, string>).Authorization !== 'Bearer good-token') return json(401, { message: 'Bad credentials' });
    if (!pathname.startsWith('/repos/me/data')) return json(404, { message: 'Not Found' });
    if (pathname === '/repos/me/data') return json(200, { private: options.isPrivate ?? true });

    const blob = pathname.match(/^\/repos\/me\/data\/git\/blobs\/(.+)$/);
    if (blob) {
      const file = [...files.values()].find((f) => f.sha === blob[1]);
      return file ? json(200, { sha: file.sha, encoding: 'base64', content: wrapped(file.text) }) : json(404, { message: 'Not Found' });
    }

    const contents = pathname.match(/^\/repos\/me\/data\/contents\/(.+)$/);
    if (!contents) return json(404, { message: 'Not Found' });
    const path = decodeURIComponent(contents[1]);
    const file = files.get(path);
    if (method === 'GET') {
      if (!file) return json(404, { message: 'Not Found' });
      const etag = `W/"${file.sha}"`;
      if ((init.headers as Record<string, string>)['If-None-Match'] === etag) return new Response(null, { status: 304 });
      const size = Buffer.byteLength(file.text);
      return size > 1_000_000
        ? json(200, { type: 'file', sha: file.sha, size, content: '', encoding: 'none' }, { etag })
        : json(200, { type: 'file', sha: file.sha, size, content: wrapped(file.text), encoding: 'base64' }, { etag });
    }
    if (method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { content: string; sha?: string; message: string };
      if (file && body.sha === undefined) return json(422, { message: '"sha" wasn\'t supplied.' });
      if ((file?.sha ?? undefined) !== body.sha) return json(409, { message: 'does not match' });
      const sha = `sha${++counter}`;
      files.set(path, { text: Buffer.from(body.content, 'base64').toString('utf8'), sha });
      return json(file ? 200 : 201, { content: { sha } });
    }
    return json(405, {});
  };

  return { fetchImpl, files, calls };
}

const target: GitHubTarget = { repo: 'me/data', token: 'good-token', path: 'shiji-data.json' };

describe('仓库名', () => {
  it('接受「用户名/仓库名」和粘贴的网址', () => {
    expect(normalizeRepo(' me/shiji-data ')).toBe('me/shiji-data');
    expect(normalizeRepo('https://github.com/me/shiji-data')).toBe('me/shiji-data');
    expect(normalizeRepo('https://github.com/me/shiji-data.git/')).toBe('me/shiji-data');
  });

  it('拒绝不成形的输入', () => {
    for (const bad of ['', 'shiji-data', 'me/', 'me/a/b', 'me /data', '../x/y', 'me/da ta']) expect(normalizeRepo(bad)).toBeNull();
  });
});

describe('读写仓库里的文件', () => {
  it('文件不存在时读到 null；写入后能原样读回，包括中文和表情', async () => {
    const hub = fakeGitHub();
    expect(await readFile(target, hub.fetchImpl)).toBeNull();
    const text = JSON.stringify({ note: '吃完饭了 🍜，楼下晒太阳', n: 1 });
    const { sha } = await writeFile(target, text, null, '同步', hub.fetchImpl);
    expect(await readFile(target, hub.fetchImpl)).toMatchObject({ text, sha });
  });

  it('带上上次的标识读取：文件没变就不再下载，变了照常返回', async () => {
    const hub = fakeGitHub();
    const first = await writeFile(target, 'one', null, '同步', hub.fetchImpl);
    const read = await readFile(target, hub.fetchImpl);
    if (!read || read === 'unchanged') throw new Error('应当读到文件');
    expect(await readFile(target, hub.fetchImpl, read.etag)).toBe('unchanged');
    await writeFile(target, 'two', first.sha, '同步', hub.fetchImpl);
    expect(await readFile(target, hub.fetchImpl, read.etag)).toMatchObject({ text: 'two' });
  });

  it('带着过期的版本号写入会被拒绝，文件保持不变', async () => {
    const hub = fakeGitHub();
    const first = await writeFile(target, 'one', null, '同步', hub.fetchImpl);
    await writeFile(target, 'two', first.sha, '同步', hub.fetchImpl);
    await expect(writeFile(target, 'three', first.sha, '同步', hub.fetchImpl)).rejects.toMatchObject({ kind: 'conflict' });
    // 以为文件还不存在（另一台设备刚创建了它）
    await expect(writeFile(target, 'three', null, '同步', hub.fetchImpl)).rejects.toMatchObject({ kind: 'conflict' });
    expect(await readFile(target, hub.fetchImpl)).toMatchObject({ text: 'two' });
  });

  it('超过 1 MB 的文件改从 blob 接口读取', async () => {
    const hub = fakeGitHub();
    const text = '时'.repeat(400_000);
    await writeFile(target, text, null, '同步', hub.fetchImpl);
    hub.calls.length = 0;
    expect(await readFile(target, hub.fetchImpl)).toMatchObject({ text });
    expect(hub.calls.map((c) => c.path)).toEqual(['/repos/me/data/contents/shiji-data.json', '/repos/me/data/git/blobs/sha1']);
  });

  it('每个请求都带令牌，并且不使用浏览器缓存', async () => {
    const hub = fakeGitHub();
    await readFile(target, hub.fetchImpl);
    const { init } = hub.calls[0];
    expect(init.cache).toBe('no-store');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer good-token' });
  });
});

describe('出错时给出原因', () => {
  it('令牌无效', async () => {
    const hub = fakeGitHub();
    await expect(readFile({ ...target, token: 'bad' }, hub.fetchImpl)).rejects.toMatchObject({ kind: 'auth' });
    await expect(checkRepo({ ...target, token: 'bad' }, hub.fetchImpl)).rejects.toBeInstanceOf(SyncError);
  });

  it('仓库不存在或令牌看不到它', async () => {
    const hub = fakeGitHub();
    await expect(checkRepo({ ...target, repo: 'me/other' }, hub.fetchImpl)).rejects.toMatchObject({ kind: 'not-found' });
    await expect(writeFile({ ...target, repo: 'me/other' }, 'x', null, '同步', hub.fetchImpl)).rejects.toMatchObject({ kind: 'not-found' });
  });

  it('拒绝连接到公开仓库', async () => {
    await expect(checkRepo(target, fakeGitHub({ isPrivate: false }).fetchImpl)).rejects.toMatchObject({ kind: 'public' });
    await expect(checkRepo(target, fakeGitHub().fetchImpl)).resolves.toBeUndefined();
  });

  it('网络不通、被限流、没有写权限', async () => {
    const offline: Fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(readFile(target, offline)).rejects.toMatchObject({ kind: 'network' });
    const limited: Fetch = async () => json(403, { message: 'rate limit' }, { 'x-ratelimit-remaining': '0' });
    await expect(readFile(target, limited)).rejects.toMatchObject({ kind: 'rate' });
    const readOnly: Fetch = async () => json(403, { message: 'Resource not accessible by personal access token' });
    await expect(writeFile(target, 'x', null, '同步', readOnly)).rejects.toMatchObject({ kind: 'auth' });
    const down: Fetch = async () => json(502, {});
    await expect(readFile(target, down)).rejects.toMatchObject({ kind: 'server' });
  });
});

describe('两台设备经由仓库同步', () => {
  it('手机上的记录出现在电脑上，电脑上的修改回到手机', async () => {
    const hub = fakeGitHub();
    const device = () => {
      const d = { state: { db: emptyDatabase(), meta: {} } as SyncState };
      return {
        d,
        edit(fn: (db: Database) => Database, now: number) {
          const next = fn(d.state.db);
          d.state = { db: next, meta: stampChanges(d.state.db, next, d.state.meta, now) };
        },
        sync: () =>
          syncOnce({
            read: () => readFile(target, hub.fetchImpl),
            write: (text, sha) => writeFile(target, text, sha, '同步', hub.fetchImpl),
            snapshot: () => d.state,
            apply: (state) => {
              d.state = state;
            },
            now: () => at(6, 20),
          }),
      };
    };
    const phone = device();
    const laptop = device();

    phone.edit((db) => log([[at(6, 9), '到公司了'], [at(6, 11), '写完派对策划案了']], db), at(6, 11));
    await phone.sync();
    await laptop.sync();
    expect(names(laptop.d.state.db)).toEqual(['到公司了', '写完派对策划案了']);

    laptop.edit((db) => ({ ...db, activities: { ...db.activities, a2: { ...db.activities.a2, name: '派对策划案', updatedAt: at(6, 21) } } }), at(6, 21));
    await laptop.sync();
    await phone.sync();
    expect(names(phone.d.state.db)).toEqual(['到公司了', '派对策划案']);
    expect(phone.d.state).toEqual(laptop.d.state);

    // 仓库里的文件就是一份完整备份
    const stored = JSON.parse(hub.files.get('shiji-data.json')!.text);
    expect(stored).toMatchObject({ app: 'shiji', schemaVersion: 1 });
    expect(Object.keys(stored.data.activities)).toHaveLength(2);
  });
});
