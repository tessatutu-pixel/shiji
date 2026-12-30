import { describe, expect, it } from 'vitest';
import { addManualActivity } from '../src/domain/activities';
import { linkActivity } from '../src/domain/compare';
import { emptyDatabase } from '../src/domain/db';
import { SAMPLE_ENOUGH, durationStats, estimateDeviation, historyFor, percentile } from '../src/domain/estimate';
import { createPlan, setPlanDone } from '../src/domain/plans';
import { SIMILAR_THRESHOLD, similarity } from '../src/domain/similarity';
import type { Database } from '../src/domain/types';
import { MIN, at } from './helpers';

const mins = (...values: number[]) => values.map((v) => v * MIN);

/** 第 d 天 9:00 起做了 minutes 分钟的某项活动。 */
function withActivity(db: Database, id: string, name: string, d: number, minutes: number): Database {
  return addManualActivity(db, { name, start: at(d, 9), end: at(d, 9) + minutes * MIN }, at(d, 12), id);
}

describe('分位数', () => {
  it('线性插值', () => {
    const data = mins(10, 20, 30, 40, 50);
    expect(percentile(data, 0)).toBe(10 * MIN);
    expect(percentile(data, 0.5)).toBe(30 * MIN);
    expect(percentile(data, 0.8)).toBe(42 * MIN);
    expect(percentile(data, 1)).toBe(50 * MIN);
  });
});

describe('耗时统计与样本量', () => {
  it('没有样本时不给出任何数字', () => {
    expect(durationStats([])).toMatchObject({ n: 0, level: 'none', meanMs: null, medianMs: null, p80Ms: null });
  });

  it('样本过少时只标记为 few', () => {
    const s = durationStats(mins(30, 50));
    expect(s).toMatchObject({ n: 2, level: 'few', minMs: 30 * MIN, maxMs: 50 * MIN, p50Ms: null, p80Ms: null });
  });

  it('样本一般时给出平均、中位和范围，但不给分位数', () => {
    const s = durationStats(mins(30, 40, 50, 80));
    expect(s).toMatchObject({ n: 4, level: 'some', meanMs: 50 * MIN, medianMs: 45 * MIN, minMs: 30 * MIN, maxMs: 80 * MIN });
    expect(s.p80Ms).toBeNull();
  });

  it('样本足够时给出 P50 / P80', () => {
    const s = durationStats(mins(20, 25, 30, 30, 35, 40, 45, 60, 90));
    expect(s.n).toBeGreaterThanOrEqual(SAMPLE_ENOUGH);
    expect(s.level).toBe('enough');
    expect(s.p50Ms).toBe(35 * MIN);
    expect(s.p80Ms).toBeCloseTo(51 * MIN, 5);
  });

  it('耗时分布的各段计数之和等于样本数', () => {
    const s = durationStats(mins(20, 25, 30, 30, 35, 40, 45, 60, 90));
    expect(s.histogram.reduce((sum, b) => sum + b.count, 0)).toBe(9);
    expect(s.histogram.length).toBeLessThanOrEqual(9);
  });
});

describe('相似活动的历史耗时', () => {
  it('名称相似度', () => {
    expect(similarity('策划案', '写完派对策划案了')).toBe(1);
    expect(similarity('写报告', '报告写完了')).toBe(1);
    expect(similarity('开会', '开车')).toBe(0.5);
    expect(similarity('健身', '看论文')).toBe(0);
    // 只差一个字的三字名称通常是两件事，不视为相似
    expect(similarity('看论文', '写论文')).toBeLessThan(SIMILAR_THRESHOLD);
    expect(similarity('吃午饭', '吃晚饭')).toBeLessThan(SIMILAR_THRESHOLD);
    expect(similarity('看论文', '看完两篇论文')).toBeGreaterThanOrEqual(SIMILAR_THRESHOLD);
  });

  it('汇总相同或相似名称的活动', () => {
    let db = emptyDatabase();
    db = withActivity(db, 'x1', '写周报', 5, 40);
    db = withActivity(db, 'x2', '周报', 12, 60);
    db = withActivity(db, 'x3', '写完周报了', 19, 50);
    db = withActivity(db, 'x4', '健身', 20, 70);
    const h = historyFor(db, '周报');
    expect(h.activities.map((a) => a.id)).toEqual(['x3', 'x2', 'x1']);
    expect(h.stats).toMatchObject({ n: 3, level: 'some', medianMs: 50 * MIN, minMs: 40 * MIN, maxMs: 60 * MIN });
  });

  it('没有相似记录或名称为空时如实返回空结果', () => {
    const db = withActivity(emptyDatabase(), 'x1', '写周报', 5, 40);
    expect(historyFor(db, '游泳').stats.level).toBe('none');
    expect(historyFor(db, '  ').stats.n).toBe(0);
  });
});

describe('预计与实际的偏差', () => {
  function scenario(): Database {
    let db = emptyDatabase();
    // 三次写周报：预计都是 30 分钟，实际 40 / 50 / 30。
    [5, 12, 19].forEach((d, i) => {
      const actual = [40, 50, 30][i];
      db = createPlan(db, { name: '写周报', start: at(d, 9), end: at(d, 10), estimateMin: 30 }, at(d - 1, 21), { planId: `p${i}`, versionId: `v${i}` });
      db = withActivity(db, `x${i}`, '写周报', d, actual);
      db = linkActivity(db, `x${i}`, `p${i}`, at(d, 12));
      db = setPlanDone(db, `p${i}`, true, at(d, 12));
    });
    return db;
  }

  it('只统计已完成、有预计耗时且有关联实际活动的计划', () => {
    let db = scenario();
    // 未完成的：累计投入不是最终耗时，不计入。
    db = createPlan(db, { name: '写周报', start: at(26, 9), end: at(26, 10), estimateMin: 30 }, at(25, 21), { planId: 'open', versionId: 'ov' });
    db = withActivity(db, 'xo', '写周报', 26, 20);
    db = linkActivity(db, 'xo', 'open', at(26, 12));
    // 没填预计耗时的：无从比较。
    db = createPlan(db, { name: '健身', start: at(26, 18), end: at(26, 19) }, at(25, 21), { planId: 'gym', versionId: 'gv' });
    db = setPlanDone(db, 'gym', true, at(26, 20));

    const d = estimateDeviation(db);
    expect(d.n).toBe(3);
    expect(d.meanDeltaMs).toBe(10 * MIN);
    expect(d.medianDeltaMs).toBe(10 * MIN);
    expect(d.meanRatio).toBeCloseTo((40 / 30 + 50 / 30 + 30 / 30) / 3, 10);
  });

  it('可以只看某类活动', () => {
    expect(estimateDeviation(scenario(), '周报').n).toBe(3);
    expect(estimateDeviation(scenario(), '健身')).toMatchObject({ n: 0, meanDeltaMs: null });
  });
});
