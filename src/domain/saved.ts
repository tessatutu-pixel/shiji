/** 已保存的分析视图：只保存筛选条件，结果每次打开时重新计算。 */

import { omit, put } from './db';
import type { ActivityFilter, Database, ID, RangeSpec, SavedAnalysis } from './types';

export function saveAnalysis(
  db: Database,
  input: { name: string; filter: ActivityFilter; range: RangeSpec },
  now: number,
  id: ID,
): Database {
  const name = input.name.trim();
  if (!name) throw new Error('请给这个分析视图起个名字');
  const existing = db.savedAnalyses[id];
  const saved: SavedAnalysis = {
    id,
    name,
    filter: { ...input.filter, text: input.filter.text.trim() },
    range: input.range,
    createdAt: existing?.createdAt ?? now,
  };
  return { ...db, savedAnalyses: put(db.savedAnalyses, saved) };
}

export function deleteAnalysis(db: Database, id: ID): Database {
  const next = omit(db.savedAnalyses, [id]);
  return next === db.savedAnalyses ? db : { ...db, savedAnalyses: next };
}

export function savedAnalysesSorted(db: Database): SavedAnalysis[] {
  return Object.values(db.savedAnalyses).sort((a, b) => a.createdAt - b.createdAt);
}
