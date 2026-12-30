/**
 * 本地持久化（IndexedDB）。
 *
 * 每类数据对象一个 object store，以 id 为主键。内存里的 Database 是不可变结构，
 * 每次变更后只把「引用发生变化」的记录写回磁盘，所以写入量与改动量成正比，
 * 与历史数据总量无关。
 *
 * 另有一个 syncMeta store 保存同步信息（删除标记和少量修改时间，见 domain/sync.ts），
 * 与数据在同一个事务里写入。它从第 2 版加入；第 3 版加入 projects、allocations 两个 store。
 * 每次升级都只是补建缺少的 store，原有数据不动。
 */

import { CATEGORIES, emptyDatabase } from '../domain/db';
import type { Stamp, SyncMeta, SyncState } from '../domain/sync';
import { COLLECTIONS, type Database } from '../domain/types';

export interface Storage {
  load(): Promise<SyncState>;
  /** 把 prev → next 之间的差异写入磁盘；给出同步信息时一并写入它的差异。 */
  persist(prev: Database, next: Database, metaPrev?: SyncMeta, metaNext?: SyncMeta): Promise<void>;
  /** 用给定数据整体替换磁盘内容（恢复备份时使用）。 */
  replace(db: Database, meta?: SyncMeta): Promise<void>;
  close(): void;
}

const DB_VERSION = 3;
const META_STORE = 'syncMeta';
const STORES = [...COLLECTIONS, META_STORE];

type MetaRecord = Stamp & { key: string };

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 请求失败'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'));
  });
}

export async function openStorage(name = 'shiji', factory: IDBFactory = indexedDB): Promise<Storage> {
  const open = factory.open(name, DB_VERSION);
  open.onupgradeneeded = () => {
    const idb = open.result;
    for (const store of COLLECTIONS) {
      if (!idb.objectStoreNames.contains(store)) idb.createObjectStore(store, { keyPath: 'id' });
    }
    if (!idb.objectStoreNames.contains(META_STORE)) idb.createObjectStore(META_STORE, { keyPath: 'key' });
  };
  const idb = await request(open);
  // 另一个标签页需要升级数据库结构时，主动让出连接。
  idb.onversionchange = () => idb.close();

  return {
    async load() {
      const tx = idb.transaction(STORES, 'readonly');
      const [tables, metaRecords] = await Promise.all([
        Promise.all(COLLECTIONS.map((store) => request(tx.objectStore(store).getAll()))),
        request(tx.objectStore(META_STORE).getAll()) as Promise<MetaRecord[]>,
      ]);
      const db = emptyDatabase();
      COLLECTIONS.forEach((store, i) => {
        (db as unknown as Record<string, unknown>)[store] = Object.fromEntries(
          (tables[i] as Array<{ id: string }>).map((r) => [r.id, r]),
        );
      });
      // 两个基础分类是固定的，始终以内置定义为准。
      db.categories = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
      const meta: SyncMeta = {};
      for (const { key, t, d } of metaRecords) meta[key] = d ? { t, d: true } : { t };
      return { db, meta };
    },

    async persist(prev, next, metaPrev, metaNext) {
      const changed: string[] = COLLECTIONS.filter((store) => prev[store] !== next[store]);
      const metaChanged = metaPrev !== undefined && metaNext !== undefined && metaPrev !== metaNext;
      if (!changed.length && !metaChanged) return;
      const tx = idb.transaction(metaChanged ? [...changed, META_STORE] : changed, 'readwrite');
      for (const store of changed as Array<(typeof COLLECTIONS)[number]>) {
        const before = prev[store] as Record<string, unknown>;
        const after = next[store] as Record<string, unknown>;
        const os = tx.objectStore(store);
        for (const id in after) if (after[id] !== before[id]) os.put(after[id]);
        for (const id in before) if (!(id in after)) os.delete(id);
      }
      if (metaChanged) {
        const os = tx.objectStore(META_STORE);
        for (const key in metaNext) {
          const a = metaPrev[key];
          const b = metaNext[key];
          if (!a || a.t !== b.t || Boolean(a.d) !== Boolean(b.d)) os.put({ key, ...b } satisfies MetaRecord);
        }
        for (const key in metaPrev) if (!(key in metaNext)) os.delete(key);
      }
      await done(tx);
    },

    async replace(db, meta = {}) {
      const tx = idb.transaction(STORES, 'readwrite');
      for (const store of COLLECTIONS) {
        const os = tx.objectStore(store);
        os.clear();
        for (const record of Object.values(db[store])) os.put(record);
      }
      const os = tx.objectStore(META_STORE);
      os.clear();
      for (const key in meta) os.put({ key, ...meta[key] } satisfies MetaRecord);
      await done(tx);
    },

    close() {
      idb.close();
    },
  };
}
