/** 计划页：安排某一天的日程。允许留白，不提示「还有多少时间没安排」。 */

import { currentPlansOn, suggestPlanStart } from '../domain/plans';
import { activeProjects, projectDay, projectIdOfPlan } from '../domain/projects';
import { HOUR, MINUTE, addDays, formatDay, formatDuration, relativeDayName, startOfDay } from '../domain/time';
import { useDb } from '../store/store';
import { actions } from '../store/actions';
import { DateNav, projectMark, rangeText } from './components';
import { DayGrid, type GridBlock } from './DayGrid';
import { useNow, useUi } from './ui-state';

export function PlanPage() {
  const db = useDb();
  const ui = useUi();
  const now = useNow();
  const day = ui.planDay;
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  const plans = currentPlansOn(db, day);
  const relative = relativeDayName(day, now);

  // 这一天按天分配了时间、但还没全部排进具体时段的项目。
  const unslotted = activeProjects(db)
    .map((project) => ({ project, ms: projectDay(db, project.id, day).unslottedMs }))
    .filter((x) => x.ms > 0);

  const blocks: GridBlock[] = plans.map((p) => ({
    id: p.id,
    start: p.start,
    end: p.end,
    title: p.name,
    meta: [
      rangeText(p.start, p.end, day),
      projectIdOfPlan(db, p) ? projectMark(db.projects[projectIdOfPlan(db, p) as string].name) : '',
      `预留 ${formatDuration(p.end - p.start)}`,
      p.estimateMin !== null ? `预计 ${formatDuration(p.estimateMin * MINUTE)}` : '',
      p.done ? '已完成' : '',
    ]
      .filter(Boolean)
      .join(' · '),
    tone: p.categoryId ?? 'none',
    kind: 'plan',
    onClick: () => ui.openSheet({ kind: 'plan', id: p.id, focus: 'edit', day }),
    // 在时间轴上拖动或拉伸。每次都给一个撤销，免得误触改掉安排。
    onMove: (start, end) => {
      if (start === null) return;
      const before = { start: p.start, end: p.end };
      try {
        actions.updatePlan(p.id, { start, end });
      } catch (e) {
        return ui.toast(e instanceof Error ? e.message : String(e));
      }
      ui.toast(`「${p.name}」改为 ${rangeText(start, end, day)}`, { label: '撤销', run: () => actions.updatePlan(p.id, before) });
    },
  }));

  const add = () => {
    // 默认接在当天最后一项计划之后；今天则不早于此刻；都没有就从早上 9 点开始。
    const start = suggestPlanStart(db, day, now);
    ui.openSheet({ kind: 'new-plan', start, end: start + HOUR });
  };

  return (
    <>
      <header className="page-head">
        <div className="page-head-row">
          <DateNav
            label={`${relative ? `${relative} · ` : ''}${formatDay(day)}`}
            day={day}
            onPrev={() => ui.setPlanDay(addDays(day, -1))}
            onNext={() => ui.setPlanDay(addDays(day, 1))}
            onPick={ui.setPlanDay}
          />
          <span className="spacer" />
          <button type="button" className="btn sm primary" onClick={add}>
            添加
          </button>
        </div>
        <div className="page-head-row" style={{ minHeight: 0 }}>
          <div className="chips">
            <button type="button" className="chip" aria-pressed={day === today} onClick={() => ui.setPlanDay(today)}>
              今天
            </button>
            <button type="button" className="chip" aria-pressed={day === tomorrow} onClick={() => ui.setPlanDay(tomorrow)}>
              明天
            </button>
          </div>
          <span className="spacer" />
          {day <= today && plans.length > 0 && (
            <button
              type="button"
              className="btn sm quiet"
              onClick={() => {
                ui.setTimeline({ day, view: 'day', compare: true });
                ui.setTab('timeline');
              }}
            >
              与实际对照
            </button>
          )}
        </div>
        {unslotted.length > 0 && (
          <div className="plan-hint" role="group" aria-label="这一天按天分配、还没定具体时段的项目">
            <span className="tiny muted" title="已经按天分配给项目、还没排到具体时段的时间">未定时段</span>
            <div className="chips">
              {unslotted.map(({ project, ms }) => (
                <button
                  key={project.id}
                  type="button"
                  className="chip dashed"
                  onClick={() => {
                    const start = suggestPlanStart(db, day, now);
                    ui.openSheet({ kind: 'new-plan', start, end: start + Math.min(ms, 4 * HOUR), projectId: project.id, name: project.name });
                  }}
                >
                  {project.name} · {formatDuration(ms)}
                </button>
              ))}
            </div>
          </div>
        )}
      </header>
      <div className="page-body">
        {plans.length === 0 && (
          <p className="small muted" style={{ padding: '2px var(--gutter) 8px' }}>
            这一天还没有安排。点按时间轴上的任意位置，长按后上下滑划出一段时间，或用右上角的「添加」。日程可以留白，不必排满。
          </p>
        )}
        <DayGrid key={day} dayStart={day} now={now} columns={[
            {
              key: 'plan',
              blocks,
              onEmptyClick: (t) => ui.openSheet({ kind: 'new-plan', start: t, end: t + HOUR }),
              onCreate: (start, end) => ui.openSheet({ kind: 'new-plan', start, end }),
              createDefaultMs: HOUR,
            },
          ]}
        />
      </div>
    </>
  );
}
