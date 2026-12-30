/**
 * 计划与实际对照。
 *
 * 一项计划可以关联多段实际活动（任务可能被打断、分段执行、尚未完成）；
 * 一段实际活动最多关联一项计划。关联关系独立保存，两边的数据互不改写。
 */

import { activitiesInRange, memo, omit, put } from './db';
import { currentPlansOn, hasChangedSince, originalPlansOn } from './plans';
import { SIMILAR_THRESHOLD, similarity } from './similarity';
import { clip, unionMs } from './stats';
import { MINUTE, addDays } from './time';
import type { Activity, Database, ID, Plan, PlanActivityRelation, PlanFields } from './types';

const linkId = (planId: ID, activityId: ID): ID => `${planId}|${activityId}`;

const linkIndex = memo((table: Record<ID, PlanActivityRelation>) => {
  const byActivity = new Map<ID, PlanActivityRelation>();
  const byPlan = new Map<ID, PlanActivityRelation[]>();
  for (const r of Object.values(table)) {
    byActivity.set(r.activityId, r);
    const list = byPlan.get(r.planId);
    if (list) list.push(r);
    else byPlan.set(r.planId, [r]);
  }
  return { byActivity, byPlan };
});

// ---------- 关联 ----------

/** 把一段实际活动关联到某项计划；若它已关联别的计划则改为新的。 */
export function linkActivity(
  db: Database,
  activityId: ID,
  planId: ID,
  now: number,
  source: PlanActivityRelation['source'] = 'manual',
): Database {
  if (!db.activities[activityId] || !db.plans[planId]) return db;
  const existing = linkIndex(db.planActivityRelations).byActivity.get(activityId);
  if (existing?.planId === planId) return db;
  const relations = omit(db.planActivityRelations, existing ? [existing.id] : []);
  return {
    ...db,
    planActivityRelations: put(relations, { id: linkId(planId, activityId), planId, activityId, source, createdAt: now }),
  };
}

export function unlinkActivity(db: Database, activityId: ID): Database {
  const existing = linkIndex(db.planActivityRelations).byActivity.get(activityId);
  if (!existing) return db;
  return { ...db, planActivityRelations: omit(db.planActivityRelations, [existing.id]) };
}

export function planIdOfActivity(db: Database, activityId: ID): ID | null {
  return linkIndex(db.planActivityRelations).byActivity.get(activityId)?.planId ?? null;
}

/** 某项计划关联的全部实际活动，按时间升序。 */
export function planActivities(db: Database, planId: ID): Activity[] {
  return (linkIndex(db.planActivityRelations).byPlan.get(planId) ?? [])
    .map((r) => db.activities[r.activityId])
    .filter((a): a is Activity => Boolean(a))
    .sort((a, b) => (a.start ?? a.end) - (b.start ?? b.end) || a.end - b.end);
}

// ---------- 对照 ----------

/**
 *  - done：用户已标记完成，实际耗时为最终耗时
 *  - in-progress：已有关联的实际活动但未标记完成，耗时只是「已投入」
 *  - not-executed：计划时间已过，没有关联任何实际活动
 *  - upcoming：计划时间未到
 */
export type PlanState = 'done' | 'in-progress' | 'not-executed' | 'upcoming';

export interface CompareRow {
  plan: Plan;
  /** 对照所依据的计划内容（原始版本或当前内容）。 */
  planned: PlanFields;
  /** original：当天开始前已定；added：当天才加入；current：按当前计划对照。 */
  origin: 'original' | 'added' | 'current';
  /** 计划当前状态是否已不同于对照基准（被调整、移走或删除）。 */
  changedSince: boolean;
  state: PlanState;
  activities: Activity[];
  /** 关联活动的时长合计（重叠只算一次）。未完成时是「已投入」而非最终耗时。 */
  actualMs: number;
  actualStart: number | null;
  actualEnd: number | null;
  estimateMs: number | null;
  reservedMs: number;
  /** 实际开始 − 计划开始。 */
  startDeltaMs: number | null;
  /** 实际 − 预计；仅在已完成且填写了预计耗时时给出。 */
  estimateDeltaMs: number | null;
  /** 预留 − 实际；仅在已完成时给出。非负表示预留充足。 */
  reserveMarginMs: number | null;
}

export interface Transition {
  from: CompareRow;
  to: CompareRow;
  /** 计划中两项之间留出的间隔。 */
  plannedMs: number;
  /** 实际从前一项结束到后一项开始经过的时间。 */
  actualMs: number;
}

export interface DayComparison {
  rows: CompareRow[];
  /** 当天没有关联任何计划的实际活动。 */
  unplanned: Activity[];
  transitions: Transition[];
}

/** 单项计划的执行情况。planned 是对照所依据的计划内容（原始版本或当前内容）。 */
export function executionOf(db: Database, plan: Plan, planned: PlanFields, now: number, origin: CompareRow['origin'] = 'current'): CompareRow {
  return buildRow(db, plan, planned, origin, origin !== 'current' && hasChangedSince(plan, planned), now);
}

function buildRow(db: Database, plan: Plan, planned: PlanFields, origin: CompareRow['origin'], changedSince: boolean, now: number): CompareRow {
  const activities = planActivities(db, plan.id);
  const known = activities.filter((a) => a.start !== null);
  const actualMs = unionMs(known.map((a) => [a.start as number, a.end]));
  const actualStart = known.length ? Math.min(...known.map((a) => a.start as number)) : null;
  const actualEnd = activities.length ? Math.max(...activities.map((a) => a.end)) : null;
  const estimateMs = planned.estimateMin === null ? null : planned.estimateMin * MINUTE;
  const reservedMs = planned.end - planned.start;
  const state: PlanState = plan.done ? 'done' : activities.length ? 'in-progress' : now >= planned.end ? 'not-executed' : 'upcoming';
  const finished = state === 'done' && known.length > 0;
  return {
    plan,
    planned,
    origin,
    changedSince,
    state,
    activities,
    actualMs,
    actualStart,
    actualEnd,
    estimateMs,
    reservedMs,
    startDeltaMs: actualStart === null ? null : actualStart - planned.start,
    estimateDeltaMs: finished && estimateMs !== null ? actualMs - estimateMs : null,
    reserveMarginMs: finished ? reservedMs - actualMs : null,
  };
}

/** 对照基准。original：当天开始前定下的原始计划；current：调整后的当前计划。 */
export type CompareBasis = 'original' | 'current';

/**
 * 某一天的计划与实际对照。
 * @param basis original：与原始计划对照（默认）；current：与调整后的当前计划对照。
 */
export function compareDay(db: Database, dayStart: number, now: number, basis: CompareBasis = 'original'): DayComparison {
  const rows: CompareRow[] =
    basis === 'original'
      ? originalPlansOn(db, dayStart).map((e) => buildRow(db, e.plan, e.version, e.origin, hasChangedSince(e.plan, e.version), now))
      : currentPlansOn(db, dayStart).map((p) => buildRow(db, p, p, 'current', false, now));

  const unplanned = activitiesInRange(db, dayStart, addDays(dayStart, 1)).filter((a) => planIdOfActivity(db, a.id) === null);

  const transitions: Transition[] = [];
  const executed = rows.filter((r) => r.actualStart !== null && r.actualEnd !== null);
  for (let i = 0; i + 1 < executed.length; i++) {
    const from = executed[i];
    const to = executed[i + 1];
    transitions.push({
      from,
      to,
      plannedMs: to.planned.start - from.planned.end,
      actualMs: (to.actualStart as number) - (from.actualEnd as number),
    });
  }
  return { rows, unplanned, transitions };
}

// ---------- 关联推荐 ----------

export interface LinkSuggestion {
  activityId: ID;
  planId: ID;
  /** 0–1，越高越可能是同一件事。 */
  score: number;
}

/**
 * 为当天尚未关联的实际活动推荐计划（确定性规则）：
 * 名称相似度达到阈值才推荐；相似度相同时优先时间重叠多的。
 * 推荐只是建议，采纳与否由用户决定。
 */
export function suggestLinks(db: Database, dayStart: number): LinkSuggestion[] {
  const dayEnd = addDays(dayStart, 1);
  const candidates = new Map<ID, { names: string[]; start: number; end: number }>();
  for (const e of originalPlansOn(db, dayStart)) {
    candidates.set(e.plan.id, { names: [e.version.name], start: e.version.start, end: e.version.end });
  }
  for (const p of currentPlansOn(db, dayStart)) {
    const c = candidates.get(p.id);
    if (c) c.names.push(p.name);
    else candidates.set(p.id, { names: [p.name], start: p.start, end: p.end });
  }

  const suggestions: LinkSuggestion[] = [];
  for (const a of activitiesInRange(db, dayStart, dayEnd)) {
    if (planIdOfActivity(db, a.id) !== null) continue;
    let best: LinkSuggestion | null = null;
    for (const [planId, c] of candidates) {
      const nameScore = Math.max(...c.names.map((n) => similarity(n, a.name)));
      if (nameScore < SIMILAR_THRESHOLD) continue;
      const overlap = clip(a, { from: c.start, to: c.end });
      const overlapRatio = overlap ? (overlap[1] - overlap[0]) / Math.max(1, c.end - c.start) : 0;
      const score = Math.min(1, nameScore * 0.8 + Math.min(1, overlapRatio) * 0.2);
      if (!best || score > best.score) best = { activityId: a.id, planId, score };
    }
    if (best) suggestions.push(best);
  }
  return suggestions;
}
