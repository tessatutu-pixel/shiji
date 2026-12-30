/**
 * 补记与拖动用的时间辅助：10 分钟取整、吸附到相邻活动的边界、
 * 找出已记录活动之间的空档、连续补记时下一段的默认范围。全部是纯函数。
 */

import { activitiesSorted } from './db';
import { HOUR, MINUTE, addDays, atClock, floorToMinute, startOfDay } from './time';
import type { Database, ID } from './types';

/** 拖动和步进的最小单位。 */
export const STEP = 10 * MINUTE;

/** 离相邻活动的边界这么近时，直接贴上去（活动的起止常常不在整 10 分钟上）。 */
export const MAGNET = 4 * MINUTE;

/** 找相邻活动、跨天空档时最多看多远。 */
const LOOKAROUND = 18 * HOUR;

export interface Range {
  start: number;
  end: number;
}

// ---------- 取整 ----------

/** 离 t 最近、且在吸附范围内的边界；没有则为 null。 */
export function nearestEdge(t: number, edges: readonly number[]): number | null {
  let best: number | null = null;
  for (const e of edges) {
    const d = Math.abs(e - t);
    if (d <= MAGNET && (best === null || d < Math.abs(best - t))) best = e;
  }
  return best;
}

/** 取整到 10 分钟；附近有边界（别的活动的起止、此刻）时优先贴到边界上。 */
export function snapTime(t: number, dayStart: number, edges: readonly number[] = []): number {
  return nearestEdge(t, edges) ?? dayStart + Math.round((t - dayStart) / STEP) * STEP;
}

/**
 * 整体拖动一段时间：开头或结尾有一头贴得上边界就贴（哪头更近用哪头），
 * 否则让开头落在整 10 分钟上。时长不变，返回新的开始时刻。
 */
export function snapMove(rawStart: number, duration: number, dayStart: number, edges: readonly number[] = []): number {
  const byStart = nearestEdge(rawStart, edges);
  const byEnd = nearestEdge(rawStart + duration, edges);
  if (byStart !== null && (byEnd === null || Math.abs(byStart - rawStart) <= Math.abs(byEnd - rawStart - duration))) return byStart;
  if (byEnd !== null) return byEnd - duration;
  return snapTime(rawStart, dayStart);
}

/** 往前或往后走到下一个整 10 分钟（已经在整点上就走一整步）。 */
export function stepTime(t: number, dir: 1 | -1): number {
  const day = startOfDay(t);
  const offset = t - day;
  const next = dir === 1 ? Math.floor(offset / STEP) * STEP + STEP : Math.ceil(offset / STEP) * STEP - STEP;
  return day + next;
}

// ---------- 改钟点 ----------

/**
 * 改开始的钟点：取结束之前最近的那一次（跨零点的活动改到零点后也对）；
 * 新的开始已经不早于结束时，保持时长整体后移。
 */
export function setStartClock(range: Range, hour: number, minute: number): Range {
  const day = startOfDay(range.start);
  const sameDay = atClock(day, hour, minute);
  const nextDay = atClock(addDays(day, 1), hour, minute);
  if (nextDay < range.end) return { start: nextDay, end: range.end };
  if (sameDay < range.end) return { start: sameDay, end: range.end };
  return { start: sameDay, end: sameDay + (range.end - range.start) };
}

/** 改结束的钟点：开始之后第一次到这个钟点，不晚于开始就算次日。 */
export function setEndClock(start: number, hour: number, minute: number): number {
  const day = startOfDay(start);
  const sameDay = atClock(day, hour, minute);
  return sameDay > start ? sameDay : atClock(addDays(day, 1), hour, minute);
}

// ---------- 相邻活动与空档 ----------

/**
 * 一段时间前后最近的活动边界：
 * prevEnd 是早于 end 的最近一个结束时刻，nextStart 是晚于 start 的最近一个开始时刻。
 */
export function neighborEdges(db: Database, start: number | null, end: number, excludeId?: ID): { prevEnd: number | null; nextStart: number | null } {
  const from = start ?? end - MINUTE;
  let prevEnd: number | null = null;
  let nextStart: number | null = null;
  for (const a of activitiesSorted(db)) {
    if (a.id === excludeId) continue;
    if (a.end < end && end - a.end <= LOOKAROUND && (prevEnd === null || a.end > prevEnd)) prevEnd = a.end;
    if (a.start !== null && a.start > from && a.start - from <= LOOKAROUND && (nextStart === null || a.start < nextStart)) nextStart = a.start;
  }
  return { prevEnd, nextStart };
}

/**
 * 某一天里夹在两段记录之间、还没有记录的时段（从前一天延续过来的空档也算）。
 * 今天的最后一段记录到此刻之间也算一段；当天第一条之前、最后一条之后没有边界，不算。
 * 开始时间未知的活动只占它的结束时刻。
 */
export function gapsOn(db: Database, dayStart: number, now: number, minMs: number = STEP): Range[] {
  const dayEnd = addDays(dayStart, 1);
  const cur = floorToMinute(now);
  const spans: Array<[number, number]> = activitiesSorted(db)
    .filter((a) => a.end > dayStart - LOOKAROUND && (a.start ?? a.end) < dayEnd)
    .map((a) => [a.start ?? a.end, a.end]);
  if (cur > dayStart && cur <= dayEnd) spans.push([cur, cur]);
  spans.sort((x, y) => x[0] - y[0]);

  const gaps: Range[] = [];
  let covered: number | null = null;
  for (const [s, e] of spans) {
    // 还没发生的时间不算空档
    if (covered !== null && s - covered >= minMs && s > dayStart && covered < cur) gaps.push({ start: covered, end: s });
    covered = covered === null ? e : Math.max(covered, e);
  }
  return gaps;
}

/**
 * 连续补记：上一段补到 from 之后，下一段默认从 from 到下一条活动的开始（今天则不超过此刻）。
 * 已经接上了返回 null；后面没有可接的边界时给半小时。
 */
export function nextSegment(db: Database, from: number, now: number): Range | null {
  let bound: number | null = null;
  for (const a of activitiesSorted(db)) {
    if (a.start !== null && a.start >= from && (bound === null || a.start < bound)) bound = a.start;
  }
  const cur = floorToMinute(now);
  if (cur > from && (bound === null || cur < bound)) bound = cur;
  if (bound === null || bound - from > 12 * HOUR) return { start: from, end: from + 30 * MINUTE };
  if (bound - from < STEP) return null;
  return { start: from, end: bound };
}
