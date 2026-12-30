/**
 * 本地持久化（IndexedDB）。
 *
 * 每类数据对象一个 object store，以 id 为主键。内存里的 Database 是不可变结构，
 * 每次变更后只把「引用发生变化」的记录写回磁盘，所以写入量与改动量成正比，
 * 与历史数据总量无关。数据只存在本机浏览器里，不上传任何服务器。
 */

import { CATEGORIES, emptyDatabase } from '../domain/db';
import { COLLECTIONS, type Database } from '../domain/types';

export interface Storage {
  load(): Promise<Database>;
  /** 把 prev → next 之间的差异写入磁盘。 */
  persist(prev: Database, next: Database): Promise<void>;
  /** 用给定数据整体替换磁盘内容（恢复备份时使用）。 */
  replace(db: Database): Promise<void>;
  close(): void;
}

const DB_VERSION = 1;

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
  };
  const idb = await request(open);
  // 另一个标签页需要升级数据库结构时，主动让出连接。
  idb.onversionchange = () => idb.close();

  return {
    async load() {
      const tx = idb.transaction(COLLECTIONS, 'readonly');
      const tables = await Promise.all(COLLECTIONS.map((store) => request(tx.objectStore(store).getAll())));
      const db = emptyDatabase();
      COLLECTIONS.forEach((store, i) => {
        (db as unknown as Record<string, unknown>)[store] = Object.fromEntries(
          (tables[i] as Array<{ id: string }>).map((r) => [r.id, r]),
        );
      });
      // 两个基础分类是固定的，始终以内置定义为准。
      db.categories = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
      return db;
    },

    async persist(prev, next) {
      const changed = COLLECTIONS.filter((store) => prev[store] !== next[store]);
      if (!changed.length) return;
      const tx = idb.transaction(changed, 'readwrite');
      for (const store of changed) {
        const before = prev[store] as Record<string, unknown>;
        const after = next[store] as Record<string, unknown>;
        const os = tx.objectStore(store);
        for (const id in after) if (after[id] !== before[id]) os.put(after[id]);
        for (const id in before) if (!(id in after)) os.delete(id);
      }
      await done(tx);
    },

    async replace(db) {
      const tx = idb.transaction(COLLECTIONS, 'readwrite');
      for (const store of COLLECTIONS) {
        const os = tx.objectStore(store);
        os.clear();
        for (const record of Object.values(db[store])) os.put(record);
      }
      await done(tx);
    },

    close() {
      idb.close();
    },
  };
}
