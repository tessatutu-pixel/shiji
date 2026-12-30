import { describe, expect, it } from 'vitest';
import { addManualActivity, deleteActivity, mergeActivities, splitActivity, updateActivity } from '../src/domain/activities';
import { linkActivity, unlinkActivity } from '../src/domain/compare';
import { emptyDatabase } from '../src/domain/db';
import { createPlan, deletePlan, hasChangedSince, movePlan, planVersions, suggestPlanStart, updatePlan } from '../src/domain/plans';
import {
  activeProjects,
  allocationId,
  createProject,
  deadlineBucket,
  deleteProject,
  inheritedProjectId,
  listProjects,
  moveAllocation,
  projectActivities,
  projectDay,
  projectIdOfActivity,
  projectIdOfPlan,
  projectPlans,
  projectReview,
  projectTotals,
  resolveDeadlineRange,
  setActivitiesProject,
  setAllocation,
  setProjectArchived,
  setProjectDone,
  statusOf,
  updateProject,
  weekMatrix,
} from '../src/domain/projects';
import { HOUR, MINUTE, formatHours, formatSpan } from '../src/domain/time';
import type { Database } from '../src/domain/types';
import { at, day, log } from './helpers';

/** 2026-01-05 周一早上 8 点。这一周是 1 月 5 日（周一）到 11 日（周日）。 */
const NOW = at(5, 8);
const H = HOUR;

const project = (db: Database, id: string, name: string, deadline: number, estimateHours?: number) =>
  createProject(db, { name, deadline, estimateMin: estimateHours === undefined ? null : estimateHours * 60 }, NOW, id);

/** 日期级分配：1 月 d 日给项目 hours 小时。 */
const allot = (db: Database, projectId: string, d: number, hours: number) => setAllocation(db, projectId, day(d), hours * 60, NOW);

/** 具体时段：1 月 d 日 from–to 点，属于某个项目的一项计划。 */
const slot = (db: Database, planId: string, projectId: string | null, d: number, from: number, to: number, name = '时段') =>
  createPlan(db, { name, start: at(d, from), end: at(d, to), projectId }, NOW, { planId, versionId: `${planId}-v1` });

/** 一段实际活动，起止明确。 */
const did = (db: Database, id: string, d: number, from: number, to: number, name = '做事', projectId?: string) =>
  addManualActivity(db, { name, start: at(d, Math.floor(from), Math.round((from % 1) * 60)), end: at(d, Math.floor(to), Math.round((to % 1) * 60)), projectId }, NOW, id);

const totals = (db: Database, id: string, now = NOW) => projectTotals(db, db.projects[id], now);

describe('项目', () => {
  it('只填名称和截止时间就能创建，其余之后再补', () => {
    const db = project(emptyDatabase(), 'pj', '  共创派对策划案 ', at(9, 18));
    expect(db.projects.pj).toEqual({
      id: 'pj',
      name: '共创派对策划案',
      deadline: at(9, 18),
      estimateMin: null,
      initialEstimateMin: null,
      note: '',
      completedAt: null,
      archivedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(statusOf(db.projects.pj)).toBe('active');
    // 没有预计耗时、没有任何安排的项目，汇总照常可用
    expect(totals(db, 'pj')).toMatchObject({ estimateMs: null, plannedMs: 0, plannedFutureMs: 0, actualMs: 0, activityCount: 0, days: [] });
  });

  it('校验名称、截止时间和预计耗时', () => {
    const db = emptyDatabase();
    expect(() => project(db, 'pj', '  ', at(9, 18))).toThrow('项目名称不能为空');
    expect(() => project(db, 'pj', '策划案', NaN)).toThrow('请填写截止时间');
    expect(() => project(db, 'pj', '策划案', at(9, 18), 0)).toThrow('预计总耗时需要大于 0');
  });

  it('修改项目；没有实际变化时数据原样返回', () => {
    const db = project(emptyDatabase(), 'pj', '策划案', at(9, 18), 8);
    const next = updateProject(db, 'pj', { name: '共创派对策划案', deadline: at(9, 20), note: '周五下班前交' }, at(5, 9));
    expect(next.projects.pj).toMatchObject({ name: '共创派对策划案', deadline: at(9, 20), note: '周五下班前交', estimateMin: 480, updatedAt: at(5, 9) });
    expect(updateProject(next, 'pj', { name: '共创派对策划案' }, at(5, 10))).toBe(next);
    expect(updateProject(next, 'nope', { name: 'x' }, at(5, 10))).toBe(next);
  });

  it('保留第一次填写的预计耗时，之后再改预计也看得到当初的判断', () => {
    let db = project(emptyDatabase(), 'pj', '策划案', at(9, 18));
    db = updateProject(db, 'pj', { estimateMin: 480 }, at(5, 9));
    expect(db.projects.pj).toMatchObject({ estimateMin: 480, initialEstimateMin: 480 });
    db = updateProject(db, 'pj', { estimateMin: 600 }, at(6, 9));
    expect(db.projects.pj).toMatchObject({ estimateMin: 600, initialEstimateMin: 480 });
    // 当初只是填错了数字：把最初预计一并更正
    db = updateProject(db, 'pj', { resetInitialEstimate: true }, at(6, 10));
    expect(db.projects.pj).toMatchObject({ estimateMin: 600, initialEstimateMin: 600 });
  });

  it('完成、取消完成、修改完成时间、归档', () => {
    let db = project(emptyDatabase(), 'pj', '策划案', at(9, 18));
    // 还没完成时改不了完成时间
    expect(updateProject(db, 'pj', { completedAt: at(8, 12) }, NOW).projects.pj.completedAt).toBeNull();

    db = setProjectDone(db, 'pj', true, at(9, 15));
    expect(db.projects.pj.completedAt).toBe(at(9, 15));
    expect(statusOf(db.projects.pj)).toBe('done');
    db = updateProject(db, 'pj', { completedAt: at(9, 12) }, at(9, 16));
    expect(db.projects.pj.completedAt).toBe(at(9, 12));

    db = setProjectArchived(db, 'pj', true, at(10, 9));
    expect(statusOf(db.projects.pj)).toBe('archived');
    expect(db.projects.pj.completedAt).toBe(at(9, 12)); // 归档不动别的数据
    db = setProjectArchived(db, 'pj', false, at(10, 10));
    db = setProjectDone(db, 'pj', false, at(10, 11));
    expect(statusOf(db.projects.pj)).toBe('active');
    expect(db.projects.pj.completedAt).toBeNull();
  });

  it('删除项目：分配一并删除，计划和活动保留但不再属于任何项目', () => {
    let db = project(emptyDatabase(), 'pj', '策划案', at(9, 18));
    db = project(db, 'other', '周报', at(9, 16));
    db = allot(db, 'pj', 6, 2);
    db = allot(db, 'other', 8, 1);
    db = slot(db, 'p1', 'pj', 6, 9, 11);
    db = did(db, 'a1', 6, 9, 10, '查案例', 'pj');

    db = deleteProject(db, 'pj', at(7, 9));
    expect(Object.keys(db.projects)).toEqual(['other']);
    expect(Object.values(db.allocations).map((a) => a.projectId)).toEqual(['other']);
    expect(db.plans.p1).toMatchObject({ name: '时段', deletedAt: null, projectId: null });
    expect(planVersions(db, 'p1')).toHaveLength(1);
    expect(db.activities.a1.name).toBe('查案例');
    expect('projectId' in db.activities.a1).toBe(false);
    expect(projectIdOfActivity(db, 'a1')).toBeNull();
  });
});

describe('日期级分配', () => {
  const base = () => project(emptyDatabase(), 'pj', '论文实验', at(11, 22));

  it('一个项目在一天只有一条分配；再次设置是修改，设为 0 是取消', () => {
    let db = allot(base(), 'pj', 6, 3);
    expect(db.allocations[allocationId('pj', '2026-01-06')]).toMatchObject({ projectId: 'pj', day: '2026-01-06', minutes: 180 });
    db = allot(db, 'pj', 6, 2);
    expect(Object.values(db.allocations)).toHaveLength(1);
    expect(projectDay(db, 'pj', day(6)).allocMs).toBe(2 * H);
    expect(allot(db, 'pj', 6, 2)).toBe(db);
    db = allot(db, 'pj', 6, 0);
    expect(db.allocations).toEqual({});
    expect(allot(db, 'pj', 6, 0)).toBe(db);
  });

  it('拒绝负数和超过一天的时长；不存在的项目不产生分配', () => {
    const db = base();
    expect(() => setAllocation(db, 'pj', day(6), -30, NOW)).toThrow('不小于 0');
    expect(() => setAllocation(db, 'pj', day(6), 25 * 60, NOW)).toThrow('一天最多分配 24 小时');
    expect(setAllocation(db, 'nope', day(6), 60, NOW)).toBe(db);
  });

  it('挪到另一天：只挪还没定时段的部分，总的已分配时间不变', () => {
    let db = allot(base(), 'pj', 6, 3);
    db = slot(db, 'p1', 'pj', 6, 14, 16);
    db = moveAllocation(db, 'pj', day(6), day(8), at(5, 9));
    // 6 号已经排好的 2 小时留下，8 号挪来还没定时段的 1 小时
    expect(projectDay(db, 'pj', day(6))).toMatchObject({ allocMs: 2 * H, slotMs: 2 * H, plannedMs: 2 * H, unslottedMs: 0 });
    expect(projectDay(db, 'pj', day(8))).toMatchObject({ allocMs: 1 * H, plannedMs: 1 * H });
    expect(totals(db, 'pj').plannedMs).toBe(3 * H);

    // 目标那天已有分配时合在一起，原来那天不留空记录
    db = allot(db, 'pj', 9, 1);
    db = moveAllocation(db, 'pj', day(8), day(9), at(5, 10));
    expect(projectDay(db, 'pj', day(9)).allocMs).toBe(2 * H);
    expect(projectDay(db, 'pj', day(8)).plannedMs).toBe(0);
    expect(Object.values(db.allocations).map((a) => a.day).sort()).toEqual(['2026-01-06', '2026-01-09']);

    // 目标那天只有具体时段时，在时段之上再加，不会被时段「吃掉」
    db = slot(db, 'p2', 'pj', 10, 9, 12);
    db = moveAllocation(db, 'pj', day(9), day(10), at(5, 11));
    expect(projectDay(db, 'pj', day(10))).toMatchObject({ allocMs: 5 * H, slotMs: 3 * H, plannedMs: 5 * H, unslottedMs: 2 * H });
    expect(totals(db, 'pj').plannedMs).toBe(7 * H);

    // 没有分配、或者已经全部排进时段的日子，挪不出东西
    expect(moveAllocation(db, 'pj', day(7), day(11), at(5, 12))).toBe(db);
    expect(moveAllocation(db, 'pj', day(6), day(11), at(5, 12))).toBe(db);
  });
});

describe('两种精度的规划不重复累计', () => {
  const base = () => project(emptyDatabase(), 'pj', '论文实验', at(11, 22));

  it('验收场景二：周二分配 3 小时，再把其中 2 小时排到下午 → 已分配 3、已定时段 2、未定 1', () => {
    let db = allot(base(), 'pj', 6, 3);
    expect(projectDay(db, 'pj', day(6))).toMatchObject({ allocMs: 3 * H, slotMs: 0, plannedMs: 3 * H, unslottedMs: 3 * H });

    db = slot(db, 'p1', 'pj', 6, 14, 16, '论文实验');
    expect(projectDay(db, 'pj', day(6))).toMatchObject({ allocMs: 3 * H, slotMs: 2 * H, plannedMs: 3 * H, unslottedMs: 1 * H });
    // 不是 5 小时
    expect(totals(db, 'pj')).toMatchObject({ plannedMs: 3 * H, slotMs: 2 * H });
  });

  it('具体时段排得比当天分配多时，以时段为准；跳过日期级分配直接排时段也可以', () => {
    let db = allot(base(), 'pj', 6, 3);
    db = slot(db, 'p1', 'pj', 6, 9, 11);
    db = slot(db, 'p2', 'pj', 6, 14, 17);
    expect(projectDay(db, 'pj', day(6))).toMatchObject({ allocMs: 3 * H, slotMs: 5 * H, plannedMs: 5 * H, unslottedMs: 0 });

    db = slot(db, 'p3', 'pj', 7, 9, 10);
    expect(projectDay(db, 'pj', day(7))).toMatchObject({ allocMs: 0, slotMs: 1 * H, plannedMs: 1 * H, unslottedMs: 0 });
    expect(totals(db, 'pj').plannedMs).toBe(6 * H);
  });

  it('同一项目互相重叠的时段只算一次；跨零点的时段按天切开', () => {
    let db = slot(base(), 'p1', 'pj', 6, 9, 11);
    db = slot(db, 'p2', 'pj', 6, 10, 12);
    expect(projectDay(db, 'pj', day(6)).slotMs).toBe(3 * H);

    db = createPlan(db, { name: '熬夜跑实验', start: at(7, 23), end: at(8, 1), projectId: 'pj' }, NOW, { planId: 'p3', versionId: 'p3-v1' });
    expect(projectDay(db, 'pj', day(7)).slotMs).toBe(1 * H);
    expect(projectDay(db, 'pj', day(8)).slotMs).toBe(1 * H);
    expect(totals(db, 'pj').plannedMs).toBe(5 * H);
  });

  it('项目页和计划页是同一份计划：移动、删除、改归属后项目的数字随之变化', () => {
    let db = allot(base(), 'pj', 6, 3);
    db = slot(db, 'p1', 'pj', 6, 14, 16);
    expect(projectPlans(db, 'pj').map((p) => p.id)).toEqual(['p1']);

    db = movePlan(db, 'p1', at(7, 14), at(5, 9), 'p1-v2');
    expect(projectDay(db, 'pj', day(6))).toMatchObject({ plannedMs: 3 * H, slotMs: 0, unslottedMs: 3 * H });
    expect(projectDay(db, 'pj', day(7))).toMatchObject({ plannedMs: 2 * H, slotMs: 2 * H });

    db = updatePlan(db, 'p1', { projectId: null }, at(5, 10), 'p1-v3');
    expect(totals(db, 'pj').plannedMs).toBe(3 * H);
    db = updatePlan(db, 'p1', { projectId: 'pj' }, at(5, 11), 'p1-v4');
    expect(totals(db, 'pj').plannedMs).toBe(5 * H);

    db = deletePlan(db, 'p1', at(5, 12), 'p1-v5');
    expect(totals(db, 'pj').plannedMs).toBe(3 * H);
    expect(projectPlans(db, 'pj')).toEqual([]);
  });

  it('改计划的所属项目不产生历史版本，也不算计划被调整过', () => {
    let db = slot(base(), 'p1', null, 6, 14, 16, '跑实验');
    expect('projectId' in db.plans.p1).toBe(false);
    const original = planVersions(db, 'p1')[0];

    db = updatePlan(db, 'p1', { projectId: 'pj' }, at(5, 9), 'unused');
    expect(db.plans.p1).toMatchObject({ projectId: 'pj', updatedAt: at(5, 9) });
    expect(planVersions(db, 'p1')).toHaveLength(1);
    expect(hasChangedSince(db.plans.p1, original)).toBe(false);
    expect(updatePlan(db, 'p1', { projectId: 'pj' }, at(5, 10), 'unused')).toBe(db);

    // 内容和项目一起改：只追加一个版本，版本里不带项目
    db = updatePlan(db, 'p1', { name: '跑基线实验', projectId: null }, at(5, 11), 'p1-v2');
    expect(planVersions(db, 'p1')).toHaveLength(2);
    expect('projectId' in planVersions(db, 'p1')[1]).toBe(false);
    expect(db.plans.p1.projectId).toBeNull();
  });

  it('不能把计划放进不存在的项目', () => {
    const db = base();
    expect(() => slot(db, 'p1', 'nope', 6, 9, 10)).toThrow('所选的项目已经不存在');
    const withPlan = slot(db, 'p1', null, 6, 9, 10);
    expect(() => updatePlan(withPlan, 'p1', { projectId: 'nope' }, NOW, 'v2')).toThrow('所选的项目已经不存在');
  });

  it('新增时段默认接在当天最后一项计划之后', () => {
    let db = base();
    expect(suggestPlanStart(db, day(6), NOW)).toBe(at(6, 9));
    db = slot(db, 'p1', 'pj', 6, 14, 16);
    expect(suggestPlanStart(db, day(6), NOW)).toBe(at(6, 16));
    // 今天：不早于此刻，取整到 15 分钟
    expect(suggestPlanStart(db, day(5), at(5, 10, 7))).toBe(at(5, 10, 15));
  });
});

describe('实际投入', () => {
  const base = () => project(project(emptyDatabase(), 'party', '共创派对策划案', at(9, 18)), 'thesis', '论文实验', at(11, 22));

  it('验收场景三：发送时不用选项目，事后再把这条流水关联到项目', () => {
    let db = log(
      [
        [at(6, 9), '到工位了'],
        [at(6, 11), '刚刚在做论文实验'],
      ],
      base(),
    );
    // 记录方式和原来完全一样：按上一条的结束时间推算，没有项目
    expect(db.activities.a2).toMatchObject({ name: '刚刚在做论文实验', start: at(6, 9), end: at(6, 11), startSource: 'inferred' });
    expect('projectId' in db.activities.a2).toBe(false);
    expect(totals(db, 'thesis').actualMs).toBe(0);

    db = setActivitiesProject(db, ['a2'], 'thesis', at(6, 20));
    expect(projectIdOfActivity(db, 'a2')).toBe('thesis');
    expect(totals(db, 'thesis')).toMatchObject({ actualMs: 2 * H, activityCount: 1 });
    // 原始消息不受影响
    expect(db.messages.m2.text).toBe('刚刚在做论文实验');
  });

  it('批量关联、改到别的项目、取消关联', () => {
    let db = base();
    db = did(db, 'a1', 6, 9, 10.5, '找派对活动案例');
    db = did(db, 'a2', 6, 13, 14, '讨论活动流程');
    db = did(db, 'a3', 7, 14, 16, '写策划案第一版');
    db = did(db, 'a4', 7, 16, 17, '跑实验');

    db = setActivitiesProject(db, ['a1', 'a2', 'a3', 'a4', '不存在的'], 'party', at(7, 20));
    expect(projectActivities(db, 'party').map((a) => a.id)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(totals(db, 'party').actualMs).toBe(5.5 * H);

    db = setActivitiesProject(db, ['a4'], 'thesis', at(7, 21));
    expect(totals(db, 'party').actualMs).toBe(4.5 * H);
    expect(totals(db, 'thesis').actualMs).toBe(1 * H);

    db = setActivitiesProject(db, ['a2'], null, at(7, 22));
    expect('projectId' in db.activities.a2).toBe(false);
    expect(totals(db, 'party')).toMatchObject({ actualMs: 3.5 * H, activityCount: 2 });
    // 关联到不存在的项目：不做任何事
    expect(setActivitiesProject(db, ['a1'], 'nope', at(7, 23))).toBe(db);
  });

  it('已对应计划的活动继承计划的项目，仍可人工改到别处或移出', () => {
    let db = slot(base(), 'p1', 'thesis', 6, 9, 11, '论文实验');
    db = did(db, 'a1', 6, 9, 11, '跑实验');
    expect(projectIdOfActivity(db, 'a1')).toBeNull();

    db = linkActivity(db, 'a1', 'p1', at(6, 12));
    expect(inheritedProjectId(db, 'a1')).toBe('thesis');
    expect(projectIdOfActivity(db, 'a1')).toBe('thesis');
    expect('projectId' in db.activities.a1).toBe(false);
    expect(totals(db, 'thesis').actualMs).toBe(2 * H);

    // 人工改到别的项目
    db = setActivitiesProject(db, ['a1'], 'party', at(6, 13));
    expect(projectIdOfActivity(db, 'a1')).toBe('party');
    expect(totals(db, 'thesis').actualMs).toBe(0);

    // 明确移出：即使计划属于项目，这段活动也不计入
    db = setActivitiesProject(db, ['a1'], null, at(6, 14));
    expect(db.activities.a1.projectId).toBeNull();
    expect(projectIdOfActivity(db, 'a1')).toBeNull();

    // 恢复为跟随计划
    db = setActivitiesProject(db, ['a1'], 'inherit', at(6, 15));
    expect(projectIdOfActivity(db, 'a1')).toBe('thesis');

    // 计划换了项目、取消对应，活动都随之变化
    db = updatePlan(db, 'p1', { projectId: 'party' }, at(6, 16), 'unused');
    expect(projectIdOfActivity(db, 'a1')).toBe('party');
    db = unlinkActivity(db, 'a1');
    expect(projectIdOfActivity(db, 'a1')).toBeNull();
  });

  it('同一段时间不重复累计：互相重叠的活动只算一次', () => {
    let db = did(base(), 'a1', 6, 9, 11, '写策划案', 'party');
    db = did(db, 'a2', 6, 10, 12, '和同学讨论', 'party');
    expect(totals(db, 'party')).toMatchObject({ actualMs: 3 * H, activityCount: 2 });
    expect(projectDay(db, 'party', day(6)).actualMs).toBe(3 * H);
  });

  it('开始时间未知的活动计入条数，不计入时长', () => {
    let db = log([[at(6, 9), '写完策划案第一版']], base());
    db = setActivitiesProject(db, ['a1'], 'party', at(6, 10));
    expect(totals(db, 'party')).toMatchObject({ actualMs: 0, activityCount: 1, unknownStartCount: 1 });
    expect(projectDay(db, 'party', day(6)).activities.map((a) => a.id)).toEqual(['a1']);
  });

  it('修改、拆分、删除活动后，项目的实际投入同步更新', () => {
    let db = did(base(), 'a1', 6, 9, 12, '写策划案', 'party');
    expect(totals(db, 'party').actualMs).toBe(3 * H);

    db = updateActivity(db, 'a1', { end: at(6, 11) }, at(6, 13));
    expect(totals(db, 'party').actualMs).toBe(2 * H);

    // 拆分：两段都留在项目里，总时长不变
    db = splitActivity(db, 'a1', at(6, 10), at(6, 14), 'a1b', { second: '改宣传方案' });
    expect(projectActivities(db, 'party').map((a) => a.id)).toEqual(['a1', 'a1b']);
    expect(totals(db, 'party')).toMatchObject({ actualMs: 2 * H, activityCount: 2 });

    db = deleteActivity(db, 'a1b');
    expect(totals(db, 'party')).toMatchObject({ actualMs: 1 * H, activityCount: 1 });
  });

  it('合并活动：项目一致或只有一段有项目时沿用，冲突时回到不属于任何项目', () => {
    let db = did(base(), 'a1', 6, 9, 10, '查案例', 'party');
    db = did(db, 'a2', 6, 10, 11, '想流程');
    db = did(db, 'a3', 6, 11, 12, '跑实验', 'thesis');

    const same = mergeActivities(db, ['a1', 'a2'], at(6, 13));
    expect(projectIdOfActivity(same, 'a1')).toBe('party');
    expect(totals(same, 'party')).toMatchObject({ actualMs: 2 * H, activityCount: 1 });

    const conflict = mergeActivities(db, ['a1', 'a2', 'a3'], at(6, 13));
    expect(projectIdOfActivity(conflict, 'a1')).toBeNull();
    expect(totals(conflict, 'party').actualMs).toBe(0);
    expect(totals(conflict, 'thesis').actualMs).toBe(0);
  });

  it('合并活动：从计划继承来的项目也算数，明确移出的选择不会被计划悄悄覆盖', () => {
    let db = slot(base(), 'p1', 'thesis', 6, 9, 11, '论文实验');
    db = did(db, 'a1', 6, 9, 10, '跑实验');
    db = did(db, 'a2', 6, 10, 11, '整理结果');
    db = linkActivity(db, 'a1', 'p1', at(6, 12));

    const inherited = mergeActivities(db, ['a1', 'a2'], at(6, 13));
    expect('projectId' in inherited.activities.a1).toBe(false);
    expect(projectIdOfActivity(inherited, 'a1')).toBe('thesis');
    expect(totals(inherited, 'thesis').actualMs).toBe(2 * H);

    const optedOut = mergeActivities(setActivitiesProject(db, ['a1'], null, at(6, 12)), ['a1', 'a2'], at(6, 13));
    expect(projectIdOfActivity(optedOut, 'a1')).toBeNull();
  });

  it('补记活动时可以直接带上项目；项目不存在时拒绝', () => {
    const db = did(base(), 'a1', 6, 9, 10, '查案例', 'party');
    expect(db.activities.a1.projectId).toBe('party');
    expect(() => did(db, 'a2', 6, 10, 11, '查案例', 'nope')).toThrow('所选的项目已经不存在');
  });
});

describe('汇总与对照', () => {
  it('验收场景四：预计 8 小时、安排 9 小时、实际 11 小时，三个数字各自保留', () => {
    let db = project(emptyDatabase(), 'party', '共创派对策划案', at(9, 18), 8);
    db = slot(db, 'p1', 'party', 6, 9, 11);
    db = slot(db, 'p2', 'party', 7, 14, 17);
    db = slot(db, 'p3', 'party', 8, 9, 13);
    db = did(db, 'a1', 6, 9, 10.5, '查找活动案例', 'party');
    db = did(db, 'a2', 6, 13, 14, '构思活动流程', 'party');
    db = did(db, 'a3', 7, 14, 16, '撰写策划案', 'party');
    db = did(db, 'a4', 8, 9, 13, '撰写策划案', 'party');
    db = did(db, 'a5', 9, 9, 11.5, '修改宣传方案', 'party');

    const now = at(9, 13);
    const before = totals(db, 'party', now);
    expect(before).toMatchObject({ estimateMs: 8 * H, plannedMs: 9 * H, actualMs: 11 * H, plannedPastMs: 9 * H, plannedFutureMs: 0, activityCount: 5 });
    // 三组差异
    expect(before.plannedMs - (before.estimateMs as number)).toBe(1 * H);
    expect(before.actualMs - (before.estimateMs as number)).toBe(3 * H);
    expect(before.actualMs - before.plannedMs).toBe(2 * H);
    // 每日计划与实际
    expect(before.days.map((d) => [d.day, d.plannedMs / H, d.actualMs / H])).toEqual([
      [day(6), 2, 2.5],
      [day(7), 3, 2],
      [day(8), 4, 4],
      [day(9), 0, 2.5],
    ]);
    // 未完成：没有「最终耗时」，也就没有回顾
    expect(projectReview(db, db.projects.party, before)).toBeNull();

    db = setProjectDone(db, 'party', true, at(9, 12));
    const after = totals(db, 'party', now);
    expect(after).toMatchObject({ estimateMs: 8 * H, plannedMs: 9 * H, actualMs: 11 * H });
    const review = projectReview(db, db.projects.party, after);
    expect(review).toMatchObject({ onTime: true, deadlineDeltaMs: -6 * H, period: { from: NOW, to: at(9, 12) } });
    // 周期三等分，各段相加就是全部实际投入
    expect(review?.phases.reduce((sum, p) => sum + p.actualMs, 0)).toBe(11 * H);
    expect(review?.phases[0].from).toBe(NOW);
    expect(review?.phases[2].to).toBe(at(9, 12));
  });

  it('超过截止时间才完成', () => {
    let db = project(emptyDatabase(), 'pj', '周报', at(9, 16));
    db = setProjectDone(db, 'pj', true, at(10, 10));
    expect(projectReview(db, db.projects.pj, totals(db, 'pj', at(10, 11)))).toMatchObject({ onTime: false, deadlineDeltaMs: 18 * H });
  });

  it('未来已分配：只算此刻之后尚未执行的计划时长', () => {
    let db = project(emptyDatabase(), 'pj', '论文实验', at(11, 22));
    db = allot(db, 'pj', 5, 2); // 周一：已经过去的一天
    db = allot(db, 'pj', 6, 3); // 周二（今天）：分配 3 小时
    db = slot(db, 'p1', 'pj', 6, 14, 16); //   其中 14–16 点已定时段
    db = slot(db, 'p2', 'pj', 7, 9, 11); // 周三：直接排了时段

    // 周二 15:00：今天的时段过去了 1 小时，还剩 1 小时；另有 1 小时没定时段
    const t = totals(db, 'pj', at(6, 15));
    expect(t.plannedMs).toBe(7 * H);
    expect(t.plannedPastMs).toBe(3 * H);
    expect(t.plannedFutureMs).toBe(4 * H);

    // 全部过去之后
    expect(totals(db, 'pj', at(12, 9))).toMatchObject({ plannedMs: 7 * H, plannedPastMs: 7 * H, plannedFutureMs: 0 });
    // 全部还没开始
    expect(totals(db, 'pj', at(4, 9))).toMatchObject({ plannedPastMs: 0, plannedFutureMs: 7 * H });
  });

  it('计划与实际分别统计，互不覆盖', () => {
    let db = project(emptyDatabase(), 'pj', '论文实验', at(11, 22));
    db = allot(db, 'pj', 6, 3);
    db = did(db, 'a1', 6, 9, 14, '跑实验', 'pj');
    expect(projectDay(db, 'pj', day(6))).toMatchObject({ plannedMs: 3 * H, actualMs: 5 * H });
    db = deleteActivity(db, 'a1');
    expect(projectDay(db, 'pj', day(6))).toMatchObject({ plannedMs: 3 * H, actualMs: 0 });
  });
});

describe('总览与周度分配', () => {
  /** 验收场景一里的四个项目和一周的安排。 */
  function week(): Database {
    let db = project(emptyDatabase(), 'party', '派对策划', at(7, 18), 6);
    db = project(db, 'wiki', '知识库页面', at(9, 17), 12);
    db = project(db, 'thesis', '论文实验', at(11, 22), 15);
    db = project(db, 'report', '周报', at(9, 16), 1);
    const plan: Record<string, Array<[number, number]>> = {
      party: [[5, 2], [6, 2]],
      wiki: [[5, 1], [6, 2], [7, 2], [8, 3], [9, 1]],
      thesis: [[6, 1], [7, 2], [8, 2], [9, 3], [10, 4], [11, 3]],
      report: [[8, 1]],
    };
    for (const [id, days] of Object.entries(plan)) for (const [d, hours] of days) db = allot(db, id, d, hours);
    return db;
  }

  it('验收场景一：四个项目在同一张表里，各自的 DDL、每天的分配和每日合计', () => {
    const m = weekMatrix(week(), day(5));
    expect(m.days).toEqual([5, 6, 7, 8, 9, 10, 11].map(day));
    // 按截止时间排序：周三 18:00、周五 16:00、周五 17:00、周日 22:00
    expect(m.rows.map((r) => r.project.name)).toEqual(['派对策划', '周报', '知识库页面', '论文实验']);
    expect(m.rows.map((r) => r.deadlineIndex)).toEqual([2, 4, 4, 6]);
    expect(m.rows.map((r) => r.cells.map((c) => c.plannedMs / H))).toEqual([
      [2, 2, 0, 0, 0, 0, 0],
      [0, 0, 0, 1, 0, 0, 0],
      [1, 2, 2, 3, 1, 0, 0],
      [0, 1, 2, 2, 3, 4, 3],
    ]);
    expect(m.rows.map((r) => r.weekPlannedMs / H)).toEqual([4, 1, 9, 15]);
    expect(m.plannedByDay.map((ms) => ms / H)).toEqual([3, 5, 4, 6, 4, 4, 3]);
  });

  it('切到别的周：截止时间不在这一周的项目仍然列出，方便提前安排', () => {
    const m = weekMatrix(week(), day(12));
    expect(m.rows).toHaveLength(4);
    expect(m.rows.every((r) => r.deadlineIndex === null && r.weekPlannedMs === 0)).toBe(true);
  });

  it('实际投入与不属于项目的日程各自成行', () => {
    let db = week();
    db = did(db, 'a1', 5, 9, 10.5, '查案例', 'party');
    db = did(db, 'a2', 5, 14, 15, '写页面', 'wiki');
    db = slot(db, 'p1', null, 5, 19, 21, '健身');
    const m = weekMatrix(db, day(5));
    expect(m.actualByDay.map((ms) => ms / H)).toEqual([2.5, 0, 0, 0, 0, 0, 0]);
    expect(m.rows[0].weekActualMs).toBe(1.5 * H);
    expect(m.otherPlannedByDay.map((ms) => ms / H)).toEqual([2, 0, 0, 0, 0, 0, 0]);
    // 不属于项目的日程不计入「分配给各个项目」的合计
    expect(m.plannedByDay[0]).toBe(3 * H);
  });

  it('已完成或已归档的项目只出现在它有安排或投入的那几周', () => {
    let db = week();
    db = setProjectDone(db, 'party', true, at(7, 17));
    db = setProjectArchived(db, 'report', true, at(9, 17));
    expect(weekMatrix(db, day(5)).rows.map((r) => r.project.id)).toEqual(['party', 'report', 'wiki', 'thesis']);
    expect(weekMatrix(db, day(12)).rows.map((r) => r.project.id)).toEqual(['wiki', 'thesis']);
  });

  it('总览：按状态分组，进行中的按截止时间排序，过期未完成的始终可见', () => {
    let db = week();
    db = project(db, 'next', '下周的汇报', at(14, 10));
    db = project(db, 'far', '月底的课程论文', at(30, 23));
    const now = at(8, 9); // 周四早上：派对策划（周三 18:00）已经过期

    expect(listProjects(db, 'active', null, now).map((p) => p.id)).toEqual(['party', 'report', 'wiki', 'thesis', 'next', 'far']);
    expect(activeProjects(db).map((p) => p.id)).toEqual(['party', 'report', 'wiki', 'thesis', 'next', 'far']);

    const range = (preset: 'week' | 'next-week' | 'month') => listProjects(db, 'active', resolveDeadlineRange({ preset }, now), now).map((p) => p.id);
    expect(range('week')).toEqual(['party', 'report', 'wiki', 'thesis']);
    // 下周：只有截止在下周的项目，外加过期还没完成的
    expect(range('next-week')).toEqual(['party', 'next']);
    expect(range('month')).toEqual(['party', 'report', 'wiki', 'thesis', 'next', 'far']);
    expect(listProjects(db, 'active', resolveDeadlineRange({ preset: 'custom', from: day(14), to: day(15) }, now), now).map((p) => p.id)).toEqual(['party', 'next']);

    db = setProjectDone(db, 'party', true, at(8, 10));
    db = setProjectDone(db, 'report', true, at(8, 11));
    db = setProjectArchived(db, 'far', true, at(8, 12));
    expect(listProjects(db, 'active', null, now).map((p) => p.id)).toEqual(['wiki', 'thesis', 'next']);
    expect(listProjects(db, 'done', null, now).map((p) => p.id)).toEqual(['report', 'party']);
    expect(listProjects(db, 'archived', null, now).map((p) => p.id)).toEqual(['far']);
    // 完成之后不再因为过期而被强行列出
    expect(listProjects(db, 'done', resolveDeadlineRange({ preset: 'next-week' }, now), now)).toEqual([]);
  });

  it('截止时间落在哪一段', () => {
    const now = at(8, 9); // 周四
    expect(deadlineBucket(at(7, 18), now)).toBe('overdue');
    expect(deadlineBucket(at(8, 18), now)).toBe('today');
    expect(deadlineBucket(at(11, 22), now)).toBe('week');
    expect(deadlineBucket(at(12, 0), now)).toBe('next-week');
    expect(deadlineBucket(at(19, 0), now)).toBe('later');
  });

  it('指向已删除项目的计划和活动一律当作不属于任何项目', () => {
    let db = week();
    db = slot(db, 'p1', 'party', 5, 9, 11);
    // 模拟多设备合并后留下的悬空引用：项目没了，计划和活动上的 projectId 还在
    const dangling: Database = { ...db, projects: { ...db.projects }, activities: { a1: { ...did(db, 'a1', 5, 9, 10).activities.a1, projectId: 'party' } } };
    delete dangling.projects.party;
    expect(projectIdOfPlan(dangling, dangling.plans.p1)).toBeNull();
    expect(projectIdOfActivity(dangling, 'a1')).toBeNull();
    expect(weekMatrix(dangling, day(5)).otherPlannedByDay[0]).toBe(2 * H);
  });
});

describe('时长的紧凑写法', () => {
  it('表格里的小时数', () => {
    expect(formatHours(0)).toBe('');
    expect(formatHours(30 * MINUTE)).toBe('0.5h');
    expect(formatHours(2 * H)).toBe('2h');
    expect(formatHours(90 * MINUTE)).toBe('1.5h');
    expect(formatHours(140 * MINUTE)).toBe('2:20');
    expect(formatHours(45 * MINUTE)).toBe('0:45');
  });

  it('距截止还有多久', () => {
    expect(formatSpan(40 * MINUTE)).toBe('40 分钟');
    expect(formatSpan(5 * H + 20 * MINUTE)).toBe('5 小时 20 分');
    expect(formatSpan(9 * H + 20 * MINUTE)).toBe('9 小时');
    expect(formatSpan(29 * H)).toBe('1 天 5 小时');
    expect(formatSpan(-3 * 24 * H)).toBe('3 天');
  });
});
