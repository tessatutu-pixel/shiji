/**
 * 时间线：查看、编辑真实活动（日 / 周 / 月），以及计划与实际的并列对照。
 */

import { useState } from 'react';
import { compareDay, planIdOfActivity, suggestLinks, type CompareBasis, type CompareRow, type DayComparison, type PlanState } from '../domain/compare';
import { activitiesInRange } from '../domain/db';
import { originalPlansOn } from '../domain/plans';
import { projectIdOfActivity, projectIdOfPlan } from '../domain/projects';
import { isEmptyFilter, matchesFilter } from '../domain/stats';
import {
  DAY,
  HOUR,
  MINUTE,
  addDays,
  addMonths,
  formatClock,
  formatDay,
  formatDayShort,
  formatDelta,
  formatDuration,
  formatMonth,
  relativeDayName,
  startOfDay,
  startOfMonth,
  startOfWeek,
  weekdayName,
} from '../domain/time';
import type { Activity, ActivityFilter, Database } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { CategoryFilter, DateNav, Group, Icons, Segmented, Sheet, TagFilter, durationText, projectMark, rangeText } from './components';
import { DayGrid, type GridBlock } from './DayGrid';
import { useNow, useUi } from './ui-state';

const STATE_LABEL: Record<PlanState, string> = {
  done: '已完成',
  'in-progress': '进行中',
  'not-executed': '未执行',
  upcoming: '未开始',
};

// ---------- 对照摘要 ----------

function CompareItem({ row, day, onOpen }: { row: CompareRow; day: number; onOpen: () => void }) {
  const p = row.planned;
  const lines: string[] = [];
  if (row.activities.length === 0) {
    lines.push(row.state === 'not-executed' ? '没有关联的实际活动' : '计划时间未到');
  } else {
    const parts: string[] = [];
    if (row.actualStart !== null && row.startDeltaMs !== null) {
      const delta = Math.round(row.startDeltaMs / MINUTE);
      parts.push(`${formatClock(row.actualStart)} 开始${delta === 0 ? '（与计划一致）' : `（比计划${delta > 0 ? '晚' : '早'} ${formatDuration(Math.abs(row.startDeltaMs))}）`}`);
    }
    parts.push(row.state === 'done' ? `实际耗时 ${formatDuration(row.actualMs)}` : `已投入 ${formatDuration(row.actualMs)}（尚未完成，不是最终耗时）`);
    lines.push(parts.join(' · '));
    if (row.state === 'done') {
      const done: string[] = [];
      if (row.estimateDeltaMs !== null) done.push(`与预计相比 ${formatDelta(row.estimateDeltaMs)}`);
      if (row.reserveMarginMs !== null) {
        done.push(row.reserveMarginMs >= 0 ? `预留余 ${formatDuration(row.reserveMarginMs)}` : `超出预留 ${formatDuration(-row.reserveMarginMs)}`);
      }
      if (done.length) lines.push(done.join(' · '));
    }
  }

  return (
    <button type="button" className="compare-item" style={{ display: 'block', width: '100%', textAlign: 'left' }} onClick={onOpen}>
      <div className="row wrap" style={{ gap: 6 }}>
        <strong style={{ fontWeight: 600 }}>{p.name}</strong>
        <span className="tag-pill">{STATE_LABEL[row.state]}</span>
        {row.origin === 'added' && <span className="tag-pill">当天加入</span>}
        {row.changedSince && <span className="tag-pill">{row.plan.deletedAt !== null ? '后来删除' : '后来调整过'}</span>}
      </div>
      <div className="small muted num">
        计划 {rangeText(p.start, p.end, day)} · 预留 {formatDuration(row.reservedMs)}
        {row.estimateMs !== null && ` · 预计 ${formatDuration(row.estimateMs)}`}
      </div>
      {lines.map((l) => (
        <div key={l} className="small num">
          {l}
        </div>
      ))}
    </button>
  );
}

function CompareSummary(props: {
  db: Database;
  day: number;
  comparison: DayComparison;
  basis: CompareBasis;
  onBasis: (b: CompareBasis) => void;
}) {
  const { db, day, comparison, basis } = props;
  const ui = useUi();
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const { rows, unplanned, transitions } = comparison;
  const suggestions = suggestLinks(db, day).filter((s) => !dismissed.has(`${s.activityId}|${s.planId}`));
  const linked = rows.filter((r) => r.activities.length > 0).length;
  const notExecuted = rows.filter((r) => r.state === 'not-executed').length;

  if (rows.length === 0) {
    return (
      <div className="summary-bar row between">
        <span className="muted">{basis === 'original' ? '这一天没有事先定下的计划。' : '这一天目前没有计划。'}</span>
        {basis === 'original' ? (
          <button type="button" className="btn sm quiet" onClick={() => props.onBasis('current')}>
            看当前计划
          </button>
        ) : (
          <span className="row">
            {/* 计划全被挪走或删除的日子，原始计划里还留着它们；这里是回去看的唯一入口 */}
            {originalPlansOn(db, day).length > 0 && (
              <button type="button" className="btn sm quiet" onClick={() => props.onBasis('original')}>
                看原始计划
              </button>
            )}
            <button
              type="button"
              className="btn sm quiet"
              onClick={() => {
                ui.setPlanDay(day);
                ui.setTab('plan');
              }}
            >
              去安排
            </button>
          </span>
        )}
      </div>
    );
  }

  return (
    <>
      <details className="summary-bar disclosure">
        <summary className="num">
          计划 {rows.length} 项 · 已关联 {linked} 项{notExecuted > 0 && ` · 未执行 ${notExecuted} 项`} · 计划外 {unplanned.length} 段
        </summary>
        <div className="disclosure-body stack tight">
          <Segmented
            label="对照基准"
            value={basis}
            onChange={props.onBasis}
            options={[
              { value: 'current', label: '对照当前计划' },
              { value: 'original', label: '对照原始计划' },
            ]}
          />
          <div>
            {rows.map((row) => (
              <CompareItem key={row.plan.id} row={row} day={day} onOpen={() => ui.openSheet({ kind: 'plan', id: row.plan.id, focus: 'review', day, basis })} />
            ))}
          </div>
          {transitions.length > 0 && (
            <div className="stack tight">
              <span className="section-title">过渡时间</span>
              {transitions.map((t) => (
                <div key={`${t.from.plan.id}-${t.to.plan.id}`} className="small num">
                  {t.from.planned.name} → {t.to.planned.name}：计划间隔 {formatDuration(Math.max(0, t.plannedMs))}，实际 {t.actualMs < 0 ? '有重叠' : formatDuration(t.actualMs)}
                </div>
              ))}
            </div>
          )}
          {unplanned.length > 0 && (
            <div className="stack tight">
              <span className="section-title">计划外的活动</span>
              <div className="small num">{unplanned.map((a) => `${a.name}（${durationText(a)}）`).join('、')}</div>
            </div>
          )}
        </div>
      </details>

      {suggestions.length > 0 && (
        <details className="summary-bar disclosure">
          <summary>有 {suggestions.length} 条可能的对应关系，可以确认一下</summary>
          <div className="disclosure-body stack tight">
            {suggestions.map((s) => {
              const a = db.activities[s.activityId];
              const p = db.plans[s.planId];
              if (!a || !p) return null;
              return (
                <div key={`${s.activityId}|${s.planId}`} className="row">
                  <span className="list-main small">
                    实际「{a.name}」<span className="muted num">（{rangeText(a.start, a.end, day)}）</span> 对应计划「{p.name}」？
                  </span>
                  <button type="button" className="btn sm" onClick={() => actions.link(a.id, p.id, 'suggested')}>
                    关联
                  </button>
                  <button type="button" className="btn sm quiet" onClick={() => setDismissed((d) => new Set(d).add(`${s.activityId}|${s.planId}`))}>
                    不是
                  </button>
                </div>
              );
            })}
            {suggestions.length > 1 && (
              <div>
                <button type="button" className="btn sm quiet" onClick={() => suggestions.forEach((s) => actions.link(s.activityId, s.planId, 'suggested'))}>
                  全部关联
                </button>
              </div>
            )}
          </div>
        </details>
      )}
    </>
  );
}

// ---------- 日视图 ----------

function DayView({ db, day, now, compare, filter }: { db: Database; day: number; now: number; compare: boolean; filter: ActivityFilter }) {
  const ui = useUi();
  const basis = ui.timelineBasis;
  const setBasis = (b: CompareBasis) => ui.setTimeline({ basis: b });
  const activities = activitiesInRange(db, day, addDays(day, 1));
  const filtering = !isEmptyFilter(filter);

  // 在时间轴上拖动或拉伸一段活动。误触的代价是改掉真实记录，所以每次都给一个撤销。
  const moveActivity = (a: Activity) => (start: number | null, end: number) => {
    const before = { start: a.start, end: a.end, startSource: a.startSource, endSource: a.endSource };
    try {
      actions.updateActivity(a.id, { start, end });
    } catch (e) {
      return ui.toast(e instanceof Error ? e.message : String(e));
    }
    ui.toast(`「${a.name}」改为 ${rangeText(start, end, day)}`, { label: '撤销', run: () => actions.restoreActivityTimes(a.id, before) });
  };

  const actual: GridBlock[] = activities.map((a) => {
    const planId = compare ? planIdOfActivity(db, a.id) : null;
    const plan = planId ? db.plans[planId] : null;
    const projectId = projectIdOfActivity(db, a.id);
    return {
      id: a.id,
      start: a.start,
      end: a.end,
      title: a.name,
      meta: `${rangeText(a.start, a.end, day)} · ${durationText(a)}${projectId ? ` · ${projectMark(db.projects[projectId].name)}` : ''}${plan ? ` · 计划：${plan.name}` : ''}`,
      tone: a.categoryId ?? 'none',
      dimmed: filtering && !matchesFilter(db, a, filter),
      onClick: () => ui.openSheet({ kind: 'activity', id: a.id }),
      onMove: moveActivity(a),
    };
  });

  const actualColumn = {
    key: 'actual',
    blocks: actual,
    onEmptyClick: (t: number) => backfillAt(t),
    onCreate: (start: number, end: number) => ui.openSheet({ kind: 'new-activity', start, end }),
  };

  const backfillAt = (t: number) => {
    const before = activities.filter((a) => a.end <= t).map((a) => a.end);
    const after = activities.filter((a) => a.start !== null && a.start >= t).map((a) => a.start as number);
    const gapStart = before.length ? Math.max(...before) : null;
    const gapEnd = after.length ? Math.min(...after) : null;
    // 点在两段活动之间的小空隙里，就直接填满它；否则从点击处起半小时。
    if (gapStart !== null && gapEnd !== null && gapEnd - gapStart <= 4 * HOUR) ui.openSheet({ kind: 'new-activity', start: gapStart, end: gapEnd });
    else ui.openSheet({ kind: 'new-activity', start: t, end: Math.min(t + 30 * MINUTE, gapEnd ?? Infinity) });
  };

  const comparison = compare ? compareDay(db, day, now, basis) : null;
  const planned: GridBlock[] = (comparison?.rows ?? []).map((row) => ({
    id: `plan-${row.plan.id}`,
    start: row.planned.start,
    end: row.planned.end,
    title: row.planned.name,
    meta: `${rangeText(row.planned.start, row.planned.end, day)} · ${STATE_LABEL[row.state]}${projectIdOfPlan(db, row.plan) ? ` · ${projectMark(db.projects[projectIdOfPlan(db, row.plan) as string].name)}` : ''}`,
    tone: row.planned.categoryId ?? 'none',
    kind: row.changedSince ? 'ghost' : 'plan',
    onClick: () => ui.openSheet({ kind: 'plan', id: row.plan.id, focus: 'review', day, basis }),
  }));

  return (
    <>
      {/* 对照摘要固定在时间轴上方，不随时间轴滚走 */}
      {comparison && (
        <div className="compare-top">
          <CompareSummary db={db} day={day} comparison={comparison} basis={basis} onBasis={setBasis} />
        </div>
      )}
      <div className="page-body">
        {!compare && activities.length === 0 && (
          <p className="small muted" style={{ padding: '2px var(--gutter) 8px' }}>
            这一天没有记录。点按时间轴的空白处可以补记，或者长按后上下滑，直接划出一段时间。
          </p>
        )}
        <DayGrid
          dayStart={day}
          now={now}
          columns={
            compare
              ? [
                  {
                    key: 'plan',
                    label: basis === 'original' ? '原始计划' : '当前计划',
                    blocks: planned,
                    onEmptyClick: (t) => ui.openSheet({ kind: 'new-plan', start: t, end: t + HOUR }),
                    onCreate: (start, end) => ui.openSheet({ kind: 'new-plan', start, end }),
                    createDefaultMs: HOUR,
                  },
                  { ...actualColumn, label: '实际' },
                ]
              : [actualColumn]
          }
        />
      </div>
    </>
  );
}

// ---------- 周视图 ----------

const WEEK_HOUR = 18;

function WeekView({ db, weekStart, now, filter, onPick }: { db: Database; weekStart: number; now: number; filter: ActivityFilter; onPick: (day: number) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const height = 24 * WEEK_HOUR;
  const filtering = !isEmptyFilter(filter);
  const today = startOfDay(now);

  return (
    <div className="week">
      <div className="week-head" />
      {days.map((d) => (
        <button key={d} type="button" className={`week-head${d === today ? ' today' : ''}`} onClick={() => onPick(d)} aria-label={`查看 ${formatDay(d)}`}>
          {weekdayName(d)}
          <strong className="num">{new Date(d).getDate()}</strong>
        </button>
      ))}
      <div className="week-hours" style={{ height }} aria-hidden="true">
        {[0, 6, 12, 18, 24].map((h) => (
          <span key={h} className="grid-hour" style={{ top: h * WEEK_HOUR, right: 2 }}>
            {String(h).padStart(2, '0')}
          </span>
        ))}
      </div>
      {days.map((d) => {
        const dayEnd = addDays(d, 1);
        return (
          <div key={d} className="week-col" style={{ height, backgroundSize: `100% ${6 * WEEK_HOUR}px` }} onClick={() => onPick(d)} role="presentation">
            {activitiesInRange(db, d, dayEnd).map((a) => {
              const s = Math.max(a.start ?? a.end - 10 * MINUTE, d);
              const e = Math.min(a.end, dayEnd);
              const dimmed = filtering && !matchesFilter(db, a, filter);
              return (
                <span
                  key={a.id}
                  className={`week-block ${a.categoryId ?? 'none'}${dimmed ? ' dimmed' : ''}`}
                  style={{ top: ((s - d) / HOUR) * WEEK_HOUR, height: Math.max(2, ((e - s) / HOUR) * WEEK_HOUR - 1) }}
                  title={`${a.name} · ${rangeText(a.start, a.end, d)}`}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

// ---------- 月视图 ----------

function DayStrip({ db, day, filter }: { db: Database; day: number; filter: ActivityFilter }) {
  const dayEnd = addDays(day, 1);
  const filtering = !isEmptyFilter(filter);
  return (
    <span className="strip" aria-hidden="true">
      {activitiesInRange(db, day, dayEnd).map((a: Activity) => {
        if (a.start === null) return null;
        const s = Math.max(a.start, day);
        const e = Math.min(a.end, dayEnd);
        const dimmed = filtering && !matchesFilter(db, a, filter);
        return <span key={a.id} className={`${a.categoryId ?? 'none'}${dimmed ? ' dimmed' : ''}`} style={{ left: `${((s - day) / DAY) * 100}%`, width: `${((e - s) / DAY) * 100}%` }} />;
      })}
    </span>
  );
}

function MonthView({ db, monthStart, now, filter, onPick }: { db: Database; monthStart: number; now: number; filter: ActivityFilter; onPick: (day: number) => void }) {
  const gridStart = startOfWeek(monthStart);
  const monthEnd = addMonths(monthStart, 1);
  const today = startOfDay(now);
  const cells: number[] = [];
  for (let d = gridStart; d < monthEnd || cells.length % 7 !== 0; d = addDays(d, 1)) cells.push(d);

  return (
    <div className="month">
      {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
        <div key={w} className="month-weekday">
          {w}
        </div>
      ))}
      {cells.map((d) => {
        const outside = d < monthStart || d >= monthEnd;
        return (
          <button key={d} type="button" className={`month-cell${outside ? ' outside' : ''}${d === today ? ' today' : ''}`} onClick={() => onPick(d)} aria-label={`查看 ${formatDay(d)}`}>
            <span className="month-day">{new Date(d).getDate()}</span>
            {!outside && <DayStrip db={db} day={d} filter={filter} />}
          </button>
        );
      })}
    </div>
  );
}

// ---------- 页面 ----------

function FilterSheet({ db, filter, onChange, onClose }: { db: Database; filter: ActivityFilter; onChange: (f: ActivityFilter) => void; onClose: () => void }) {
  return (
    <Sheet
      title="筛选"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn quiet" onClick={() => onChange({ ...filter, text: '', categories: [], tagIds: [] })} disabled={isEmptyFilter(filter)}>
            清除筛选
          </button>
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            完成
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="small muted">不符合条件的活动会变淡显示，时间位置保持不变。</p>
        <Group label="基础分类">
          <CategoryFilter value={filter.categories} onChange={(categories) => onChange({ ...filter, categories })} />
        </Group>
        <Group label="标签">
          <TagFilter db={db} value={filter.tagIds} onChange={(tagIds) => onChange({ ...filter, tagIds })} empty="还没有标签。可以在活动详情或「洞察」里创建。" />
        </Group>
      </div>
    </Sheet>
  );
}

export function TimelinePage() {
  const db = useDb();
  const ui = useUi();
  const now = useNow();
  const [filterOpen, setFilterOpen] = useState(false);
  const { timelineDay: day, timelineView: view, timelineCompare: compare, timelineFilter: filter } = ui;
  const today = startOfDay(now);
  const filterCount = filter.categories.length + filter.tagIds.length;

  let label: string;
  let step: (dir: 1 | -1) => number;
  let isCurrent: boolean;
  if (view === 'day') {
    const relative = relativeDayName(day, now);
    label = `${relative ? `${relative} · ` : ''}${formatDay(day)}`;
    step = (dir) => addDays(day, dir);
    isCurrent = day === today;
  } else if (view === 'week') {
    const ws = startOfWeek(day);
    label = `${formatDayShort(ws)} – ${formatDayShort(addDays(ws, 6))}`;
    step = (dir) => addDays(day, 7 * dir);
    isCurrent = ws === startOfWeek(now);
  } else {
    label = formatMonth(day);
    step = (dir) => addMonths(startOfMonth(day), dir);
    isCurrent = startOfMonth(day) === startOfMonth(now);
  }

  return (
    <>
      <header className="page-head">
        <div className="page-head-row">
          <Segmented
            label="时间粒度"
            value={view}
            onChange={(v) => ui.setTimeline({ view: v })}
            options={[
              { value: 'day', label: '日' },
              { value: 'week', label: '周' },
              { value: 'month', label: '月' },
            ]}
          />
          <span className="spacer" />
          {view === 'day' && (
            <button type="button" className="chip" aria-pressed={compare} onClick={() => ui.setTimeline({ compare: !compare })}>
              对照计划
            </button>
          )}
          <button type="button" className="chip" aria-pressed={filterCount > 0} onClick={() => setFilterOpen(true)} aria-label={`筛选${filterCount ? `（已选 ${filterCount} 项）` : ''}`}>
            筛选{filterCount > 0 && ` ${filterCount}`}
          </button>
        </div>
        <div className="page-head-row">
          <DateNav
            label={label}
            day={day}
            onPrev={() => ui.setTimeline({ day: step(-1) })}
            onNext={() => ui.setTimeline({ day: step(1) })}
            onPick={(d) => ui.setTimeline({ day: d })}
            prevLabel={view === 'day' ? '前一天' : view === 'week' ? '上一周' : '上个月'}
            nextLabel={view === 'day' ? '后一天' : view === 'week' ? '下一周' : '下个月'}
          />
          <span className="spacer" />
          {!isCurrent && (
            <button type="button" className="btn sm quiet" onClick={() => ui.setTimeline({ day: today })}>
              回到今天
            </button>
          )}
          {view === 'day' && (
            <button
              type="button"
              className="icon-btn"
              aria-label="补记一段活动"
              onClick={() => {
                const end = day === today ? Math.floor(now / MINUTE) * MINUTE : day + 12 * HOUR;
                ui.openSheet({ kind: 'new-activity', start: end - 30 * MINUTE, end });
              }}
            >
              {Icons.plus}
            </button>
          )}
        </div>
      </header>
      {view === 'day' && <DayView key={day} db={db} day={day} now={now} compare={compare} filter={filter} />}
      {view !== 'day' && (
        <div className="page-body">
          {view === 'week' && <WeekView db={db} weekStart={startOfWeek(day)} now={now} filter={filter} onPick={(d) => ui.setTimeline({ day: d, view: 'day' })} />}
          {view === 'month' && <MonthView db={db} monthStart={startOfMonth(day)} now={now} filter={filter} onPick={(d) => ui.setTimeline({ day: d, view: 'day' })} />}
        </div>
      )}
      {filterOpen && <FilterSheet db={db} filter={filter} onChange={(f) => ui.setTimeline({ filter: f })} onClose={() => setFilterOpen(false)} />}
    </>
  );
}
