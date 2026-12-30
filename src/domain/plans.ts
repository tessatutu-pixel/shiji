/**
 * 日程计划与版本历史。
 *
 * 每次创建、修改、删除都会追加一条 PlanVersion 快照，计划本身（Plan）只表示当前状态。
 * 因此当天怎么调整日程都不会丢失最初的安排。
 *
 * 「原始计划」的定义（某一天 D）：
 *  - 该计划在 D 日 00:00 之前最后保存的版本，若它安排在 D 日且未被删除，即为原始计划；
 *  - 若该计划是 D 日当天才加入的（当天新建，或当天从别的日期挪进来），
 *    取它第一次出现在 D 日的那个版本，并标记为「当天加入」。
 */

import { memo, put } from './db';
import { DAY, HOUR, MINUTE, addDays } from './time';
import type { CategoryId, Database, ID, Plan, PlanFields, PlanVersion } from './types';

export interface PlanInput {
  name: string;
  start: number;
  end: number;
  estimateMin?: number | null;
  categoryId?: CategoryId | null;
  tagIds?: ID[];
  note?: string;
  /** 所属项目，可不填。它不属于计划内容，修改它不产生历史版本。 */
  projectId?: ID | null;
}

function normalize(input: PlanInput): PlanFields {
  const name = input.name.trim();
  if (!name) throw new Error('计划名称不能为空');
  if (input.end <= input.start) throw new Error('结束时间需要晚于开始时间');
  if (input.end - input.start > 2 * DAY) throw new Error('单项计划最长不超过两天');
  const estimate = input.estimateMin;
  if (estimate != null && (!Number.isFinite(estimate) || estimate <= 0)) throw new Error('预计耗时需要大于 0');
  return {
    name,
    start: input.start,
    end: input.end,
    estimateMin: estimate ?? null,
    categoryId: input.categoryId ?? null,
    tagIds: [...new Set(input.tagIds ?? [])],
    note: input.note?.trim() ?? '',
  };
}

const fieldsOf = (p: PlanFields): PlanFields => ({
  name: p.name,
  start: p.start,
  end: p.end,
  estimateMin: p.estimateMin,
  categoryId: p.categoryId,
  tagIds: p.tagIds,
  note: p.note,
});

function sameFields(a: PlanFields, b: PlanFields): boolean {
  return (
    a.name === b.name &&
    a.start === b.start &&
    a.end === b.end &&
    a.estimateMin === b.estimateMin &&
    a.categoryId === b.categoryId &&
    a.note === b.note &&
    a.tagIds.length === b.tagIds.length &&
    a.tagIds.every((t, i) => t === b.tagIds[i])
  );
}

const versionsByPlan = memo((table: Record<ID, PlanVersion>) => {
  const map = new Map<ID, PlanVersion[]>();
  for (const v of Object.values(table)) {
    const list = map.get(v.planId);
    if (list) list.push(v);
    else map.set(v.planId, [v]);
  }
  // 两台设备各自修改同一条计划后，合并进来的版本序号可能重复；这时按保存时间排。
  for (const list of map.values()) list.sort((a, b) => a.seq - b.seq || a.savedAt - b.savedAt || (a.id < b.id ? -1 : 1));
  return map;
});

/** 某项计划的全部历史版本，从最早到最新。 */
export function planVersions(db: Database, planId: ID): PlanVersion[] {
  return versionsByPlan(db.planVersions).get(planId) ?? [];
}

function appendVersion(db: Database, plan: Plan, change: PlanVersion['change'], now: number, versionId: ID): Database {
  const version: PlanVersion = {
    ...fieldsOf(plan),
    id: versionId,
    planId: plan.id,
    seq: planVersions(db, plan.id).length + 1,
    change,
    deleted: change === 'deleted',
    savedAt: now,
  };
  return { ...db, plans: put(db.plans, plan), planVersions: put(db.planVersions, version) };
}

function checkProject(db: Database, projectId: ID | null | undefined): ID | null {
  if (!projectId) return null;
  if (!db.projects[projectId]) throw new Error('所选的项目已经不存在');
  return projectId;
}

export function createPlan(db: Database, input: PlanInput, now: number, ids: { planId: ID; versionId: ID }): Database {
  const plan: Plan = {
    ...normalize(input),
    id: ids.planId,
    done: false,
    doneAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  const projectId = checkProject(db, input.projectId);
  if (projectId) plan.projectId = projectId;
  return appendVersion(db, plan, 'created', now, ids.versionId);
}

/**
 * 修改计划（含移动）。内容确有变化时才追加新版本；
 * 只改了所属项目时不产生版本——项目归属不是计划内容，对照时也不算「调整过」。
 */
export function updatePlan(db: Database, id: ID, patch: Partial<PlanInput>, now: number, versionId: ID): Database {
  const plan = db.plans[id];
  if (!plan || plan.deletedAt !== null) return db;
  const fields = normalize({ ...fieldsOf(plan), ...patch });
  const current = plan.projectId ?? null;
  const projectId = patch.projectId === undefined || (patch.projectId ?? null) === current ? current : checkProject(db, patch.projectId);
  if (sameFields(fields, plan)) {
    if (projectId === current) return db;
    return { ...db, plans: put(db.plans, { ...plan, projectId, updatedAt: now }) };
  }
  const next: Plan = { ...plan, ...fields, updatedAt: now };
  if (projectId !== current) next.projectId = projectId;
  return appendVersion(db, next, 'edited', now, versionId);
}

/** 整体移动到新的开始时间，预留时长不变。 */
export function movePlan(db: Database, id: ID, newStart: number, now: number, versionId: ID): Database {
  const plan = db.plans[id];
  if (!plan) return db;
  return updatePlan(db, id, { start: newStart, end: newStart + (plan.end - plan.start) }, now, versionId);
}

/** 删除计划：软删除并留下一条版本记录，历史对照仍然可见。 */
export function deletePlan(db: Database, id: ID, now: number, versionId: ID): Database {
  const plan = db.plans[id];
  if (!plan || plan.deletedAt !== null) return db;
  return appendVersion(db, { ...plan, deletedAt: now, updatedAt: now }, 'deleted', now, versionId);
}

/** 标记 / 取消完成。完成状态不是对计划内容的修改，不产生版本。 */
export function setPlanDone(db: Database, id: ID, done: boolean, now: number): Database {
  const plan = db.plans[id];
  if (!plan || plan.done === done) return db;
  return { ...db, plans: put(db.plans, { ...plan, done, doneAt: done ? now : null, updatedAt: now }) };
}

const within = (t: number, dayStart: number) => t >= dayStart && t < addDays(dayStart, 1);

/** 当前安排在某一天的计划（按开始时间排序，不含已删除）。 */
export function currentPlansOn(db: Database, dayStart: number): Plan[] {
  return Object.values(db.plans)
    .filter((p) => p.deletedAt === null && within(p.start, dayStart))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * 新增一项计划时默认的开始时刻：接在当天最后一项计划之后；
 * 今天则不早于此刻；当天还没有安排就从早上 9 点开始。取整到 15 分钟。
 */
export function suggestPlanStart(db: Database, dayStart: number, now: number): number {
  const quarter = 15 * MINUTE;
  const plans = currentPlansOn(db, dayStart);
  let start = plans.length ? Math.max(...plans.map((p) => p.end)) : dayStart + 9 * HOUR;
  if (now >= dayStart && now < addDays(dayStart, 1)) start = Math.max(start, now);
  return Math.min(Math.ceil(start / quarter) * quarter, dayStart + 23 * HOUR);
}

export interface BaselineEntry {
  plan: Plan;
  /** 作为对照基准的版本。 */
  version: PlanVersion;
  /** original：当天开始前就已定下；added：当天才加入。 */
  origin: 'original' | 'added';
}

/** 某项计划在某一天的原始版本；这一天没有它则返回 null。 */
export function baselineVersion(versions: PlanVersion[], dayStart: number): { version: PlanVersion; origin: BaselineEntry['origin'] } | null {
  let before: PlanVersion | null = null;
  for (const v of versions) if (v.savedAt < dayStart) before = v;
  if (before && !before.deleted && within(before.start, dayStart)) return { version: before, origin: 'original' };
  const added = versions.find((v) => v.savedAt >= dayStart && !v.deleted && within(v.start, dayStart));
  return added ? { version: added, origin: 'added' } : null;
}

/** 某一天的原始计划（按计划开始时间排序）。即使之后被移走或删除也仍在其中。 */
export function originalPlansOn(db: Database, dayStart: number): BaselineEntry[] {
  const entries: BaselineEntry[] = [];
  for (const [planId, versions] of versionsByPlan(db.planVersions)) {
    const plan = db.plans[planId];
    const base = plan && baselineVersion(versions, dayStart);
    if (base) entries.push({ plan, ...base });
  }
  return entries.sort((a, b) => a.version.start - b.version.start || a.version.end - b.version.end);
}

/** 计划当前状态是否已偏离给定版本。 */
export function hasChangedSince(plan: Plan, version: PlanFields): boolean {
  return plan.deletedAt !== null || !sameFields(plan, version);
}
