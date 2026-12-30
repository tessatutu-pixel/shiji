/**
 * 项目：有截止时间的具体交付目标，以及围绕它的时间安排与实际投入。
 *
 * 五个概念严格分开，互不推导：
 *  - 截止时间：最晚需要完成的时间点；
 *  - 预计耗时：用户对所需时间的预测；
 *  - 已分配时间：用户为项目安排的计划时长；
 *  - 实际投入：归属到项目的真实活动时长；
 *  - 未来已分配：此刻之后尚未执行的计划时长。
 *
 * 时间安排有两种精度：
 *  - 日期级分配（Allocation）：哪一天、给多久，不定具体时段；
 *  - 具体时段：带 projectId 的计划（Plan），与计划页是同一份数据。
 * 同一天两者取较大值作为「当日已分配」，不相加：先给周二分配 3 小时，再把其中 2 小时
 * 排到下午，当日已分配仍是 3 小时，其中 2 小时已定时段、1 小时未定。
 *
 * 所有数字都从计划、活动和分配记录即时算出，不保存汇总结果，
 * 所以修改、拆分、合并、删除活动或调整计划之后，项目的统计立刻一致。
 */

import { planIdOfActivity } from './compare';
import { activitiesSorted, memo, omit, put } from './db';
import { unionMs } from './stats';
import { DAY, MINUTE, addDays, addMonths, dayKey, fromDateInput, startOfDay, startOfMonth, startOfWeek } from './time';
import type { Activity, Allocation, Database, ID, Plan, Project, Range } from './types';

type Interval = [number, number];

// ---------- 项目本身 ----------

export interface ProjectInput {
  name: string;
  deadline: number;
  estimateMin?: number | null;
  note?: string;
}

function normalize(input: ProjectInput): Pick<Project, 'name' | 'deadline' | 'estimateMin' | 'note'> {
  const name = input.name.trim();
  if (!name) throw new Error('项目名称不能为空');
  if (!Number.isFinite(input.deadline)) throw new Error('请填写截止时间');
  const estimate = input.estimateMin;
  if (estimate != null && (!Number.isFinite(estimate) || estimate <= 0)) throw new Error('预计总耗时需要大于 0');
  return { name, deadline: input.deadline, estimateMin: estimate == null ? null : Math.round(estimate), note: input.note?.trim() ?? '' };
}

/** 创建项目。只有名称和截止时间是必填的，时间安排可以之后再补。 */
export function createProject(db: Database, input: ProjectInput, now: number, id: ID): Database {
  const fields = normalize(input);
  const project: Project = {
    ...fields,
    id,
    initialEstimateMin: fields.estimateMin,
    completedAt: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  return { ...db, projects: put(db.projects, project) };
}

export interface ProjectPatch extends Partial<ProjectInput> {
  /** 修改实际完成时间；只对已完成的项目有效。 */
  completedAt?: number;
  /** 把「最初预计」也改成当前的预计值（用于更正填错的数字）。 */
  resetInitialEstimate?: boolean;
}

export function updateProject(db: Database, id: ID, patch: ProjectPatch, now: number): Database {
  const p = db.projects[id];
  if (!p) return db;
  const fields = normalize({ name: p.name, deadline: p.deadline, estimateMin: p.estimateMin, note: p.note, ...patch });
  const next: Project = { ...p, ...fields };
  // 第一次填上预计耗时的那一刻，它就是「最初预计」。
  if (p.initialEstimateMin === null || patch.resetInitialEstimate) next.initialEstimateMin = fields.estimateMin;
  if (patch.completedAt !== undefined && p.completedAt !== null) {
    if (!Number.isFinite(patch.completedAt)) throw new Error('请填写完成时间');
    next.completedAt = patch.completedAt;
  }
  const changed = (Object.keys(next) as Array<keyof Project>).some((k) => next[k] !== p[k]);
  if (!changed) return db;
  next.updatedAt = now;
  return { ...db, projects: put(db.projects, next) };
}

/** 标记完成 / 取消完成。完成时间默认为此刻，之后可以再改。 */
export function setProjectDone(db: Database, id: ID, done: boolean, now: number, completedAt: number = now): Database {
  const p = db.projects[id];
  if (!p || (p.completedAt !== null) === done) return db;
  return { ...db, projects: put(db.projects, { ...p, completedAt: done ? completedAt : null, updatedAt: now }) };
}

/** 归档 / 取消归档。归档不改变项目的任何数据，只是把它从日常视图里收起来。 */
export function setProjectArchived(db: Database, id: ID, archived: boolean, now: number): Database {
  const p = db.projects[id];
  if (!p || (p.archivedAt !== null) === archived) return db;
  return { ...db, projects: put(db.projects, { ...p, archivedAt: archived ? now : null, updatedAt: now }) };
}

/**
 * 删除项目，连同它的日期级分配。属于它的计划和活动都保留，只是不再属于任何项目。
 * 想留着历史数据供以后参考时，应当归档而不是删除。
 */
export function deleteProject(db: Database, id: ID, now: number): Database {
  if (!db.projects[id]) return db;
  let plans = db.plans;
  for (const p of Object.values(db.plans)) {
    if (p.projectId === id) plans = put(plans, { ...p, projectId: null, updatedAt: now });
  }
  let activities = db.activities;
  for (const a of Object.values(db.activities)) {
    if (a.projectId !== id) continue;
    const next: Activity = { ...a, updatedAt: now };
    delete next.projectId;
    activities = put(activities, next);
  }
  return {
    ...db,
    projects: omit(db.projects, [id]),
    allocations: omit(
      db.allocations,
      Object.values(db.allocations).filter((a) => a.projectId === id).map((a) => a.id),
    ),
    plans,
    activities,
  };
}

export const isDone = (p: Project) => p.completedAt !== null;
export const isArchived = (p: Project) => p.archivedAt !== null;

export type ProjectStatus = 'active' | 'done' | 'archived';

/** 总览里的三个分组：进行中、已完成（未归档）、已归档。 */
export function statusOf(p: Project): ProjectStatus {
  return isArchived(p) ? 'archived' : isDone(p) ? 'done' : 'active';
}

// ---------- 日期级分配 ----------

export const allocationId = (projectId: ID, day: string): ID => `${projectId}|${day}`;

const MAX_DAY_MINUTES = 24 * 60;

/** 给某个项目在某一天分配时间（只定哪一天、多久）。minutes 为 0 即取消这一天的分配。 */
export function setAllocation(db: Database, projectId: ID, dayStart: number, minutes: number, now: number): Database {
  if (!db.projects[projectId]) return db;
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error('分配的时间需要是不小于 0 的数字');
  if (minutes > MAX_DAY_MINUTES) throw new Error('一天最多分配 24 小时');
  const day = dayKey(dayStart);
  const id = allocationId(projectId, day);
  const existing = db.allocations[id];
  const rounded = Math.round(minutes);
  if (rounded === 0) return existing ? { ...db, allocations: omit(db.allocations, [id]) } : db;
  if (existing?.minutes === rounded) return db;
  const allocation: Allocation = { id, projectId, day, minutes: rounded, createdAt: existing?.createdAt ?? now, updatedAt: now };
  return { ...db, allocations: put(db.allocations, allocation) };
}

/**
 * 把某一天「还没定具体时段」的那部分分配挪到另一天，总的已分配时间不变：
 * 已经排好的时段留在原处；目标那天在原有安排之上加上挪过来的这部分。
 */
export function moveAllocation(db: Database, projectId: ID, fromDay: number, toDay: number, now: number): Database {
  if (dayKey(fromDay) === dayKey(toDay)) return db;
  const from = projectDay(db, projectId, startOfDay(fromDay));
  if (from.unslottedMs <= 0) return db;
  const to = projectDay(db, projectId, startOfDay(toDay));
  const moved = setAllocation(db, projectId, toDay, (to.plannedMs + from.unslottedMs) / MINUTE, now);
  return setAllocation(moved, projectId, fromDay, (from.allocMs - from.unslottedMs) / MINUTE, now);
}

// ---------- 计划、活动与项目的归属 ----------

/** 计划所属的项目；项目已不存在时视为不属于任何项目。 */
export function projectIdOfPlan(db: Database, plan: Pick<Plan, 'projectId'>): ID | null {
  return plan.projectId && db.projects[plan.projectId] ? plan.projectId : null;
}

/** 活动从它所对应的计划那里继承来的项目。 */
export function inheritedProjectId(db: Database, activityId: ID): ID | null {
  const planId = planIdOfActivity(db, activityId);
  const plan = planId ? db.plans[planId] : null;
  return plan ? projectIdOfPlan(db, plan) : null;
}

function effectiveProjectId(db: Database, a: Activity): ID | null {
  if (a.projectId === undefined) return inheritedProjectId(db, a.id);
  return a.projectId !== null && db.projects[a.projectId] ? a.projectId : null;
}

/** 活动实际归属的项目：用户指定的优先，否则跟随它所对应的计划。 */
export function projectIdOfActivity(db: Database, activityId: ID): ID | null {
  const a = db.activities[activityId];
  return a ? effectiveProjectId(db, a) : null;
}

/**
 * 设置一批活动的项目归属（事后关联、批量关联、修改、取消都走这里）。
 *  - 项目 ID：归入该项目；
 *  - null：不属于任何项目（若它对应的计划属于某个项目，会记下这是用户明确的选择）；
 *  - 'inherit'：清除指定，重新跟随对应的计划。
 */
export function setActivitiesProject(db: Database, activityIds: ID[], target: ID | null | 'inherit', now: number): Database {
  if (typeof target === 'string' && target !== 'inherit' && !db.projects[target]) return db;
  let activities = db.activities;
  for (const id of activityIds) {
    const a = db.activities[id];
    if (!a) continue;
    let value: ID | null | undefined;
    if (target === 'inherit') value = undefined;
    else if (target === null) value = inheritedProjectId(db, id) === null ? undefined : null;
    else value = target;
    if (a.projectId === value) continue;
    const next: Activity = { ...a, updatedAt: now };
    if (value === undefined) delete next.projectId;
    else next.projectId = value;
    activities = put(activities, next);
  }
  return activities === db.activities ? db : { ...db, activities };
}

// ---------- 按项目、按天汇总 ----------

interface Bucket {
  allocMs: number;
  slots: Interval[];
  actual: Interval[];
  plans: Plan[];
  activities: Activity[];
}

interface Index {
  plans: Map<ID, Plan[]>;
  activities: Map<ID, Activity[]>;
  allocations: Map<ID, Allocation[]>;
  buckets: Map<ID, Map<number, Bucket>>;
}

function push<T>(map: Map<ID, T[]>, key: ID, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** 以整个 Database 对象为键：任何一张表变了都会得到新的 db，索引随之重算。 */
const indexOf = memo((db: Database): Index => {
  const plans = new Map<ID, Plan[]>();
  for (const p of Object.values(db.plans)) {
    if (p.deletedAt !== null) continue;
    const projectId = projectIdOfPlan(db, p);
    if (projectId) push(plans, projectId, p);
  }
  for (const list of plans.values()) list.sort((a, b) => a.start - b.start || a.end - b.end);

  const activities = new Map<ID, Activity[]>();
  for (const a of activitiesSorted(db)) {
    const projectId = effectiveProjectId(db, a);
    if (projectId) push(activities, projectId, a);
  }

  const allocations = new Map<ID, Allocation[]>();
  for (const a of Object.values(db.allocations)) {
    if (db.projects[a.projectId]) push(allocations, a.projectId, a);
  }
  return { plans, activities, allocations, buckets: new Map() };
});

/** 把 [start, end) 按自然日切开。 */
function eachDay(start: number, end: number, fn: (day: number, from: number, to: number) => void) {
  for (let day = startOfDay(start); day < end; day = addDays(day, 1)) {
    const from = Math.max(start, day);
    const to = Math.min(end, addDays(day, 1));
    if (to > from) fn(day, from, to);
  }
}

function bucketsOf(db: Database, projectId: ID): Map<number, Bucket> {
  const index = indexOf(db);
  const cached = index.buckets.get(projectId);
  if (cached) return cached;

  const map = new Map<number, Bucket>();
  const at = (day: number): Bucket => {
    let b = map.get(day);
    if (!b) map.set(day, (b = { allocMs: 0, slots: [], actual: [], plans: [], activities: [] }));
    return b;
  };
  for (const allocation of index.allocations.get(projectId) ?? []) {
    const day = fromDateInput(allocation.day);
    if (day !== null && allocation.minutes > 0) at(day).allocMs = allocation.minutes * MINUTE;
  }
  for (const p of index.plans.get(projectId) ?? []) {
    eachDay(p.start, p.end, (day, from, to) => {
      const b = at(day);
      b.slots.push([from, to]);
      b.plans.push(p);
    });
  }
  for (const a of index.activities.get(projectId) ?? []) {
    // 开始时间未知的活动只计次数，归在它结束的那一天。
    if (a.start === null) at(startOfDay(a.end - 1)).activities.push(a);
    else if (a.end <= a.start) at(startOfDay(a.start)).activities.push(a);
    else {
      eachDay(a.start, a.end, (day, from, to) => {
        const b = at(day);
        b.actual.push([from, to]);
        b.activities.push(a);
      });
    }
  }
  index.buckets.set(projectId, map);
  return map;
}

/** 某个项目在某一天的计划与实际。 */
export interface ProjectDay {
  /** 当天 00:00。 */
  day: number;
  /** 日期级分配的时长。 */
  allocMs: number;
  /** 已确定具体时段的时长（当天的计划时段，重叠只算一次）。 */
  slotMs: number;
  /** 当日已分配 = 日期级分配与已定时段中较大的一个。两者不相加。 */
  plannedMs: number;
  /** 尚未确定具体时段 = 当日已分配 − 已定时段。 */
  unslottedMs: number;
  /** 当天的实际投入（重叠只算一次）。 */
  actualMs: number;
  plans: Plan[];
  activities: Activity[];
}

function toDay(day: number, b: Bucket | undefined): ProjectDay {
  const allocMs = b?.allocMs ?? 0;
  const slotMs = b ? unionMs(b.slots) : 0;
  const plannedMs = Math.max(allocMs, slotMs);
  return {
    day,
    allocMs,
    slotMs,
    plannedMs,
    unslottedMs: plannedMs - slotMs,
    actualMs: b ? unionMs(b.actual) : 0,
    plans: b?.plans ?? [],
    activities: b?.activities ?? [],
  };
}

export function projectDay(db: Database, projectId: ID, dayStart: number): ProjectDay {
  return toDay(dayStart, bucketsOf(db, projectId).get(dayStart));
}

/** 属于某个项目的计划时段（不含已删除），按开始时间升序。 */
export function projectPlans(db: Database, projectId: ID): Plan[] {
  return indexOf(db).plans.get(projectId) ?? [];
}

/** 归属到某个项目的实际活动（含从计划继承的），按结束时间升序。 */
export function projectActivities(db: Database, projectId: ID): Activity[] {
  return indexOf(db).activities.get(projectId) ?? [];
}

export interface ProjectTotals {
  /** 预计总耗时；未填写时为 null。 */
  estimateMs: number | null;
  /** 累计计划分配：各天「当日已分配」之和。 */
  plannedMs: number;
  /** 其中已确定具体时段的部分。 */
  slotMs: number;
  /** 此刻之前的计划分配。 */
  plannedPastMs: number;
  /** 未来已分配：此刻之后尚未执行的计划时长（今天还没到的时段、今天未定时段的部分、之后各天）。 */
  plannedFutureMs: number;
  /** 实际累计投入。项目未完成时它只是「已投入」，不是最终耗时，也不代表进度。 */
  actualMs: number;
  activityCount: number;
  /** 开始时间未知、因而没有计入时长的活动数量。 */
  unknownStartCount: number;
  firstActualAt: number | null;
  lastActualAt: number | null;
  /** 有计划或实际的日子，按日期升序。 */
  days: ProjectDay[];
}

const clipTo = (intervals: Interval[], from: number, to: number): Interval[] =>
  intervals.map(([s, e]) => [Math.max(s, from), Math.min(e, to)] as Interval).filter(([s, e]) => e > s);

export function projectTotals(db: Database, project: Project, now: number): ProjectTotals {
  const buckets = bucketsOf(db, project.id);
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);

  const days: ProjectDay[] = [];
  let plannedMs = 0;
  let slotMs = 0;
  let plannedPastMs = 0;
  let actualMs = 0;
  for (const day of [...buckets.keys()].sort((a, b) => a - b)) {
    const bucket = buckets.get(day) as Bucket;
    const d = toDay(day, bucket);
    if (d.plannedMs === 0 && d.activities.length === 0) continue;
    days.push(d);
    plannedMs += d.plannedMs;
    slotMs += d.slotMs;
    actualMs += d.actualMs;
    if (day < today) plannedPastMs += d.plannedMs;
    // 今天：已经过去的具体时段算作过去；还没到的时段和没定时段的部分都还在后面。
    else if (day < tomorrow) plannedPastMs += unionMs(clipTo(bucket.slots, day, now));
  }

  const activities = projectActivities(db, project.id);
  const known = activities.filter((a) => a.start !== null);
  return {
    estimateMs: project.estimateMin === null ? null : project.estimateMin * MINUTE,
    plannedMs,
    slotMs,
    plannedPastMs,
    plannedFutureMs: plannedMs - plannedPastMs,
    actualMs,
    activityCount: activities.length,
    unknownStartCount: activities.length - known.length,
    firstActualAt: known.length ? Math.min(...known.map((a) => a.start as number)) : null,
    lastActualAt: activities.length ? Math.max(...activities.map((a) => a.end)) : null,
    days,
  };
}

// ---------- 总览 ----------

export type DeadlineBucket = 'overdue' | 'today' | 'week' | 'next-week' | 'later';

/** 截止时间落在哪一段：已过期、今天、本周余下、下周、更晚。 */
export function deadlineBucket(deadline: number, now: number): DeadlineBucket {
  if (deadline < now) return 'overdue';
  const weekEnd = addDays(startOfWeek(now), 7);
  if (deadline < addDays(startOfDay(now), 1)) return 'today';
  if (deadline < weekEnd) return 'week';
  if (deadline < addDays(weekEnd, 7)) return 'next-week';
  return 'later';
}

export type DeadlineRange = { preset: 'all' | 'week' | 'next-week' | 'month' } | { preset: 'custom'; from: number; to: number };

export function resolveDeadlineRange(range: DeadlineRange, now: number): Range | null {
  switch (range.preset) {
    case 'all':
      return null;
    case 'week':
      return { from: startOfWeek(now), to: addDays(startOfWeek(now), 7) };
    case 'next-week':
      return { from: addDays(startOfWeek(now), 7), to: addDays(startOfWeek(now), 14) };
    case 'month':
      return { from: startOfMonth(now), to: addMonths(startOfMonth(now), 1) };
    case 'custom':
      return { from: range.from, to: Math.max(range.to, range.from + DAY) };
  }
}

/**
 * 某一状态下、截止时间落在范围内的项目。
 *  - 进行中：按截止时间从近到远；已经过期但还没完成的项目不受范围限制，始终列出；
 *  - 已完成：按完成时间从新到旧；已归档：按归档时间从新到旧。
 */
export function listProjects(db: Database, status: ProjectStatus, range: Range | null, now: number): Project[] {
  const list = Object.values(db.projects).filter((p) => {
    if (statusOf(p) !== status) return false;
    if (!range) return true;
    if (status === 'active' && p.deadline < now) return true;
    return p.deadline >= range.from && p.deadline < range.to;
  });
  const tie = (a: Project, b: Project) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
  if (status === 'active') return list.sort((a, b) => a.deadline - b.deadline || tie(a, b));
  if (status === 'done') return list.sort((a, b) => (b.completedAt as number) - (a.completedAt as number) || tie(a, b));
  return list.sort((a, b) => (b.archivedAt as number) - (a.archivedAt as number) || tie(a, b));
}

/** 可以往里安排时间、关联活动的项目：进行中的，按截止时间排序。 */
export function activeProjects(db: Database): Project[] {
  return listProjects(db, 'active', null, 0);
}

// ---------- 周度分配 ----------

export interface WeekRow {
  project: Project;
  /** 一周七天，周一到周日。 */
  cells: ProjectDay[];
  weekPlannedMs: number;
  weekActualMs: number;
  /** 截止时间落在这一周的第几天（0–6）；不在这一周时为 null。 */
  deadlineIndex: number | null;
}

export interface WeekMatrix {
  days: number[];
  rows: WeekRow[];
  /** 每天分配给各个项目的时间合计。 */
  plannedByDay: number[];
  actualByDay: number[];
  /** 每天不属于任何项目的日程时长，供安排时参考。 */
  otherPlannedByDay: number[];
}

/**
 * 一周的项目 × 日期矩阵。
 * 行：全部进行中的项目，加上这一周里有计划或实际投入的已完成 / 已归档项目（回看过去的周时仍然看得到）。
 */
export function weekMatrix(db: Database, weekStart: number): WeekMatrix {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const weekEnd = addDays(weekStart, 7);

  const rows: WeekRow[] = [];
  for (const project of Object.values(db.projects)) {
    const buckets = bucketsOf(db, project.id);
    const cells = days.map((day) => toDay(day, buckets.get(day)));
    const weekPlannedMs = cells.reduce((sum, c) => sum + c.plannedMs, 0);
    const weekActualMs = cells.reduce((sum, c) => sum + c.actualMs, 0);
    const touched = weekPlannedMs > 0 || cells.some((c) => c.activities.length > 0);
    if (statusOf(project) !== 'active' && !touched) continue;
    const inWeek = project.deadline >= weekStart && project.deadline < weekEnd;
    rows.push({ project, cells, weekPlannedMs, weekActualMs, deadlineIndex: inWeek ? days.findIndex((d, i) => project.deadline >= d && (i === 6 || project.deadline < days[i + 1])) : null });
  }
  rows.sort((a, b) => a.project.deadline - b.project.deadline || a.project.createdAt - b.project.createdAt || (a.project.id < b.project.id ? -1 : 1));

  const others = Object.values(db.plans).filter((p) => p.deletedAt === null && projectIdOfPlan(db, p) === null && p.end > weekStart && p.start < weekEnd);
  return {
    days,
    rows,
    plannedByDay: days.map((_, i) => rows.reduce((sum, r) => sum + r.cells[i].plannedMs, 0)),
    actualByDay: days.map((_, i) => rows.reduce((sum, r) => sum + r.cells[i].actualMs, 0)),
    otherPlannedByDay: days.map((day) => unionMs(clipTo(others.map((p) => [p.start, p.end] as Interval), day, addDays(day, 1)))),
  };
}

// ---------- 完成后的回顾 ----------

export interface ProjectReview {
  /** 完成时间 − 截止时间；不大于 0 即在截止前完成。 */
  deadlineDeltaMs: number;
  onTime: boolean;
  /** 项目周期：从创建（或更早的第一段实际投入）到完成。 */
  period: Range;
  /** 周期三等分后，每一段里的实际投入。 */
  phases: Array<{ from: number; to: number; actualMs: number }>;
}

/** 已完成项目的回顾；未完成时为 null——在那之前，已投入不是最终耗时。 */
export function projectReview(db: Database, project: Project, totals: ProjectTotals): ProjectReview | null {
  if (project.completedAt === null) return null;
  const from = Math.min(project.createdAt, totals.firstActualAt ?? Infinity, project.completedAt);
  const to = Math.max(project.completedAt, totals.lastActualAt ?? -Infinity, from + MINUTE);
  const intervals = projectActivities(db, project.id)
    .filter((a) => a.start !== null)
    .map((a) => [a.start as number, a.end] as Interval);
  const third = (to - from) / 3;
  const phases = [0, 1, 2].map((i) => {
    const a = Math.round(from + third * i);
    const b = i === 2 ? to : Math.round(from + third * (i + 1));
    return { from: a, to: b, actualMs: unionMs(clipTo(intervals, a, b)) };
  });
  return { deadlineDeltaMs: project.completedAt - project.deadline, onTime: project.completedAt <= project.deadline, period: { from, to }, phases };
}
