/**
 * 多设备同步的合并规则。纯函数，不涉及网络和存储。
 *
 * 思路：每台设备都保留完整数据，同步就是把两份数据合并成一份，
 * 并且保证不管谁先谁后、合并多少次，各设备最终得到相同的结果。
 *
 *  - 以「记录」为单位合并：同一条记录在两边不同时，取修改时间较新的一方；
 *  - 删除也要能传播，所以删除一条记录时留下一个「删除标记」（只有 id 和时间），
 *    否则另一台设备上还在的那条记录会在下次合并时又回来；
 *  - 修改时间优先取记录自带的时间字段（updatedAt 等），只有当一次修改没有推进
 *    这些字段时才另记一个时间戳，所以附加信息很少。
 *
 * 时间取自各设备的本地时钟。两台设备的时钟若相差较多，「较新」的判断会相应偏移。
 */

import { COLLECTIONS, type CollectionName, type Database } from './types';

/** 参与同步的数据：两个基础分类是内置的，不需要同步。 */
export type SyncedCollection = Exclude<CollectionName, 'categories'>;
export const SYNCED: SyncedCollection[] = COLLECTIONS.filter((c): c is SyncedCollection => c !== 'categories');

/** 附加在一条记录上的同步信息。d 为 true 表示这条记录已被删除，t 是删除时间。 */
export interface Stamp {
  t: number;
  d?: true;
}

/** 键为 `${集合}/${id}`。只有需要时才有条目（见文件头说明）。 */
export type SyncMeta = Record<string, Stamp>;

export interface SyncState {
  db: Database;
  meta: SyncMeta;
}

export const metaKey = (collection: SyncedCollection, id: string) => `${collection}/${id}`;

type Table = Record<string, unknown>;
const tableOf = (db: Database, c: SyncedCollection) => db[c] as unknown as Table;

const TIME_FIELDS = ['updatedAt', 'createdAt', 'sentAt', 'savedAt', 'judgedAt', 'doneAt', 'deletedAt', 'definitionUpdatedAt'] as const;

/** 记录自带的最近修改时间：各个时间字段里最大的一个。 */
export function recordTime(record: unknown): number {
  let t = 0;
  const r = record as Record<string, unknown>;
  for (const field of TIME_FIELDS) {
    const v = r[field];
    if (typeof v === 'number' && Number.isFinite(v) && v > t) t = v;
  }
  return t;
}

// ---------- 本机修改时记录时间 ----------

/**
 * 对比一次修改前后的数据，返回更新后的同步信息：
 * 被删除的记录留下删除标记；被修改但自带时间没有推进的记录补一个时间戳。
 *
 * force：把每一处变化都记为「此刻的修改」。用于恢复备份——备份里的记录带着过去的时间，
 * 但恢复这个动作本身发生在现在，应当以它为准。
 */
export function stampChanges(prev: Database, next: Database, meta: SyncMeta, now: number, options: { force?: boolean } = {}): SyncMeta {
  let out: SyncMeta | null = null;
  const current = (key: string): Stamp | undefined => (out ?? meta)[key];
  const set = (key: string, stamp: Stamp | null) => {
    out ??= { ...meta };
    if (stamp) out[key] = stamp;
    else delete out[key];
  };

  for (const c of SYNCED) {
    const before = tableOf(prev, c);
    const after = tableOf(next, c);
    if (before === after) continue;

    for (const id in after) {
      const record = after[id];
      if (record === before[id]) continue;
      const key = metaKey(c, id);
      const old = current(key);
      // 上一个版本的时间：记录原本存在时取它的时间，原本已删除时取删除时间。
      const prevTime = Math.max(old?.t ?? 0, id in before ? recordTime(before[id]) : 0);
      if (!options.force && recordTime(record) > prevTime) {
        if (old) set(key, null);
      } else {
        set(key, { t: Math.max(now, prevTime + 1) });
      }
    }

    for (const id in before) {
      if (id in after) continue;
      const key = metaKey(c, id);
      const prevTime = Math.max(current(key)?.t ?? 0, recordTime(before[id]));
      set(key, { t: Math.max(now, prevTime + 1), d: true });
    }
  }
  return out ?? meta;
}

// ---------- 合并 ----------

/** 键按字典序排列的 JSON，用来判断两条记录内容是否相同，并在时间相同时给出确定的先后。 */
const canonicalCache = new WeakMap<object, string>();
function canonical(value: unknown): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const cached = canonicalCache.get(value);
  if (cached !== undefined) return cached;
  const text = Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : `{${Object.keys(value)
        .sort()
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
        .join(',')}}`;
  canonicalCache.set(value, text);
  return text;
}

const sameRecord = (a: unknown, b: unknown) => a === b || canonical(a) === canonical(b);

/** 一条记录在某一方的状态：存在（record）、已删除（deleted），或这一方从未见过（null）。 */
interface Version {
  record?: unknown;
  t: number;
  deleted: boolean;
}

function versionOf(state: SyncState, c: SyncedCollection, id: string): Version | null {
  const table = tableOf(state.db, c);
  const stamp = state.meta[metaKey(c, id)];
  if (id in table) return { record: table[id], t: Math.max(recordTime(table[id]), stamp?.t ?? 0), deleted: false };
  if (stamp?.d) return { t: stamp.t, deleted: true };
  return null;
}

function choose(a: Version | null, b: Version | null): Version {
  if (!a) return b!;
  if (!b) return a;
  if (a.deleted && b.deleted) return a.t >= b.t ? a : b;
  if (a.deleted !== b.deleted) {
    const removed = a.deleted ? a : b;
    const live = a.deleted ? b : a;
    // 时间相同时删除优先：删除只会由明确的操作产生。
    return removed.t >= live.t ? removed : live;
  }
  if (sameRecord(a.record, b.record)) return { record: a.record, t: Math.max(a.t, b.t), deleted: false };
  if (a.t !== b.t) return a.t > b.t ? a : b;
  // 两边在同一毫秒改成了不同内容：用内容本身决定，保证两台设备选的是同一个。
  return canonical(a.record) >= canonical(b.record) ? a : b;
}

interface Draft {
  tables: Record<SyncedCollection, Table>;
  meta: SyncMeta;
}

const timeIn = (draft: Draft, c: SyncedCollection, id: string) =>
  Math.max(id in draft.tables[c] ? recordTime(draft.tables[c][id]) : 0, draft.meta[metaKey(c, id)]?.t ?? 0);

function remove(draft: Draft, c: SyncedCollection, id: string, t: number) {
  delete draft.tables[c][id];
  draft.meta[metaKey(c, id)] = { t, d: true };
}

/**
 * 合并后可能出现各自都合理、合在一起却不成立的情况（一边删了活动，另一边同时给它打了标签）。
 * 这里按固定规则清理，清理结果只取决于合并后的数据，所以各设备会得到同样的结果。
 */
function repair(draft: Draft) {
  const { tables } = draft;
  type Relation = { activityId: string; tagId: string };
  type Link = { activityId: string; planId: string };

  // 标签判断：对应的活动或标签已经不存在
  for (const [id, r] of Object.entries(tables.activityTagRelations as Record<string, Relation>)) {
    if (r.activityId in tables.activities && r.tagId in tables.tags) continue;
    remove(draft, 'activityTagRelations', id, Math.max(timeIn(draft, 'activityTagRelations', id), timeIn(draft, 'activities', r.activityId), timeIn(draft, 'tags', r.tagId)));
  }

  // 计划关联：对应的活动或计划已经不存在
  for (const [id, r] of Object.entries(tables.planActivityRelations as Record<string, Link>)) {
    if (r.activityId in tables.activities && r.planId in tables.plans) continue;
    remove(draft, 'planActivityRelations', id, Math.max(timeIn(draft, 'planActivityRelations', id), timeIn(draft, 'activities', r.activityId), timeIn(draft, 'plans', r.planId)));
  }

  // 一条活动只关联一项计划：两台设备各自关联到不同计划时，保留较新的那一条
  const linksByActivity = new Map<string, string[]>();
  for (const [id, r] of Object.entries(tables.planActivityRelations as Record<string, Link>)) {
    const list = linksByActivity.get(r.activityId);
    if (list) list.push(id);
    else linksByActivity.set(r.activityId, [id]);
  }
  for (const ids of linksByActivity.values()) {
    if (ids.length < 2) continue;
    ids.sort((x, y) => timeIn(draft, 'planActivityRelations', y) - timeIn(draft, 'planActivityRelations', x) || (x < y ? 1 : -1));
    const keptTime = timeIn(draft, 'planActivityRelations', ids[0]);
    for (const id of ids.slice(1)) remove(draft, 'planActivityRelations', id, keptTime);
  }

  // 计划版本：对应的计划已经不存在
  for (const [id, v] of Object.entries(tables.planVersions as Record<string, { planId: string }>)) {
    if (v.planId in tables.plans) continue;
    remove(draft, 'planVersions', id, Math.max(timeIn(draft, 'planVersions', id), timeIn(draft, 'plans', v.planId)));
  }

  // 日期级分配：对应的项目已经不存在。
  // （计划和活动上指向已删除项目的 projectId 不用清理：读取时一律当作不属于任何项目。）
  for (const [id, a] of Object.entries(tables.allocations as Record<string, { projectId: string }>)) {
    if (a.projectId in tables.projects) continue;
    remove(draft, 'allocations', id, Math.max(timeIn(draft, 'allocations', id), timeIn(draft, 'projects', a.projectId)));
  }
}

function sameMeta(a: SyncMeta, b: SyncMeta): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => b[k] !== undefined && a[k].t === b[k].t && Boolean(a[k].d) === Boolean(b[k].d));
}

function sameTable(a: Table, b: Table, same: (x: unknown, y: unknown) => boolean): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => k in b && same(a[k], b[k]));
}

export interface MergeResult {
  state: SyncState;
  /** 合并结果与本机原有数据不同：需要写回本机。 */
  changedLocal: boolean;
  /** 合并结果与对方的数据不同：需要写回对方。 */
  changedRemote: boolean;
}

/**
 * 合并两份数据。结果不依赖参数顺序（merge(a, b) 与 merge(b, a) 内容相同），重复合并也不会再变化。
 * 结果里凡是与 local 相同的部分都直接沿用 local 的对象，便于只把变化写回磁盘。
 */
export function mergeStates(local: SyncState, remote: SyncState): MergeResult {
  // 两边出现过的全部 id（包括只剩删除标记的）
  const ids = Object.fromEntries(SYNCED.map((c) => [c, new Set<string>()])) as Record<SyncedCollection, Set<string>>;
  for (const state of [local, remote]) {
    for (const c of SYNCED) for (const id in tableOf(state.db, c)) ids[c].add(id);
    for (const key in state.meta) {
      const slash = key.indexOf('/');
      const c = key.slice(0, slash) as SyncedCollection;
      if (ids[c]) ids[c].add(key.slice(slash + 1));
    }
  }

  const draft: Draft = { tables: Object.fromEntries(SYNCED.map((c) => [c, {}])) as Record<SyncedCollection, Table>, meta: {} };
  for (const c of SYNCED) {
    for (const id of ids[c]) {
      const win = choose(versionOf(local, c, id), versionOf(remote, c, id));
      if (win.deleted) draft.meta[metaKey(c, id)] = { t: win.t, d: true };
      else {
        draft.tables[c][id] = win.record;
        if (win.t > recordTime(win.record)) draft.meta[metaKey(c, id)] = { t: win.t };
      }
    }
  }
  repair(draft);

  // 与 local 相同的表、同步信息直接沿用原对象
  let db = local.db;
  for (const c of SYNCED) {
    if (sameTable(draft.tables[c], tableOf(local.db, c), Object.is)) continue;
    if (db === local.db) db = { ...local.db };
    (db as unknown as Record<string, Table>)[c] = draft.tables[c];
  }
  const meta = sameMeta(draft.meta, local.meta) ? local.meta : draft.meta;

  const changedLocal = db !== local.db || meta !== local.meta;
  const changedRemote = !sameMeta(draft.meta, remote.meta) || SYNCED.some((c) => !sameTable(draft.tables[c], tableOf(remote.db, c), sameRecord));
  return { state: { db, meta }, changedLocal, changedRemote };
}

// ---------- 读写文件里的同步信息 ----------

/** 从文件里读出的同步信息只保留格式正确的条目。 */
export function parseMeta(value: unknown): SyncMeta {
  const meta: SyncMeta = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return meta;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { t, d } = entry as { t?: unknown; d?: unknown };
    if (typeof t !== 'number' || !Number.isFinite(t)) continue;
    const slash = key.indexOf('/');
    if (slash <= 0 || !SYNCED.includes(key.slice(0, slash) as SyncedCollection)) continue;
    meta[key] = d === true ? { t, d: true } : { t };
  }
  return meta;
}
