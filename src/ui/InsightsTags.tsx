/**
 * 标签管理与处理进度。
 * 每个标签对每条活动有三种状态：尚未判断 / 属于 / 不属于。
 * 再次统计时只需处理「尚未判断」的记录，不必重看已经判断过的。
 */

import { useEffect, useMemo, useState } from 'react';
import { analyze, categoryKeyOf, resolveRange, type CategoryKey } from '../domain/stats';
import { activitiesByTagStatus, tagProgress, tagsSorted } from '../domain/tags';
import { formatDuration } from '../domain/time';
import type { ID, RangePreset, TagStatus } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { CategoryDot, CategoryFilter, ConfirmButton, Field, Segmented, datedRangeText, durationText } from './components';
import { SubPage } from './InsightsShared';
import { useNow, useUi } from './ui-state';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ALL_TIME = { from: -8.64e15, to: 8.64e15 };

function ProgressBar({ yes, no, unjudged }: { yes: number; no: number; unjudged: number }) {
  const total = yes + no + unjudged;
  return (
    <div className="progress" role="img" aria-label={`属于 ${yes} 条，不属于 ${no} 条，尚未判断 ${unjudged} 条`}>
      {total > 0 && yes > 0 && <span className="yes" style={{ flex: yes }} />}
      {total > 0 && no > 0 && <span className="no" style={{ flex: no }} />}
      {total > 0 && unjudged > 0 && <span style={{ flex: unjudged }} />}
    </div>
  );
}

// ---------- 标签列表 ----------

export function TagsView({ onBack }: { onBack: () => void }) {
  const db = useDb();
  const ui = useUi();
  const tags = tagsSorted(db);
  const [name, setName] = useState('');
  const [definition, setDefinition] = useState('');
  const [error, setError] = useState('');

  const create = () => {
    try {
      const id = actions.createTag({ name, definition });
      setName('');
      setDefinition('');
      setError('');
      ui.setInsightsView({ kind: 'tag', id });
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <SubPage title="标签" onBack={onBack}>
      <div className="stack">
        {tags.length > 0 && (
          <section className="card">
            <div className="list">
              {tags.map((t) => {
                const p = tagProgress(db, t.id);
                return (
                  <button key={t.id} type="button" className="list-row" onClick={() => ui.setInsightsView({ kind: 'tag', id: t.id })}>
                    <span className="list-main">
                      <span className="list-title" style={{ display: 'block' }}>
                        {t.name}
                      </span>
                      <span className="list-sub num">
                        属于 {p.yes} 条{p.unjudged > 0 ? ` · ${p.unjudged} 条尚未判断` : ' · 全部已判断'}
                      </span>
                    </span>
                    <span className="chevron" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <form
          className="card stack tight"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <h2 className="section-title">新建标签</h2>
          <p className="small muted">标签随你的问题生长：想统计什么，就建一个。一条活动可以有多个标签，也可以横跨两种基础分类。</p>
          <input className="input" value={name} placeholder="名称，例如：科研、审美、生活优化" aria-label="标签名称" onChange={(e) => setName(e.target.value)} />
          <textarea className="textarea" rows={2} value={definition} placeholder="定义与适用条件（可不填）：什么样的活动算，什么不算" aria-label="标签定义" onChange={(e) => setDefinition(e.target.value)} />
          {error && <p className="error">{error}</p>}
          <div>
            <button type="submit" className="btn primary" disabled={!name.trim()}>
              创建
            </button>
          </div>
        </form>
      </div>
    </SubPage>
  );
}

// ---------- 单个标签：定义、进度、批量处理 ----------

const RANGE_OPTIONS: Array<{ value: 'all' | RangePreset; label: string }> = [
  { value: 'all', label: '全部时间' },
  { value: 'week', label: '本周' },
  { value: 'month', label: '本月' },
  { value: 'last90', label: '近 90 天' },
  { value: 'year', label: '今年' },
];

const PAGE = 40;

export function TagDetail({ id, onBack }: { id: ID; onBack: () => void }) {
  const db = useDb();
  const ui = useUi();
  const now = useNow(60_000);
  const tag = db.tags[id];

  const [name, setName] = useState(tag?.name ?? '');
  const [definition, setDefinition] = useState(tag?.definition ?? '');
  const [error, setError] = useState('');
  const [status, setStatus] = useState<TagStatus>('unjudged');
  const [query, setQuery] = useState('');
  const [categories, setCategories] = useState<CategoryKey[]>([]);
  const [rangeKey, setRangeKey] = useState<'all' | RangePreset>('all');
  const [selected, setSelected] = useState<Set<ID>>(() => new Set());
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    if (!tag) onBack();
  }, [tag, onBack]);

  const progress = useMemo(() => tagProgress(db, id), [db, id]);
  const totals = useMemo(() => analyze(db, { text: '', categories: [], tagIds: [id], tagMode: 'any' }, ALL_TIME), [db, id]);
  const list = useMemo(() => {
    const range = rangeKey === 'all' ? null : resolveRange({ preset: rangeKey }, now);
    const text = query.trim().toLowerCase();
    return activitiesByTagStatus(db, id, status).filter(
      (a) =>
        (!text || a.name.toLowerCase().includes(text)) &&
        (!categories.length || categories.includes(categoryKeyOf(a))) &&
        (!range || (a.end > range.from && (a.start ?? a.end) < range.to)),
    );
  }, [db, id, status, query, categories, rangeKey, now]);

  if (!tag) return null;

  const dirty = name.trim() !== tag.name || definition.trim() !== tag.definition;
  const shown = list.slice(0, limit);
  const picked = list.filter((a) => selected.has(a.id)).map((a) => a.id);

  const save = () => {
    try {
      actions.updateTag(id, { name, definition });
      setError('');
      ui.toast('已保存');
    } catch (e) {
      setError(message(e));
    }
  };

  const judge = (ids: ID[], next: TagStatus) => {
    actions.setTagStatus(ids, id, next);
    setSelected((s) => {
      const copy = new Set(s);
      ids.forEach((x) => copy.delete(x));
      return copy;
    });
  };

  const toggle = (activityId: ID) =>
    setSelected((s) => {
      const copy = new Set(s);
      if (copy.has(activityId)) copy.delete(activityId);
      else copy.add(activityId);
      return copy;
    });

  const switchStatus = (s: TagStatus) => {
    setStatus(s);
    setSelected(new Set());
    setLimit(PAGE);
  };

  return (
    <SubPage title={tag.name} onBack={onBack}>
      <div className="stack">
        <section className="card stack tight" aria-label="定义">
          <Field label="名称">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="定义与适用条件">
            <textarea className="textarea" rows={3} value={definition} placeholder="什么样的活动算，什么不算。写清楚了，以后判断会更一致。" onChange={(e) => setDefinition(e.target.value)} />
          </Field>
          {error && <p className="error">{error}</p>}
          <div className="row between">
            <button type="button" className="btn primary sm" disabled={!dirty || !name.trim()} onClick={save}>
              保存
            </button>
            <ConfirmButton
              label="删除标签"
              confirmLabel="确认删除（判断记录一并清除）"
              className="btn sm quiet caution"
              onConfirm={() => {
                actions.deleteTag(id);
                onBack();
              }}
            />
          </div>
        </section>

        <section className="card stack tight" aria-label="累计与进度">
          <div className="stat-row">
            <div className="stat">
              <span className="stat-label">累计时长</span>
              <span className="stat-value num">{formatDuration(totals.totalMs)}</span>
            </div>
            <div className="stat">
              <span className="stat-label">活动次数</span>
              <span className="stat-value num">{totals.count}</span>
            </div>
            <div className="stat">
              <span className="stat-label">尚未判断</span>
              <span className="stat-value num">{progress.unjudged}</span>
            </div>
          </div>
          <ProgressBar yes={progress.yes} no={progress.no} unjudged={progress.unjudged} />
          <p className="tiny muted num">
            全部 {progress.total} 条活动：属于 {progress.yes} · 不属于 {progress.no} · 尚未判断 {progress.unjudged}
            {progress.unjudged > 0 && '。累计时长只包含已判断为「属于」的活动。'}
          </p>

          {progress.stale > 0 && (
            <div className="note stack tight">
              <span>有 {progress.stale} 条判断早于当前的定义。如果定义的含义变了，可以把它们退回「尚未判断」重新处理。</span>
              <div>
                <button type="button" className="btn sm" onClick={() => actions.resetTagJudgments(id, 'stale')}>
                  重新判断这 {progress.stale} 条
                </button>
              </div>
            </div>
          )}

          {progress.yes + progress.no > 0 && (
            <details className="disclosure">
              <summary>重新处理历史活动</summary>
              <div className="disclosure-body stack tight">
                <p className="small muted">把已有的判断退回「尚未判断」。活动本身和其他标签不受影响。</p>
                <div className="row wrap">
                  <ConfirmButton label="全部重新判断" confirmLabel={`确认退回 ${progress.yes + progress.no} 条`} className="btn sm" onConfirm={() => actions.resetTagJudgments(id, 'all')} />
                  {progress.no > 0 && (
                    <ConfirmButton label="只重判「不属于」的" confirmLabel={`确认退回 ${progress.no} 条`} className="btn sm" onConfirm={() => actions.resetTagJudgments(id, 'no')} />
                  )}
                  {progress.yes > 0 && (
                    <ConfirmButton label="只重判「属于」的" confirmLabel={`确认退回 ${progress.yes} 条`} className="btn sm" onConfirm={() => actions.resetTagJudgments(id, 'yes')} />
                  )}
                </div>
              </div>
            </details>
          )}
        </section>

        <section className="card stack tight" aria-label="处理活动">
          <Segmented
            label="处理状态"
            value={status}
            onChange={switchStatus}
            options={[
              { value: 'unjudged', label: `尚未判断 ${progress.unjudged}` },
              { value: 'yes', label: `属于 ${progress.yes}` },
              { value: 'no', label: `不属于 ${progress.no}` },
            ]}
          />

          <details className="disclosure" open={Boolean(query || categories.length || rangeKey !== 'all') || undefined}>
            <summary>筛选</summary>
            <div className="disclosure-body stack tight">
              <input className="input" value={query} placeholder="名称包含…" aria-label="按名称筛选" onChange={(e) => setQuery(e.target.value)} />
              <CategoryFilter value={categories} onChange={setCategories} />
              <div className="chips">
                {RANGE_OPTIONS.map((o) => (
                  <button key={o.value} type="button" className="chip" aria-pressed={rangeKey === o.value} onClick={() => setRangeKey(o.value)}>
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
          </details>

          {list.length === 0 ? (
            <p className="small muted" style={{ padding: '10px 0' }}>
              {status === 'unjudged' ? (progress.unjudged === 0 ? '所有活动都已判断过。' : '没有符合筛选条件的待判断活动。') : '这里没有活动。'}
            </p>
          ) : (
            <>
              <div className="row between">
                <label className="row small muted">
                  <input
                    type="checkbox"
                    className="check"
                    checked={picked.length === list.length}
                    onChange={(e) => setSelected(e.target.checked ? new Set(list.map((a) => a.id)) : new Set())}
                  />
                  全选这 {list.length} 条
                </label>
              </div>
              <div className="list">
                {shown.map((a) => (
                  <div key={a.id} className="list-row">
                    <input type="checkbox" className="check" checked={selected.has(a.id)} onChange={() => toggle(a.id)} aria-label={`选择 ${a.name}`} />
                    <button type="button" className="list-main" style={{ textAlign: 'left' }} onClick={() => ui.openSheet({ kind: 'activity', id: a.id })}>
                      <span className="row" style={{ gap: 6 }}>
                        <CategoryDot category={categoryKeyOf(a)} />
                        <span className="list-title">{a.name}</span>
                      </span>
                      <span className="list-sub num">
                        {datedRangeText(a.start, a.end)} · {durationText(a)}
                      </span>
                    </button>
                    {status !== 'yes' && (
                      <button type="button" className="btn sm" onClick={() => judge([a.id], 'yes')}>
                        属于
                      </button>
                    )}
                    {status !== 'no' && (
                      <button type="button" className="btn sm" onClick={() => judge([a.id], 'no')}>
                        不属于
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {list.length > shown.length && (
                <div>
                  <button type="button" className="btn sm quiet" onClick={() => setLimit((l) => l + PAGE)}>
                    再显示 {Math.min(PAGE, list.length - shown.length)} 条（共 {list.length} 条）
                  </button>
                </div>
              )}
            </>
          )}

          {picked.length > 0 && (
            <div className="batch-bar">
              <span className="small num">已选 {picked.length} 条</span>
              <span className="spacer" />
              {status !== 'yes' && (
                <button type="button" className="btn sm primary" onClick={() => judge(picked, 'yes')}>
                  属于
                </button>
              )}
              {status !== 'no' && (
                <button type="button" className="btn sm" onClick={() => judge(picked, 'no')}>
                  不属于
                </button>
              )}
              {status !== 'unjudged' && (
                <button type="button" className="btn sm quiet" onClick={() => judge(picked, 'unjudged')}>
                  退回未判断
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </SubPage>
  );
}
