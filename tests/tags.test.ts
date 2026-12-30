import { describe, expect, it } from 'vitest';
import { createPlan } from '../src/domain/plans';
import { saveAnalysis } from '../src/domain/saved';
import {
  activitiesByTagStatus,
  createTag,
  deleteTag,
  resetTagJudgments,
  setTagStatus,
  tagProgress,
  tagStatusOf,
  tagsOfActivity,
  updateTag,
} from '../src/domain/tags';
import type { Database } from '../src/domain/types';
import { at, log } from './helpers';

const T0 = at(5, 20);

function sample(): Database {
  let db = log([
    [at(5, 9), '到公司了'],
    [at(5, 11), '写论文'],
    [at(5, 12), '吃饭'],
    [at(5, 14), '看论文'],
    [at(5, 15), '逛画展'],
  ]);
  db = createTag(db, { name: '科研', definition: '与课题直接相关的阅读、实验和写作' }, T0, 'research');
  db = createTag(db, { name: '审美' }, T0, 'aesthetic');
  return db;
}

describe('标签管理', () => {
  it('创建、改名、修改定义', () => {
    let db = sample();
    expect(db.tags.research).toMatchObject({ name: '科研', definitionUpdatedAt: T0 });
    db = updateTag(db, 'research', { name: '研究' }, T0 + 1);
    expect(db.tags.research).toMatchObject({ name: '研究', definitionUpdatedAt: T0 });
    db = updateTag(db, 'research', { definition: '仅限课题相关' }, T0 + 2);
    expect(db.tags.research).toMatchObject({ definition: '仅限课题相关', definitionUpdatedAt: T0 + 2 });
  });

  it('名称不能为空或重复', () => {
    const db = sample();
    expect(() => createTag(db, { name: ' ' }, T0, 'x')).toThrow();
    expect(() => createTag(db, { name: '科研' }, T0, 'x')).toThrow('已有名为「科研」的标签');
    expect(() => updateTag(db, 'aesthetic', { name: '科研' }, T0)).toThrow();
  });

  it('删除标签时清理它的判断记录、计划引用和分析视图引用', () => {
    let db = sample();
    db = setTagStatus(db, ['a2', 'a4'], 'research', 'yes', T0);
    db = setTagStatus(db, ['a5'], 'aesthetic', 'yes', T0);
    db = createPlan(db, { name: '写论文', start: at(6, 9), end: at(6, 11), tagIds: ['research', 'aesthetic'] }, T0, { planId: 'p1', versionId: 'v1' });
    db = saveAnalysis(db, { name: '科研时间', filter: { text: '', categories: [], tagIds: ['research'], tagMode: 'any' }, range: { preset: 'month' } }, T0, 's1');

    db = deleteTag(db, 'research');
    expect(db.tags.research).toBeUndefined();
    expect(Object.values(db.activityTagRelations).map((r) => r.tagId)).toEqual(['aesthetic']);
    expect(db.plans.p1.tagIds).toEqual(['aesthetic']);
    expect(db.savedAnalyses.s1.filter.tagIds).toEqual([]);
  });
});

describe('三种处理状态', () => {
  it('没有判断过的活动是「尚未判断」，与「不属于」区分开', () => {
    let db = sample();
    expect(tagStatusOf(db, 'a2', 'research')).toBe('unjudged');
    db = setTagStatus(db, ['a2'], 'research', 'yes', T0);
    db = setTagStatus(db, ['a3'], 'research', 'no', T0);
    expect(tagStatusOf(db, 'a2', 'research')).toBe('yes');
    expect(tagStatusOf(db, 'a3', 'research')).toBe('no');
    expect(tagStatusOf(db, 'a4', 'research')).toBe('unjudged');
  });

  it('每个标签独立维护状态', () => {
    let db = sample();
    db = setTagStatus(db, ['a5'], 'research', 'no', T0);
    db = setTagStatus(db, ['a5'], 'aesthetic', 'yes', T0);
    expect(tagStatusOf(db, 'a5', 'research')).toBe('no');
    expect(tagStatusOf(db, 'a5', 'aesthetic')).toBe('yes');
    expect(tagsOfActivity(db, 'a5').map((t) => t.name)).toEqual(['审美']);
  });

  it('一条活动可以属于多个标签', () => {
    let db = sample();
    db = setTagStatus(db, ['a4'], 'research', 'yes', T0);
    db = setTagStatus(db, ['a4'], 'aesthetic', 'yes', T0);
    expect(tagsOfActivity(db, 'a4').map((t) => t.id)).toEqual(['research', 'aesthetic']);
  });

  it('可以把判断撤销回「尚未判断」', () => {
    let db = sample();
    db = setTagStatus(db, ['a2'], 'research', 'yes', T0);
    db = setTagStatus(db, ['a2'], 'research', 'unjudged', T0);
    expect(tagStatusOf(db, 'a2', 'research')).toBe('unjudged');
    expect(db.activityTagRelations).toEqual({});
  });

  it('批量处理', () => {
    let db = sample();
    db = setTagStatus(db, ['a2', 'a4'], 'research', 'yes', T0);
    db = setTagStatus(db, ['a1', 'a3'], 'research', 'no', T0);
    expect(tagProgress(db, 'research')).toMatchObject({ total: 5, yes: 2, no: 2, unjudged: 1 });
  });

  it('重复设置相同状态不产生变化', () => {
    const db = setTagStatus(sample(), ['a2'], 'research', 'yes', T0);
    expect(setTagStatus(db, ['a2'], 'research', 'yes', T0 + 99)).toBe(db);
  });
});

describe('处理进度', () => {
  it('可以直接找到尚未处理的记录，无需重新检查已判断过的', () => {
    let db = sample();
    db = setTagStatus(db, ['a2', 'a4'], 'research', 'yes', T0);
    db = setTagStatus(db, ['a3'], 'research', 'no', T0);
    expect(activitiesByTagStatus(db, 'research', 'unjudged').map((a) => a.id)).toEqual(['a5', 'a1']);
    expect(activitiesByTagStatus(db, 'research', 'yes').map((a) => a.id)).toEqual(['a4', 'a2']);
    expect(activitiesByTagStatus(db, 'research', 'no').map((a) => a.id)).toEqual(['a3']);
  });

  it('此后新增的活动自动进入「尚未判断」', () => {
    let db = sample();
    db = setTagStatus(db, ['a1', 'a2', 'a3', 'a4', 'a5'], 'research', 'no', T0);
    expect(tagProgress(db, 'research').unjudged).toBe(0);
    db = log([[at(5, 17), '做实验']], db);
    expect(tagProgress(db, 'research')).toMatchObject({ total: 6, unjudged: 1 });
    expect(activitiesByTagStatus(db, 'research', 'unjudged').map((a) => a.name)).toEqual(['做实验']);
  });
});

describe('定义变化后重新处理', () => {
  function judged(): Database {
    let db = sample();
    db = setTagStatus(db, ['a2', 'a4'], 'research', 'yes', T0 + 10);
    db = setTagStatus(db, ['a1', 'a3'], 'research', 'no', T0 + 10);
    return db;
  }

  it('定义修改后，之前的判断被标为早于当前定义', () => {
    let db = judged();
    expect(tagProgress(db, 'research').stale).toBe(0);
    db = updateTag(db, 'research', { definition: '也包括听学术报告' }, T0 + 100);
    expect(tagProgress(db, 'research').stale).toBe(4);
    db = setTagStatus(db, ['a5'], 'research', 'yes', T0 + 200);
    expect(tagProgress(db, 'research')).toMatchObject({ yes: 3, stale: 4 });
  });

  it('全部重新判断', () => {
    const db = resetTagJudgments(judged(), 'research', 'all');
    expect(tagProgress(db, 'research')).toMatchObject({ yes: 0, no: 0, unjudged: 5 });
  });

  it('只重新判断「不属于」的记录（定义放宽时）', () => {
    const db = resetTagJudgments(judged(), 'research', 'no');
    expect(tagProgress(db, 'research')).toMatchObject({ yes: 2, no: 0, unjudged: 3 });
  });

  it('只重新判断早于当前定义的记录', () => {
    let db = updateTag(judged(), 'research', { definition: '新定义' }, T0 + 100);
    db = setTagStatus(db, ['a5'], 'research', 'no', T0 + 200);
    db = resetTagJudgments(db, 'research', 'stale');
    expect(tagProgress(db, 'research')).toMatchObject({ yes: 0, no: 1, unjudged: 4, stale: 0 });
  });

  it('不影响其他标签', () => {
    let db = setTagStatus(judged(), ['a5'], 'aesthetic', 'yes', T0);
    db = resetTagJudgments(db, 'research', 'all');
    expect(tagStatusOf(db, 'a5', 'aesthetic')).toBe('yes');
  });
});
