import { describe, expect, it } from 'vitest';
import { addManualActivity, deleteActivity, durationOf, mergeActivities, neighborsOf, splitActivity, updateActivity } from '../src/domain/activities';
import { linkActivity, planActivities, planIdOfActivity } from '../src/domain/compare';
import { activitiesOfMessage } from '../src/domain/db';
import { createPlan } from '../src/domain/plans';
import { createTag, setTagStatus, tagStatusOf } from '../src/domain/tags';
import type { Database } from '../src/domain/types';
import { MIN, act, at, log, names } from './helpers';

const NOW = at(5, 20);

function sample(): Database {
  return log([
    [at(5, 9), '到公司了'],
    [at(5, 11), '写完策划案'],
    [at(5, 12), '吃完饭了'],
    [at(5, 14), '看论文'],
  ]);
}

describe('修改活动', () => {
  it('修改名称不影响时间来源，也不覆盖原始消息', () => {
    const db = updateActivity(sample(), 'a2', { name: '派对策划案' }, NOW);
    expect(act(db, 'a2')).toMatchObject({ name: '派对策划案', startSource: 'inferred', endSource: 'inferred', updatedAt: NOW });
    expect(db.messages.m2.text).toBe('写完策划案');
  });

  it('手动修改的时间标记为 manual，未改的一端保持原来源', () => {
    const db = updateActivity(sample(), 'a2', { start: at(5, 9, 30) }, NOW);
    expect(act(db, 'a2')).toMatchObject({ start: at(5, 9, 30), startSource: 'manual', endSource: 'inferred' });
  });

  it('可以为第一条记录补上开始时间', () => {
    const db = updateActivity(sample(), 'a1', { start: at(5, 8, 20) }, NOW);
    expect(act(db, 'a1')).toMatchObject({ start: at(5, 8, 20), startSource: 'manual' });
    expect(durationOf(act(db, 'a1'))).toBe(40 * MIN);
  });

  it('开始时间不能晚于或等于结束时间', () => {
    expect(() => updateActivity(sample(), 'a2', { start: at(5, 11) }, NOW)).toThrow('开始时间需要早于结束时间');
    expect(() => updateActivity(sample(), 'a2', { end: at(5, 8) }, NOW)).toThrow();
  });

  it('名称不能为空', () => {
    expect(() => updateActivity(sample(), 'a2', { name: '  ' }, NOW)).toThrow('活动名称不能为空');
  });

  it('没有实际变化时返回原对象', () => {
    const db = sample();
    expect(updateActivity(db, 'a2', { name: '写完策划案', end: at(5, 11) }, NOW)).toBe(db);
  });

  it('设置基础分类和备注', () => {
    const db = updateActivity(sample(), 'a3', { categoryId: 'basic', note: '食堂' }, NOW);
    expect(act(db, 'a3')).toMatchObject({ categoryId: 'basic', note: '食堂' });
  });
});

describe('补记', () => {
  it('补记的活动没有原始消息，时间来源为手动', () => {
    const db = addManualActivity(sample(), { name: '通勤', start: at(5, 8, 20), end: at(5, 9) }, NOW, 'x1');
    expect(act(db, 'x1')).toMatchObject({ name: '通勤', messageIds: [], startSource: 'manual', endSource: 'manual', categoryId: null });
    expect(Object.keys(db.messages)).toHaveLength(4);
  });

  it('校验名称和时间', () => {
    expect(() => addManualActivity(sample(), { name: '', start: at(5, 8), end: at(5, 9) }, NOW, 'x1')).toThrow();
    expect(() => addManualActivity(sample(), { name: '通勤', start: at(5, 9), end: at(5, 9) }, NOW, 'x1')).toThrow();
  });
});

describe('拆分', () => {
  it('在指定时刻拆成两段，前段保留原 id', () => {
    const db = splitActivity(sample(), 'a2', at(5, 10), NOW, 'a2b', { first: '写策划案', second: '回邮件' });
    expect(act(db, 'a2')).toMatchObject({ name: '写策划案', start: at(5, 9), end: at(5, 10), startSource: 'inferred', endSource: 'manual' });
    expect(act(db, 'a2b')).toMatchObject({ name: '回邮件', start: at(5, 10), end: at(5, 11), startSource: 'manual', endSource: 'inferred' });
  });

  it('两段都指向同一条原始消息', () => {
    const db = splitActivity(sample(), 'a2', at(5, 10), NOW, 'a2b');
    expect(activitiesOfMessage(db, 'm2').map((a) => a.id)).toEqual(['a2', 'a2b']);
  });

  it('后段继承分类、标签判断和计划关联', () => {
    let db = sample();
    db = updateActivity(db, 'a2', { categoryId: 'extended' }, NOW);
    db = createTag(db, { name: '工作' }, NOW, 't1');
    db = setTagStatus(db, ['a2'], 't1', 'yes', NOW);
    db = createPlan(db, { name: '策划案', start: at(5, 9), end: at(5, 11) }, at(4, 22), { planId: 'p1', versionId: 'v1' });
    db = linkActivity(db, 'a2', 'p1', NOW);

    db = splitActivity(db, 'a2', at(5, 10), NOW, 'a2b');
    expect(act(db, 'a2b').categoryId).toBe('extended');
    expect(tagStatusOf(db, 'a2b', 't1')).toBe('yes');
    expect(planActivities(db, 'p1').map((a) => a.id)).toEqual(['a2', 'a2b']);
  });

  it('拆分时间必须落在活动内部', () => {
    expect(() => splitActivity(sample(), 'a2', at(5, 9), NOW, 'x')).toThrow();
    expect(() => splitActivity(sample(), 'a2', at(5, 11), NOW, 'x')).toThrow();
  });

  it('开始时间未知的活动也可以拆分，前段开始时间仍未知', () => {
    const db = splitActivity(sample(), 'a1', at(5, 8, 30), NOW, 'a1b');
    expect(act(db, 'a1')).toMatchObject({ start: null, end: at(5, 8, 30) });
    expect(act(db, 'a1b')).toMatchObject({ start: at(5, 8, 30), end: at(5, 9) });
  });
});

describe('合并', () => {
  it('合并相邻活动，覆盖完整区间，名称相连，来源消息取并集', () => {
    const db = mergeActivities(sample(), ['a3', 'a2'], NOW);
    expect(names(db)).toEqual(['到公司了', '写完策划案 + 吃完饭了', '看论文']);
    expect(act(db, 'a2')).toMatchObject({ start: at(5, 9), end: at(5, 12), messageIds: ['m2', 'm3'] });
    expect(db.activities.a3).toBeUndefined();
  });

  it('拆分后再合并可以还原', () => {
    let db = splitActivity(sample(), 'a2', at(5, 10), NOW, 'a2b');
    db = mergeActivities(db, ['a2', 'a2b'], NOW);
    expect(act(db, 'a2')).toMatchObject({ name: '写完策划案', start: at(5, 9), end: at(5, 11), messageIds: ['m2'] });
    expect(Object.keys(db.activities)).toHaveLength(4);
  });

  it('最早一段开始时间未知时，合并结果的开始时间也未知', () => {
    const db = mergeActivities(sample(), ['a1', 'a2'], NOW);
    expect(act(db, 'a1')).toMatchObject({ start: null, startSource: 'unknown', end: at(5, 11) });
  });

  it('分类一致则沿用，冲突则回到未分类', () => {
    let db = sample();
    db = updateActivity(db, 'a2', { categoryId: 'extended' }, NOW);
    expect(act(mergeActivities(db, ['a2', 'a3'], NOW), 'a2').categoryId).toBe('extended');
    db = updateActivity(db, 'a3', { categoryId: 'basic' }, NOW);
    expect(act(mergeActivities(db, ['a2', 'a3'], NOW), 'a2').categoryId).toBeNull();
  });

  it('标签：任一段属于即属于；都判断为不属于才算不属于；否则回到尚未判断', () => {
    let db = sample();
    db = createTag(db, { name: '工作' }, NOW, 't1');
    db = createTag(db, { name: '休闲' }, NOW, 't2');
    db = createTag(db, { name: '科研' }, NOW, 't3');
    db = setTagStatus(db, ['a2'], 't1', 'yes', NOW);
    db = setTagStatus(db, ['a3'], 't1', 'no', NOW);
    db = setTagStatus(db, ['a2', 'a3'], 't2', 'no', NOW);
    db = setTagStatus(db, ['a2'], 't3', 'no', NOW);

    db = mergeActivities(db, ['a2', 'a3'], NOW);
    expect(tagStatusOf(db, 'a2', 't1')).toBe('yes');
    expect(tagStatusOf(db, 'a2', 't2')).toBe('no');
    expect(tagStatusOf(db, 'a2', 't3')).toBe('unjudged');
    expect(Object.values(db.activityTagRelations).every((r) => r.activityId !== 'a3')).toBe(true);
  });

  it('保留计划关联', () => {
    let db = sample();
    db = createPlan(db, { name: '吃饭', start: at(5, 11, 30), end: at(5, 12) }, at(4, 22), { planId: 'p1', versionId: 'v1' });
    db = linkActivity(db, 'a3', 'p1', NOW);
    db = mergeActivities(db, ['a2', 'a3'], NOW);
    expect(planIdOfActivity(db, 'a2')).toBe('p1');
    expect(Object.keys(db.planActivityRelations)).toHaveLength(1);
  });

  it('少于两条时不做任何事', () => {
    const db = sample();
    expect(mergeActivities(db, ['a2'], NOW)).toBe(db);
    expect(mergeActivities(db, ['a2', 'nope'], NOW)).toBe(db);
  });
});

describe('删除', () => {
  it('删除活动及其标签判断、计划关联，原始消息保留', () => {
    let db = sample();
    db = createTag(db, { name: '工作' }, NOW, 't1');
    db = setTagStatus(db, ['a2'], 't1', 'yes', NOW);
    db = createPlan(db, { name: '策划案', start: at(5, 9), end: at(5, 11) }, at(4, 22), { planId: 'p1', versionId: 'v1' });
    db = linkActivity(db, 'a2', 'p1', NOW);

    db = deleteActivity(db, 'a2');
    expect(db.activities.a2).toBeUndefined();
    expect(db.activityTagRelations).toEqual({});
    expect(db.planActivityRelations).toEqual({});
    expect(db.messages.m2.text).toBe('写完策划案');
    expect(activitiesOfMessage(db, 'm2')).toEqual([]);
  });
});

describe('相邻活动', () => {
  it('按时间顺序给出前后两条', () => {
    const db = sample();
    expect(neighborsOf(db, 'a2')).toMatchObject({ prev: { id: 'a1' }, next: { id: 'a3' } });
    expect(neighborsOf(db, 'a1').prev).toBeNull();
    expect(neighborsOf(db, 'a4').next).toBeNull();
  });
});
