/**
 * 实际活动的编辑：修改、删除、拆分、合并、补记。
 * 全部是 (db, …) => db 的纯函数；原始消息从不被这里的任何操作改动。
 */

import { activitiesSorted, omit, put } from './db';
import { projectIdOfActivity, projectIdOfPlan } from './projects';
import { relationId } from './tags';
import type { Activity, ActivityTagRelation, CategoryId, Database, ID, TagJudgment, TimeSource } from './types';

export interface ActivityPatch {
  name?: string;
  /** 传 null 表示把开始时间设为未知。 */
  start?: number | null;
  end?: number;
  categoryId?: CategoryId | null;
  note?: string;
}

export function updateActivity(db: Database, id: ID, patch: ActivityPatch, now: number): Database {
  const a = db.activities[id];
  if (!a) return db;
  const next: Activity = { ...a };

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new Error('活动名称不能为空');
    next.name = name;
  }
  if (patch.start !== undefined && patch.start !== a.start) {
    next.start = patch.start;
    next.startSource = patch.start === null ? 'unknown' : 'manual';
  }
  if (patch.end !== undefined && patch.end !== a.end) {
    next.end = patch.end;
    next.endSource = 'manual';
  }
  if (next.start !== null && next.start >= next.end) throw new Error('开始时间需要早于结束时间');
  if (patch.categoryId !== undefined) next.categoryId = patch.categoryId;
  if (patch.note !== undefined) next.note = patch.note.trim();

  const changed = (Object.keys(next) as Array<keyof Activity>).some((k) => next[k] !== a[k]);
  if (!changed) return db;
  next.updatedAt = now;
  return { ...db, activities: put(db.activities, next) };
}

export type ActivityTimes = Pick<Activity, 'start' | 'end' | 'startSource' | 'endSource'>;

/** 把起止时间连同各自的来源恢复成先前的样子，用于撤销一次拖动。 */
export function restoreActivityTimes(db: Database, id: ID, times: ActivityTimes, now: number): Database {
  const a = db.activities[id];
  if (!a) return db;
  if (a.start === times.start && a.end === times.end && a.startSource === times.startSource && a.endSource === times.endSource) return db;
  const next: Activity = { ...a, start: times.start, end: times.end, startSource: times.startSource, endSource: times.endSource, updatedAt: now };
  return { ...db, activities: put(db.activities, next) };
}

/** 删除活动及其标签判断、计划关联。对应的原始消息保留。 */
export function deleteActivity(db: Database, id: ID): Database {
  if (!db.activities[id]) return db;
  return {
    ...db,
    activities: omit(db.activities, [id]),
    activityTagRelations: omit(
      db.activityTagRelations,
      Object.values(db.activityTagRelations).filter((r) => r.activityId === id).map((r) => r.id),
    ),
    planActivityRelations: omit(
      db.planActivityRelations,
      Object.values(db.planActivityRelations).filter((r) => r.activityId === id).map((r) => r.id),
    ),
  };
}

export interface ManualActivityInput {
  name: string;
  start: number;
  end: number;
  categoryId?: CategoryId | null;
  note?: string;
  /** 所属项目，可不填，之后也能再关联。 */
  projectId?: ID | null;
}

/** 补记一段遗漏的活动（不产生原始消息）。 */
export function addManualActivity(db: Database, input: ManualActivityInput, now: number, id: ID): Database {
  const name = input.name.trim();
  if (!name) throw new Error('活动名称不能为空');
  if (input.start >= input.end) throw new Error('开始时间需要早于结束时间');
  if (input.projectId && !db.projects[input.projectId]) throw new Error('所选的项目已经不存在');
  const activity: Activity = {
    id,
    name,
    start: input.start,
    end: input.end,
    startSource: 'manual',
    endSource: 'manual',
    categoryId: input.categoryId ?? null,
    note: input.note?.trim() ?? '',
    messageIds: [],
    createdAt: now,
    updatedAt: now,
  };
  if (input.projectId) activity.projectId = input.projectId;
  return { ...db, activities: put(db.activities, activity) };
}

/**
 * 在 at 处把一条活动拆成两段。
 * 前段保留原 id；后段使用 newActivityId，并继承分类、标签判断、计划关联、所属项目和来源消息。
 */
export function splitActivity(
  db: Database,
  id: ID,
  at: number,
  now: number,
  newActivityId: ID,
  names: { first?: string; second?: string } = {},
): Database {
  const a = db.activities[id];
  if (!a) return db;
  if (at >= a.end || (a.start !== null && at <= a.start)) throw new Error('拆分时间需要落在活动的开始和结束之间');

  const first: Activity = { ...a, end: at, endSource: 'manual', name: names.first?.trim() || a.name, updatedAt: now };
  const second: Activity = {
    ...a,
    id: newActivityId,
    start: at,
    startSource: 'manual',
    name: names.second?.trim() || a.name,
    note: '',
    createdAt: now,
    updatedAt: now,
  };

  let tagRelations = db.activityTagRelations;
  for (const r of Object.values(db.activityTagRelations)) {
    if (r.activityId === id) tagRelations = put(tagRelations, { ...r, id: relationId(newActivityId, r.tagId), activityId: newActivityId });
  }
  let planRelations = db.planActivityRelations;
  for (const r of Object.values(db.planActivityRelations)) {
    if (r.activityId === id) planRelations = put(planRelations, { ...r, id: `${r.planId}|${newActivityId}`, activityId: newActivityId, createdAt: now });
  }

  return {
    ...db,
    activities: put(put(db.activities, first), second),
    activityTagRelations: tagRelations,
    planActivityRelations: planRelations,
  };
}

/**
 * 把若干条活动合并为一条，覆盖从最早开始到最晚结束的整个区间。
 *  - 保留结束最早那条的 id；名称用「 + 」连接（去重）；
 *  - 分类：已分类的各条一致则沿用，冲突则回到未分类；
 *  - 标签：任一条属于即属于；全部判断为不属于才算不属于；否则回到尚未判断；
 *  - 计划关联：沿用按时间顺序找到的第一个；
 *  - 项目：各段归属的项目一致则沿用，不一致则回到不属于任何项目，由用户重新指定；
 *  - 来源消息取并集。
 */
export function mergeActivities(db: Database, ids: ID[], now: number): Database {
  const list = [...new Set(ids)]
    .map((id) => db.activities[id])
    .filter((a): a is Activity => Boolean(a))
    .sort((a, b) => a.end - b.end || (a.start ?? a.end) - (b.start ?? b.end));
  if (list.length < 2) return db;

  const keep = list[0];
  const last = list[list.length - 1];
  const removedIds = list.slice(1).map((a) => a.id);
  const mergedIds = new Set(list.map((a) => a.id));

  // 最早的一段开始时间未知时，合并后的开始时间同样未知。
  let start: number | null = null;
  let startSource: TimeSource = 'unknown';
  if (keep.start !== null) {
    const earliest = list.reduce((m, a) => (a.start !== null && a.start < (m.start as number) ? a : m), keep);
    start = earliest.start;
    startSource = earliest.startSource;
  }

  const classified = [...new Set(list.map((a) => a.categoryId).filter((c): c is CategoryId => c !== null))];
  // 合并前各段实际归属的项目（含从计划继承的）。
  const projectIds = [...new Set(list.map((a) => projectIdOfActivity(db, a.id)).filter((p): p is ID => p !== null))];
  const merged: Activity = {
    ...keep,
    name: [...new Set(list.map((a) => a.name))].join(' + '),
    start,
    startSource,
    end: last.end,
    endSource: last.endSource,
    categoryId: classified.length === 1 ? classified[0] : null,
    note: list.map((a) => a.note).filter(Boolean).join('\n'),
    messageIds: [...new Set(list.flatMap((a) => a.messageIds))],
    updatedAt: now,
  };

  // 标签判断
  const judgments = new Map<ID, TagJudgment[]>();
  const oldTagRelationIds: ID[] = [];
  for (const r of Object.values(db.activityTagRelations)) {
    if (!mergedIds.has(r.activityId)) continue;
    oldTagRelationIds.push(r.id);
    judgments.set(r.tagId, [...(judgments.get(r.tagId) ?? []), r.status]);
  }
  let tagRelations = omit(db.activityTagRelations, oldTagRelationIds);
  for (const [tagId, statuses] of judgments) {
    let status: TagJudgment | null = null;
    if (statuses.includes('yes')) status = 'yes';
    else if (statuses.length === list.length) status = 'no';
    if (status) {
      const relation: ActivityTagRelation = { id: relationId(keep.id, tagId), activityId: keep.id, tagId, status, judgedAt: now };
      tagRelations = put(tagRelations, relation);
    }
  }

  // 计划关联
  const planLinks = Object.values(db.planActivityRelations).filter((r) => mergedIds.has(r.activityId));
  let planRelations = omit(db.planActivityRelations, planLinks.map((r) => r.id));
  const firstLink = list.map((a) => planLinks.find((r) => r.activityId === a.id)).find(Boolean);
  if (firstLink) {
    planRelations = put(planRelations, { ...firstLink, id: `${firstLink.planId}|${keep.id}`, activityId: keep.id });
  }

  // 项目：只有在跟随计划得不到想要的结果时，才在活动上明确记下。
  const project = projectIds.length === 1 ? projectIds[0] : null;
  const linkedPlan = firstLink ? db.plans[firstLink.planId] : null;
  const inherited = linkedPlan ? projectIdOfPlan(db, linkedPlan) : null;
  if (project === inherited) delete merged.projectId;
  else merged.projectId = project;

  return {
    ...db,
    activities: put(omit(db.activities, removedIds), merged),
    activityTagRelations: tagRelations,
    planActivityRelations: planRelations,
  };
}

/** 时间顺序上的前一条、后一条活动（用于「与相邻活动合并」）。 */
export function neighborsOf(db: Database, id: ID): { prev: Activity | null; next: Activity | null } {
  const sorted = activitiesSorted(db);
  const i = sorted.findIndex((a) => a.id === id);
  if (i < 0) return { prev: null, next: null };
  return { prev: sorted[i - 1] ?? null, next: sorted[i + 1] ?? null };
}

/** 活动时长；开始时间未知时为 null。 */
export function durationOf(a: Pick<Activity, 'start' | 'end'>): number | null {
  return a.start === null ? null : a.end - a.start;
}
