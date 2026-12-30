/**
 * 项目详情：基本信息、时间投入、每日计划与实际、计划安排、实际活动流水，以及完成后的回顾。
 * 预计、已分配、实际三个数始终分开呈现；项目完成之前，实际投入只是「已投入」，不当作最终耗时，也不用来推断还要多久。
 */

import { useState } from 'react';
import { isArchived, isDone, projectReview, projectTotals, type ProjectDay, type ProjectTotals } from '../domain/projects';
import { MINUTE, formatClock, formatDay, formatDayShort, formatDelta, formatDuration, formatSpan, relativeDayName, startOfDay, weekdayName } from '../domain/time';
import type { Database, ID, Plan, Project } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { ActivityRow, ConfirmButton, Icons, rangeText } from './components';
import { DdlFlag, deadlineInfo, deadlineText } from './ProjectShared';
import { useNow, useUi } from './ui-state';

const dur = (ms: number) => (ms > 0 ? formatDuration(ms) : '0 分钟');

/** 「比 X 多 / 少 …」的一句话；一致时说一致。 */
function versus(deltaMs: number, than: string): string {
  const minutes = Math.round(deltaMs / MINUTE);
  if (minutes === 0) return `与${than}一致`;
  return `比${than}${minutes > 0 ? '多' : '少'} ${formatDuration(Math.abs(deltaMs))}`;
}

// ---------- 时间投入 ----------

function Overview({ project, totals }: { project: Project; totals: ProjectTotals }) {
  const done = isDone(project);
  const estimateMs = totals.estimateMs;
  const initialMs = project.initialEstimateMin === null ? null : project.initialEstimateMin * MINUTE;
  const revised = initialMs !== null && estimateMs !== null && initialMs !== estimateMs;

  return (
    <section className="card stack tight">
      <h2 className="section-title">时间投入</h2>
      <div className="stat-row">
        <div className="stat">
          <span className="stat-label">{revised ? '预计总耗时（现在）' : '预计总耗时'}</span>
          <span className="stat-value num">{estimateMs === null ? '未填写' : formatDuration(estimateMs)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">累计计划分配</span>
          <span className="stat-value num">{dur(totals.plannedMs)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">未来已分配</span>
          <span className="stat-value num">{dur(totals.plannedFutureMs)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">{done ? '实际累计投入' : '实际已投入'}</span>
          <span className="stat-value num">{dur(totals.actualMs)}</span>
        </div>
      </div>

      <dl className="kv">
        {revised && (
          <>
            <dt>最初预计</dt>
            <dd>{formatDuration(initialMs as number)}</dd>
          </>
        )}
        {totals.plannedMs > 0 && (
          <>
            <dt>计划分配里</dt>
            <dd>
              {totals.slotMs === 0
                ? '都只定了哪一天，还没有排到具体时段'
                : totals.plannedMs === totals.slotMs
                  ? '全部排到了具体时段'
                  : `已定具体时段 ${formatDuration(totals.slotMs)}，只定了哪一天 ${formatDuration(totals.plannedMs - totals.slotMs)}`}
            </dd>
          </>
        )}
        {estimateMs !== null && totals.plannedMs > 0 && (
          <>
            <dt>分配与预计</dt>
            <dd>
              已分配 {formatDuration(totals.plannedMs)}，{versus(totals.plannedMs - estimateMs, '预计')}
            </dd>
          </>
        )}
        {(totals.plannedPastMs > 0 || totals.actualMs > 0) && (
          <>
            <dt>计划与实际</dt>
            <dd>
              {done ? (
                <>
                  计划 {dur(totals.plannedMs)}，实际 {dur(totals.actualMs)}，实际{versus(totals.actualMs - totals.plannedMs, '计划')}
                </>
              ) : (
                <>
                  到此刻为止计划 {dur(totals.plannedPastMs)}，实际 {dur(totals.actualMs)}，实际{versus(totals.actualMs - totals.plannedPastMs, '计划')}
                </>
              )}
            </dd>
          </>
        )}
      </dl>

      {totals.unknownStartCount > 0 && <p className="tiny muted">有 {totals.unknownStartCount} 条活动的开始时间未知，没有计入时长。补上开始时间后会自动计入。</p>}
      {!done && <p className="tiny muted">项目还没完成：实际已投入不是最终耗时，它占预计的比例也不代表完成进度。</p>}
    </section>
  );
}

// ---------- 完成后的回顾 ----------

const PHASE_NAMES = ['前段', '中段', '后段'];

function Review({ db, project, totals }: { db: Database; project: Project; totals: ProjectTotals }) {
  const review = projectReview(db, project, totals);
  if (!review) return null;
  const initialMs = project.initialEstimateMin === null ? null : project.initialEstimateMin * MINUTE;
  const max = Math.max(...review.phases.map((p) => p.actualMs), 1);
  // 周期只有几天时，每一段不到一天，要写到几点才分得清。
  const short = review.period.to - review.period.from < 6 * 24 * 60 * MINUTE;
  const moment = (t: number) => (short ? `${formatDayShort(t)} ${formatClock(t)}` : formatDayShort(t));

  return (
    <section className="card stack tight">
      <h2 className="section-title">完成后的回顾</h2>
      <dl className="kv">
        <dt>最初预计</dt>
        <dd>{initialMs === null ? '当时没有填写' : formatDuration(initialMs)}</dd>
        <dt>最终实际投入</dt>
        <dd>{dur(totals.actualMs)}</dd>
        {initialMs !== null && (
          <>
            <dt>相差</dt>
            <dd>
              {formatDelta(totals.actualMs - initialMs)}（实际{versus(totals.actualMs - initialMs, '最初预计')}）
            </dd>
          </>
        )}
        <dt>计划分配</dt>
        <dd>{dur(totals.plannedMs)}</dd>
        <dt>完成时间</dt>
        <dd>
          {formatDay(project.completedAt as number)} {formatClock(project.completedAt as number)}，
          {review.deadlineDeltaMs === 0 ? '正好在截止时间' : review.onTime ? `在截止时间之前 ${formatSpan(review.deadlineDeltaMs)}` : `在截止时间之后 ${formatSpan(review.deadlineDeltaMs)}`}
        </dd>
      </dl>

      {totals.actualMs > 0 && (
        <div className="stack tight">
          <p className="small muted">
            时间主要花在项目周期的哪一段（{formatDayShort(review.period.from)} – {formatDayShort(review.period.to)}，三等分）
          </p>
          <div className="phase-list">
            {review.phases.map((p, i) => (
              <div key={p.from} className="phase-row">
                <span className="phase-name">
                  {PHASE_NAMES[i]}
                  <span className="tiny muted num">
                    {' '}
                    {moment(p.from)} – {moment(p.to)}
                  </span>
                </span>
                <span className="phase-bar" aria-hidden="true">
                  <span style={{ width: `${(p.actualMs / max) * 100}%` }} />
                </span>
                <span className="phase-value num">
                  {dur(p.actualMs)}
                  {totals.actualMs > 0 && <span className="muted"> · {Math.round((p.actualMs / totals.actualMs) * 100)}%</span>}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

// ---------- 每日计划与实际 ----------

function DailyBars({ project, days, now }: { project: Project; days: ProjectDay[]; now: number }) {
  const ui = useUi();
  const [all, setAll] = useState(false);
  if (days.length === 0) return null;
  const max = Math.max(...days.map((d) => Math.max(d.plannedMs, d.actualMs)), 1);
  const deadlineDay = startOfDay(project.deadline);
  const LIMIT = 14;
  // 天数多时默认只展开离现在最近的两周。
  const today = startOfDay(now);
  const nearest = [...days].sort((a, b) => Math.abs(a.day - today) - Math.abs(b.day - today)).slice(0, LIMIT);
  const shown = all || days.length <= LIMIT ? days : days.filter((d) => nearest.includes(d));

  return (
    <section className="stack tight">
      <div className="row between">
        <h2 className="section-title">每日计划与实际</h2>
        <span className="legend">
          <span className="legend-item">
            <span className="daybar-key plan" />
            计划
          </span>
          <span className="legend-item">
            <span className="daybar-key actual" />
            实际
          </span>
        </span>
      </div>
      <div className="daybars">
        {shown.map((d) => {
          const relative = relativeDayName(d.day, now);
          return (
            <button key={d.day} type="button" className="daybar-row" onClick={() => ui.openSheet({ kind: 'project-day', projectId: project.id, day: d.day })} aria-label={`${formatDay(d.day)}：计划 ${dur(d.plannedMs)}，实际 ${dur(d.actualMs)}`}>
              <span className="daybar-date num">
                {relative || `${formatDayShort(d.day)} ${weekdayName(d.day)}`}
                {d.day === deadlineDay && <DdlFlag tone={isDone(project) ? 'done' : project.deadline < now ? 'overdue' : 'normal'} />}
              </span>
              <span className="daybar-bars" aria-hidden="true">
                <span className="daybar plan" style={{ width: `${(d.plannedMs / max) * 100}%` }}>
                  {d.plannedMs > 0 && d.slotMs > 0 && <span style={{ width: `${(d.slotMs / d.plannedMs) * 100}%` }} />}
                </span>
                <span className="daybar actual" style={{ width: `${(d.actualMs / max) * 100}%` }} />
              </span>
              <span className="daybar-value num">
                <span>{d.plannedMs > 0 ? formatDuration(d.plannedMs) : '—'}</span>
                <span className="actual">{d.actualMs > 0 ? formatDuration(d.actualMs) : d.activities.length > 0 ? '时长未知' : '—'}</span>
              </span>
            </button>
          );
        })}
      </div>
      {days.length > LIMIT && (
        <div>
          <button type="button" className="btn sm quiet" onClick={() => setAll((v) => !v)}>
            {all ? '只看最近的' : `显示全部 ${days.length} 天`}
          </button>
        </div>
      )}
      <p className="tiny muted">计划条里颜色较深的一截，是已经定到具体时段的部分。点任意一天可以调整安排。</p>
    </section>
  );
}

// ---------- 计划安排 ----------

interface Item {
  key: string;
  day: number;
  plan: Plan | null;
  ms: number;
  future: boolean;
}

/** 把每天的安排摊开成条目：一条具体时段一行，没定时段的部分另起一行。 */
function scheduleItems(days: ProjectDay[], now: number): Item[] {
  const today = startOfDay(now);
  const items: Item[] = [];
  for (const d of days) {
    for (const p of d.plans) {
      const from = Math.max(p.start, d.day);
      const to = Math.min(p.end, d.day + 24 * 60 * MINUTE);
      items.push({ key: `${p.id}-${d.day}`, day: d.day, plan: p, ms: Math.max(0, to - from), future: p.end > now });
    }
    if (d.unslottedMs > 0) items.push({ key: `u-${d.day}`, day: d.day, plan: null, ms: d.unslottedMs, future: d.day >= today });
  }
  return items;
}

function ScheduleList({ projectId, items, now }: { projectId: ID; items: Item[]; now: number }) {
  const ui = useUi();
  return (
    <div className="list">
      {items.map((item) => {
        const relative = relativeDayName(item.day, now);
        const dayLabel = `${relative ? `${relative} · ` : ''}${formatDayShort(item.day)} ${weekdayName(item.day)}`;
        return (
          <button
            key={item.key}
            type="button"
            className="list-row"
            onClick={() => (item.plan ? ui.openSheet({ kind: 'plan', id: item.plan.id, focus: item.future ? 'edit' : 'review', day: item.day, basis: 'current' }) : ui.openSheet({ kind: 'project-day', projectId, day: item.day }))}
          >
            <span className="list-main">
              <span className="list-title num" style={{ display: 'block' }}>
                {dayLabel}
                {item.plan ? ` ${rangeText(item.plan.start, item.plan.end, item.day)}` : ' · 尚未定具体时段'}
              </span>
              {item.plan && <span className="list-sub">{item.plan.name}</span>}
            </span>
            <span className="list-value">{formatDuration(item.ms)}</span>
            <span className="chevron" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

// ---------- 实际活动流水 ----------

const PAGE = 30;

function ActivityLog({ db, project, totals }: { db: Database; project: Project; totals: ProjectTotals }) {
  const ui = useUi();
  const [limit, setLimit] = useState(PAGE);
  const activities = [...new Set(totals.days.flatMap((d) => d.activities))].sort((a, b) => b.end - a.end);
  const shown = activities.slice(0, limit);

  const remove = (id: ID) => {
    const before = db.activities[id]?.projectId;
    actions.setActivitiesProject([id], null);
    ui.toast('已把这条活动移出项目', { label: '撤销', run: () => actions.setActivitiesProject([id], before === undefined ? 'inherit' : before) });
  };

  return (
    <section className="stack tight">
      <div className="row between wrap">
        <h2 className="section-title">实际活动流水{activities.length > 0 && `（${activities.length} 条）`}</h2>
        <button type="button" className="btn sm" onClick={() => ui.openSheet({ kind: 'project-link', projectId: project.id })}>
          关联历史活动
        </button>
      </div>
      {activities.length === 0 ? (
        <p className="small muted">还没有关联的实际活动。照常在记录页记下做了什么，之后在这里（或活动详情里）把它归到这个项目。</p>
      ) : (
        <>
          <div className="list">
            {shown.map((a) => (
              <ActivityRow
                key={a.id}
                db={db}
                activity={a}
                hideProject
                onClick={() => ui.openSheet({ kind: 'activity', id: a.id })}
                trailing={
                  <>
                    {a.projectId === undefined && <span className="tag-pill">随计划</span>}
                    <button type="button" className="btn sm quiet" onClick={() => remove(a.id)} aria-label={`把「${a.name}」移出项目`}>
                      移出
                    </button>
                  </>
                }
              />
            ))}
          </div>
          {activities.length > shown.length && (
            <div>
              <button type="button" className="btn sm quiet" onClick={() => setLimit((l) => l + PAGE)}>
                再显示 {Math.min(PAGE, activities.length - shown.length)} 条
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ---------- 详情页 ----------

export function ProjectDetail({ id, onBack }: { id: ID; onBack: () => void }) {
  const db = useDb();
  const ui = useUi();
  const now = useNow();
  const project = db.projects[id];
  const totals = projectTotals(db, project, now);
  const info = deadlineInfo(project, now);
  const done = isDone(project);
  const archived = isArchived(project);
  const items = scheduleItems(totals.days, now);
  const future = items.filter((i) => i.future);
  const past = items.filter((i) => !i.future).reverse();
  const today = startOfDay(now);

  return (
    <>
      <header className="page-head">
        <div className="page-head-row">
          <button type="button" className="icon-btn" onClick={onBack} aria-label="返回">
            {Icons.back}
          </button>
          <h1 className="page-title list-title" style={{ flex: 1, minWidth: 0 }}>
            {project.name}
          </h1>
          <button type="button" className="btn sm" onClick={() => ui.openSheet({ kind: 'project-form', id })}>
            编辑
          </button>
        </div>
      </header>

      <div className="page-body padded">
        <div className="stack">
          <section className="stack tight">
            <div className="row wrap" style={{ gap: '4px 8px' }}>
              <DdlFlag tone={info.tone} />
              <span className="proj-deadline num">{deadlineText(project.deadline, now)}</span>
              <span className={`small proj-left ${info.tone}`}>{info.long}</span>
            </div>
            <div className="row wrap">
              <span className="tag-pill">{archived ? '已归档' : done ? '已完成' : '进行中'}</span>
              {archived && done && <span className="tag-pill">已完成</span>}
              {done && (
                <span className="small muted num">
                  {formatDay(project.completedAt as number)} {formatClock(project.completedAt as number)} 完成
                </span>
              )}
            </div>
            {project.note && <div className="quote">{project.note}</div>}
            <div className="row wrap">
              {!done && !archived && (
                <button type="button" className="btn primary" onClick={() => ui.openSheet({ kind: 'project-day', projectId: id, day: today })}>
                  安排时间
                </button>
              )}
              {!archived && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    actions.setProjectDone(id, !done);
                    ui.toast(done ? '已恢复为进行中' : '已标记为完成，可以在下面回顾时间的去向', done ? undefined : { label: '撤销', run: () => actions.setProjectDone(id, false) });
                  }}
                >
                  {done ? '恢复为进行中' : '标记为已完成'}
                </button>
              )}
            </div>
          </section>

          <Overview project={project} totals={totals} />
          {done && <Review db={db} project={project} totals={totals} />}
          <DailyBars project={project} days={totals.days} now={now} />

          <section className="stack tight">
            <h2 className="section-title">未来计划安排{future.length > 0 && `（${formatDuration(totals.plannedFutureMs)}）`}</h2>
            {future.length ? (
              <ScheduleList projectId={id} items={future} now={now} />
            ) : (
              <p className="small muted">{done ? '没有之后的安排。' : '之后还没有为它安排时间。可以点上面的「安排时间」，或到「周度分配」里和其他项目一起排。'}</p>
            )}
          </section>

          {past.length > 0 && (
            <details className="disclosure">
              <summary>
                历史计划安排（{past.length} 条，{formatDuration(totals.plannedPastMs)}）
              </summary>
              <div className="disclosure-body">
                <ScheduleList projectId={id} items={past} now={now} />
                <p className="tiny muted" style={{ marginTop: 6 }}>
                  点开一条日程可以看它的执行情况和修改历史。
                </p>
              </div>
            </details>
          )}

          <ActivityLog db={db} project={project} totals={totals} />

          <hr className="divider" />

          <div className="row wrap">
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                actions.setProjectArchived(id, !archived);
                ui.toast(archived ? '已取消归档' : '已归档，可以在总览的「已归档」里找到', archived ? undefined : { label: '撤销', run: () => actions.setProjectArchived(id, false) });
              }}
            >
              {archived ? '取消归档' : '归档'}
            </button>
            <span className="spacer" />
            <ConfirmButton
              label="删除项目"
              confirmLabel="确认删除（日程和活动保留）"
              className="btn sm quiet caution"
              onConfirm={() => {
                actions.deleteProject(id);
                ui.toast('项目已删除，它的日程和活动都还在');
                onBack();
              }}
            />
          </div>
          <p className="tiny muted">归档只是把项目收起来，数据都保留。删除项目会去掉它和日程、活动之间的关联，以及按天分配的时间；日程和活动本身不会被删除。</p>
        </div>
      </div>
    </>
  );
}
