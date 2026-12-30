import { describe, expect, it } from 'vitest';
import { addManualActivity, updateActivity } from '../src/domain/activities';
import { EMPTY_FILTER, analyze, byName, byTag, clip, resolveRange, series, summarize, unionMs } from '../src/domain/stats';
import { createTag, setTagStatus } from '../src/domain/tags';
import { DAY, HOUR } from '../src/domain/time';
import type { Database, Range } from '../src/domain/types';
import { MIN, at, day, log } from './helpers';

const NOW = at(6, 12);
const JAN5: Range = { from: day(5), to: day(6) };

/**
 * 1 月 5 日：到公司(?–9:00) · 写论文 9–11 · 吃饭 11–12 · 看论文 12–14 · 逛画展 14–16
 * 分类：吃饭=基础性；写论文、看论文=拓展性；逛画展未分类。
 * 标签：科研={写论文, 看论文}，阅读={看论文}，审美={逛画展}
 */
function sample(): Database {
  let db = log([
    [at(5, 9), '到公司了'],
    [at(5, 11), '写论文'],
    [at(5, 12), '吃饭'],
    [at(5, 14), '看论文'],
    [at(5, 16), '逛画展'],
  ]);
  db = updateActivity(db, 'a2', { categoryId: 'extended' }, NOW);
  db = updateActivity(db, 'a3', { categoryId: 'basic' }, NOW);
  db = updateActivity(db, 'a4', { categoryId: 'extended' }, NOW);
  db = createTag(db, { name: '科研' }, NOW, 'research');
  db = createTag(db, { name: '阅读' }, NOW, 'reading');
  db = createTag(db, { name: '审美' }, NOW, 'aesthetic');
  db = setTagStatus(db, ['a2', 'a4'], 'research', 'yes', NOW);
  db = setTagStatus(db, ['a4'], 'reading', 'yes', NOW);
  db = setTagStatus(db, ['a5'], 'aesthetic', 'yes', NOW);
  db = setTagStatus(db, ['a3'], 'research', 'no', NOW);
  return db;
}

describe('区间运算', () => {
  it('并集长度：重叠只算一次', () => {
    expect(unionMs([])).toBe(0);
    expect(unionMs([[0, 10], [5, 15]])).toBe(15);
    expect(unionMs([[0, 10], [10, 20]])).toBe(20);
    expect(unionMs([[0, 10], [20, 30], [2, 4]])).toBe(20);
  });

  it('裁剪到统计范围；开始时间未知的活动没有时长', () => {
    expect(clip({ start: at(5, 23), end: at(6, 7) }, JAN5)).toEqual([at(5, 23), day(6)]);
    expect(clip({ start: at(4, 9), end: at(4, 10) }, JAN5)).toBeNull();
    expect(clip({ start: null, end: at(5, 9) }, JAN5)).toBeNull();
  });
});

describe('基础统计', () => {
  it('已记录与未记录时间、两类基础分类的分布', () => {
    const s = summarize(sample(), JAN5, NOW);
    expect(s.elapsedMs).toBe(DAY);
    expect(s.recordedMs).toBe(7 * HOUR); // 9:00–16:00
    expect(s.unrecordedMs).toBe(17 * HOUR);
    expect(s.byCategory).toEqual({ basic: 1 * HOUR, extended: 4 * HOUR, none: 2 * HOUR });
    expect(s.activityCount).toBe(5);
    expect(s.unknownStartCount).toBe(1);
  });

  it('未来的时间不算作未记录', () => {
    const today: Range = { from: day(6), to: day(7) };
    const db = log([[at(6, 9), '起床'], [at(6, 10), '早饭']], sample());
    const s = summarize(db, today, at(6, 12));
    expect(s.elapsedMs).toBe(12 * HOUR);
    // 起床：从前一天 16:00 起算到 9:00，落在今天的部分是 0:00–9:00；早饭 9:00–10:00
    expect(s.recordedMs).toBe(10 * HOUR);
    expect(s.unrecordedMs).toBe(2 * HOUR);
  });

  it('跨天的活动按天裁剪', () => {
    const db = log([[at(5, 23), '准备睡了'], [at(6, 7), '起床了']], sample());
    expect(summarize(db, JAN5, NOW).recordedMs).toBe(15 * HOUR); // 9:00–24:00
    expect(summarize(db, { from: day(6), to: day(7) }, at(6, 12)).recordedMs).toBe(7 * HOUR);
  });

  it('各活动的累计时长、次数与单次耗时', () => {
    const db = log([[at(6, 9), '起床'], [at(6, 10), '吃饭'], [at(6, 10, 30), '吃饭']], sample());
    const stats = byName(db, { from: day(5), to: day(7) });
    const meal = stats.find((s) => s.name === '吃饭')!;
    expect(meal).toMatchObject({ count: 3, totalMs: 150 * MIN, averageMs: 50 * MIN });
    expect(stats[0].name).toBe('起床'); // 按累计时长从多到少：起床 17 小时
  });

  it('各标签的累计时长、次数和待判断数量', () => {
    const tags = byTag(sample(), JAN5);
    expect(tags.find((t) => t.tag.id === 'research')).toMatchObject({ totalMs: 4 * HOUR, count: 2, unjudged: 2 });
    expect(tags.find((t) => t.tag.id === 'reading')).toMatchObject({ totalMs: 2 * HOUR, count: 1, unjudged: 4 });
  });

  it('时间分布随日期的变化', () => {
    const db = log([[at(6, 9), '起床'], [at(6, 10), '吃饭']], sample());
    const s = series(db, { from: day(5), to: day(8) }, at(6, 12));
    expect(s.bucket).toBe('day');
    expect(s.points).toHaveLength(3);
    // 「起床」从前一天 16:00 起算，所以 5 日的未分类时间是 逛画展 2 小时 + 16:00–24:00 的 8 小时。
    expect(s.points[0].values).toEqual({ basic: 1 * HOUR, extended: 4 * HOUR, none: 10 * HOUR });
    expect(s.points[1].values.none).toBe(10 * HOUR);
    expect(s.points[2].values).toEqual({ basic: 0, extended: 0, none: 0 }); // 尚未到来的一天
  });

  it('长范围自动按周、按月聚合', () => {
    expect(series(sample(), { from: day(1), to: day(1) + 90 * DAY }, NOW).bucket).toBe('week');
    expect(series(sample(), { from: day(1), to: day(1) + 365 * DAY }, NOW).bucket).toBe('month');
  });
});

describe('自定义分析', () => {
  it('按标签筛选', () => {
    const r = analyze(sample(), { ...EMPTY_FILTER, tagIds: ['research'] }, JAN5);
    expect(r).toMatchObject({ totalMs: 4 * HOUR, count: 2 });
    expect(r.activities.map((a) => a.name)).toEqual(['写论文', '看论文']);
  });

  it('多个标签重叠时不重复计入总时长', () => {
    // 「看论文」同时属于科研和阅读：科研 4 小时 + 阅读 2 小时，但合计仍是 4 小时。
    const r = analyze(sample(), { ...EMPTY_FILTER, tagIds: ['research', 'reading'], tagMode: 'any' }, JAN5);
    expect(r).toMatchObject({ totalMs: 4 * HOUR, count: 2 });
  });

  it('要求同时属于多个标签', () => {
    const r = analyze(sample(), { ...EMPTY_FILTER, tagIds: ['research', 'reading'], tagMode: 'all' }, JAN5);
    expect(r.activities.map((a) => a.name)).toEqual(['看论文']);
  });

  it('标签可以横跨两个基础类别', () => {
    let db = createTag(sample(), { name: '生活优化' }, NOW, 'life');
    db = setTagStatus(db, ['a3', 'a5'], 'life', 'yes', NOW);
    const r = analyze(db, { ...EMPTY_FILTER, tagIds: ['life'] }, JAN5);
    expect(r.totalMs).toBe(3 * HOUR);
  });

  it('时间上重叠的活动也只算一次', () => {
    // 补记一段与「看论文」重叠的活动：13:00–15:00
    let db = addManualActivity(sample(), { name: '听学术报告', start: at(5, 13), end: at(5, 15) }, NOW, 'x1');
    db = setTagStatus(db, ['x1'], 'research', 'yes', NOW);
    const r = analyze(db, { ...EMPTY_FILTER, tagIds: ['research'] }, JAN5);
    expect(r.count).toBe(3);
    expect(r.totalMs).toBe(5 * HOUR); // 9–11 与 12–15，而不是 2 + 2 + 2
  });

  it('按名称、分类组合筛选', () => {
    expect(analyze(sample(), { ...EMPTY_FILTER, text: '论文' }, JAN5).count).toBe(2);
    expect(analyze(sample(), { ...EMPTY_FILTER, categories: ['basic'] }, JAN5).totalMs).toBe(1 * HOUR);
    expect(analyze(sample(), { ...EMPTY_FILTER, categories: ['none'] }, JAN5).activities.map((a) => a.name)).toEqual(['到公司了', '逛画展']);
    expect(analyze(sample(), { ...EMPTY_FILTER, text: '论文', categories: ['basic'] }, JAN5).count).toBe(0);
  });

  it('结果包含具体活动，可下钻到原始记录', () => {
    const db = sample();
    const r = analyze(db, { ...EMPTY_FILTER, tagIds: ['aesthetic'] }, JAN5);
    expect(r.activities.map((a) => a.messageIds.map((id) => db.messages[id].text))).toEqual([['逛画展']]);
  });

  it('开始时间未知的活动计入次数但不计入时长', () => {
    const r = analyze(sample(), { ...EMPTY_FILTER, text: '到公司' }, JAN5);
    expect(r).toMatchObject({ count: 1, totalMs: 0, unknownStartCount: 1 });
  });

  it('统计随数据修改即时变化（不缓存汇总结果）', () => {
    let db = sample();
    expect(analyze(db, { ...EMPTY_FILTER, tagIds: ['research'] }, JAN5).totalMs).toBe(4 * HOUR);
    db = updateActivity(db, 'a2', { start: at(5, 10) }, NOW);
    expect(analyze(db, { ...EMPTY_FILTER, tagIds: ['research'] }, JAN5).totalMs).toBe(3 * HOUR);
  });
});

describe('时间范围', () => {
  const now = at(7, 15); // 周三

  it('预设范围', () => {
    expect(resolveRange({ preset: 'today' }, now)).toEqual({ from: day(7), to: day(8) });
    expect(resolveRange({ preset: 'week' }, now)).toEqual({ from: day(5), to: day(12) });
    expect(resolveRange({ preset: 'month' }, now)).toEqual({ from: day(1), to: new Date(2026, 1, 1).getTime() });
    expect(resolveRange({ preset: 'last30' }, now)).toEqual({ from: new Date(2025, 11, 9).getTime(), to: day(8) });
    expect(resolveRange({ preset: 'year' }, now)).toEqual({ from: day(1), to: new Date(2027, 0, 1).getTime() });
  });

  it('自定义范围', () => {
    expect(resolveRange({ preset: 'custom', from: day(2), to: day(5) }, now)).toEqual({ from: day(2), to: day(5) });
  });
});
