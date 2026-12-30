/**
 * 分析标签与处理进度。
 *
 * 每个标签对每条活动有三种状态：
 *  - 没有关系记录        → 尚未判断
 *  - 关系 status = 'yes' → 已判断，属于该标签
 *  - 关系 status = 'no'  → 已判断，不属于该标签
 * 因此「没有这个标签」和「还没判断过」是两回事，统计时可以直接找到未处理的记录。
 */

import { activitiesSorted, memo, omit, put } from './db';
import type { Activity, ActivityTagRelation, Database, ID, Tag, TagJudgment, TagStatus } from './types';

export const relationId = (activityId: ID, tagId: ID): ID => `${activityId}|${tagId}`;

interface TagIndex {
  byTag: Map<ID, Map<ID, TagJudgment>>;
  byActivity: Map<ID, Map<ID, TagJudgment>>;
}

const indexOf = memo((table: Record<ID, ActivityTagRelation>): TagIndex => {
  const byTag = new Map<ID, Map<ID, TagJudgment>>();
  const byActivity = new Map<ID, Map<ID, TagJudgment>>();
  for (const r of Object.values(table)) {
    let t = byTag.get(r.tagId);
    if (!t) byTag.set(r.tagId, (t = new Map()));
    t.set(r.activityId, r.status);
    let a = byActivity.get(r.activityId);
    if (!a) byActivity.set(r.activityId, (a = new Map()));
    a.set(r.tagId, r.status);
  }
  return { byTag, byActivity };
});

// ---------- 标签本身 ----------

export function createTag(db: Database, input: { name: string; definition?: string }, now: number, id: ID): Database {
  const name = input.name.trim();
  if (!name) throw new Error('标签名称不能为空');
  if (Object.values(db.tags).some((t) => t.name === name)) throw new Error(`已有名为「${name}」的标签`);
  const tag: Tag = { id, name, definition: input.definition?.trim() ?? '', createdAt: now, updatedAt: now, definitionUpdatedAt: now };
  return { ...db, tags: put(db.tags, tag) };
}

export function updateTag(db: Database, id: ID, patch: { name?: string; definition?: string }, now: number): Database {
  const tag = db.tags[id];
  if (!tag) return db;
  const name = patch.name !== undefined ? patch.name.trim() : tag.name;
  const definition = patch.definition !== undefined ? patch.definition.trim() : tag.definition;
  if (!name) throw new Error('标签名称不能为空');
  if (Object.values(db.tags).some((t) => t.id !== id && t.name === name)) throw new Error(`已有名为「${name}」的标签`);
  if (name === tag.name && definition === tag.definition) return db;
  return {
    ...db,
    tags: put(db.tags, {
      ...tag,
      name,
      definition,
      updatedAt: now,
      definitionUpdatedAt: definition === tag.definition ? tag.definitionUpdatedAt : now,
    }),
  };
}

/** 删除标签，连同它的全部判断记录，并从计划和已保存的分析条件中移除。 */
export function deleteTag(db: Database, id: ID): Database {
  if (!db.tags[id]) return db;
  const relationIds = Object.values(db.activityTagRelations).filter((r) => r.tagId === id).map((r) => r.id);
  let plans = db.plans;
  for (const p of Object.values(db.plans)) {
    if (p.tagIds.includes(id)) plans = put(plans, { ...p, tagIds: p.tagIds.filter((t) => t !== id) });
  }
  let savedAnalyses = db.savedAnalyses;
  for (const s of Object.values(db.savedAnalyses)) {
    if (s.filter.tagIds.includes(id)) {
      savedAnalyses = put(savedAnalyses, { ...s, filter: { ...s.filter, tagIds: s.filter.tagIds.filter((t) => t !== id) } });
    }
  }
  return {
    ...db,
    tags: omit(db.tags, [id]),
    activityTagRelations: omit(db.activityTagRelations, relationIds),
    plans,
    savedAnalyses,
  };
}

export function tagsSorted(db: Database): Tag[] {
  // 按创建先后；同一时刻创建的（例如导入的数据）再按名称，保证每次打开顺序一致
  return Object.values(db.tags).sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name, 'zh-Hans-CN') || a.id.localeCompare(b.id));
}

// ---------- 判断 ----------

export function tagStatusOf(db: Database, activityId: ID, tagId: ID): TagStatus {
  return indexOf(db.activityTagRelations).byActivity.get(activityId)?.get(tagId) ?? 'unjudged';
}

/** 设置一批活动对某标签的判断；status 为 'unjudged' 时撤销判断。 */
export function setTagStatus(db: Database, activityIds: ID[], tagId: ID, status: TagStatus, now: number): Database {
  if (!db.tags[tagId]) return db;
  let relations = db.activityTagRelations;
  for (const activityId of activityIds) {
    if (!db.activities[activityId]) continue;
    const id = relationId(activityId, tagId);
    if (status === 'unjudged') relations = omit(relations, [id]);
    else if (relations[id]?.status !== status) relations = put(relations, { id, activityId, tagId, status, judgedAt: now });
  }
  return relations === db.activityTagRelations ? db : { ...db, activityTagRelations: relations };
}

/** 一条活动已确认属于的标签。 */
export function tagsOfActivity(db: Database, activityId: ID): Tag[] {
  const statuses = indexOf(db.activityTagRelations).byActivity.get(activityId);
  if (!statuses) return [];
  return tagsSorted(db).filter((t) => statuses.get(t.id) === 'yes');
}

export function activityHasTag(db: Database, activityId: ID, tagId: ID): boolean {
  return tagStatusOf(db, activityId, tagId) === 'yes';
}

// ---------- 处理进度 ----------

export interface TagProgress {
  total: number;
  yes: number;
  no: number;
  unjudged: number;
  /** 早于当前定义做出的判断数量，定义修改后可据此决定是否重新处理。 */
  stale: number;
}

export function tagProgress(db: Database, tagId: ID): TagProgress {
  const tag = db.tags[tagId];
  const total = Object.keys(db.activities).length;
  let yes = 0;
  let no = 0;
  let stale = 0;
  for (const r of Object.values(db.activityTagRelations)) {
    if (r.tagId !== tagId || !db.activities[r.activityId]) continue;
    if (r.status === 'yes') yes++;
    else no++;
    if (tag && r.judgedAt < tag.definitionUpdatedAt) stale++;
  }
  return { total, yes, no, unjudged: total - yes - no, stale };
}

/** 按处理状态列出活动，时间从新到旧。 */
export function activitiesByTagStatus(db: Database, tagId: ID, status: TagStatus): Activity[] {
  const statuses = indexOf(db.activityTagRelations).byTag.get(tagId);
  return activitiesSorted(db)
    .filter((a) => (statuses?.get(a.id) ?? 'unjudged') === status)
    .reverse();
}

/**
 * 标签定义变化后重新处理历史活动：把已有判断退回「尚未判断」。
 * @param scope all：全部重新判断；yes / no：只重新判断其中一类；stale：只重新判断早于当前定义的。
 */
export function resetTagJudgments(db: Database, tagId: ID, scope: 'all' | 'yes' | 'no' | 'stale'): Database {
  const tag = db.tags[tagId];
  if (!tag) return db;
  const ids = Object.values(db.activityTagRelations)
    .filter((r) => r.tagId === tagId)
    .filter((r) => scope === 'all' || (scope === 'stale' ? r.judgedAt < tag.definitionUpdatedAt : r.status === scope))
    .map((r) => r.id);
  const relations = omit(db.activityTagRelations, ids);
  return relations === db.activityTagRelations ? db : { ...db, activityTagRelations: relations };
}
