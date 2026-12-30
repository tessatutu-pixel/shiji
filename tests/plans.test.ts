import { describe, expect, it } from 'vitest';
import { emptyDatabase } from '../src/domain/db';
import {
  createPlan,
  currentPlansOn,
  deletePlan,
  hasChangedSince,
  movePlan,
  originalPlansOn,
  planVersions,
  setPlanDone,
  updatePlan,
} from '../src/domain/plans';
import type { Database } from '../src/domain/types';
import { MIN, at, day } from './helpers';

/** 1 月 5 日晚上为 1 月 6 日做计划。 */
function planned(): Database {
  let db = emptyDatabase();
  db = createPlan(db, { name: '写报告', start: at(6, 9), end: at(6, 11), estimateMin: 90 }, at(5, 21), { planId: 'p1', versionId: 'p1v1' });
  db = createPlan(db, { name: '午饭', start: at(6, 12), end: at(6, 13) }, at(5, 21, 5), { planId: 'p2', versionId: 'p2v1' });
  return db;
}

describe('创建计划', () => {
  it('区分预计耗时与预留时长，并保存第一个版本', () => {
    const db = planned();
    expect(db.plans.p1).toMatchObject({ name: '写报告', estimateMin: 90, done: false, deletedAt: null });
    expect(db.plans.p1.end - db.plans.p1.start).toBe(120 * MIN);
    expect(planVersions(db, 'p1')).toMatchObject([{ seq: 1, change: 'created', savedAt: at(5, 21), start: at(6, 9) }]);
  });

  it('预计耗时可以不填', () => {
    expect(planned().plans.p2.estimateMin).toBeNull();
  });

  it('校验输入', () => {
    const db = emptyDatabase();
    const ids = { planId: 'x', versionId: 'xv' };
    expect(() => createPlan(db, { name: '', start: at(6, 9), end: at(6, 10) }, at(5, 21), ids)).toThrow('计划名称不能为空');
    expect(() => createPlan(db, { name: 'a', start: at(6, 9), end: at(6, 9) }, at(5, 21), ids)).toThrow('结束时间需要晚于开始时间');
    expect(() => createPlan(db, { name: 'a', start: at(6, 9), end: at(6, 10), estimateMin: 0 }, at(5, 21), ids)).toThrow();
  });
});

describe('修改历史', () => {
  it('每次修改追加一个版本，旧版本原样保留', () => {
    let db = planned();
    db = updatePlan(db, 'p1', { start: at(6, 10), end: at(6, 12) }, at(6, 8, 30), 'p1v2');
    db = updatePlan(db, 'p1', { name: '写周报', estimateMin: 60 }, at(6, 9, 50), 'p1v3');

    const versions = planVersions(db, 'p1');
    expect(versions.map((v) => [v.seq, v.change, v.name, v.start])).toEqual([
      [1, 'created', '写报告', at(6, 9)],
      [2, 'edited', '写报告', at(6, 10)],
      [3, 'edited', '写周报', at(6, 10)],
    ]);
    expect(db.plans.p1).toMatchObject({ name: '写周报', start: at(6, 10), estimateMin: 60 });
  });

  it('内容没有变化时不产生新版本', () => {
    const db = planned();
    expect(updatePlan(db, 'p1', { name: '写报告', estimateMin: 90 }, at(6, 8), 'x')).toBe(db);
  });

  it('移动计划保持预留时长不变', () => {
    const db = movePlan(planned(), 'p1', at(6, 14), at(6, 8), 'p1v2');
    expect(db.plans.p1).toMatchObject({ start: at(6, 14), end: at(6, 16) });
  });

  it('删除是软删除，并留下版本记录', () => {
    const db = deletePlan(planned(), 'p2', at(6, 11, 30), 'p2v2');
    expect(db.plans.p2.deletedAt).toBe(at(6, 11, 30));
    expect(planVersions(db, 'p2').map((v) => v.change)).toEqual(['created', 'deleted']);
    expect(currentPlansOn(db, day(6)).map((p) => p.id)).toEqual(['p1']);
  });

  it('标记完成不算修改计划，不产生版本', () => {
    const db = setPlanDone(planned(), 'p1', true, at(6, 11));
    expect(db.plans.p1).toMatchObject({ done: true, doneAt: at(6, 11) });
    expect(planVersions(db, 'p1')).toHaveLength(1);
    expect(setPlanDone(db, 'p1', false, at(6, 12)).plans.p1).toMatchObject({ done: false, doneAt: null });
  });
});

describe('原始计划', () => {
  it('当天的调整不会改变原始计划', () => {
    let db = planned();
    db = updatePlan(db, 'p1', { start: at(6, 10), end: at(6, 12) }, at(6, 8, 30), 'p1v2');
    db = updatePlan(db, 'p1', { start: at(6, 14), end: at(6, 16) }, at(6, 10, 30), 'p1v3');

    const original = originalPlansOn(db, day(6));
    expect(original.map((e) => [e.plan.id, e.version.start, e.origin])).toEqual([
      ['p1', at(6, 9), 'original'],
      ['p2', at(6, 12), 'original'],
    ]);
    expect(hasChangedSince(db.plans.p1, original[0].version)).toBe(true);
    expect(hasChangedSince(db.plans.p2, original[1].version)).toBe(false);
    expect(currentPlansOn(db, day(6)).map((p) => [p.id, p.start])).toEqual([
      ['p2', at(6, 12)],
      ['p1', at(6, 14)],
    ]);
  });

  it('前一天晚上反复修改时，以当天开始前的最后一版为原始计划', () => {
    let db = planned();
    db = updatePlan(db, 'p1', { start: at(6, 9, 30), end: at(6, 11, 30) }, at(5, 22), 'p1v2');
    expect(originalPlansOn(db, day(6))[0].version.start).toBe(at(6, 9, 30));
  });

  it('当天被删除的计划仍然留在原始计划里', () => {
    const db = deletePlan(planned(), 'p2', at(6, 11, 30), 'p2v2');
    expect(originalPlansOn(db, day(6)).map((e) => e.plan.id)).toEqual(['p1', 'p2']);
    expect(hasChangedSince(db.plans.p2, originalPlansOn(db, day(6))[1].version)).toBe(true);
  });

  it('当天开始前就删除的计划不属于原始计划', () => {
    const db = deletePlan(planned(), 'p2', at(5, 23), 'p2v2');
    expect(originalPlansOn(db, day(6)).map((e) => e.plan.id)).toEqual(['p1']);
  });

  it('当天才新建的计划标记为「当天加入」，以它的第一版为准', () => {
    let db = planned();
    db = createPlan(db, { name: '取快递', start: at(6, 17), end: at(6, 17, 30) }, at(6, 10), { planId: 'p3', versionId: 'p3v1' });
    db = updatePlan(db, 'p3', { start: at(6, 18), end: at(6, 18, 30) }, at(6, 15), 'p3v2');
    const entry = originalPlansOn(db, day(6)).find((e) => e.plan.id === 'p3');
    expect(entry).toMatchObject({ origin: 'added', version: { start: at(6, 17) } });
  });

  it('当天被挪到别的日期：仍属于当天的原始计划，但不属于新日期的原始计划之外', () => {
    const db = updatePlan(planned(), 'p1', { start: at(7, 9), end: at(7, 11) }, at(6, 8), 'p1v2');
    expect(originalPlansOn(db, day(6)).map((e) => e.plan.id)).toEqual(['p1', 'p2']);
    // 对 1 月 7 日来说，这是 7 日开始前就定下的安排。
    expect(originalPlansOn(db, day(7))).toMatchObject([{ plan: { id: 'p1' }, origin: 'original', version: { start: at(7, 9) } }]);
    expect(currentPlansOn(db, day(6)).map((p) => p.id)).toEqual(['p2']);
  });

  it('当天从别的日期挪进来的计划算作「当天加入」', () => {
    let db = emptyDatabase();
    db = createPlan(db, { name: '体检', start: at(8, 9), end: at(8, 10) }, at(5, 21), { planId: 'p1', versionId: 'v1' });
    db = updatePlan(db, 'p1', { start: at(6, 15), end: at(6, 16) }, at(6, 9), 'v2');
    expect(originalPlansOn(db, day(6))).toMatchObject([{ origin: 'added', version: { start: at(6, 15) } }]);
    expect(originalPlansOn(db, day(8))).toEqual([]);
  });

  it('允许日程留白，没有计划的日子返回空', () => {
    expect(originalPlansOn(planned(), day(9))).toEqual([]);
    expect(currentPlansOn(planned(), day(9))).toEqual([]);
  });
});
