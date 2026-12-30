/**
 * 项目相关的三个弹层：
 *  - 新建 / 编辑项目；
 *  - 某个项目在某一天的安排（日期级分配、具体时段、当天的实际投入）；
 *  - 把历史活动批量关联到项目。
 */

import { useEffect, useState } from 'react';
import { activitiesSorted } from '../domain/db';
import { suggestPlanStart } from '../domain/plans';
import { isDone, projectDay, projectIdOfActivity } from '../domain/projects';
import { SIMILAR_THRESHOLD, similarity } from '../domain/similarity';
import {
  HOUR,
  MINUTE,
  addDays,
  dayKey,
  formatClock,
  formatDay,
  formatDuration,
  fromDateInput,
  fromLocalInput,
  fromTimeInput,
  relativeDayName,
  startOfDay,
  startOfWeek,
  toLocalInput,
} from '../domain/time';
import type { ID, Project } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { ActivityRow, CategoryDot, CommitInput, ConfirmButton, DateNav, Field, Group, Sheet, datedRangeText, durationText, rangeText } from './components';
import { DdlFlag, deadlineText } from './ProjectShared';
import { useNow, useUi } from './ui-state';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 分钟 → 以小时为单位的输入值，最多两位小数。 */
const hoursValue = (minutes: number | null) => (minutes === null ? '' : String(Math.round((minutes / 60) * 100) / 100));

// ---------- 新建 / 编辑项目 ----------

interface Draft {
  name: string;
  date: string;
  time: string;
  /** 预计总耗时，单位小时。 */
  estimate: string;
  note: string;
  /** 实际完成时间（datetime-local）；只有已完成的项目才有。 */
  completed: string;
}

function toDraft(p: Project): Draft {
  return {
    name: p.name,
    date: dayKey(p.deadline),
    time: formatClock(p.deadline),
    estimate: hoursValue(p.estimateMin),
    note: p.note,
    completed: p.completedAt === null ? '' : toLocalInput(p.completedAt),
  };
}

/** 新项目默认截止在最近的一个周五 18:00。只是个起点，多半要改。 */
function blankDraft(now: number): Draft {
  let deadline = addDays(startOfWeek(now), 4) + 18 * HOUR;
  if (deadline <= now) deadline = addDays(deadline, 7);
  return { name: '', date: dayKey(deadline), time: formatClock(deadline), estimate: '', note: '', completed: '' };
}

function estimateMinutes(draft: Draft): number | null {
  if (draft.estimate.trim() === '') return null;
  const hours = Number(draft.estimate);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('预计总耗时请填写大于 0 的小时数');
  return Math.round(hours * 60);
}

function deadlineOf(draft: Draft): number {
  const day = fromDateInput(draft.date);
  const deadline = day === null ? null : fromTimeInput(day, draft.time);
  if (deadline === null) throw new Error('请填写完整的截止日期和时间');
  return deadline;
}

const ESTIMATE_PRESETS = [1, 2, 4, 8, 12, 20];

export function ProjectFormSheet({ id, onClose }: { id?: ID; onClose: () => void }) {
  const db = useDb();
  const ui = useUi();
  const existing = id ? db.projects[id] : null;
  const [draft, setDraft] = useState<Draft>(() => (existing ? toDraft(existing) : blankDraft(Date.now())));
  const [resetInitial, setResetInitial] = useState(false);
  const [error, setError] = useState('');
  const gone = Boolean(id) && !existing;

  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (gone) return null;

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = !existing || resetInitial || JSON.stringify(draft) !== JSON.stringify(toDraft(existing));
  const estimateNumber = draft.estimate.trim() === '' ? null : Number(draft.estimate);

  const submit = () => {
    try {
      const input = { name: draft.name, deadline: deadlineOf(draft), estimateMin: estimateMinutes(draft), note: draft.note };
      if (existing) {
        // 完成时间只在用户真的改了它时才写回：输入框精确到分钟，原样写回会把秒数抹掉。
        const completedAt = existing.completedAt === null || draft.completed === toLocalInput(existing.completedAt) ? undefined : fromLocalInput(draft.completed);
        if (completedAt === null) throw new Error('请填写完成时间');
        actions.updateProject(existing.id, { ...input, completedAt, resetInitialEstimate: resetInitial || undefined });
      } else {
        actions.createProject(input);
        // 新项目是进行中的，把总览切到能看见它的地方
        ui.setProjectFilter({ status: 'active' });
        ui.toast('已创建项目，可以开始为它安排时间');
      }
      onClose();
    } catch (e) {
      setError(message(e));
    }
  };

  // 预计改过之后，说明最初填的那个数还留着。
  const initial = existing?.initialEstimateMin ?? null;
  let currentMin: number | null = null;
  try {
    currentMin = estimateMinutes(draft);
  } catch {
    currentMin = null;
  }
  const showInitial = initial !== null && initial !== currentMin;

  return (
    <Sheet
      title={existing ? '编辑项目' : '新项目'}
      onClose={onClose}
      footer={
        <>
          {error && <span className="error">{error}</span>}
          <span className="spacer" />
          <button type="button" className="btn quiet" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={submit} disabled={!draft.name.trim() || !dirty}>
            {existing ? '保存修改' : '创建'}
          </button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.name.trim() && dirty) submit();
        }}
      >
        <input className="input title" autoFocus={!existing} value={draft.name} placeholder="要交付什么" aria-label="项目名称" onChange={(e) => set({ name: e.target.value })} />

        <Group label="截止时间（DDL）">
          <div className="field-row">
            <input type="date" className="input" aria-label="截止日期" value={draft.date} onChange={(e) => set({ date: e.target.value })} />
            <input type="time" className="input" aria-label="截止时刻" value={draft.time} onChange={(e) => set({ time: e.target.value })} />
          </div>
        </Group>

        <Group
          label="预计总耗时（可不填）"
          hint={
            showInitial && !resetInitial ? (
              <>
                最初填的是 {formatDuration((initial as number) * MINUTE)}，会一直保留，完成后用来对照。{' '}
                <button type="button" className="text-btn" onClick={() => setResetInitial(true)}>
                  当初只是填错了，以现在的为准
                </button>
              </>
            ) : resetInitial ? (
              '保存后，最初预计也会改成现在这个数。'
            ) : (
              '你判断做完这件事一共需要多久。只是一个预测，之后可以和实际对照。'
            )
          }
        >
          <div className="row">
            <input
              type="number"
              inputMode="decimal"
              min={0}
              step={0.5}
              className="input"
              style={{ width: 96 }}
              value={draft.estimate}
              placeholder="小时"
              aria-label="预计总耗时（小时）"
              onChange={(e) => set({ estimate: e.target.value })}
            />
            <span className="small muted">小时</span>
          </div>
          <div className="chips">
            {ESTIMATE_PRESETS.map((h) => (
              <button key={h} type="button" className="chip" aria-pressed={estimateNumber === h} onClick={() => set({ estimate: estimateNumber === h ? '' : String(h) })}>
                {h} 小时
              </button>
            ))}
          </div>
        </Group>

        {existing && isDone(existing) && (
          <Field label="实际完成时间">
            <input type="datetime-local" className="input" value={draft.completed} onChange={(e) => set({ completed: e.target.value })} />
          </Field>
        )}

        <Field label="备注">
          <textarea className="textarea" rows={2} value={draft.note} placeholder="可不填" onChange={(e) => set({ note: e.target.value })} />
        </Field>
      </form>
    </Sheet>
  );
}

// ---------- 某个项目在某一天的安排 ----------

const DAY_PRESETS = [30, 60, 90, 120, 180, 240];

export function ProjectDaySheet({ projectId, day, onClose }: { projectId: ID; day: number; onClose: () => void }) {
  const db = useDb();
  const ui = useUi();
  const now = useNow();
  const project = db.projects[projectId];
  const [error, setError] = useState('');

  useEffect(() => {
    if (!project) onClose();
  }, [project, onClose]);
  if (!project) return null;

  const cell = projectDay(db, projectId, day);
  const allocMin = Math.round(cell.allocMs / MINUTE);
  const today = startOfDay(now);
  const deadlineDay = startOfDay(project.deadline);
  const relative = relativeDayName(day, now);
  const retarget = (d: number) => ui.replaceSheet({ kind: 'project-day', projectId, day: startOfDay(d) });

  const setMinutes = (minutes: number) => {
    try {
      actions.setAllocation(projectId, day, Math.max(0, minutes));
      setError('');
    } catch (e) {
      setError(message(e));
    }
  };

  const addSlot = () => {
    // 默认把还没定时段的那部分排进去；没有的话先给一小时。
    const start = suggestPlanStart(db, day, now);
    const length = cell.unslottedMs > 0 ? Math.min(cell.unslottedMs, 4 * HOUR) : HOUR;
    ui.openSheet({ kind: 'new-plan', start, end: start + length, projectId, name: project.name });
  };

  /** 挪的是还没定具体时段的那部分；已经排好的时段留在原处，总的已分配时间不变。 */
  const move = (target: number) => {
    if (target === day || cell.unslottedMs <= 0) return;
    const targetBefore = Math.round(projectDay(db, projectId, target).allocMs / MINUTE);
    try {
      actions.moveAllocation(projectId, day, target);
      setError('');
    } catch (e) {
      return setError(message(e));
    }
    ui.toast(`已把 ${formatDuration(cell.unslottedMs)} 挪到 ${formatDay(target)}`, {
      label: '撤销',
      run: () => {
        actions.setAllocation(projectId, target, targetBefore);
        actions.setAllocation(projectId, day, allocMin);
      },
    });
    retarget(target);
  };

  const allocHint =
    cell.allocMs > 0 && cell.slotMs > cell.allocMs
      ? `已定时段共 ${formatDuration(cell.slotMs)}，比按天分配的 ${formatDuration(cell.allocMs)} 多，当日按 ${formatDuration(cell.slotMs)} 计。两者取较大的一个，不会相加。`
      : cell.allocMs === 0 && cell.slotMs > 0
        ? '这一天直接排了具体时段，没有另外按天分配。'
        : '只决定哪一天做、投入多久，不用定几点。之后可以再细化成具体时段。';

  return (
    <Sheet
      title={project.name}
      onClose={onClose}
      footer={
        <>
          {error && <span className="error">{error}</span>}
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            完成
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="stack tight">
          <DateNav label={`${relative ? `${relative} · ` : ''}${formatDay(day)}`} day={day} onPrev={() => retarget(addDays(day, -1))} onNext={() => retarget(addDays(day, 1))} onPick={retarget} />
          {day === deadlineDay ? (
            <p className="small row" style={{ gap: 6 }}>
              <DdlFlag tone={isDone(project) ? 'done' : project.deadline < now ? 'overdue' : 'normal'} />
              这一天 {formatClock(project.deadline)} 截止
            </p>
          ) : (
            <p className="small muted">
              截止时间：{deadlineText(project.deadline, now)}
              {day > deadlineDay && '。这一天已经在截止时间之后'}
            </p>
          )}
        </div>

        <div className="stat-row">
          <div className="stat">
            <span className="stat-label">当日已分配</span>
            <span className="stat-value num">{cell.plannedMs > 0 ? formatDuration(cell.plannedMs) : '未安排'}</span>
          </div>
          <div className="stat">
            <span className="stat-label">已定具体时段</span>
            <span className="stat-value num">{cell.slotMs > 0 ? formatDuration(cell.slotMs) : '—'}</span>
          </div>
          <div className="stat">
            <span className="stat-label">尚未定时段</span>
            <span className="stat-value num">{cell.unslottedMs > 0 ? formatDuration(cell.unslottedMs) : '—'}</span>
          </div>
          {(cell.activities.length > 0 || day <= today) && (
            <div className="stat">
              <span className="stat-label">实际投入</span>
              <span className="stat-value num">{cell.actualMs > 0 ? formatDuration(cell.actualMs) : '—'}</span>
            </div>
          )}
        </div>

        <Group label="按天分配：这一天给它多久" hint={allocHint}>
          <div className="chips">
            {DAY_PRESETS.map((m) => (
              <button key={m} type="button" className="chip num" aria-pressed={allocMin === m} onClick={() => setMinutes(allocMin === m ? 0 : m)}>
                {formatDuration(m * MINUTE)}
              </button>
            ))}
          </div>
          <div className="row wrap">
            <button type="button" className="btn sm" onClick={() => setMinutes(allocMin - 30)} disabled={allocMin === 0} aria-label="减少 30 分钟">
              − 30 分
            </button>
            <button type="button" className="btn sm" onClick={() => setMinutes(allocMin + 30)} aria-label="增加 30 分钟">
              + 30 分
            </button>
            <span style={{ width: 84, flex: 'none' }}>
            <CommitInput
              type="number"
              className="input"
              ariaLabel="按天分配的小时数"
              placeholder="小时"
              min="0"
              value={allocMin ? hoursValue(allocMin) : ''}
              onCommit={(value) => {
                const hours = value.trim() === '' ? 0 : Number(value);
                if (!Number.isFinite(hours) || hours < 0) return setError('请填写不小于 0 的小时数');
                setMinutes(Math.round(hours * 60));
              }}
            />
            </span>
            <span className="small muted">小时</span>
          </div>
        </Group>

        <Group label="具体时段" hint="和计划页是同一份日程，在哪边改都一样。">
          {cell.plans.length > 0 ? (
            <div className="list">
              {cell.plans.map((p) => (
                <button key={p.id} type="button" className="list-row" onClick={() => ui.openSheet({ kind: 'plan', id: p.id, focus: 'edit', day })}>
                  <span className="list-main">
                    <span className="list-title num" style={{ display: 'block' }}>
                      {rangeText(p.start, p.end, day)}
                    </span>
                    <span className="list-sub">{p.name}</span>
                  </span>
                  <span className="list-value">{formatDuration(p.end - p.start)}</span>
                  <span className="chevron" aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : (
            <p className="small muted">还没有排到具体时段。</p>
          )}
          <div>
            <button type="button" className="btn sm" onClick={addSlot}>
              安排具体时段
            </button>
          </div>
        </Group>

        {allocMin > 0 && (
          <details className="disclosure">
            <summary>{cell.unslottedMs > 0 ? '挪到另一天，或取消这一天的分配' : '取消这一天按天分配的时间'}</summary>
            <div className="disclosure-body stack tight">
              {cell.unslottedMs > 0 && (
                <>
                  <div className="row wrap">
                    <span className="small muted">把{cell.slotMs > 0 ? '还没定时段的 ' : ' '}{formatDuration(cell.unslottedMs)} 挪到</span>
                    <button type="button" className="btn sm" onClick={() => move(addDays(day, -1))}>
                      前一天
                    </button>
                    <button type="button" className="btn sm" onClick={() => move(addDays(day, 1))}>
                      后一天
                    </button>
                    <input
                      type="date"
                      className="input"
                      style={{ width: 'auto', flex: '0 1 170px' }}
                      aria-label="挪到哪一天"
                      value={dayKey(day)}
                      onChange={(e) => {
                        const target = fromDateInput(e.target.value);
                        if (target !== null) move(target);
                      }}
                    />
                  </div>
                  {cell.slotMs > 0 && <p className="tiny muted">已经排好的具体时段留在这一天，要挪的话点上面的时段单独调整。</p>}
                </>
              )}
              <div>
                <ConfirmButton
                  label="取消这一天的分配"
                  confirmLabel={cell.slotMs > 0 ? `确认取消（已排的 ${formatDuration(cell.slotMs)} 保留）` : `确认取消 ${formatDuration(cell.allocMs)}`}
                  className="btn sm quiet caution"
                  onConfirm={() => setMinutes(0)}
                />
              </div>
            </div>
          </details>
        )}

        {cell.activities.length > 0 && (
          <Group label="这一天的实际投入">
            <div className="list">
              {cell.activities.map((a) => (
                <ActivityRow key={a.id} db={db} activity={a} hideProject onClick={() => ui.openSheet({ kind: 'activity', id: a.id })} />
              ))}
            </div>
          </Group>
        )}
      </div>
    </Sheet>
  );
}

// ---------- 批量关联历史活动 ----------

const PAGE = 40;

const RANGE_OPTIONS = [
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' },
  { value: 'all', label: '全部' },
] as const;

export function ProjectLinkSheet({ projectId, onClose }: { projectId: ID; onClose: () => void }) {
  const db = useDb();
  const ui = useUi();
  const now = useNow();
  const project = db.projects[projectId];
  const [query, setQuery] = useState('');
  const [rangeKey, setRangeKey] = useState<(typeof RANGE_OPTIONS)[number]['value']>('30');
  const [selected, setSelected] = useState<Set<ID>>(() => new Set());
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    if (!project) onClose();
  }, [project, onClose]);
  if (!project) return null;

  const from = rangeKey === 'all' ? -Infinity : addDays(startOfDay(now), -(Number(rangeKey) - 1));
  const text = query.trim().toLowerCase();
  const list = activitiesSorted(db)
    .filter((a) => a.end > from && projectIdOfActivity(db, a.id) !== projectId && (!text || a.name.toLowerCase().includes(text)))
    .reverse();
  const similar = new Set(list.filter((a) => similarity(project.name, a.name) >= SIMILAR_THRESHOLD).map((a) => a.id));
  const picked = list.filter((a) => selected.has(a.id)).map((a) => a.id);
  const shown = list.slice(0, limit);

  const toggle = (id: ID) =>
    setSelected((s) => {
      const copy = new Set(s);
      if (copy.has(id)) copy.delete(id);
      else copy.add(id);
      return copy;
    });

  const link = (ids: ID[]) => {
    actions.setActivitiesProject(ids, projectId);
    setSelected(new Set());
    ui.toast(`已把 ${ids.length} 条活动关联到「${project.name}」`, { label: '撤销', run: () => actions.setActivitiesProject(ids, 'inherit') });
  };

  return (
    <Sheet
      title={`关联活动到「${project.name}」`}
      onClose={onClose}
      footer={
        <>
          <span className="small muted num">{picked.length > 0 ? `已选 ${picked.length} 条` : `${list.length} 条可选`}</span>
          <span className="spacer" />
          <button type="button" className="btn quiet" onClick={onClose}>
            完成
          </button>
          <button type="button" className="btn primary" disabled={picked.length === 0} onClick={() => link(picked)}>
            关联所选
          </button>
        </>
      }
    >
      <div className="stack tight">
        <p className="small muted">记录时不用选项目。在这里把已经记下的活动归到项目里，它们的时长会计入项目的实际投入。</p>
        <input className="input" value={query} placeholder="名称包含…" aria-label="按名称筛选" onChange={(e) => setQuery(e.target.value)} />
        <div className="chips">
          {RANGE_OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              className="chip"
              aria-pressed={rangeKey === o.value}
              onClick={() => {
                setRangeKey(o.value);
                setLimit(PAGE);
              }}
            >
              {o.label}
            </button>
          ))}
        </div>

        {list.length === 0 ? (
          <p className="small muted" style={{ padding: '10px 0' }}>
            这个范围内没有可以关联的活动。
          </p>
        ) : (
          <>
            <div className="row wrap between">
              <label className="row small muted">
                <input type="checkbox" className="check" checked={picked.length === list.length} onChange={(e) => setSelected(e.target.checked ? new Set(list.map((a) => a.id)) : new Set())} />
                全选这 {list.length} 条
              </label>
              {similar.size > 0 && (
                <button type="button" className="btn sm quiet" onClick={() => setSelected(new Set(similar))}>
                  只选名称相近的 {similar.size} 条
                </button>
              )}
            </div>
            <div className="list">
              {shown.map((a) => {
                const otherId = projectIdOfActivity(db, a.id);
                return (
                  <label key={a.id} className="list-row">
                    <input type="checkbox" className="check" checked={selected.has(a.id)} onChange={() => toggle(a.id)} aria-label={`选择 ${a.name}`} />
                    <span className="list-main">
                      <span className="row" style={{ gap: 6 }}>
                        <CategoryDot category={a.categoryId ?? 'none'} />
                        <span className="list-title">{a.name}</span>
                      </span>
                      <span className="list-sub num">
                        {datedRangeText(a.start, a.end)} · {durationText(a)}
                      </span>
                    </span>
                    {similar.has(a.id) && <span className="tag-pill">名称相近</span>}
                    {otherId && <span className="tag-pill">已属：{db.projects[otherId].name}</span>}
                  </label>
                );
              })}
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
      </div>
    </Sheet>
  );
}
