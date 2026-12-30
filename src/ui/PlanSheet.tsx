/**
 * 计划的创建、编辑与回看。
 * 预计耗时（事情本身要多久）、预留时长（实际留出多久）、实际耗时（真正花了多久）三者分开呈现。
 */

import { useEffect, useState } from 'react';
import { executionOf, planIdOfActivity, type CompareBasis } from '../domain/compare';
import { activitiesInRange } from '../domain/db';
import { estimateDeviation, historyFor } from '../domain/estimate';
import { baselineVersion, planVersions, type PlanInput } from '../domain/plans';
import { projectDay, projectIdOfPlan } from '../domain/projects';
import { SIMILAR_THRESHOLD, similarity } from '../domain/similarity';
import {
  MINUTE,
  addDays,
  dayKey,
  formatClock,
  formatDay,
  formatDelta,
  formatDuration,
  fromDateInput,
  fromTimeInput,
  startOfDay,
} from '../domain/time';
import type { Activity, CategoryId, Database, ID, Plan, PlanFields } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { ActivityRow, CategoryPicker, ConfirmButton, Field, Group, Sheet, TagFilter, rangeText } from './components';
import { ProjectSelect, deadlineText, selectableProjects } from './ProjectShared';
import { useNow, useUi } from './ui-state';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- 表单草稿 ----------

interface Draft {
  name: string;
  date: string;
  start: string;
  end: string;
  estimate: string;
  categoryId: CategoryId | null;
  tagIds: ID[];
  note: string;
  /** 所属项目。不属于计划内容：改它不产生历史版本。 */
  projectId: ID | null;
}

function toDraft(f: PlanFields, projectId: ID | null = null): Draft {
  return {
    name: f.name,
    date: dayKey(f.start),
    start: formatClock(f.start),
    end: formatClock(f.end),
    estimate: f.estimateMin === null ? '' : String(f.estimateMin),
    categoryId: f.categoryId,
    tagIds: f.tagIds,
    note: f.note,
    projectId,
  };
}

/** 草稿里的起止时刻；结束时刻早于开始时刻时视为次日。 */
function draftTimes(d: Draft): { start: number; end: number } | null {
  const day = fromDateInput(d.date);
  if (day === null) return null;
  const start = fromTimeInput(day, d.start);
  let end = fromTimeInput(day, d.end);
  if (start === null || end === null) return null;
  if (end < start) end = fromTimeInput(addDays(day, 1), d.end) as number;
  return { start, end };
}

function fromDraft(d: Draft): PlanInput {
  const times = draftTimes(d);
  if (!times) throw new Error('请填写完整的日期和起止时间');
  const estimate = d.estimate.trim() === '' ? null : Number(d.estimate);
  if (estimate !== null && (!Number.isFinite(estimate) || estimate <= 0)) throw new Error('预计耗时请填写大于 0 的分钟数');
  return { name: d.name, ...times, estimateMin: estimate, categoryId: d.categoryId, tagIds: d.tagIds, note: d.note, projectId: d.projectId };
}

const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

// ---------- 历史耗时参考 ----------

function HistoryPanel({ db, name }: { db: Database; name: string }) {
  const ui = useUi();
  if (!name.trim()) return <p className="small muted">先填写名称，再看名称相近的活动过去花了多久。</p>;
  const { stats, activities } = historyFor(db, name);
  const deviation = estimateDeviation(db, name);

  if (stats.level === 'none') return <p className="small muted">还没有名称相近的历史记录。</p>;

  const list = activities
    .slice(0, 6)
    .map((a) => formatDuration(a.end - (a.start as number)))
    .join('、');

  return (
    <div className="stack tight">
      {stats.level === 'few' ? (
        <p className="small">
          只有 {stats.n} 条相近的记录（{list}）。样本太少，仅供参考。
        </p>
      ) : (
        <>
          <div className="stat-row">
            <div className="stat">
              <span className="stat-label">相近记录</span>
              <span className="stat-value num">{stats.n} 条</span>
            </div>
            <div className="stat">
              <span className="stat-label">中位耗时</span>
              <span className="stat-value num">{formatDuration(stats.medianMs as number)}</span>
            </div>
            {stats.p80Ms !== null && (
              <div className="stat">
                <span className="stat-label">P80</span>
                <span className="stat-value num">{formatDuration(stats.p80Ms)}</span>
              </div>
            )}
          </div>
          <p className="small muted num">
            平均 {formatDuration(stats.meanMs as number)} · 最短 {formatDuration(stats.minMs as number)} · 最长 {formatDuration(stats.maxMs as number)}
          </p>
          <p className="tiny muted">
            {stats.level === 'enough'
              ? 'P80 表示过去 80% 的情况都不超过这个时长，可作为预留时长的参考。'
              : `样本偏少（不足 8 条），暂不提供分位数。`}
          </p>
        </>
      )}
      {deviation.n >= 3 && deviation.meanDeltaMs !== null && (
        <p className="small num">
          过去 {deviation.n} 次同类计划：实际耗时平均比预计 {formatDelta(deviation.meanDeltaMs)}。
        </p>
      )}
      <div>
        <button type="button" className="btn sm quiet" onClick={() => ui.openSheet({ kind: 'activity-list', title: `与「${name.trim()}」相近的记录`, ids: activities.map((a) => a.id) })}>
          查看这些记录
        </button>
      </div>
    </div>
  );
}

// ---------- 表单 ----------

const RESERVE_PRESETS = [30, 45, 60, 90, 120, 180];
const ESTIMATE_PRESETS = [15, 30, 45, 60, 90, 120];

/**
 * 所属项目（可不选）。还没有任何项目时整块不出现，普通日程的填写步骤不变。
 * 选了项目后，顺带说明这一天按天给它分配了多少、其中多少已经排进具体时段。
 */
function ProjectField({ db, draft, times, now, onChange }: { db: Database; draft: Draft; times: { start: number; end: number } | null; now: number; onChange: (patch: Partial<Draft>) => void }) {
  if (selectableProjects(db, draft.projectId).length === 0) return null;
  const project = draft.projectId ? db.projects[draft.projectId] : null;
  const cell = project && times ? projectDay(db, project.id, startOfDay(times.start)) : null;
  return (
    <Group
      label="所属项目（可不选）"
      hint={
        project ? (
          <>
            {deadlineText(project.deadline, now)} 截止。
            {cell && cell.allocMs > 0 && ` 这一天按天分配了 ${formatDuration(cell.allocMs)}，${cell.slotMs > 0 ? `已保存的具体时段共 ${formatDuration(cell.slotMs)}` : '还没有排进具体时段'}；两者不会重复计算。`}
          </>
        ) : undefined
      }
    >
      <ProjectSelect
        db={db}
        value={draft.projectId}
        ariaLabel="所属项目"
        onChange={(projectId) => {
          const picked = projectId ? db.projects[projectId] : null;
          // 名称还空着时，先用项目名占位，省得再打一遍。
          onChange(picked && !draft.name.trim() ? { projectId, name: picked.name } : { projectId });
        }}
      />
    </Group>
  );
}

function PlanForm({ db, draft, onChange, autoFocus }: { db: Database; draft: Draft; onChange: (d: Draft) => void; autoFocus?: boolean }) {
  const now = useNow();
  const [historyOpen, setHistoryOpen] = useState(false);
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const times = draftTimes(draft);
  const reserveMin = times ? Math.round((times.end - times.start) / MINUTE) : null;
  const estimateMin = draft.estimate.trim() === '' ? null : Number(draft.estimate);

  const setReserve = (minutes: number) => {
    if (!times) return;
    set({ end: formatClock(times.start + minutes * MINUTE) });
  };

  const shift = (minutes: number) => {
    if (!times) return;
    const start = times.start + minutes * MINUTE;
    set({ date: dayKey(start), start: formatClock(start), end: formatClock(times.end + minutes * MINUTE) });
  };

  return (
    <div className="stack">
      <input className="input title" autoFocus={autoFocus} value={draft.name} placeholder="打算做什么" aria-label="计划名称" onChange={(e) => set({ name: e.target.value })} />

      <div className="stack tight">
        <Field label="日期">
          <input type="date" className="input" value={draft.date} onChange={(e) => set({ date: e.target.value })} />
        </Field>
        <div className="field-row">
          <Field label="开始">
            <input
              type="time"
              className="input"
              value={draft.start}
              onChange={(e) => {
                // 改开始时间时整体平移，预留时长不变。
                const day = fromDateInput(draft.date);
                const next = day === null ? null : fromTimeInput(day, e.target.value);
                if (times && next !== null) set({ start: e.target.value, end: formatClock(next + (times.end - times.start)) });
                else set({ start: e.target.value });
              }}
            />
          </Field>
          <Field label="结束">
            <input type="time" className="input" value={draft.end} onChange={(e) => set({ end: e.target.value })} />
          </Field>
        </div>
        <div className="row wrap">
          <button type="button" className="btn sm quiet" onClick={() => shift(-15)}>
            提前 15 分
          </button>
          <button type="button" className="btn sm quiet" onClick={() => shift(15)}>
            推后 15 分
          </button>
          <button type="button" className="btn sm quiet" onClick={() => shift(24 * 60)}>
            改到次日
          </button>
        </div>
      </div>

      <ProjectField db={db} draft={draft} times={times} now={now} onChange={set} />

      <Group
        label={`预留时长${reserveMin !== null && reserveMin > 0 ? `：${formatDuration(reserveMin * MINUTE)}${times && startOfDay(times.end) !== startOfDay(times.start) ? '（到次日）' : ''}` : ''}`}
        hint="你实际为这件事留出的时间，包含可能的冗余。由开始和结束时间决定。"
      >
        <div className="chips">
          {RESERVE_PRESETS.map((m) => (
            <button key={m} type="button" className="chip" aria-pressed={reserveMin === m} onClick={() => setReserve(m)}>
              {formatDuration(m * MINUTE)}
            </button>
          ))}
        </div>
      </Group>

      <Group
        label="预计耗时（可不填）"
        hint={
          estimateMin !== null && reserveMin !== null && Number.isFinite(estimateMin) && estimateMin > 0
            ? estimateMin <= reserveMin
              ? `事情本身大概要 ${formatDuration(estimateMin * MINUTE)}，预留里有 ${formatDuration((reserveMin - estimateMin) * MINUTE)} 的冗余。`
              : `预计耗时比预留时长多 ${formatDuration((estimateMin - reserveMin) * MINUTE)}。`
            : '你判断完成这件事本身需要多久。'
        }
      >
        <div className="row">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            className="input"
            style={{ width: 96 }}
            value={draft.estimate}
            placeholder="分钟"
            aria-label="预计耗时（分钟）"
            onChange={(e) => set({ estimate: e.target.value })}
          />
          <span className="small muted">分钟</span>
        </div>
        <div className="chips">
          {ESTIMATE_PRESETS.map((m) => (
            <button key={m} type="button" className="chip" aria-pressed={estimateMin === m} onClick={() => set({ estimate: estimateMin === m ? '' : String(m) })}>
              {formatDuration(m * MINUTE)}
            </button>
          ))}
        </div>
      </Group>

      <details className="disclosure" onToggle={(e) => setHistoryOpen((e.target as HTMLDetailsElement).open)}>
        <summary>参考类似活动的历史耗时</summary>
        <div className="disclosure-body">{historyOpen && <HistoryPanel db={db} name={draft.name} />}</div>
      </details>

      <details className="disclosure" open={Boolean(draft.categoryId || draft.tagIds.length || draft.note) || undefined}>
        <summary>分类、标签与备注</summary>
        <div className="disclosure-body stack">
          <Group label="基础分类">
            <CategoryPicker value={draft.categoryId} onChange={(categoryId) => set({ categoryId })} />
          </Group>
          <Group label="标签">
            <TagFilter db={db} value={draft.tagIds} onChange={(tagIds) => set({ tagIds })} />
          </Group>
          <Field label="备注">
            <textarea className="textarea" rows={2} value={draft.note} placeholder="可不填" onChange={(e) => set({ note: e.target.value })} />
          </Field>
        </div>
      </details>
    </div>
  );
}

// ---------- 新建 ----------

export function NewPlanSheet({ start, end, projectId, name, onClose }: { start: number; end: number; projectId?: ID; name?: string; onClose: () => void }) {
  const db = useDb();
  const ui = useUi();
  const [draft, setDraft] = useState<Draft>(() => toDraft({ name: name ?? '', start, end, estimateMin: null, categoryId: null, tagIds: [], note: '' }, projectId && db.projects[projectId] ? projectId : null));
  // 在项目页里排时段时，不去动计划页正在看的日期。
  const fromProject = ui.tab === 'project';
  const [error, setError] = useState('');

  const submit = () => {
    try {
      const input = fromDraft(draft);
      actions.createPlan(input);
      if (!fromProject) ui.setPlanDay(startOfDay(input.start));
      ui.toast('已加入计划');
      onClose();
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <Sheet
      title="新计划"
      onClose={onClose}
      footer={
        <>
          {error && <span className="error">{error}</span>}
          <span className="spacer" />
          <button type="button" className="btn quiet" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={submit} disabled={!draft.name.trim()}>
            添加
          </button>
        </>
      }
    >
      <PlanForm db={db} draft={draft} onChange={setDraft} autoFocus />
    </Sheet>
  );
}

// ---------- 执行情况 ----------

function ExecutionPanel({ db, plan, planned, origin, now }: { db: Database; plan: Plan; planned: PlanFields; origin: 'original' | 'added' | 'current'; now: number }) {
  const ui = useUi();
  const row = executionOf(db, plan, planned, now, origin);
  const day = startOfDay(planned.start);

  // 候选：计划所在日期（原始与当前）的实际活动，名称相近的排在前面。
  const days = [...new Set([day, startOfDay(plan.start)])];
  const candidates = new Map<ID, Activity>();
  for (const d of days) for (const a of activitiesInRange(db, d, addDays(d, 1))) if (planIdOfActivity(db, a.id) !== plan.id) candidates.set(a.id, a);
  const scored = [...candidates.values()]
    .map((a) => ({ a, score: Math.max(similarity(planned.name, a.name), similarity(plan.name, a.name)) }))
    .sort((x, y) => Number(y.score >= SIMILAR_THRESHOLD) - Number(x.score >= SIMILAR_THRESHOLD) || x.a.end - y.a.end);

  const stateText = {
    done: '已完成',
    'in-progress': '进行中（未标记完成）',
    'not-executed': '计划时间已过，没有关联的实际活动',
    upcoming: '计划时间未到',
  }[row.state];

  return (
    <div className="stack">
      <dl className="kv">
        <dt>{origin === 'current' ? '计划' : origin === 'added' ? '当天加入的计划' : '原始计划'}</dt>
        <dd>
          {formatDay(planned.start)} {rangeText(planned.start, planned.end, day)}
        </dd>
        <dt>预留时长</dt>
        <dd>{formatDuration(row.reservedMs)}</dd>
        <dt>预计耗时</dt>
        <dd>{row.estimateMs === null ? '未填写' : formatDuration(row.estimateMs)}</dd>
        <dt>状态</dt>
        <dd>{stateText}</dd>
        {row.actualStart !== null && row.startDeltaMs !== null && (
          <>
            <dt>实际开始</dt>
            <dd>
              {formatClock(row.actualStart)}
              {Math.round(row.startDeltaMs / MINUTE) === 0 ? '（与计划一致）' : `（比计划${row.startDeltaMs > 0 ? '晚' : '早'} ${formatDuration(Math.abs(row.startDeltaMs))}）`}
            </dd>
          </>
        )}
        {row.activities.length > 0 && (
          <>
            <dt>{row.state === 'done' ? '实际耗时' : '已投入'}</dt>
            <dd>
              {formatDuration(row.actualMs)}
              {row.activities.length > 1 && `（分 ${row.activities.length} 段）`}
              {row.state !== 'done' && <span className="muted"> · 尚未完成，不是最终耗时</span>}
            </dd>
          </>
        )}
        {row.estimateDeltaMs !== null && (
          <>
            <dt>与预计相比</dt>
            <dd>{formatDelta(row.estimateDeltaMs)}</dd>
          </>
        )}
        {row.reserveMarginMs !== null && (
          <>
            <dt>预留</dt>
            <dd>{row.reserveMarginMs >= 0 ? `充足，余 ${formatDuration(row.reserveMarginMs)}` : `超出 ${formatDuration(-row.reserveMarginMs)}`}</dd>
          </>
        )}
      </dl>

      <div className="row wrap">
        <button type="button" className={!plan.done && row.activities.length > 0 ? 'btn sm primary' : 'btn sm'} onClick={() => actions.setPlanDone(plan.id, !plan.done)}>
          {plan.done ? '取消「已完成」' : '标记为已完成'}
        </button>
        {!plan.done && row.activities.length > 0 && <span className="tiny muted">标记完成后，这次的耗时才会计入耗时经验。</span>}
      </div>

      <Group label="关联的实际活动">
        {row.activities.length ? (
          <div className="list">
            {row.activities.map((a) => (
              <ActivityRow
                key={a.id}
                db={db}
                activity={a}
                onClick={() => ui.openSheet({ kind: 'activity', id: a.id })}
                trailing={
                  <button type="button" className="btn sm quiet" onClick={() => actions.unlink(a.id)}>
                    取消关联
                  </button>
                }
              />
            ))}
          </div>
        ) : (
          <p className="small muted">还没有关联。一项计划可以关联多段实际活动。</p>
        )}
      </Group>

      {scored.length > 0 && (
        <details className="disclosure" open={row.activities.length === 0 || undefined}>
          <summary>从当天的实际活动中选择</summary>
          <div className="disclosure-body list">
            {scored.map(({ a, score }) => {
              const otherPlanId = planIdOfActivity(db, a.id);
              const other = otherPlanId ? db.plans[otherPlanId] : null;
              return (
                <ActivityRow
                  key={a.id}
                  db={db}
                  activity={a}
                  trailing={
                    <>
                      {score >= SIMILAR_THRESHOLD && <span className="tag-pill">名称相近</span>}
                      {other && <span className="tag-pill">已属：{other.name}</span>}
                      <button type="button" className="btn sm" onClick={() => actions.link(a.id, plan.id)}>
                        {other ? '改为关联' : '关联'}
                      </button>
                    </>
                  }
                />
              );
            })}
          </div>
        </details>
      )}
    </div>
  );
}

// ---------- 编辑已有计划 ----------

export function PlanSheet({ id, focus, day, basis, onClose }: { id: ID; focus: 'edit' | 'review'; day?: number; basis?: CompareBasis; onClose: () => void }) {
  const db = useDb();
  const now = useNow();
  const plan = db.plans[id];
  const [draft, setDraft] = useState<Draft | null>(() => (plan ? toDraft(plan, projectIdOfPlan(db, plan)) : null));
  const [error, setError] = useState('');

  useEffect(() => {
    if (!plan) onClose();
  }, [plan, onClose]);
  if (!plan || !draft) return null;

  const versions = planVersions(db, id);
  const deleted = plan.deletedAt !== null;
  const base = baselineVersion(versions, day ?? startOfDay(plan.start)) ?? (versions[0] ? baselineVersion(versions, startOfDay(versions[0].start)) : null);
  // 从对照页点进来时，执行情况沿用对照页正在用的基准，两边的数字才对得上。
  const reviewBasis: { planned: PlanFields; origin: 'original' | 'added' | 'current' } =
    focus === 'review' && basis !== 'current' && base ? { planned: base.version, origin: base.origin } : { planned: plan, origin: 'current' };
  const dirty = !sameDraft(draft, toDraft(plan, projectIdOfPlan(db, plan)));
  const started = now >= plan.start || versions.length > 1;

  const save = () => {
    try {
      actions.updatePlan(id, fromDraft(draft));
      setError('');
      onClose();
    } catch (e) {
      setError(message(e));
    }
  };

  const execution = (
    <section className="stack tight">
      <h3 className="section-title">执行情况</h3>
      <ExecutionPanel db={db} plan={plan} planned={reviewBasis.planned} origin={reviewBasis.origin} now={now} />
    </section>
  );

  const form = deleted ? (
    <p className="note">
      这项计划已于 {formatDay(plan.deletedAt as number)} {formatClock(plan.deletedAt as number)} 删除。它仍保留在当天的原始计划里，供对照使用。
    </p>
  ) : (
    <section className="stack tight">
      {focus === 'review' && <h3 className="section-title">当前安排</h3>}
      <PlanForm db={db} draft={draft} onChange={setDraft} />
    </section>
  );

  const history = (
    <details className="disclosure">
      <summary>
        修改历史（{versions.length} 个版本）
      </summary>
      <div className="disclosure-body list">
        {versions.map((v) => (
          <div key={v.id} className="list-row">
            <span className="list-main">
              <span className="list-title">{v.change === 'created' ? '最初的计划' : v.change === 'deleted' ? '删除' : `第 ${v.seq - 1} 次修改`}</span>
              <span className="list-sub num">
                {formatDay(v.savedAt)} {formatClock(v.savedAt)} 保存
              </span>
            </span>
            <span className="list-value">
              {v.name}
              <br />
              {formatDay(v.start).split(' ')[0]} {rangeText(v.start, v.end, startOfDay(v.start))}
              {v.estimateMin !== null && ` · 预计 ${v.estimateMin} 分`}
            </span>
          </div>
        ))}
      </div>
    </details>
  );

  return (
    <Sheet
      title={focus === 'review' ? `计划：${reviewBasis.planned.name}` : '计划'}
      onClose={onClose}
      footer={
        deleted ? undefined : (
          <>
            <ConfirmButton
              label="删除"
              confirmLabel="确认删除（历史保留）"
              onConfirm={() => {
                actions.deletePlan(id);
                onClose();
              }}
            />
            {error && <span className="error">{error}</span>}
            <span className="spacer" />
            <button type="button" className="btn primary" onClick={save} disabled={!dirty || !draft.name.trim()}>
              保存修改
            </button>
          </>
        )
      }
    >
      <div className="stack">
        {focus === 'review' ? (
          <>
            {execution}
            <hr className="divider" />
            {form}
          </>
        ) : (
          <>
            {form}
            {started && (
              <>
                <hr className="divider" />
                {execution}
              </>
            )}
          </>
        )}
        {history}
      </div>
    </Sheet>
  );
}
