import { describe, expect, it } from 'vitest';
import { updateActivity } from '../src/domain/activities';
import { compareDay, linkActivity, planActivities, planIdOfActivity, suggestLinks, unlinkActivity } from '../src/domain/compare';
import { emptyDatabase } from '../src/domain/db';
import { createPlan, setPlanDone, updatePlan } from '../src/domain/plans';
import type { Database } from '../src/domain/types';
import { MIN, at, day, log } from './helpers';

const EVENING = at(6, 22);

/**
 * 计划（1 月 5 日晚定下）：写报告 9:00–11:00（预计 90 分）、午饭 12:00–13:00、健身 18:00–19:00。
 * 实际（1 月 6 日）：到公司 → 写报告两段（中间被会议打断）→ 午饭 → 看论文。
 */
function scenario(): Database {
  let db = emptyDatabase();
  db = createPlan(db, { name: '写报告', start: at(6, 9), end: at(6, 11), estimateMin: 90 }, at(5, 21), { planId: 'report', versionId: 'rv1' });
  db = createPlan(db, { name: '午饭', start: at(6, 12), end: at(6, 13), estimateMin: 40 }, at(5, 21), { planId: 'lunch', versionId: 'lv1' });
  db = createPlan(db, { name: '健身', start: at(6, 18), end: at(6, 19) }, at(5, 21), { planId: 'gym', versionId: 'gv1' });
  db = log(
    [
      [at(6, 9, 20), '到公司了'], // a1
      [at(6, 10, 20), '写报告'], // a2 9:20–10:20
      [at(6, 10, 50), '临时开会'], // a3 10:20–10:50
      [at(6, 11, 40), '报告写完了'], // a4 10:50–11:40
      [at(6, 12, 30), '吃完午饭'], // a5 11:40–12:30
      [at(6, 14), '看论文'], // a6 12:30–14:00
    ],
    db,
  );
  return db;
}

describe('关联', () => {
  it('一项计划可以关联多段实际活动', () => {
    let db = scenario();
    db = linkActivity(db, 'a2', 'report', EVENING);
    db = linkActivity(db, 'a4', 'report', EVENING);
    expect(planActivities(db, 'report').map((a) => a.id)).toEqual(['a2', 'a4']);
  });

  it('一段活动只关联一项计划，重新关联会替换旧的', () => {
    let db = scenario();
    db = linkActivity(db, 'a5', 'report', EVENING);
    db = linkActivity(db, 'a5', 'lunch', EVENING);
    expect(planIdOfActivity(db, 'a5')).toBe('lunch');
    expect(planActivities(db, 'report')).toEqual([]);
    expect(Object.keys(db.planActivityRelations)).toHaveLength(1);
  });

  it('可以取消关联', () => {
    let db = linkActivity(scenario(), 'a5', 'lunch', EVENING);
    db = unlinkActivity(db, 'a5');
    expect(planIdOfActivity(db, 'a5')).toBeNull();
  });

  it('关联不改写计划和活动本身', () => {
    const before = scenario();
    const after = linkActivity(before, 'a5', 'lunch', EVENING);
    expect(after.plans).toBe(before.plans);
    expect(after.activities).toBe(before.activities);
  });
});

describe('对照计算', () => {
  function linked(): Database {
    let db = scenario();
    db = linkActivity(db, 'a2', 'report', EVENING);
    db = linkActivity(db, 'a4', 'report', EVENING);
    db = linkActivity(db, 'a5', 'lunch', EVENING);
    return db;
  }

  it('未标记完成时，累计投入不被当作最终耗时', () => {
    const row = compareDay(linked(), day(6), EVENING).rows.find((r) => r.plan.id === 'report')!;
    expect(row.state).toBe('in-progress');
    expect(row.actualMs).toBe(110 * MIN); // 60 + 50，被会议打断的两段
    expect(row.estimateDeltaMs).toBeNull();
    expect(row.reserveMarginMs).toBeNull();
  });

  it('标记完成后给出预计与实际的差异、预留是否充足', () => {
    const db = setPlanDone(linked(), 'report', true, EVENING);
    const row = compareDay(db, day(6), EVENING).rows.find((r) => r.plan.id === 'report')!;
    expect(row.state).toBe('done');
    expect(row.estimateMs).toBe(90 * MIN);
    expect(row.reservedMs).toBe(120 * MIN);
    expect(row.estimateDeltaMs).toBe(20 * MIN); // 实际比预计多 20 分钟
    expect(row.reserveMarginMs).toBe(10 * MIN); // 预留仍有 10 分钟余量
  });

  it('计划开始时间与实际开始时间的差异', () => {
    const rows = compareDay(linked(), day(6), EVENING).rows;
    expect(rows.find((r) => r.plan.id === 'report')!.startDeltaMs).toBe(20 * MIN);
    expect(rows.find((r) => r.plan.id === 'lunch')!.startDeltaMs).toBe(-20 * MIN);
  });

  it('未执行的计划与尚未到时间的计划', () => {
    const rows = compareDay(linked(), day(6), EVENING).rows;
    expect(rows.find((r) => r.plan.id === 'gym')!.state).toBe('not-executed');
    const midday = compareDay(linked(), day(6), at(6, 15)).rows;
    expect(midday.find((r) => r.plan.id === 'gym')!.state).toBe('upcoming');
  });

  it('计划外新增的活动', () => {
    const { unplanned } = compareDay(linked(), day(6), EVENING);
    expect(unplanned.map((a) => a.name)).toEqual(['到公司了', '临时开会', '看论文']);
  });

  it('活动之间的过渡时间：计划间隔与实际间隔', () => {
    const { transitions } = compareDay(linked(), day(6), EVENING);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({
      from: { plan: { id: 'report' } },
      to: { plan: { id: 'lunch' } },
      plannedMs: 60 * MIN, // 11:00 → 12:00
      actualMs: 0, // 11:40 写完，紧接着去吃饭
    });
  });

  it('对照以原始计划为准，即使当天调整过日程', () => {
    const db = updatePlan(linked(), 'report', { start: at(6, 9, 30), end: at(6, 11, 30) }, at(6, 9, 10), 'rv2');
    const original = compareDay(db, day(6), EVENING).rows.find((r) => r.plan.id === 'report')!;
    expect(original.planned.start).toBe(at(6, 9));
    expect(original.changedSince).toBe(true);
    expect(original.startDeltaMs).toBe(20 * MIN);

    const current = compareDay(db, day(6), EVENING, 'current').rows.find((r) => r.plan.id === 'report')!;
    expect(current.planned.start).toBe(at(6, 9, 30));
    expect(current.startDeltaMs).toBe(-10 * MIN);
  });

  it('关联活动里开始时间未知的部分不计入时长', () => {
    let db = scenario();
    db = createPlan(db, { name: '通勤', start: at(6, 8, 30), end: at(6, 9) }, at(5, 21), { planId: 'commute', versionId: 'cv1' });
    db = linkActivity(db, 'a1', 'commute', EVENING);
    const row = compareDay(db, day(6), EVENING).rows.find((r) => r.plan.id === 'commute')!;
    expect(row).toMatchObject({ state: 'in-progress', actualMs: 0, actualStart: null, startDeltaMs: null });
    db = updateActivity(db, 'a1', { start: at(6, 8, 40) }, EVENING);
    expect(compareDay(db, day(6), EVENING).rows.find((r) => r.plan.id === 'commute')!.actualMs).toBe(40 * MIN);
  });
});

describe('关联推荐', () => {
  it('为名称相似的未关联活动推荐计划', () => {
    const suggestions = suggestLinks(scenario(), day(6));
    const pairs = suggestions.map((s) => [s.activityId, s.planId]);
    expect(pairs).toContainEqual(['a2', 'report']);
    expect(pairs).toContainEqual(['a4', 'report']);
    expect(pairs).toContainEqual(['a5', 'lunch']);
  });

  it('名称不相干的活动不推荐，哪怕时间重叠', () => {
    const ids = suggestLinks(scenario(), day(6)).map((s) => s.activityId);
    expect(ids).not.toContain('a3'); // 临时开会 与 写报告 时间重叠但不是一回事
    expect(ids).not.toContain('a6');
  });

  it('已关联的活动不再推荐', () => {
    const db = linkActivity(scenario(), 'a2', 'report', EVENING);
    expect(suggestLinks(db, day(6)).map((s) => s.activityId)).not.toContain('a2');
  });

  it('推荐不会自动生效', () => {
    const db = scenario();
    suggestLinks(db, day(6));
    expect(db.planActivityRelations).toEqual({});
  });
});
