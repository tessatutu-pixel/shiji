/** 界面可调用的全部写操作：给领域层的纯函数补上「当前时间」和新 ID，再交给 store。 */

import * as A from '../domain/activities';
import * as C from '../domain/compare';
import { newId } from '../domain/db';
import * as P from '../domain/plans';
import * as PJ from '../domain/projects';
import * as R from '../domain/record';
import * as S from '../domain/saved';
import { mergeStates, type SyncState } from '../domain/sync';
import * as T from '../domain/tags';
import type { ActivityFilter, Database, ID, RangeSpec, TagStatus } from '../domain/types';
import { store } from './store';

const now = () => Date.now();

export const actions = {
  // 记录
  send(text: string) {
    store.update((db) => R.sendMessage(db, text, now()));
  },
  resetAnchor() {
    store.update((db) => R.resetAnchor(db, now()));
  },

  // 活动
  updateActivity(id: ID, patch: A.ActivityPatch) {
    store.update((db) => A.updateActivity(db, id, patch, now()));
  },
  restoreActivityTimes(id: ID, times: A.ActivityTimes) {
    store.update((db) => A.restoreActivityTimes(db, id, times, now()));
  },
  deleteActivity(id: ID) {
    store.update((db) => A.deleteActivity(db, id));
  },
  addActivity(input: A.ManualActivityInput): ID {
    const id = newId();
    store.update((db) => A.addManualActivity(db, input, now(), id));
    return id;
  },
  splitActivity(id: ID, at: number, names?: { first?: string; second?: string }): ID {
    const newActivityId = newId();
    store.update((db) => A.splitActivity(db, id, at, now(), newActivityId, names));
    return newActivityId;
  },
  mergeActivities(ids: ID[]) {
    store.update((db) => A.mergeActivities(db, ids, now()));
  },

  // 标签
  createTag(input: { name: string; definition?: string }): ID {
    const id = newId();
    store.update((db) => T.createTag(db, input, now(), id));
    return id;
  },
  updateTag(id: ID, patch: { name?: string; definition?: string }) {
    store.update((db) => T.updateTag(db, id, patch, now()));
  },
  deleteTag(id: ID) {
    store.update((db) => T.deleteTag(db, id));
  },
  setTagStatus(activityIds: ID[], tagId: ID, status: TagStatus) {
    store.update((db) => T.setTagStatus(db, activityIds, tagId, status, now()));
  },
  resetTagJudgments(tagId: ID, scope: 'all' | 'yes' | 'no' | 'stale') {
    store.update((db) => T.resetTagJudgments(db, tagId, scope));
  },

  // 计划
  createPlan(input: P.PlanInput): ID {
    const planId = newId();
    store.update((db) => P.createPlan(db, input, now(), { planId, versionId: newId() }));
    return planId;
  },
  updatePlan(id: ID, patch: Partial<P.PlanInput>) {
    store.update((db) => P.updatePlan(db, id, patch, now(), newId()));
  },
  movePlan(id: ID, newStart: number) {
    store.update((db) => P.movePlan(db, id, newStart, now(), newId()));
  },
  deletePlan(id: ID) {
    store.update((db) => P.deletePlan(db, id, now(), newId()));
  },
  setPlanDone(id: ID, done: boolean) {
    store.update((db) => P.setPlanDone(db, id, done, now()));
  },

  // 计划与实际的关联
  link(activityId: ID, planId: ID, source: 'manual' | 'suggested' = 'manual') {
    store.update((db) => C.linkActivity(db, activityId, planId, now(), source));
  },
  unlink(activityId: ID) {
    store.update((db) => C.unlinkActivity(db, activityId));
  },

  // 项目
  createProject(input: PJ.ProjectInput): ID {
    const id = newId();
    store.update((db) => PJ.createProject(db, input, now(), id));
    return id;
  },
  updateProject(id: ID, patch: PJ.ProjectPatch) {
    store.update((db) => PJ.updateProject(db, id, patch, now()));
  },
  setProjectDone(id: ID, done: boolean) {
    store.update((db) => PJ.setProjectDone(db, id, done, now()));
  },
  setProjectArchived(id: ID, archived: boolean) {
    store.update((db) => PJ.setProjectArchived(db, id, archived, now()));
  },
  deleteProject(id: ID) {
    store.update((db) => PJ.deleteProject(db, id, now()));
  },
  /** 日期级分配：某一天给某个项目多少分钟；0 即取消。 */
  setAllocation(projectId: ID, day: number, minutes: number) {
    store.update((db) => PJ.setAllocation(db, projectId, day, minutes, now()));
  },
  moveAllocation(projectId: ID, fromDay: number, toDay: number) {
    store.update((db) => PJ.moveAllocation(db, projectId, fromDay, toDay, now()));
  },
  /** 把活动归入项目、移出项目（null），或恢复为跟随对应的计划（'inherit'）。 */
  setActivitiesProject(activityIds: ID[], target: ID | null | 'inherit') {
    store.update((db) => PJ.setActivitiesProject(db, activityIds, target, now()));
  },

  // 分析视图
  saveAnalysis(input: { name: string; filter: ActivityFilter; range: RangeSpec }, id: ID = newId()): ID {
    store.update((db) => S.saveAnalysis(db, input, now(), id));
    return id;
  },
  deleteAnalysis(id: ID) {
    store.update((db) => S.deleteAnalysis(db, id));
  },

  // 数据
  restore(db: Database): Promise<void> {
    return store.replaceAll(db);
  },
  /** 把一份备份合并进当前数据（不覆盖）。返回本机数据是否因此发生变化。 */
  mergeIn(incoming: SyncState): boolean {
    const merged = mergeStates(store.snapshot(), incoming);
    if (merged.changedLocal) store.applyMerged(merged.state, { asLocalChange: true });
    return merged.changedLocal;
  },
};
