/**
 * 应用状态：内存中的 Database + 写穿式持久化。
 *
 * 所有修改都通过 update(fn) 进行，fn 是领域层的纯函数 (db) => db。
 * 界面立即拿到新状态，磁盘写入排队异步完成；写入失败会反映在 saveError 上。
 * 每次修改顺带更新同步信息（哪些记录被删除、何时被修改），供多设备合并使用。
 */

import { useSyncExternalStore } from 'react';
import { emptyDatabase } from '../domain/db';
import { stampChanges, type SyncMeta, type SyncState } from '../domain/sync';
import type { Database } from '../domain/types';
import { openStorage, type Storage } from './storage';

export interface AppState {
  db: Database;
  status: 'loading' | 'ready' | 'error';
  /** 启动失败的原因。 */
  error: string | null;
  /** 最近一次写入磁盘失败的原因。 */
  saveError: string | null;
}

const CHANNEL = 'shiji-sync';

class AppStore {
  private state: AppState = { db: emptyDatabase(), status: 'loading', error: null, saveError: null };
  /** 同步信息（删除标记等）。不影响界面，所以不放进 state。 */
  private meta: SyncMeta = {};
  private listeners = new Set<() => void>();
  private localChangeListeners = new Set<() => void>();
  private storage: Storage | null = null;
  private queue: Promise<void> = Promise.resolve();
  private channel: BroadcastChannel | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = () => this.state;

  private set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  async init(): Promise<void> {
    try {
      this.storage = await openStorage();
      const loaded = await this.storage.load();
      this.meta = loaded.meta;
      this.set({ db: loaded.db, status: 'ready' });
      // 请求浏览器不要在存储空间紧张时自动清除本应用的数据。
      void navigator.storage?.persist?.().catch(() => undefined);
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(CHANNEL);
        // 另一个标签页写入后，重新从磁盘读取，避免两边各自持有过期数据。
        this.channel.onmessage = () => void this.reload();
      }
    } catch (e) {
      this.set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  }

  private async reload() {
    if (!this.storage) return;
    await this.queue;
    const loaded = await this.storage.load();
    this.meta = loaded.meta;
    this.set({ db: loaded.db });
  }

  private enqueue(task: (storage: Storage) => Promise<void>): Promise<void> {
    const storage = this.storage;
    if (!storage) return Promise.resolve();
    this.queue = this.queue
      .then(() => task(storage))
      .then(() => {
        if (this.state.saveError) this.set({ saveError: null });
        this.channel?.postMessage('changed');
      })
      .catch((e) => {
        this.set({ saveError: e instanceof Error ? e.message : String(e) });
      });
    return this.queue;
  }

  /** 应用一次修改。fn 抛出的校验错误会原样抛给调用方，状态保持不变。 */
  update(fn: (db: Database) => Database): void {
    const prev = this.state.db;
    const next = fn(prev);
    if (next === prev) return;
    const metaPrev = this.meta;
    const metaNext = stampChanges(prev, next, metaPrev, Date.now());
    this.meta = metaNext;
    this.set({ db: next });
    void this.enqueue((storage) => storage.persist(prev, next, metaPrev, metaNext));
    this.emitLocalChange();
  }

  /**
   * 用备份整体替换全部数据。恢复是发生在此刻的一次修改：
   * 备份里没有的记录记为删除，其余记为刚刚修改，同步时以这份数据为准。
   */
  async replaceAll(db: Database): Promise<void> {
    const meta = stampChanges(this.state.db, db, this.meta, Date.now(), { force: true });
    this.meta = meta;
    this.set({ db });
    const saved = this.enqueue((storage) => storage.replace(db, meta));
    this.emitLocalChange();
    await saved;
  }

  /** 当前数据连同同步信息，供同步和导出使用。 */
  snapshot(): SyncState {
    return { db: this.state.db, meta: this.meta };
  }

  /**
   * 写入一次合并的结果。来自同步时不算本机修改（否则会引发又一轮同步）；
   * 来自「合并导入」时算，这样导入的内容会被同步出去。
   */
  applyMerged(state: SyncState, options: { asLocalChange?: boolean } = {}): void {
    const prev = this.state.db;
    const metaPrev = this.meta;
    if (state.db === prev && state.meta === metaPrev) return;
    this.meta = state.meta;
    if (state.db !== prev) this.set({ db: state.db });
    void this.enqueue((storage) => storage.persist(prev, state.db, metaPrev, state.meta));
    if (options.asLocalChange) this.emitLocalChange();
  }

  /** 本机数据被用户修改后调用 listener。 */
  onLocalChange(listener: () => void): () => void {
    this.localChangeListeners.add(listener);
    return () => this.localChangeListeners.delete(listener);
  }

  private emitLocalChange() {
    for (const l of this.localChangeListeners) l();
  }
}

export const store = new AppStore();

export function useAppState(): AppState {
  return useSyncExternalStore(store.subscribe, store.getState);
}

export function useDb(): Database {
  return useSyncExternalStore(store.subscribe, () => store.getState().db);
}
