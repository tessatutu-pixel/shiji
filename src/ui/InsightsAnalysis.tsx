/** 自定义分析（可保存为视图）与耗时经验（时间预测校准）。 */

import { useMemo, useState } from 'react';
import { SAMPLE_ENOUGH, SAMPLE_FEW, estimateDeviation, historyFor, type DurationStats } from '../domain/estimate';
import { savedAnalysesSorted } from '../domain/saved';
import { EMPTY_FILTER, analyze, byName, isEmptyFilter, resolveRange } from '../domain/stats';
import { DAY, MINUTE, formatDay, formatDelta, formatDuration, formatDurationCompact } from '../domain/time';
import type { ActivityFilter, ID, RangeSpec } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { ActivityRow, CategoryFilter, ConfirmButton, Group, Segmented, TagFilter } from './components';
import { RangePicker, SubPage } from './InsightsShared';
import { useNow, useUi } from './ui-state';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const ALL_TIME = { from: -8.64e15, to: 8.64e15 };
const PAGE = 30;

// ---------- 自定义分析 ----------

export function AnalysisView({ savedId, onBack }: { savedId?: ID; onBack: () => void }) {
  const db = useDb();
  const ui = useUi();
  const now = useNow(60_000);
  const saved = savedId ? db.savedAnalyses[savedId] : undefined;

  const [filter, setFilter] = useState<ActivityFilter>(saved?.filter ?? EMPTY_FILTER);
  const [spec, setSpec] = useState<RangeSpec>(saved?.range ?? ui.insightsRange);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(saved?.name ?? '');
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(PAGE);

  const range = useMemo(() => resolveRange(spec, now), [spec, now]);
  const result = useMemo(() => analyze(db, filter, range), [db, filter, range]);
  const breakdown = useMemo(() => byName(db, range, filter).slice(0, 5), [db, range, filter]);
  const elapsedDays = Math.max(1, (Math.min(range.to, now) - range.from) / DAY);
  const multiDay = range.to - range.from > DAY;
  const others = savedAnalysesSorted(db);
  const changed = saved ? JSON.stringify([saved.filter, saved.range]) !== JSON.stringify([filter, spec]) : false;
  const recent = [...result.activities].reverse();

  const save = (asNew: boolean) => {
    try {
      const id = actions.saveAnalysis({ name: asNew || !saved ? name : saved.name, filter, range: spec }, asNew || !saved ? undefined : saved.id);
      setNaming(false);
      setError('');
      ui.toast('已保存');
      ui.setInsightsView({ kind: 'analysis', savedId: id });
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <SubPage title={saved ? saved.name : '自定义分析'} onBack={onBack}>
      <div className="stack">
        {others.length > 0 && (
          <div className="chips" role="group" aria-label="已保存的分析视图">
            {others.map((s) => (
              <button key={s.id} type="button" className="chip" aria-pressed={s.id === savedId} onClick={() => ui.setInsightsView({ kind: 'analysis', savedId: s.id })}>
                {s.name}
              </button>
            ))}
            {saved && (
              <button type="button" className="chip dashed" onClick={() => ui.setInsightsView({ kind: 'analysis' })}>
                + 新的查询
              </button>
            )}
          </div>
        )}

        <section className="card stack" aria-label="筛选条件">
          <Group label="时间范围">
            <RangePicker value={spec} onChange={setSpec} now={now} />
          </Group>
          <Group label="活动名称包含">
            <input className="input" value={filter.text} placeholder="不限" aria-label="活动名称包含" onChange={(e) => setFilter({ ...filter, text: e.target.value })} />
          </Group>
          <Group label="基础分类">
            <CategoryFilter value={filter.categories} onChange={(categories) => setFilter({ ...filter, categories })} />
          </Group>
          <Group label="标签">
            <TagFilter db={db} value={filter.tagIds} onChange={(tagIds) => setFilter({ ...filter, tagIds })} empty="还没有标签。" />
            {filter.tagIds.length > 1 && (
              <Segmented
                label="多个标签的关系"
                value={filter.tagMode}
                onChange={(tagMode) => setFilter({ ...filter, tagMode })}
                options={[
                  { value: 'any', label: '属于任一标签' },
                  { value: 'all', label: '同时属于全部' },
                ]}
              />
            )}
          </Group>
        </section>

        <section className="card stack tight" aria-label="结果">
          <div>
            <div className="stat-label">{isEmptyFilter(filter) ? '这段时间记录的全部活动' : '符合条件的活动'}</div>
            <div className="hero num">{formatDuration(result.totalMs)}</div>
            <div className="small muted num">
              {result.count} 条活动
              {multiDay && result.totalMs > 0 && ` · 日均 ${formatDuration(result.totalMs / elapsedDays)}`}
              {result.unknownStartCount > 0 && ` · ${result.unknownStartCount} 条开始时间未知，未计入时长`}
            </div>
          </div>
          {filter.tagIds.length > 1 && filter.tagMode === 'any' && <p className="tiny muted">同一段时间即使属于多个标签，也只计入一次。</p>}

          {breakdown.length > 1 && (
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">活动</th>
                  <th scope="col">次数</th>
                  <th scope="col">平均每次</th>
                  <th scope="col">合计</th>
                </tr>
              </thead>
              <tbody>
                {breakdown.map((n) => (
                  <tr key={n.key}>
                    <td style={{ whiteSpace: 'normal' }}>{n.name}</td>
                    <td>{n.count}</td>
                    <td>{n.averageMs === null ? '—' : formatDurationCompact(n.averageMs)}</td>
                    <td>{formatDurationCompact(n.totalMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div className="row wrap">
            {saved && changed && (
              <button type="button" className="btn sm primary" onClick={() => save(false)}>
                更新「{saved.name}」
              </button>
            )}
            {!naming && (
              <button
                type="button"
                className={saved ? 'btn sm' : 'btn sm primary'}
                onClick={() => {
                  setName(saved ? `${saved.name} 副本` : '');
                  setNaming(true);
                }}
              >
                {saved ? '另存为新视图' : '保存为分析视图'}
              </button>
            )}
            {saved && (
              <>
                <span className="spacer" />
                <ConfirmButton
                  label="删除视图"
                  confirmLabel="确认删除"
                  className="btn sm quiet caution"
                  onConfirm={() => {
                    actions.deleteAnalysis(saved.id);
                    ui.setInsightsView({ kind: 'analysis' });
                  }}
                />
              </>
            )}
          </div>
          {naming && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                save(true);
              }}
            >
              <input className="input" autoFocus value={name} placeholder="给这个视图起个名字，例如：本月科研时间" aria-label="分析视图名称" onChange={(e) => setName(e.target.value)} />
              <button type="submit" className="btn primary" disabled={!name.trim()}>
                保存
              </button>
              <button type="button" className="btn quiet" onClick={() => setNaming(false)}>
                取消
              </button>
            </form>
          )}
          {error && <p className="error">{error}</p>}
        </section>

        {result.count > 0 && (
          <section className="card stack tight" aria-label="具体活动">
            <h2 className="section-title">具体活动</h2>
            <div className="list">
              {recent.slice(0, limit).map((a) => (
                <ActivityRow key={a.id} db={db} activity={a} onClick={() => ui.openSheet({ kind: 'activity', id: a.id })} />
              ))}
            </div>
            {recent.length > limit && (
              <div>
                <button type="button" className="btn sm quiet" onClick={() => setLimit((l) => l + PAGE)}>
                  再显示 {Math.min(PAGE, recent.length - limit)} 条（共 {recent.length} 条）
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </SubPage>
  );
}

// ---------- 耗时经验 ----------

function Histogram({ stats }: { stats: DurationStats }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(...stats.histogram.map((b) => b.count));
  const text = (i: number) => {
    const b = stats.histogram[i];
    return `${formatDurationCompact(b.fromMs)} – ${formatDurationCompact(b.toMs)}：${b.count} 次`;
  };
  return (
    <div className="stack tight">
      <div className="histogram" onMouseLeave={() => setActive(null)}>
        {stats.histogram.map((b, i) => (
          <button
            key={b.fromMs}
            type="button"
            style={{ flex: 1, maxWidth: 36, height: '100%', display: 'flex', alignItems: 'flex-end' }}
            aria-label={text(i)}
            onMouseEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onClick={() => setActive(i)}
          >
            <span style={{ width: '100%', height: `${b.count ? Math.max(4, (b.count / max) * 100) : 0}%`, minHeight: b.count ? 2 : 0 }} />
          </button>
        ))}
      </div>
      <div className="row between tiny faint num">
        <span>{formatDurationCompact(stats.histogram[0].fromMs)}</span>
        <span>{formatDurationCompact(stats.histogram[stats.histogram.length - 1].toMs)}</span>
      </div>
      <div className="chart-tip" role="status" style={{ marginTop: 0 }}>
        {active === null ? '耗时分布：横轴是单次耗时，柱高是次数' : text(active)}
      </div>
    </div>
  );
}

export function CalibrationView({ initialName, onBack }: { initialName?: string; onBack: () => void }) {
  const db = useDb();
  const ui = useUi();
  const [query, setQuery] = useState(initialName ?? '');
  const name = query.trim();

  const frequent = useMemo(
    () =>
      byName(db, ALL_TIME)
        .filter((n) => n.averageMs !== null)
        .sort((a, b) => b.count - a.count)
        .slice(0, 10),
    [db],
  );
  const history = useMemo(() => historyFor(db, name), [db, name]);
  const deviation = useMemo(() => estimateDeviation(db, name || undefined), [db, name]);
  const { stats } = history;
  /** 被算作「相近」的各个名称及条数，让用户看得到汇总里混了哪些记录。 */
  const matchedNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of history.activities) counts.set(a.name, (counts.get(a.name) ?? 0) + 1);
    return [...counts].sort((x, y) => y[1] - x[1]);
  }, [history]);

  return (
    <SubPage title="耗时经验" onBack={onBack}>
      <div className="stack">
        <section className="card stack tight" aria-label="查找活动">
          <p className="small muted">输入一项活动的名称，查看名称相同或相近的活动过去实际花了多久。</p>
          <input className="input" value={query} placeholder="例如：写周报" aria-label="活动名称" onChange={(e) => setQuery(e.target.value)} />
          {frequent.length > 0 && (
            <div className="chips">
              {frequent.map((n) => (
                <button key={n.key} type="button" className="chip" aria-pressed={name === n.name} onClick={() => setQuery(n.name)}>
                  {n.name}
                </button>
              ))}
            </div>
          )}
        </section>

        {name && (
          <section className="card stack tight" aria-label="历史耗时">
            <h2 className="section-title">「{name}」的历史耗时</h2>
            {stats.level === 'none' && <p className="small muted">还没有名称相近、且时长已知的记录。</p>}
            {stats.level === 'few' && (
              <p className="small">
                只有 {stats.n} 条记录（{history.activities.map((a) => formatDuration(a.end - (a.start as number))).join('、')}）。少于 {SAMPLE_FEW} 条，不做汇总，仅供参考。
              </p>
            )}
            {(stats.level === 'some' || stats.level === 'enough') && (
              <>
                <div className="stat-row">
                  <div className="stat">
                    <span className="stat-label">记录数量</span>
                    <span className="stat-value num">{stats.n}</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">中位耗时</span>
                    <span className="stat-value num">{formatDuration(stats.medianMs as number)}</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">平均耗时</span>
                    <span className="stat-value num">{formatDuration(stats.meanMs as number)}</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">范围</span>
                    <span className="stat-value num" style={{ fontSize: 14 }}>
                      {formatDurationCompact(stats.minMs as number)} – {formatDurationCompact(stats.maxMs as number)}
                    </span>
                  </div>
                </div>
                {stats.level === 'enough' ? (
                  <>
                    <div className="stat-row">
                      <div className="stat">
                        <span className="stat-label">P50（一半的情况不超过）</span>
                        <span className="stat-value num">{formatDuration(stats.p50Ms as number)}</span>
                      </div>
                      <div className="stat">
                        <span className="stat-label">P80（八成的情况不超过）</span>
                        <span className="stat-value num">{formatDuration(stats.p80Ms as number)}</span>
                      </div>
                    </div>
                    <p className="tiny muted">想要比较稳妥的安排，可以按 P80 预留时间；P50 更接近「通常要多久」。</p>
                  </>
                ) : (
                  <p className="note">
                    样本偏少（{stats.n} 条，不足 {SAMPLE_ENOUGH} 条），暂不给出 P50 / P80 分位数，以免显得比实际更精确。
                  </p>
                )}
                <Histogram stats={stats} />
              </>
            )}
            {matchedNames.length > 1 && (
              <p className="tiny muted">
                其中包含名称相近的记录：{matchedNames.map(([n, c]) => `${n} ${c} 条`).join('、')}。
              </p>
            )}
            {history.activities.length > 0 && (
              <div>
                <button type="button" className="btn sm quiet" onClick={() => ui.openSheet({ kind: 'activity-list', title: `与「${name}」相近的记录`, ids: history.activities.map((a) => a.id) })}>
                  查看这 {history.activities.length} 条记录
                </button>
              </div>
            )}
          </section>
        )}

        <section className="card stack tight" aria-label="预计与实际的偏差">
          <h2 className="section-title">预计与实际{name ? `（「${name}」及相近计划）` : '（全部计划）'}</h2>
          {deviation.n === 0 ? (
            <p className="small muted">还没有可比较的计划。需要同时满足：填写了预计耗时、关联了实际活动、并已标记完成——未完成的任务不计入，因为累计投入还不是最终耗时。</p>
          ) : (
            <>
              {deviation.n < SAMPLE_FEW ? (
                <p className="note">只有 {deviation.n} 项可比较的计划，样本太少，下面只列出原始数字。</p>
              ) : (
                <div className="stat-row">
                  <div className="stat">
                    <span className="stat-label">可比较的计划</span>
                    <span className="stat-value num">{deviation.n} 项</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">平均偏差（实际 − 预计）</span>
                    <span className="stat-value num">{formatDelta(deviation.meanDeltaMs as number)}</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">实际 ÷ 预计</span>
                    <span className="stat-value num">{(deviation.meanRatio as number).toFixed(2)} 倍</span>
                  </div>
                </div>
              )}
              <div style={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">计划</th>
                      <th scope="col">预计</th>
                      <th scope="col">实际</th>
                      <th scope="col">偏差</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deviation.rows.slice(0, 20).map((r) => (
                      <tr key={r.plan.id}>
                        <td style={{ whiteSpace: 'normal' }}>
                          {r.plan.name}
                          <span className="muted"> · {formatDay(r.plan.start).split(' ')[0]}</span>
                        </td>
                        <td>{formatDurationCompact(r.estimateMs)}</td>
                        <td>{formatDurationCompact(r.actualMs)}</td>
                        <td>{Math.round(r.deltaMs / MINUTE) === 0 ? '一致' : `${r.deltaMs > 0 ? '+' : '−'}${formatDurationCompact(Math.abs(r.deltaMs))}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      </div>
    </SubPage>
  );
}
