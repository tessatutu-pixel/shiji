/**
 * 洞察：时间统计、标签、自定义分析、耗时经验、数据备份。
 * 所有数字都由原始数据即时算出；只陈述事实，不做评价。
 */

import { useMemo, useState } from 'react';
import { savedAnalysesSorted } from '../domain/saved';
import { CATEGORY_KEYS, byName, byTag, resolveRange, series, summarize, type CategoryKey, type Series } from '../domain/stats';
import { DAY, addDays, formatDay, formatDayShort, formatDuration, formatDurationCompact, formatMonth } from '../domain/time';
import { useDb } from '../store/store';
import { CATEGORY_FULL, CATEGORY_LABEL, CategoryDot } from './components';
import { AnalysisView, CalibrationView } from './InsightsAnalysis';
import { DataView } from './InsightsData';
import { RangePicker, rangeLabel } from './InsightsShared';
import { TagDetail, TagsView } from './InsightsTags';
import { useNow, useUi } from './ui-state';

// ---------- 随日期变化的柱状图 ----------

function bucketLabel(s: Series, i: number): string {
  const p = s.points[i];
  if (s.bucket === 'day') return formatDay(p.from);
  if (s.bucket === 'week') return `${formatDayShort(p.from)} – ${formatDayShort(addDays(p.to, -1))} 这一周`;
  return formatMonth(p.from);
}

function shortLabel(s: Series, i: number): string {
  const p = s.points[i];
  return s.bucket === 'month' ? `${new Date(p.from).getMonth() + 1}月` : formatDayShort(p.from);
}

function describe(values: Record<CategoryKey, number>): string {
  const parts = CATEGORY_KEYS.filter((k) => values[k] > 0).map((k) => `${CATEGORY_LABEL[k]} ${formatDurationCompact(values[k])}`);
  return parts.length ? parts.join(' · ') : '没有记录';
}

function TrendChart({ data }: { data: Series }) {
  const [active, setActive] = useState<number | null>(null);
  const totals = data.points.map((p) => CATEGORY_KEYS.reduce((sum, k) => sum + p.values[k], 0));
  // 按天时纵轴固定为 24 小时，尺度稳定；按周、按月时取略高于最大值的整数小时。
  const hours = Math.max(...totals) / (60 * 60 * 1000);
  const step = hours <= 48 ? 12 : hours <= 120 ? 24 : 100;
  const maxHours = data.bucket === 'day' ? 24 : Math.max(step, Math.ceil(hours / step) * step);
  const max = maxHours * 60 * 60 * 1000;
  const last = data.points.length - 1;
  const ticks = [...new Set([0, Math.floor(last / 2), last])];

  return (
    <div className="stack tight">
      <div className="legend">
        {CATEGORY_KEYS.map((k) => (
          <span key={k} className="legend-item">
            <CategoryDot category={k} />
            {CATEGORY_FULL[k]}
          </span>
        ))}
      </div>
      <div className="chart">
        <div className="chart-axis" aria-hidden="true">
          <span style={{ bottom: '100%' }}>{maxHours}时</span>
          <span style={{ bottom: '50%' }}>{maxHours / 2}时</span>
          <span style={{ bottom: 0 }}>0</span>
        </div>
        <div className="chart-plot" style={{ backgroundSize: '100% 50%' }} onMouseLeave={() => setActive(null)}>
          {data.points.map((p, i) => {
            const present = CATEGORY_KEYS.filter((k) => p.values[k] > 0);
            return (
              <button
                key={p.from}
                type="button"
                className="chart-col"
                aria-pressed={active === i}
                aria-label={`${bucketLabel(data, i)}：${describe(p.values)}`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onClick={() => setActive(i)}
              >
                {present.map((k, j) => (
                  <span key={k} className={`chart-seg ${k}${j === present.length - 1 ? ' top' : ''}`} style={{ height: `${(p.values[k] / max) * 100}%` }} />
                ))}
              </button>
            );
          })}
        </div>
        <div className="chart-labels" aria-hidden="true">
          {ticks.map((i) => (
            <span key={i}>{shortLabel(data, i)}</span>
          ))}
        </div>
        <div className="chart-tip" role="status">
          {active === null ? '点按或悬停某一根柱子查看当天的数字' : `${bucketLabel(data, active)} · ${describe(data.points[active].values)}`}
        </div>
      </div>
      <details className="disclosure">
        <summary>以表格查看</summary>
        <div className="disclosure-body" style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{data.bucket === 'day' ? '日期' : data.bucket === 'week' ? '周' : '月'}</th>
                {CATEGORY_KEYS.map((k) => (
                  <th key={k} scope="col">
                    {CATEGORY_LABEL[k]}
                  </th>
                ))}
                <th scope="col">合计</th>
              </tr>
            </thead>
            <tbody>
              {data.points.map((p, i) => (
                <tr key={p.from}>
                  <td>{shortLabel(data, i)}</td>
                  {CATEGORY_KEYS.map((k) => (
                    <td key={k}>{formatDurationCompact(p.values[k])}</td>
                  ))}
                  <td>{formatDurationCompact(totals[i])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

// ---------- 首页 ----------

function Home() {
  const db = useDb();
  const ui = useUi();
  const now = useNow(60_000);
  const spec = ui.insightsRange;
  const range = useMemo(() => resolveRange(spec, now), [spec, now]);
  const [showAllNames, setShowAllNames] = useState(false);

  const summary = useMemo(() => summarize(db, range, now), [db, range, now]);
  const trend = useMemo(() => series(db, range, now), [db, range, now]);
  const names = useMemo(() => byName(db, range), [db, range]);
  const tags = useMemo(() => byTag(db, range), [db, range]);
  const saved = savedAnalysesSorted(db);

  const elapsedDays = Math.max(1, summary.elapsedMs / DAY);
  const multiDay = range.to - range.from > DAY;
  const maxName = names.length ? names[0].totalMs : 0;
  const shownNames = showAllNames ? names : names.slice(0, 6);
  const hasData = summary.activityCount > 0;

  return (
    <>
      <header className="page-head">
        <div className="page-head-row">
          <h1 className="page-title">洞察</h1>
        </div>
        <RangePicker value={spec} onChange={ui.setInsightsRange} now={now} />
      </header>
      <div className="page-body padded">
        <div className="stack">
          <section className="card stack tight" aria-label="概览">
            <div>
              <div className="stat-label">已记录</div>
              <div className="hero num">{formatDuration(summary.recordedMs)}</div>
              <div className="small muted num">
                未记录 {formatDuration(summary.unrecordedMs)} · {summary.activityCount} 条活动
                {summary.unknownStartCount > 0 && ` · 其中 ${summary.unknownStartCount} 条开始时间未知，未计入时长`}
              </div>
            </div>
            <div className="share-bar" role="img" aria-label={`${describe(summary.byCategory)}，未记录 ${formatDurationCompact(summary.unrecordedMs)}`}>
              {CATEGORY_KEYS.filter((k) => summary.byCategory[k] > 0).map((k) => (
                <span key={k} className={k} style={{ flex: summary.byCategory[k] }} />
              ))}
              {summary.unrecordedMs > 0 && <span className="rest" style={{ flex: summary.unrecordedMs }} />}
            </div>
            <table className="table" style={{ marginTop: 2 }}>
              <thead>
                <tr>
                  <th scope="col">基础分类</th>
                  <th scope="col">合计</th>
                  {multiDay && <th scope="col">日均</th>}
                  <th scope="col">占已记录</th>
                </tr>
              </thead>
              <tbody>
                {CATEGORY_KEYS.map((k) => (
                  <tr key={k}>
                    <td>
                      <span className="legend-item">
                        <CategoryDot category={k} />
                        {CATEGORY_FULL[k]}
                      </span>
                    </td>
                    <td>{formatDurationCompact(summary.byCategory[k])}</td>
                    {multiDay && <td>{formatDurationCompact(summary.byCategory[k] / elapsedDays)}</td>}
                    <td>{summary.recordedMs > 0 ? `${Math.round((summary.byCategory[k] / summary.recordedMs) * 100)}%` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {multiDay && hasData && (
            <section className="card stack tight" aria-label="随日期的变化">
              <h2 className="section-title">随日期的变化</h2>
              <TrendChart data={trend} />
            </section>
          )}

          {hasData && (
            <section className="card stack tight" aria-label="各类活动">
              <h2 className="section-title">活动</h2>
              <div className="list">
                {shownNames.map((n) => (
                  <button key={n.key} type="button" className="list-row" onClick={() => ui.openSheet({ kind: 'activity-list', title: n.name, ids: n.activities.map((a) => a.id).reverse() })}>
                    <span className="list-main">
                      <span className="list-title" style={{ display: 'block' }}>
                        {n.name}
                      </span>
                      <span className="list-sub num">
                        {n.count} 次{n.averageMs !== null && ` · 平均每次 ${formatDuration(n.averageMs)}`}
                      </span>
                      <span className="meter" style={{ display: 'block', marginTop: 5 }} aria-hidden="true">
                        <span style={{ width: `${maxName ? (n.totalMs / maxName) * 100 : 0}%` }} />
                      </span>
                    </span>
                    <span className="list-value">{formatDurationCompact(n.totalMs)}</span>
                  </button>
                ))}
              </div>
              {names.length > 6 && (
                <div>
                  <button type="button" className="btn sm quiet" onClick={() => setShowAllNames((v) => !v)}>
                    {showAllNames ? '收起' : `显示全部 ${names.length} 项`}
                  </button>
                </div>
              )}
            </section>
          )}

          <section className="card stack tight" aria-label="标签">
            <div className="row between">
              <h2 className="section-title">标签</h2>
              <button type="button" className="btn sm quiet" onClick={() => ui.setInsightsView({ kind: 'tags' })}>
                管理标签
              </button>
            </div>
            {tags.length === 0 ? (
              <p className="small muted">标签用来回答你自己的问题，比如「这个月在科研上花了多少时间」。需要时再建就好。</p>
            ) : (
              <div className="list">
                {tags.map((t) => (
                  <button key={t.tag.id} type="button" className="list-row" onClick={() => ui.setInsightsView({ kind: 'tag', id: t.tag.id })}>
                    <span className="list-main">
                      <span className="list-title" style={{ display: 'block' }}>
                        {t.tag.name}
                      </span>
                      <span className="list-sub num">
                        {t.count} 次{t.unjudged > 0 && ` · 这段时间有 ${t.unjudged} 条尚未判断`}
                      </span>
                    </span>
                    <span className="list-value">{formatDurationCompact(t.totalMs)}</span>
                    <span className="chevron" aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="card" aria-label="更多">
            <div className="list">
              {saved.map((s) => (
                <button key={s.id} type="button" className="list-row" onClick={() => ui.setInsightsView({ kind: 'analysis', savedId: s.id })}>
                  <span className="list-main">
                    <span className="list-title" style={{ display: 'block' }}>
                      {s.name}
                    </span>
                    <span className="list-sub">已保存的分析视图 · {rangeLabel(s.range, now)}</span>
                  </span>
                  <span className="chevron" aria-hidden="true" />
                </button>
              ))}
              <NavRow title="自定义分析" sub="按名称、分类、标签和时间范围组合查询" onClick={() => ui.setInsightsView({ kind: 'analysis' })} />
              <NavRow title="耗时经验" sub="相似活动的历史耗时，预计与实际的偏差" onClick={() => ui.setInsightsView({ kind: 'calibration' })} />
              <NavRow title="数据与备份" sub="导出、恢复，数据保存在哪里" onClick={() => ui.setInsightsView({ kind: 'data' })} />
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

function NavRow({ title, sub, onClick }: { title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" className="list-row" onClick={onClick}>
      <span className="list-main">
        <span className="list-title" style={{ display: 'block' }}>
          {title}
        </span>
        <span className="list-sub">{sub}</span>
      </span>
      <span className="chevron" aria-hidden="true" />
    </button>
  );
}

export function InsightsPage() {
  const ui = useUi();
  const view = ui.insightsView;
  const home = () => ui.setInsightsView({ kind: 'home' });
  switch (view.kind) {
    case 'home':
      return <Home />;
    case 'tags':
      return <TagsView onBack={home} />;
    case 'tag':
      return <TagDetail key={view.id} id={view.id} onBack={() => ui.setInsightsView({ kind: 'tags' })} />;
    case 'analysis':
      return <AnalysisView key={view.savedId ?? 'new'} savedId={view.savedId} onBack={home} />;
    case 'calibration':
      return <CalibrationView initialName={view.name} onBack={home} />;
    case 'data':
      return <DataView onBack={home} />;
  }
}
