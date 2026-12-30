/**
 * 时间预测校准：从历史实际活动中积累个人耗时经验。
 * 样本不足时如实说明，不给出看似精确的预测。
 */

import { activitiesSorted } from './db';
import { planActivities } from './compare';
import { SIMILAR_THRESHOLD, similarity } from './similarity';
import { unionMs } from './stats';
import { MINUTE } from './time';
import type { Activity, Database, Plan } from './types';

/** 少于这个数量：只列出原始记录，不做任何汇总。 */
export const SAMPLE_FEW = 3;
/** 达到这个数量才给出 P50 / P80 分位数。 */
export const SAMPLE_ENOUGH = 8;

export type SampleLevel = 'none' | 'few' | 'some' | 'enough';

export interface DurationStats {
  n: number;
  level: SampleLevel;
  meanMs: number | null;
  medianMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  /** 仅在样本足够（level 为 enough）时给出。 */
  p50Ms: number | null;
  p80Ms: number | null;
  histogram: Array<{ fromMs: number; toMs: number; count: number }>;
}

/** 线性插值分位数；入参需已升序排列。 */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function histogramOf(sorted: number[]): DurationStats['histogram'] {
  if (!sorted.length) return [];
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const steps = [5, 10, 15, 30, 60, 120, 240].map((m) => m * MINUTE);
  const step = steps.find((s) => (max - Math.floor(min / s) * s) / s <= 8) ?? steps[steps.length - 1];
  const first = Math.floor(min / step) * step;
  const buckets: DurationStats['histogram'] = [];
  for (let from = first; from <= max; from += step) buckets.push({ fromMs: from, toMs: from + step, count: 0 });
  for (const d of sorted) buckets[Math.min(buckets.length - 1, Math.floor((d - first) / step))].count++;
  return buckets;
}

export function durationStats(durations: number[]): DurationStats {
  const sorted = durations.filter((d) => Number.isFinite(d) && d >= 0).sort((a, b) => a - b);
  const n = sorted.length;
  const level: SampleLevel = n === 0 ? 'none' : n < SAMPLE_FEW ? 'few' : n < SAMPLE_ENOUGH ? 'some' : 'enough';
  if (n === 0) {
    return { n, level, meanMs: null, medianMs: null, minMs: null, maxMs: null, p50Ms: null, p80Ms: null, histogram: [] };
  }
  return {
    n,
    level,
    meanMs: sorted.reduce((a, b) => a + b, 0) / n,
    medianMs: percentile(sorted, 0.5),
    minMs: sorted[0],
    maxMs: sorted[n - 1],
    p50Ms: level === 'enough' ? percentile(sorted, 0.5) : null,
    p80Ms: level === 'enough' ? percentile(sorted, 0.8) : null,
    histogram: histogramOf(sorted),
  };
}

export interface History {
  stats: DurationStats;
  /** 相似的历史活动（有明确时长的），从新到旧。 */
  activities: Activity[];
}

/** 与给定名称相同或相似、且时长已知的历史活动及其耗时统计。 */
export function historyFor(db: Database, name: string, before = Infinity): History {
  const query = name.trim();
  if (!query) return { stats: durationStats([]), activities: [] };
  const activities = activitiesSorted(db)
    .filter((a) => a.start !== null && a.end <= before && similarity(query, a.name) >= SIMILAR_THRESHOLD)
    .reverse();
  return { stats: durationStats(activities.map((a) => a.end - (a.start as number))), activities };
}

export interface DeviationRow {
  plan: Plan;
  estimateMs: number;
  actualMs: number;
  deltaMs: number;
}

export interface Deviation {
  n: number;
  /** 实际 − 预计 的平均值；正数表示实际比预计久。 */
  meanDeltaMs: number | null;
  medianDeltaMs: number | null;
  /** 实际 ÷ 预计 的平均值。 */
  meanRatio: number | null;
  rows: DeviationRow[];
}

/**
 * 预计耗时与实际耗时的偏差。
 * 只统计「已标记完成、填写了预计耗时、且关联了实际活动」的计划——
 * 尚未完成的任务，其累计投入不是最终耗时，不参与校准。
 */
export function estimateDeviation(db: Database, name?: string): Deviation {
  const rows: DeviationRow[] = [];
  for (const plan of Object.values(db.plans)) {
    if (!plan.done || plan.estimateMin === null) continue;
    if (name && similarity(name, plan.name) < SIMILAR_THRESHOLD) continue;
    const intervals = planActivities(db, plan.id)
      .filter((a) => a.start !== null)
      .map((a) => [a.start as number, a.end] as [number, number]);
    if (!intervals.length) continue;
    const estimateMs = plan.estimateMin * MINUTE;
    const actualMs = unionMs(intervals);
    rows.push({ plan, estimateMs, actualMs, deltaMs: actualMs - estimateMs });
  }
  rows.sort((a, b) => b.plan.start - a.plan.start);
  if (!rows.length) return { n: 0, meanDeltaMs: null, medianDeltaMs: null, meanRatio: null, rows };
  const deltas = rows.map((r) => r.deltaMs).sort((a, b) => a - b);
  return {
    n: rows.length,
    meanDeltaMs: deltas.reduce((a, b) => a + b, 0) / rows.length,
    medianDeltaMs: percentile(deltas, 0.5),
    meanRatio: rows.reduce((s, r) => s + r.actualMs / r.estimateMs, 0) / rows.length,
    rows,
  };
}
