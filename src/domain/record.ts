/**
 * 记录：一条消息 → 一条原始消息 + 一条结构化活动。
 *
 * 时间计算规则（优先级从高到低）：
 *  1. 用户在消息里写明的开始时间 / 结束时间 / 时长；
 *  2. 结束时间默认为消息发送时间；
 *  3. 开始时间默认为「时间起点」——不晚于本活动结束时间的、最近一条记录的结束时间
 *     （或用户主动重置的起点）。按顺序连续记录时，它就是上一条消息的发送时间；
 *  4. 没有可用的时间起点（第一条记录），或起点距今超过 MAX_INFER_GAP，开始时间保留为未知。
 */

import { activitiesSorted, newId, put } from './db';
import { parseMessage } from './parse';
import { HOUR, floorToMinute } from './time';
import type { Activity, Database, ID, RawMessage, TimeSource } from './types';

/**
 * 时间起点最多回溯多久。超过这个间隔说明中间有较长的未记录时段，
 * 与其把十几个小时甚至几天都算进一条活动，不如诚实地留为未知。
 */
export const MAX_INFER_GAP = 18 * HOUR;

/** 不晚于 before 的最近一个时间起点：活动的结束时间，或用户重置的起点。 */
export function findAnchor(db: Database, before: number, excludeActivityId?: ID): number | null {
  let best: number | null = null;
  const sorted = activitiesSorted(db);
  for (let i = sorted.length - 1; i >= 0; i--) {
    const a = sorted[i];
    if (a.id === excludeActivityId || a.end > before) continue;
    best = a.end;
    break;
  }
  for (const m of Object.values(db.messages)) {
    if (m.kind !== 'marker') continue;
    const t = floorToMinute(m.sentAt);
    if (t <= before && (best === null || t > best)) best = t;
  }
  return best;
}

export interface Interpretation {
  name: string;
  start: number | null;
  end: number;
  startSource: TimeSource;
  endSource: TimeSource;
}

/** 根据消息原文、发送时间和已有记录，算出这条活动的名称与时间区间。 */
export function interpretMessage(db: Database, text: string, sentAt: number): Interpretation {
  const parsed = parseMessage(text, sentAt);

  let end = floorToMinute(sentAt);
  let endSource: TimeSource = 'inferred';
  if (parsed.end !== undefined) {
    end = parsed.end;
    endSource = 'explicit';
  } else if (parsed.start !== undefined && parsed.durationMs !== undefined) {
    end = parsed.start + parsed.durationMs;
    endSource = 'explicit';
  }

  let start: number | null = null;
  let startSource: TimeSource = 'unknown';
  if (parsed.start !== undefined && parsed.start < end) {
    start = parsed.start;
    startSource = 'explicit';
  } else if (parsed.durationMs !== undefined) {
    start = end - parsed.durationMs;
    startSource = 'explicit';
  } else {
    const anchor = findAnchor(db, end);
    if (anchor !== null && end - anchor <= MAX_INFER_GAP) {
      start = anchor;
      startSource = 'inferred';
    }
  }

  return { name: parsed.name, start, end, startSource, endSource };
}

export interface SendIds {
  messageId?: ID;
  activityId?: ID;
}

/** 发送一条记录：永久保存原始消息，并生成与之独立的结构化活动。 */
export function sendMessage(db: Database, text: string, sentAt: number, ids: SendIds = {}): Database {
  const trimmed = text.trim();
  if (!trimmed) return db;
  const message: RawMessage = { id: ids.messageId ?? newId(), text: trimmed, sentAt, kind: 'activity' };
  const activity: Activity = {
    id: ids.activityId ?? newId(),
    ...interpretMessage(db, trimmed, sentAt),
    categoryId: null,
    note: '',
    messageIds: [message.id],
    createdAt: sentAt,
    updatedAt: sentAt,
  };
  return {
    ...db,
    messages: put(db.messages, message),
    activities: put(db.activities, activity),
  };
}

/** 主动重置时间起点：下一条记录的开始时间从此刻算起，本身不产生活动。 */
export function resetAnchor(db: Database, sentAt: number, messageId: ID = newId()): Database {
  const marker: RawMessage = { id: messageId, text: '重置时间起点', sentAt, kind: 'marker' };
  return { ...db, messages: put(db.messages, marker) };
}
