/**
 * 统计：全部由原始数据动态计算，不保存任何汇总结果，
 * 因此修改活动后统计永远与数据一致。
 */

import { activitiesInRange } from './db';
import { normalizeName } from './similarity';
import { activityHasTag, tagsSorted, tagStatusOf } from './tags';
import { DAY, addDays, addMonths, startOfDay, startOfMonth, startOfWeek, startOfYear } from './time';
import type { Activity, ActivityFilter, CategoryId, Database, ID, Range, RangeSpec, Tag } from './types';

export type CategoryKey = CategoryId | 'none';
export const CATEGORY_KEYS: CategoryKey[] = ['basic', 'extended', 'none'];

export const EMPTY_FILTER: ActivityFilter = { text: '', categories: [], tagIds: [], tagMode: 'any' };

type Interval = [number, number];

/** 活动落在区间内的部分；开始时间未知或没有交集时为 null。 */
export function clip(a: Pick<Activity, 'start' | 'end'>, range: Range): Interval | null {
  if (a.start === null) return null;
  const s = Math.max(a.start, range.from);
  const e = Math.min(a.end, range.to);
  return e > s ? [s, e] : null;
}

/** 若干区间并集的总长度——重叠的时间只算一次。 */
export function unionMs(intervals: Interval[]): number {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curStart = 0;
  let curEnd = -Infinity;
  for (const [s, e] of sorted) {
    if (s > curEnd) {
      if (curEnd > curStart) total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    } else if (e > curEnd) {
      curEnd = e;
    }
  }
  if (curEnd > curStart) total += curEnd - curStart;
  return total;
}

function clippedUnion(activities: Activity[], range: Range): number {
  const intervals: Interval[] = [];
  for (const a of activities) {
    const c = clip(a, range);
    if (c) intervals.push(c);
  }
  return unionMs(intervals);
}

// ---------- 时间范围 ----------

export function resolveRange(spec: RangeSpec, now: number): Range {
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  switch (spec.preset) {
    case 'today':
      return { from: today, to: tomorrow };
    case 'week':
      return { from: startOfWeek(now), to: addDays(startOfWeek(now), 7) };
    case 'month':
      return { from: startOfMonth(now), to: addMonths(startOfMonth(now), 1) };
    case 'last30':
      return { from: addDays(today, -29), to: tomorrow };
    case 'last90':
      return { from: addDays(today, -89), to: tomorrow };
    case 'year':
      return { from: startOfYear(now), to: startOfYear(addDays(startOfYear(now), 370)) };
    case 'custom': {
      const from = spec.from ?? today;
      return { from, to: Math.max(spec.to ?? tomorrow, from + DAY) };
    }
  }
}

/** 把范围截到「此刻」为止，未来的时间不计入未记录时间。 */
export function elapsedPart(range: Range, now: number): Range {
  return { from: range.from, to: Math.max(range.from, Math.min(range.to, now)) };
}

// ---------- 筛选 ----------

export function categoryKeyOf(a: Pick<Activity, 'categoryId'>): CategoryKey {
  return a.categoryId ?? 'none';
}

export function matchesFilter(db: Database, a: Activity, filter: ActivityFilter): boolean {
  const text = filter.text.trim().toLowerCase();
  if (text && !a.name.toLowerCase().includes(text)) return false;
  if (filter.categories.length && !filter.categories.includes(categoryKeyOf(a))) return false;
  if (filter.tagIds.length) {
    const has = (tagId: ID) => activityHasTag(db, a.id, tagId);
    if (filter.tagMode === 'all' ? !filter.tagIds.every(has) : !filter.tagIds.some(has)) return false;
  }
  return true;
}

export function isEmptyFilter(filter: ActivityFilter): boolean {
  return !filter.text.trim() && !filter.categories.length && !filter.tagIds.length;
}

/** 范围内符合条件的活动，按时间升序。 */
export function filterActivities(db: Database, filter: ActivityFilter, range: Range): Activity[] {
  return activitiesInRange(db, range.from, range.to).filter((a) => matchesFilter(db, a, filter));
}

// ---------- 概览 ----------

export interface Summary {
  /** 范围内已经过去的时长。 */
  elapsedMs: number;
  recordedMs: number;
  unrecordedMs: number;
  byCategory: Record<CategoryKey, number>;
  activityCount: number;
  /** 开始时间未知、因而无法计入时长的活动数量。 */
  unknownStartCount: number;
}

export function summarize(db: Database, range: Range, now: number): Summary {
  const span = elapsedPart(range, now);
  const activities = activitiesInRange(db, span.from, span.to);
  const byCategory = { basic: 0, extended: 0, none: 0 } as Record<CategoryKey, number>;
  for (const key of CATEGORY_KEYS) {
    byCategory[key] = clippedUnion(activities.filter((a) => categoryKeyOf(a) === key), span);
  }
  const recordedMs = clippedUnion(activities, span);
  const elapsedMs = span.to - span.from;
  return {
    elapsedMs,
    recordedMs,
    unrecordedMs: Math.max(0, elapsedMs - recordedMs),
    byCategory,
    activityCount: activities.length,
    unknownStartCount: activities.filter((a) => a.start === null).length,
  };
}

// ---------- 自定义分析 ----------

export interface Analysis {
  /** 符合条件的活动所占的总时长（重叠只算一次）。 */
  totalMs: number;
  count: number;
  unknownStartCount: number;
  activities: Activity[];
}

/**
 * 按条件统计。多个标签重叠、或活动本身在时间上重叠时，
 * 总时长取区间并集，不会把同一段时间重复计入。
 */
export function analyze(db: Database, filter: ActivityFilter, range: Range): Analysis {
  const activities = filterActivities(db, filter, range);
  return {
    totalMs: clippedUnion(activities, range),
    count: activities.length,
    unknownStartCount: activities.filter((a) => a.start === null).length,
    activities,
  };
}

// ---------- 按活动名称 ----------

export interface NameStat {
  key: string;
  name: string;
  totalMs: number;
  count: number;
  /** 有时长的记录的平均单次耗时；全部未知时为 null。 */
  averageMs: number | null;
  activities: Activity[];
}

export function byName(db: Database, range: Range, filter: ActivityFilter = EMPTY_FILTER): NameStat[] {
  const groups = new Map<string, Activity[]>();
  for (const a of filterActivities(db, filter, range)) {
    const key = normalizeName(a.name);
    const list = groups.get(key);
    if (list) list.push(a);
    else groups.set(key, [a]);
  }
  const stats: NameStat[] = [];
  for (const [key, activities] of groups) {
    const durations = activities.map((a) => clip(a, range)).filter((c): c is Interval => c !== null).map(([s, e]) => e - s);
    const sum = durations.reduce((x, y) => x + y, 0);
    stats.push({
      key,
      name: activities[activities.length - 1].name,
      totalMs: clippedUnion(activities, range),
      count: activities.length,
      averageMs: durations.length ? sum / durations.length : null,
      activities,
    });
  }
  return stats.sort((a, b) => b.totalMs - a.totalMs || b.count - a.count);
}

// ---------- 按标签 ----------

export interface TagStat {
  tag: Tag;
  totalMs: number;
  count: number;
  /** 范围内尚未判断是否属于该标签的活动数量。 */
  unjudged: number;
}

export function byTag(db: Database, range: Range): TagStat[] {
  const activities = activitiesInRange(db, range.from, range.to);
  return tagsSorted(db).map((tag) => {
    const tagged = activities.filter((a) => activityHasTag(db, a.id, tag.id));
    return {
      tag,
      totalMs: clippedUnion(tagged, range),
      count: tagged.length,
      unjudged: activities.filter((a) => tagStatusOf(db, a.id, tag.id) === 'unjudged').length,
    };
  });
}

// ---------- 随日期的变化 ----------

export interface SeriesPoint {
  from: number;
  to: number;
  values: Record<CategoryKey, number>;
}

export interface Series {
  bucket: 'day' | 'week' | 'month';
  points: SeriesPoint[];
}

/** 范围较长时自动按周、按月聚合。 */
export function series(db: Database, range: Range, now: number): Series {
  const span = elapsedPart(range, now);
  const days = Math.round((range.to - range.from) / DAY);
  const bucket: Series['bucket'] = days <= 45 ? 'day' : days <= 210 ? 'week' : 'month';
  const stepStart = bucket === 'day' ? startOfDay : bucket === 'week' ? startOfWeek : startOfMonth;
  const next = (t: number) => (bucket === 'day' ? addDays(t, 1) : bucket === 'week' ? addDays(t, 7) : addMonths(t, 1));

  const activities = activitiesInRange(db, span.from, span.to);
  const points: SeriesPoint[] = [];
  for (let from = stepStart(range.from); from < range.to; from = next(from)) {
    const to = next(from);
    const cell: Range = { from: Math.max(from, span.from), to: Math.min(to, span.to) };
    const values = { basic: 0, extended: 0, none: 0 } as Record<CategoryKey, number>;
    if (cell.to > cell.from) {
      const inCell = activities.filter((a) => a.start !== null && a.end > cell.from && a.start < cell.to);
      for (const key of CATEGORY_KEYS) values[key] = clippedUnion(inCell.filter((a) => categoryKeyOf(a) === key), cell);
    }
    points.push({ from, to, values });
  }
  return { bucket, points };
}
