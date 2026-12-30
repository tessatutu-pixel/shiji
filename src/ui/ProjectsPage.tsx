/**
 * 项目页：总览、周度分配、详情。
 * 只呈现截止时间和时间的去向，由用户自己决定怎么安排；不打分、不提醒、不推荐。
 */

import { deadlineBucket, listProjects, projectTotals, resolveDeadlineRange, type DeadlineBucket, type ProjectStatus } from '../domain/projects';
import { addDays, dayKey, fromDateInput, startOfDay } from '../domain/time';
import type { Database, Project } from '../domain/types';
import { useDb } from '../store/store';
import { Segmented } from './components';
import { ProjectDetail } from './ProjectDetail';
import { DdlFlag, deadlineInfo, deadlineText, hoursText } from './ProjectShared';
import { ProjectWeek } from './ProjectWeek';
import { useNow, useUi } from './ui-state';

const STATUS_OPTIONS: Array<{ value: ProjectStatus; label: string }> = [
  { value: 'active', label: '进行中' },
  { value: 'done', label: '已完成' },
  { value: 'archived', label: '已归档' },
];

const RANGE_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'week', label: '本周' },
  { value: 'next-week', label: '下周' },
  { value: 'month', label: '本月' },
  { value: 'custom', label: '自定义' },
] as const;

const BUCKET_LABEL: Record<DeadlineBucket, string> = {
  overdue: '已过截止时间',
  today: '今天截止',
  week: '本周截止',
  'next-week': '下周截止',
  later: '更晚',
};
const BUCKET_ORDER: DeadlineBucket[] = ['overdue', 'today', 'week', 'next-week', 'later'];

function ProjectRow({ db, project, status, now }: { db: Database; project: Project; status: ProjectStatus; now: number }) {
  const ui = useUi();
  const totals = projectTotals(db, project, now);
  const info = deadlineInfo(project, now);
  const active = status === 'active';
  const unplanned = active && totals.plannedMs === 0;
  const noFuture = active && !unplanned && totals.plannedFutureMs === 0 && project.deadline > now;

  return (
    <div className="proj-row">
      <button type="button" className="proj-open" onClick={() => ui.setProjectView({ kind: 'detail', id: project.id, from: 'overview' })}>
        <span className="proj-name">
          <span className="proj-title">{project.name}</span>
          {unplanned && <span className="tag-pill">尚未安排</span>}
          {noFuture && <span className="tag-pill">之后暂无安排</span>}
        </span>
        <span className="proj-ddl num">
          <DdlFlag tone={info.tone} />
          {deadlineText(project.deadline, now)}
        </span>
        <span className={`proj-left ${info.tone}`}>
          {(info.tone === 'normal' || info.tone === 'soon') && <span className="proj-k">还有</span>}
          {info.short}
        </span>
        <span className="proj-nums num">
          <span className="proj-num">
            <span className="proj-k">预计</span>
            {totals.estimateMs === null ? '—' : hoursText(totals.estimateMs)}
          </span>
          <span className="proj-num">
            <span className="proj-k">已分配</span>
            {hoursText(totals.plannedMs)}
          </span>
          <span className="proj-num">
            <span className="proj-k">实际</span>
            {hoursText(totals.actualMs)}
          </span>
        </span>
      </button>
      <span className="proj-action">
        {active && (
          <button type="button" className="btn sm" onClick={() => ui.openSheet({ kind: 'project-day', projectId: project.id, day: startOfDay(now) })} aria-label={`为「${project.name}」安排时间`}>
            安排
          </button>
        )}
      </span>
    </div>
  );
}

function ProjectOverview() {
  const db = useDb();
  const ui = useUi();
  const now = useNow();
  const { status, range } = ui.projectFilter;
  const list = listProjects(db, status, resolveDeadlineRange(range, now), now);
  const total = Object.keys(db.projects).length;
  const counts: Record<ProjectStatus, number> = {
    active: listProjects(db, 'active', null, now).length,
    done: listProjects(db, 'done', null, now).length,
    archived: listProjects(db, 'archived', null, now).length,
  };

  const groups: Array<{ key: string; label: string; projects: Project[] }> =
    status === 'active'
      ? BUCKET_ORDER.map((b) => ({ key: b, label: BUCKET_LABEL[b], projects: list.filter((p) => deadlineBucket(p.deadline, now) === b) })).filter((g) => g.projects.length > 0)
      : list.length
        ? [{ key: status, label: '', projects: list }]
        : [];

  const unplanned = status === 'active' ? list.filter((p) => projectTotals(db, p, now).plannedMs === 0).length : 0;

  const pickRange = (value: (typeof RANGE_OPTIONS)[number]['value']) => {
    if (value !== 'custom') return ui.setProjectFilter({ range: { preset: value } });
    // 自定义默认从今天起两周，再由用户改。
    if (range.preset !== 'custom') ui.setProjectFilter({ range: { preset: 'custom', from: startOfDay(now), to: addDays(startOfDay(now), 14) } });
  };

  if (total === 0) {
    return (
      <div className="page-body padded">
        <div className="center-note">
          <p style={{ color: 'var(--ink)', fontSize: 16 }}>还没有项目</p>
          <p className="small">项目是有截止时间的交付目标。建好之后，可以在这里一眼看到它们各自什么时候截止，并提前为它们分配时间。</p>
          <button type="button" className="btn primary" onClick={() => ui.openSheet({ kind: 'project-form' })}>
            新建第一个项目
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="page-sub">
        <div className="row wrap">
          <Segmented label="项目状态" options={STATUS_OPTIONS.map((o) => ({ value: o.value, label: counts[o.value] ? `${o.label} ${counts[o.value]}` : o.label }))} value={status} onChange={(value) => ui.setProjectFilter({ status: value })} />
        </div>
        <div className="chips" role="group" aria-label="按截止时间筛选">
          {RANGE_OPTIONS.map((o) => (
            <button key={o.value} type="button" className="chip" aria-pressed={range.preset === o.value} onClick={() => pickRange(o.value)}>
              {o.value === 'all' ? '全部截止时间' : o.label}
            </button>
          ))}
        </div>
        {range.preset === 'custom' && (
          <div className="row wrap small">
            <span className="muted">截止在</span>
            <input
              type="date"
              className="input"
              style={{ width: 'auto', flex: '0 1 150px' }}
              aria-label="起始日期"
              value={dayKey(range.from)}
              onChange={(e) => {
                const from = fromDateInput(e.target.value);
                if (from !== null) ui.setProjectFilter({ range: { preset: 'custom', from, to: Math.max(range.to, addDays(from, 1)) } });
              }}
            />
            <span className="muted">到</span>
            <input
              type="date"
              className="input"
              style={{ width: 'auto', flex: '0 1 150px' }}
              aria-label="结束日期"
              value={dayKey(addDays(range.to, -1))}
              onChange={(e) => {
                const last = fromDateInput(e.target.value);
                if (last !== null) ui.setProjectFilter({ range: { preset: 'custom', from: Math.min(range.from, last), to: addDays(last, 1) } });
              }}
            />
          </div>
        )}
      </div>

      <div className="page-body padded">
        {groups.length === 0 ? (
          <p className="small muted" style={{ padding: '14px 0' }}>
            {range.preset === 'all' ? '' : '这个截止时间范围内'}没有{status === 'active' ? '进行中' : status === 'done' ? '已完成' : '已归档'}的项目。
          </p>
        ) : (
          <div className="stack">
            {status === 'active' && (
              <p className="small muted num">
                {list.length} 个项目，按截止时间从近到远
                {unplanned > 0 && ` · 其中 ${unplanned} 个尚未安排时间`}
                {range.preset !== 'all' && ' · 已过截止时间的始终列出'}
              </p>
            )}
            <div className="proj-table">
              <div className="proj-head" aria-hidden="true">
                <span>项目</span>
                <span>DDL</span>
                <span>{status === 'active' ? '距截止' : '完成情况'}</span>
                <span className="proj-num">预计</span>
                <span className="proj-num">已分配</span>
                <span className="proj-num">实际投入</span>
                <span />
              </div>
              {groups.map((g) => (
                <section key={g.key} className="proj-group" aria-label={g.label || undefined}>
                  {g.label && <h2 className={`proj-group-title${g.key === 'overdue' ? ' overdue' : ''}`}>{g.label}</h2>}
                  {g.projects.map((p) => (
                    <ProjectRow key={p.id} db={db} project={p} status={status} now={now} />
                  ))}
                </section>
              ))}
            </div>
            {status === 'active' && <p className="tiny muted">「已分配」是你为项目安排的计划时长，「实际投入」来自关联的真实活动，两者分开统计；实际投入不代表完成进度。</p>}
          </div>
        )}
      </div>
    </>
  );
}

export function ProjectsPage() {
  const db = useDb();
  const ui = useUi();
  const view = ui.projectView;

  if (view.kind === 'detail' && db.projects[view.id]) {
    return <ProjectDetail key={view.id} id={view.id} onBack={() => ui.setProjectView({ kind: view.from })} />;
  }
  // 详情里的项目已不存在（比如在另一台设备上删除了）时，回到它来的地方。
  const kind = view.kind === 'detail' ? view.from : view.kind;

  return (
    <>
      <header className="page-head">
        <div className="page-head-row">
          <Segmented
            label="项目视图"
            options={[
              { value: 'overview', label: '总览' },
              { value: 'week', label: '周度分配' },
            ]}
            value={kind}
            onChange={(value) => ui.setProjectView({ kind: value })}
          />
          <span className="spacer" />
          <button type="button" className="btn sm primary" onClick={() => ui.openSheet({ kind: 'project-form' })}>
            新建项目
          </button>
        </div>
      </header>
      {kind === 'week' ? <ProjectWeek /> : <ProjectOverview />}
    </>
  );
}
