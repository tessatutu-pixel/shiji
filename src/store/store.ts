/**
 * 应用状态：内存中的 Database + 写穿式持久化。
 *
 * 所有修改都通过 update(fn) 进行，fn 是领域层的纯函数 (db) => db。
 * 界面立即拿到新状态，磁盘写入排队异步完成；写入失败会反映在 saveError 上。
 */

import { useSyncExternalStore } from 'react';
import { emptyDatabase } from '../domain/db';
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
  private listeners = new Set<() => void>();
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
      this.set({ db: await this.storage.load(), status: 'ready' });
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
    this.set({ db: await this.storage.load() });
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
    this.set({ db: next });
    void this.enqueue((storage) => storage.persist(prev, next));
  }

  /** 用备份整体替换全部数据。 */
  async replaceAll(db: Database): Promise<void> {
    this.set({ db });
    await this.enqueue((storage) => storage.replace(db));
  }
}

export const store = new AppStore();

export function useAppState(): AppState {
  return useSyncExternalStore(store.subscribe, store.getState);
}

export function useDb(): Database {
  return useSyncExternalStore(store.subscribe, () => store.getState().db);
}
