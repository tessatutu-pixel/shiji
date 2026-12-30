import { activitiesSorted, emptyDatabase } from '../src/domain/db';
import { sendMessage } from '../src/domain/record';
import type { Activity, Database } from '../src/domain/types';

/** 2026 年 1 月某日的本地时间。1 月 5 日是周一。 */
export const at = (day: number, hour: number, minute = 0, second = 0) => new Date(2026, 0, day, hour, minute, second, 0).getTime();

export const day = (d: number) => at(d, 0);

export const MIN = 60_000;

/** 依次发送若干条消息，ID 为 m1/a1、m2/a2…… */
export function log(entries: Array<[number, string]>, db: Database = emptyDatabase()): Database {
  const offset = Object.keys(db.messages).length;
  entries.forEach(([sentAt, text], i) => {
    const n = offset + i + 1;
    db = sendMessage(db, text, sentAt, { messageId: `m${n}`, activityId: `a${n}` });
  });
  return db;
}

export function act(db: Database, id: string): Activity {
  const a = db.activities[id];
  if (!a) throw new Error(`没有活动 ${id}`);
  return a;
}

export const names = (db: Database) => activitiesSorted(db).map((a) => a.name);

let counter = 0;
export const nextId = (prefix = 'id') => `${prefix}${++counter}`;
