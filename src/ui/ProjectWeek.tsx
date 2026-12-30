/**
 * 周度时间分配：横向是一周七天，纵向是项目。
 * 每个格子是「这个项目在这一天」——点开就能分配时间、细化成具体时段、挪动或取消。
 * 截止时间标在它所在的那一天；截止之后的格子用斜纹区分。
 */

import { isDone, projectTotals, statusOf, weekMatrix, type ProjectDay, type WeekRow } from '../domain/projects';
import { addDays, formatClock, formatDay, formatDayShort, formatDuration, formatHours, startOfDay, startOfWeek, weekdayName } from '../domain/time';
import type { Database } from '../domain/types';
import { useDb } from '../store/store';
import { DateNav, Segmented } from './components';
import { DdlFlag, hoursText } from './ProjectShared';
import { useNow, useUi, type WeekMode } from './ui-state';

const MODE_OPTIONS: Array<{ value: WeekMode; label: string }> = [
  { value: 'plan', label: '计划' },
  { value: 'actual', label: '实际' },
  { value: 'both', label: '对照' },
];

/** 一个格子里的数字。对照时上面是计划、下面是实际；还没到的日子没有实际可言，只写计划。 */
function Hours({ plannedMs, actualMs, slotMs, mode, upcoming }: { plannedMs: number; actualMs: number; slotMs?: number; mode: WeekMode; upcoming?: boolean }) {
  if (mode === 'plan') {
    if (plannedMs <= 0) return null;
    return (
      <>
        <span className="wk-h">{formatHours(plannedMs)}</span>
        {slotMs !== undefined && (
          <span className="wk-fill" aria-hidden="true">
            <span style={{ width: `${Math.min(100, (slotMs / plannedMs) * 100)}%` }} />
          </span>
        )}
      </>
    );
  }
  if (mode === 'actual') return actualMs > 0 ? <span className="wk-h actual">{formatHours(actualMs)}</span> : null;
  if (plannedMs <= 0 && actualMs <= 0) return null;
  return (
    <>
      <span className="wk-h">{formatHours(plannedMs) || '–'}</span>
      {!(upcoming && actualMs <= 0) && <span className="wk-h actual">{formatHours(actualMs) || '–'}</span>}
    </>
  );
}

function cellLabel(row: WeekRow, cell: ProjectDay, isDeadline: boolean): string {
  const parts = [`${row.project.name}，${formatDay(cell.day)}`];
  if (cell.plannedMs > 0) parts.push(`计划 ${formatDuration(cell.plannedMs)}${cell.slotMs > 0 ? `，其中已定时段 ${formatDuration(cell.slotMs)}` : ''}`);
  else parts.push('没有安排');
  if (cell.actualMs > 0) parts.push(`实际 ${formatDuration(cell.actualMs)}`);
  if (isDeadline) parts.push(`这一天 ${formatClock(row.project.deadline)} 截止`);
  return parts.join('，');
}

function NameCell({ db, row, week, now, mode }: { db: Database; row: WeekRow; week: number; now: number; mode: WeekMode }) {
  const ui = useUi();
  const { project } = row;
  const totals = projectTotals(db, project, now);
  const status = statusOf(project);
  const overdue = status === 'active' && project.deadline < now;
  return (
    <button type="button" className="wk-name" onClick={() => ui.setProjectView({ kind: 'detail', id: project.id, from: 'week' })} aria-label={`${project.name}，查看详情`}>
      <span className="wk-title">{project.name}</span>
      <span className="wk-sub num">
        {status !== 'active' && <span>{status === 'done' ? '已完成' : '已归档'}</span>}
        {mode !== 'actual' && (totals.plannedMs > 0 ? <span>分配 {hoursText(totals.plannedMs)}</span> : status === 'active' && <span className="wk-none">尚未安排</span>)}
        {mode !== 'actual' && totals.estimateMs !== null && <span>预计 {hoursText(totals.estimateMs)}</span>}
        {mode !== 'plan' && <span>投入 {hoursText(totals.actualMs)}</span>}
        {row.deadlineIndex === null && (
          <span className={overdue ? 'wk-overdue' : undefined}>
            {project.deadline < week ? '‹ ' : ''}
            {formatDayShort(project.deadline)} 截止
            {project.deadline >= week ? ' ›' : ''}
          </span>
        )}
      </span>
    </button>
  );
}

export function ProjectWeek() {
  const db = useDb();
  const ui = useUi();
  const now = useNow();
  const week = ui.projectWeek;
  const mode = ui.projectWeekMode;
  const matrix = weekMatrix(db, week);
  const today = startOfDay(now);
  const thisWeek = startOfWeek(now);
  const relative = week === thisWeek ? '本周' : week === addDays(thisWeek, 7) ? '下周' : week === addDays(thisWeek, -7) ? '上周' : '';
  const setWeek = (w: number) => ui.setProjectWeek({ week: startOfWeek(w) });

  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const showOthers = mode !== 'actual' && matrix.otherPlannedByDay.some((ms) => ms > 0);
  const dayClass = (day: number) => (day === today ? ' today' : day < today ? ' past' : '');

  return (
    <>
      <div className="page-sub">
        <div className="row wrap">
          <DateNav
            label={`${relative ? `${relative} · ` : ''}${formatDayShort(week)} – ${formatDayShort(addDays(week, 6))}`}
            day={week}
            onPrev={() => setWeek(addDays(week, -7))}
            onNext={() => setWeek(addDays(week, 7))}
            onPick={setWeek}
            prevLabel="上一周"
            nextLabel="下一周"
          />
          {week !== thisWeek && (
            <button type="button" className="chip" onClick={() => setWeek(thisWeek)}>
              回到本周
            </button>
          )}
          <span className="spacer" />
          <Segmented label="显示内容" options={MODE_OPTIONS} value={mode} onChange={(value) => ui.setProjectWeek({ mode: value })} />
        </div>
      </div>

      <div className="page-body">
        {matrix.rows.length === 0 ? (
          <div className="center-note">
            <p style={{ color: 'var(--ink)', fontSize: 16 }}>没有进行中的项目</p>
            <p className="small">新建项目之后，可以在这张表里同时看到它们的截止时间，并为每一天分配时间。</p>
            <button type="button" className="btn primary" onClick={() => ui.openSheet({ kind: 'project-form' })}>
              新建项目
            </button>
          </div>
        ) : (
          <div className="wk-wrap">
            <table className={`wk mode-${mode}`}>
              <colgroup>
                <col className="wk-col-name" />
                {matrix.days.map((d) => (
                  <col key={d} />
                ))}
                <col className="wk-col-sum" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="wk-corner">
                    项目
                  </th>
                  {matrix.days.map((day) => (
                    <th key={day} scope="col" className={`wk-dayhead${dayClass(day)}`}>
                      <button
                        type="button"
                        onClick={() => {
                          ui.setPlanDay(day);
                          ui.setTab('plan');
                        }}
                        aria-label={`${formatDay(day)}，查看当天日程`}
                      >
                        <span>{weekdayName(day).replace('周', '')}</span>
                        <strong className="num">{new Date(day).getDate()}</strong>
                      </button>
                    </th>
                  ))}
                  <th scope="col" className="wk-sumhead">
                    合计
                  </th>
                </tr>
              </thead>
              <tbody>
                {matrix.rows.map((row) => {
                  const { project } = row;
                  const deadlineDay = startOfDay(project.deadline);
                  const tone = isDone(project) ? 'done' : project.deadline < now ? 'overdue' : 'normal';
                  return (
                    <tr key={project.id}>
                      <th scope="row">
                        <NameCell db={db} row={row} week={week} now={now} mode={mode} />
                      </th>
                      {row.cells.map((cell, i) => {
                        const isDeadline = row.deadlineIndex === i;
                        return (
                          <td key={cell.day} className={`wk-td${dayClass(cell.day)}${isDeadline ? ' ddl' : ''}${cell.day > deadlineDay ? ' after' : ''}`}>
                            <button type="button" className="wk-cell" onClick={() => ui.openSheet({ kind: 'project-day', projectId: project.id, day: cell.day })} aria-label={cellLabel(row, cell, isDeadline)}>
                              <Hours plannedMs={cell.plannedMs} actualMs={cell.actualMs} slotMs={cell.slotMs} mode={mode} upcoming={cell.day > today} />
                              {isDeadline && (
                                <span className="wk-ddl">
                                  <DdlFlag tone={tone} />
                                  <span className="wk-ddl-time num">{formatClock(project.deadline)}</span>
                                </span>
                              )}
                            </button>
                          </td>
                        );
                      })}
                      <td className="wk-sum num">
                        <Hours plannedMs={row.weekPlannedMs} actualMs={row.weekActualMs} mode={mode} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="wk-total">
                  <th scope="row">每日合计</th>
                  {matrix.days.map((day, i) => (
                    <td key={day} className={`wk-td num${dayClass(day)}`}>
                      <Hours plannedMs={matrix.plannedByDay[i]} actualMs={matrix.actualByDay[i]} mode={mode} upcoming={day > today} />
                    </td>
                  ))}
                  <td className="wk-sum num">
                    <Hours plannedMs={sum(matrix.plannedByDay)} actualMs={sum(matrix.actualByDay)} mode={mode} />
                  </td>
                </tr>
                {showOthers && (
                  <tr className="wk-other">
                    <th scope="row">其他日程</th>
                    {matrix.days.map((day, i) => (
                      <td key={day} className={`wk-td num${dayClass(day)}`}>
                        {matrix.otherPlannedByDay[i] > 0 && <span className="wk-h">{formatHours(matrix.otherPlannedByDay[i])}</span>}
                      </td>
                    ))}
                    <td className="wk-sum num">
                      <span className="wk-h">{formatHours(sum(matrix.otherPlannedByDay))}</span>
                    </td>
                  </tr>
                )}
              </tfoot>
            </table>

            <div className="wk-notes tiny muted">
              <p>点任意格子，为那个项目在那一天分配时间，或把它排到具体时段；已有的安排也在格子里修改、挪动或取消。</p>
              {mode === 'plan' && <p>数字是当天分配给项目的时间；下面的细条表示其中已经定到具体时段的部分。按天分配和具体时段不会重复计算。</p>}
              {mode === 'actual' && <p>数字是当天关联到项目的实际活动时长。</p>}
              {mode === 'both' && <p>每格上面是计划分配，下面是实际投入，分别统计。</p>}
              {showOthers && <p>「其他日程」是当天不属于任何项目的计划时长，供安排时参考。</p>}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
