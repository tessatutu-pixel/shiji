import type { Activity, Category, Database, ID, RawMessage } from './types';

export const CATEGORIES: Category[] = [
  {
    id: 'basic',
    name: '基础性时间',
    description: '维持身体正常运转和基本日常生活的活动，例如睡眠、洗漱、日常饮食、常规清洁。',
  },
  {
    id: 'extended',
    name: '拓展性时间',
    description: '基础性时间之外的活动，例如科研、工作、娱乐、社交、学习。',
  },
];

export function emptyDatabase(): Database {
  return {
    schemaVersion: 1,
    messages: {},
    activities: {},
    plans: {},
    planVersions: {},
    planActivityRelations: {},
    categories: Object.fromEntries(CATEGORIES.map((c) => [c.id, c])),
    tags: {},
    activityTagRelations: {},
    savedAnalyses: {},
    projects: {},
    allocations: {},
  };
}

/** 生成唯一 ID。非安全上下文（如局域网 http）下没有 randomUUID，退回到随机字节。 */
export function newId(): ID {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 不可变地写入一条记录。 */
export function put<T extends { id: ID }>(table: Record<ID, T>, record: T): Record<ID, T> {
  return { ...table, [record.id]: record };
}

/** 不可变地删除若干记录；没有命中时返回原对象，便于按引用判断是否变化。 */
export function omit<T>(table: Record<ID, T>, ids: Iterable<ID>): Record<ID, T> {
  let next: Record<ID, T> | null = null;
  for (const id of ids) {
    if (id in (next ?? table)) {
      next ??= { ...table };
      delete next[id];
    }
  }
  return next ?? table;
}

// ---------- 带缓存的派生索引（以表对象的引用为键，表不变则索引复用） ----------

function memo<K extends object, V>(compute: (key: K) => V): (key: K) => V {
  const cache = new WeakMap<K, V>();
  return (key) => {
    let value = cache.get(key);
    if (value === undefined) {
      value = compute(key);
      cache.set(key, value);
    }
    return value;
  };
}

const sortedActivities = memo((table: Record<ID, Activity>) =>
  Object.values(table).sort((a, b) => a.end - b.end || (a.start ?? a.end) - (b.start ?? b.end) || a.createdAt - b.createdAt),
);

/** 全部活动，按结束时间升序。 */
export function activitiesSorted(db: Database): Activity[] {
  return sortedActivities(db.activities);
}

/** 与 [from, to) 有交集的活动（开始时间未知的活动按其结束时刻归属）。 */
export function activitiesInRange(db: Database, from: number, to: number): Activity[] {
  return activitiesSorted(db).filter((a) => (a.start === null ? a.end > from && a.end <= to : a.end > from && a.start < to));
}

const sortedMessages = memo((table: Record<ID, RawMessage>) => Object.values(table).sort((a, b) => a.sentAt - b.sentAt));

export function messagesSorted(db: Database): RawMessage[] {
  return sortedMessages(db.messages);
}

const byMessage = memo((table: Record<ID, Activity>) => {
  const map = new Map<ID, Activity[]>();
  for (const a of sortedActivities(table)) {
    for (const mid of a.messageIds) {
      const list = map.get(mid);
      if (list) list.push(a);
      else map.set(mid, [a]);
    }
  }
  return map;
});

/** 原始消息 → 由它产生的活动（拆分后可有多条，删除后为空）。 */
export function activitiesOfMessage(db: Database, messageId: ID): Activity[] {
  return byMessage(db.activities).get(messageId) ?? [];
}

export { memo };
