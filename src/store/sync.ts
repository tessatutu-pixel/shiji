/**
 * 多设备同步：把本机数据与用户自己的 GitHub 私有仓库里的一个文件保持一致。
 *
 * 每一轮同步：读仓库里的文件 → 与本机数据合并（规则见 domain/sync.ts）→ 本机有变化就写回本机，
 * 仓库里的内容落后就写回仓库。写回时如果另一台设备抢先写过，就重新读取再来一遍。
 *
 * 同步是可选的。没有开启时这里什么都不做，数据只在本机。
 * 仓库名和访问令牌保存在这台设备的 localStorage 里，不进入数据库，也不进入备份文件。
 */

import { useSyncExternalStore } from 'react';
import { exportBackup, parseBackupFile } from '../domain/backup';
import { mergeStates, type SyncState } from '../domain/sync';
import { SyncError, checkRepo, normalizeRepo, readFile, writeFile, type GitHubTarget, type RemoteFile, type SyncErrorKind } from './github';
import { store } from './store';

/** 仓库里保存数据的文件名。格式与完整备份相同，可以直接当备份文件导入。 */
export const SYNC_FILE = 'shiji-data.json';

// ---------- 一轮同步 ----------

export interface SyncIO {
  /** 'unchanged'：仓库里的文件自上次读取后没有变过，而且本机也没有要送出去的修改。 */
  read(): Promise<RemoteFile | null | 'unchanged'>;
  write(text: string, sha: string | null): Promise<unknown>;
  snapshot(): SyncState;
  apply(state: SyncState): void;
  now(): number;
}

const MAX_ATTEMPTS = 4;

export async function syncOnce(io: SyncIO): Promise<{ pulled: boolean; pushed: boolean }> {
  let pulled = false;
  for (let attempt = 1; ; attempt++) {
    const remote = await io.read();
    if (remote === 'unchanged') return { pulled, pushed: false };
    // 读取期间本机可能又有修改，所以到这里才取本机数据；从这里到 apply 之间没有等待，不会被打断。
    let state = io.snapshot();
    let push = true;
    if (remote && remote.text.trim()) {
      let theirs: SyncState;
      try {
        theirs = parseBackupFile(remote.text);
      } catch (e) {
        // 不认识的内容绝不覆盖：可能是填错了仓库，也可能是文件被别的东西改过。
        throw new SyncError('format', `仓库里的 ${SYNC_FILE} 不是时迹的数据（${e instanceof Error ? e.message : String(e)}）`);
      }
      const merged = mergeStates(state, theirs);
      if (merged.changedLocal) {
        io.apply(merged.state);
        pulled = true;
      }
      state = merged.state;
      push = merged.changedRemote;
    }
    if (!push) return { pulled, pushed: false };
    try {
      await io.write(exportBackup(state.db, io.now(), state.meta, { compact: true }), remote?.sha ?? null);
      return { pulled, pushed: true };
    } catch (e) {
      if (e instanceof SyncError && e.kind === 'conflict' && attempt < MAX_ATTEMPTS) continue;
      throw e;
    }
  }
}

// ---------- 设置与状态 ----------

interface Config {
  repo: string;
  token: string;
  /** 仅开发时使用：把请求发到本机的模拟服务。 */
  api?: string;
}

export interface SyncStatus {
  /** 已连接的仓库；null 表示没有开启同步。 */
  repo: string | null;
  busy: boolean;
  lastSyncAt: number | null;
  error: { kind: SyncErrorKind; message: string } | null;
}

const CONFIG_KEY = 'shiji.sync';
const LAST_KEY = 'shiji.sync.lastAt';

/** 修改后等一小会儿再同步，连续的几步操作合成一次。记完一条往往马上就离开，所以不能等太久。 */
const AFTER_CHANGE_DELAY = 1_000;
/** 回到前台时，距上次同步不到这么久就不再同步。 */
const FOREGROUND_INTERVAL = 20_000;
/** 网络不通等临时问题之后的重试间隔。 */
const RETRY_DELAY = 60_000;
/** 应用一直开着时，隔这么久看一眼仓库里有没有别的设备送来的新内容。 */
const POLL_INTERVAL = 5 * 60_000;

const TRANSIENT: SyncErrorKind[] = ['network', 'rate', 'server', 'conflict'];

function readStored<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: unknown) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存不了就只在这次打开期间有效
  }
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return '浏览器';
}

/** 仅开发时：网址带 ?syncApi=… 时把同步请求发到那里，用于在本机模拟两台设备。 */
function devApi(): string | undefined {
  if (!import.meta.env.DEV) return undefined;
  return new URLSearchParams(window.location.search).get('syncApi') ?? undefined;
}

class SyncEngine {
  private config: Config | null = null;
  private status: SyncStatus = { repo: null, busy: false, lastSyncAt: null, error: null };
  private listeners = new Set<() => void>();
  private timer: number | null = null;
  private running = false;
  private again = false;
  private lastAttemptAt = 0;
  private started = false;
  /** 本机有还没送到仓库的修改。启动时不知道，按有处理。 */
  private dirty = true;
  /** 上次完整读取仓库文件时得到的标识；仓库和本机都没变时凭它跳过下载。 */
  private etag: string | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getStatus = () => this.status;

  private set(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch };
    for (const l of this.listeners) l();
  }

  private target(config: Config): GitHubTarget {
    return { repo: config.repo, token: config.token, path: SYNC_FILE, api: config.api };
  }

  /** 数据加载完成后调用一次。 */
  start() {
    if (this.started) return;
    this.started = true;
    this.config = readStored<Config>(CONFIG_KEY);
    this.set({ repo: this.config?.repo ?? null, lastSyncAt: readStored<number>(LAST_KEY) });

    store.onLocalChange(() => {
      this.dirty = true;
      this.schedule(AFTER_CHANGE_DELAY);
    });
    window.setInterval(() => {
      if (document.visibilityState === 'visible' && this.timer === null) this.schedule(0);
    }, POLL_INTERVAL);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - this.lastAttemptAt > FOREGROUND_INTERVAL) this.schedule(0);
      } else if (this.timer !== null) {
        // 切到后台后定时器可能不再触发，所以立刻把还在等待的修改送出去。
        // 系统如果在送完之前就暂停了页面，下次打开时会接着同步。
        void this.syncNow();
      }
    });
    window.addEventListener('online', () => this.schedule(0));
    this.schedule(0);
  }

  private schedule(delay: number) {
    if (!this.config) return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
  }

  /** 立即同步一次。 */
  syncNow(): Promise<void> {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    return this.run();
  }

  private async run(): Promise<void> {
    const config = this.config;
    if (!config || store.getState().status !== 'ready') return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.again = false;
    this.lastAttemptAt = Date.now();
    this.set({ busy: true });
    const target = this.target(config);
    // 这一轮开始时本机没有待送出的修改，才可以凭 etag 跳过下载
    const skippable = !this.dirty && this.etag !== null ? this.etag : undefined;
    this.dirty = false;
    try {
      let seen: string | null = this.etag;
      const result = await syncOnce({
        read: async () => {
          const file = await readFile(target, fetch, skippable);
          if (file !== 'unchanged') seen = file?.etag ?? null;
          return file;
        },
        write: (text, sha) => writeFile(target, text, sha, `同步 · ${deviceLabel()}`),
        snapshot: () => store.snapshot(),
        apply: (state) => store.applyMerged(state),
        now: () => Date.now(),
      });
      // 同步期间已经断开或换了仓库时，不再更新状态
      if (this.config !== config) return;
      // 自己写入之后文件变了，标识作废，下一轮重新完整读取
      this.etag = result.pushed ? null : seen;
      const at = Date.now();
      writeStored(LAST_KEY, at);
      this.set({ lastSyncAt: at, error: null });
    } catch (e) {
      if (this.config !== config) return;
      // 没送成功，下一轮照常完整同步
      this.dirty = true;
      this.etag = null;
      const error = e instanceof SyncError ? { kind: e.kind, message: e.message } : { kind: 'server' as const, message: e instanceof Error ? e.message : String(e) };
      this.set({ error });
      if (TRANSIENT.includes(error.kind)) this.schedule(RETRY_DELAY);
    } finally {
      this.running = false;
      this.set({ busy: false });
      if (this.again && this.config) this.schedule(500);
    }
  }

  /**
   * 开启同步：检查仓库和令牌，保存设置，然后立即同步一次。
   * 仓库或令牌有问题时抛出带说明的错误，不保存任何设置。
   */
  async connect(repoInput: string, tokenInput: string): Promise<void> {
    const repo = normalizeRepo(repoInput);
    if (!repo) throw new SyncError('not-found', '仓库请写成「用户名/仓库名」');
    const token = tokenInput.trim();
    if (!token) throw new SyncError('auth', '请填写访问令牌');
    const config: Config = { repo, token, api: devApi() };
    await checkRepo(this.target(config));
    this.config = config;
    this.dirty = true;
    this.etag = null;
    writeStored(CONFIG_KEY, config);
    writeStored(LAST_KEY, null);
    this.set({ repo, lastSyncAt: null, error: null });
    await this.syncNow();
  }

  /** 关闭同步。本机和仓库里的数据都原样保留，只是这台设备不再同步。 */
  disconnect() {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.config = null;
    writeStored(CONFIG_KEY, null);
    writeStored(LAST_KEY, null);
    this.set({ repo: null, lastSyncAt: null, error: null, busy: false });
  }
}

export const syncEngine = new SyncEngine();

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(syncEngine.subscribe, syncEngine.getStatus);
}
