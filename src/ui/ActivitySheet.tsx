/** 活动详情与编辑：名称、时间、分类、标签、备注、原始消息、拆分、合并、删除、补记。 */

import { useEffect, useRef, useState } from 'react';
import { neighborsOf } from '../domain/activities';
import { gapsOn, nextSegment } from '../domain/backfill';
import { planIdOfActivity } from '../domain/compare';
import { currentPlansOn, originalPlansOn } from '../domain/plans';
import { inheritedProjectId, projectIdOfActivity } from '../domain/projects';
import { tagStatusOf, tagsSorted } from '../domain/tags';
import { MINUTE, formatClock, formatDay, formatDuration, fromLocalInput, startOfDay, toLocalInput } from '../domain/time';
import type { Activity, CategoryId, Database, ID, TimeSource } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { CategoryPicker, CommitInput, ConfirmButton, Field, Group, Sheet, rangeText } from './components';
import { projectOptionLabel, selectableProjects } from './ProjectShared';
import { TimeRangeEditor, type TimeRange } from './TimeRangeEditor';
import { useNow, useUi } from './ui-state';

const START_SOURCE: Record<TimeSource, string> = {
  explicit: '消息中写明',
  inferred: '按上一条记录的结束时间推算',
  manual: '手动修改',
  unknown: '未知',
};

const END_SOURCE: Record<TimeSource, string> = {
  explicit: '消息中写明',
  inferred: '消息发送时间',
  manual: '手动修改',
  unknown: '未知',
};

/** 面板在面板底部展开时，把它滚进可见范围，免得用户以为没反应。 */
const revealPanel = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- 时间 ----------

function TimeEditor({ db, a }: { db: Database; a: Activity }) {
  const now = useNow();
  const [error, setError] = useState('');

  const change = (patch: Partial<TimeRange>) => {
    try {
      actions.updateActivity(a.id, patch);
      setError('');
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <div className="stack tight">
      <TimeRangeEditor db={db} value={{ start: a.start, end: a.end }} onChange={change} now={now} excludeId={a.id} durations={false} />
      {error && <p className="error">{error}</p>}
      <p className="tiny muted">
        开始：{START_SOURCE[a.startSource]} · 结束：{END_SOURCE[a.endSource]}
        {a.start !== null && (
          <>
            {' · '}
            <button type="button" className="text-btn" onClick={() => change({ start: null })}>
              开始时间其实不确定
            </button>
          </>
        )}
      </p>
    </div>
  );
}

// ---------- 标签 ----------

function TagEditor({ db, a }: { db: Database; a: Activity }) {
  const tags = tagsSorted(db);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  const create = () => {
    try {
      const id = actions.createTag({ name });
      actions.setTagStatus([a.id], id, 'yes');
      setName('');
      setAdding(false);
      setError('');
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <Group label="标签" hint={tags.length ? '点按依次切换：属于 → 不属于（划线）→ 尚未判断（虚线）。' : undefined}>
      <div className="chips">
        {tags.map((t) => {
          const status = tagStatusOf(db, a.id, t.id);
          const label = status === 'yes' ? '属于' : status === 'no' ? '不属于' : '尚未判断';
          return (
            <button
              key={t.id}
              type="button"
              className={`chip${status === 'unjudged' ? ' dashed' : status === 'no' ? ' struck' : ''}`}
              aria-pressed={status === 'yes'}
              aria-label={`${t.name}：${label}`}
              title={`${t.name}：${label}`}
              onClick={() => actions.setTagStatus([a.id], t.id, status === 'unjudged' ? 'yes' : status === 'yes' ? 'no' : 'unjudged')}
            >
              {t.name}
            </button>
          );
        })}
        {!adding && (
          <button type="button" className="chip dashed" onClick={() => setAdding(true)}>
            + 新标签
          </button>
        )}
      </div>
      {adding && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <input className="input" autoFocus value={name} placeholder="标签名称" aria-label="新标签名称" onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="btn" disabled={!name.trim()}>
            添加
          </button>
          <button type="button" className="btn quiet" onClick={() => setAdding(false)}>
            取消
          </button>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </Group>
  );
}

// ---------- 关联计划 ----------

function PlanLink({ db, a }: { db: Database; a: Activity }) {
  const linked = planIdOfActivity(db, a.id);
  const days = [...new Set([startOfDay(a.start ?? a.end), startOfDay(a.end)])];
  const options = new Map<ID, string>();
  for (const day of days) {
    for (const e of originalPlansOn(db, day)) options.set(e.plan.id, `${e.plan.name}（${formatClock(e.version.start)} – ${formatClock(e.version.end)}）`);
    for (const p of currentPlansOn(db, day)) options.set(p.id, `${p.name}（${formatClock(p.start)} – ${formatClock(p.end)}）`);
  }
  if (linked && !options.has(linked) && db.plans[linked]) options.set(linked, db.plans[linked].name);
  if (!options.size) return null;

  return (
    <Field label="对应的计划">
      <select
        className="input"
        value={linked ?? ''}
        onChange={(e) => {
          if (e.target.value) actions.link(a.id, e.target.value);
          else actions.unlink(a.id);
        }}
      >
        <option value="">未关联（计划外）</option>
        {[...options].map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </Field>
  );
}

// ---------- 所属项目 ----------

/**
 * 活动归到哪个项目。记录时不用选，事后在这里关联、修改或取消。
 * 活动对应的计划属于某个项目时，默认跟随它；也可以改成别的项目或不属于任何项目。
 * 还没有任何项目时整块不出现。
 */
function ProjectLink({ db, a }: { db: Database; a: Activity }) {
  const ui = useUi();
  const inherited = inheritedProjectId(db, a.id);
  const effective = projectIdOfActivity(db, a.id);
  const projects = selectableProjects(db, effective);
  if (projects.length === 0 && !inherited) return null;

  const following = a.projectId === undefined && inherited !== null;
  const current = effective ? db.projects[effective] : null;

  return (
    <Field
      label="所属项目"
      hint={
        current ? (
          <>
            这段时间计入「{current.name}」的实际投入。{' '}
            <button
              type="button"
              className="text-btn"
              onClick={(e) => {
                e.preventDefault();
                ui.openProject(current.id);
              }}
            >
              查看项目
            </button>
          </>
        ) : undefined
      }
    >
      <select
        className="input"
        value={following ? 'inherit' : (effective ?? '')}
        onChange={(e) => {
          const value = e.target.value;
          actions.setActivitiesProject([a.id], value === 'inherit' ? 'inherit' : value || null);
        }}
      >
        {inherited && <option value="inherit">跟随计划：{db.projects[inherited].name}</option>}
        <option value="">不属于项目</option>
        {projects
          .filter((p) => !(following && p.id === inherited))
          .map((p) => (
            <option key={p.id} value={p.id}>
              {projectOptionLabel(p)}
            </option>
          ))}
      </select>
    </Field>
  );
}

// ---------- 拆分 / 合并 ----------

function SplitPanel({ a, onDone }: { a: Activity; onDone: () => void }) {
  const ui = useUi();
  const mid = a.start === null ? a.end - 30 * MINUTE : a.start + Math.round((a.end - a.start) / 2 / (5 * MINUTE)) * 5 * MINUTE;
  const [at, setAt] = useState(toLocalInput(Math.min(Math.max(mid, (a.start ?? -Infinity) + MINUTE), a.end - MINUTE)));
  const [first, setFirst] = useState(a.name);
  const [second, setSecond] = useState(a.name);
  const [error, setError] = useState('');

  const submit = () => {
    const t = fromLocalInput(at);
    if (t === null) return setError('请填写拆分时间');
    try {
      actions.splitActivity(a.id, t, { first, second });
      ui.toast('已拆分为两段');
      onDone();
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <div className="card stack tight" ref={revealPanel}>
      <Field label="从这个时刻拆开">
        <input type="datetime-local" className="input" value={at} min={a.start === null ? undefined : toLocalInput(a.start)} max={toLocalInput(a.end)} onChange={(e) => setAt(e.target.value)} />
      </Field>
      <div className="field-row">
        <Field label="前一段">
          <input className="input" value={first} onChange={(e) => setFirst(e.target.value)} />
        </Field>
        <Field label="后一段">
          <input className="input" value={second} onChange={(e) => setSecond(e.target.value)} />
        </Field>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button type="button" className="btn primary" onClick={submit}>
          拆分
        </button>
        <button type="button" className="btn quiet" onClick={onDone}>
          取消
        </button>
      </div>
    </div>
  );
}

function MergePanel({ db, a, onDone }: { db: Database; a: Activity; onDone: () => void }) {
  const ui = useUi();
  const { prev, next } = neighborsOf(db, a.id);
  const merge = (other: Activity, keepId: ID) => {
    ui.replaceSheet({ kind: 'activity', id: keepId });
    actions.mergeActivities([a.id, other.id]);
    ui.toast('已合并');
    onDone();
  };
  const day = startOfDay(a.end);
  return (
    <div className="card stack tight" ref={revealPanel}>
      <p className="small muted">合并后覆盖两段活动的完整时间；原始消息都会保留。</p>
      {prev && (
        <button type="button" className="btn full" onClick={() => merge(prev, prev.id)}>
          <span className="list-title">
            与上一条合并：{prev.name}（{rangeText(prev.start, prev.end, day)}）
          </span>
        </button>
      )}
      {next && (
        <button type="button" className="btn full" onClick={() => merge(next, a.id)}>
          <span className="list-title">
            与下一条合并：{next.name}（{rangeText(next.start, next.end, day)}）
          </span>
        </button>
      )}
      {!prev && !next && <p className="small muted">没有相邻的活动可以合并。</p>}
      <div>
        <button type="button" className="btn quiet" onClick={onDone}>
          取消
        </button>
      </div>
    </div>
  );
}

// ---------- 详情弹层 ----------

export function ActivitySheet({ id, onClose }: { id: ID; onClose: () => void }) {
  const db = useDb();
  const ui = useUi();
  const a = db.activities[id];
  const [panel, setPanel] = useState<'none' | 'split' | 'merge'>('none');
  const [nameError, setNameError] = useState('');

  useEffect(() => {
    if (!a) onClose();
  }, [a, onClose]);
  if (!a) return null;

  const messages = a.messageIds.map((mid) => db.messages[mid]).filter(Boolean);

  return (
    <Sheet title="活动" onClose={onClose}>
      <div className="stack">
        <div className="stack tight">
          <CommitInput
            className="input title"
            ariaLabel="活动名称"
            value={a.name}
            onCommit={(value) => {
              try {
                actions.updateActivity(a.id, { name: value });
                setNameError('');
              } catch (e) {
                setNameError(message(e));
              }
            }}
          />
          {nameError && <p className="error">{nameError}</p>}
        </div>

        <TimeEditor db={db} a={a} />

        <Group label="基础分类">
          <CategoryPicker value={a.categoryId} onChange={(categoryId: CategoryId | null) => actions.updateActivity(a.id, { categoryId })} />
        </Group>

        <TagEditor db={db} a={a} />

        <Field label="备注">
          <textarea key={a.note} className="textarea" rows={2} defaultValue={a.note} placeholder="可不填" onBlur={(e) => actions.updateActivity(a.id, { note: e.target.value })} />
        </Field>

        <PlanLink db={db} a={a} />

        <ProjectLink db={db} a={a} />

        <Group label="原始消息">
          {messages.length ? (
            messages.map((m) => (
              <div key={m.id}>
                <div className="quote">{m.text}</div>
                <p className="tiny muted num" style={{ marginTop: 3 }}>
                  {formatDay(m.sentAt)} {formatClock(m.sentAt)} 发送 · 原文不会被修改
                </p>
              </div>
            ))
          ) : (
            <p className="small muted">这是手动补记的活动，没有原始消息。</p>
          )}
        </Group>

        <hr className="divider" />

        {panel === 'split' && <SplitPanel a={a} onDone={() => setPanel('none')} />}
        {panel === 'merge' && <MergePanel db={db} a={a} onDone={() => setPanel('none')} />}
        {panel === 'none' && (
          <div className="row wrap">
            <button type="button" className="btn sm" onClick={() => setPanel('split')}>
              拆分
            </button>
            <button type="button" className="btn sm" onClick={() => setPanel('merge')}>
              与相邻活动合并
            </button>
            <button type="button" className="btn sm quiet" onClick={() => ui.goToDay(a.end)}>
              在时间线中查看
            </button>
            <span className="spacer" />
            <ConfirmButton
              label="删除"
              confirmLabel="确认删除（原始消息保留）"
              className="btn sm quiet caution"
              onConfirm={() => {
                actions.deleteActivity(a.id);
                onClose();
              }}
            />
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ---------- 补记 ----------

export function NewActivitySheet({ start, end, onClose }: { start: number; end: number; onClose: () => void }) {
  const db = useDb();
  const ui = useUi();
  const now = useNow();
  const [name, setName] = useState('');
  const [range, setRange] = useState({ start, end });
  const [categoryId, setCategoryId] = useState<CategoryId | null>(null);
  const [error, setError] = useState('');
  /** 这次打开面板后已经连续补了几段。 */
  const [added, setAdded] = useState(0);
  const nameInput = useRef<HTMLInputElement>(null);

  const day = startOfDay(range.start);
  const gaps = gapsOn(db, day, now).slice(0, 8);

  const add = (keepGoing: boolean) => {
    const label = name.trim();
    try {
      actions.addActivity({ name, start: range.start, end: range.end, categoryId });
    } catch (err) {
      return setError(message(err));
    }
    setError('');
    const next = keepGoing ? nextSegment(db, range.end, Date.now()) : null;
    if (!next) {
      ui.toast(keepGoing ? '已补记，这段空档补满了' : '已补记到时间线');
      return onClose();
    }
    // 接着补下一段：从刚才的结束时刻起，到下一条活动开始（或此刻）为止
    ui.toast(`已补记「${label}」，接着补下一段`);
    setAdded((n) => n + 1);
    setName('');
    setCategoryId(null);
    setRange(next);
    nameInput.current?.focus();
  };

  return (
    <Sheet
      title="补记一段活动"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            {added > 0 ? '完成' : '取消'}
          </button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => add(true)} disabled={!name.trim()}>
            添加并继续
          </button>
          <button type="button" className="btn primary" onClick={() => add(false)} disabled={!name.trim()}>
            添加
          </button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (name.trim()) add(false);
        }}
      >
        <input ref={nameInput} className="input title" autoFocus value={name} placeholder="做了什么" aria-label="活动名称" enterKeyHint="done" onChange={(ev) => setName(ev.target.value)} />
        {gaps.length > 0 && (
          <Group label="这一天还没记录的时段，点一下填入起止">
            <div className="chips">
              {gaps.map((g) => (
                <button key={g.start} type="button" className="chip num" aria-pressed={g.start === range.start && g.end === range.end} onClick={() => setRange(g)}>
                  {rangeText(g.start, g.end, day)} · {formatDuration(g.end - g.start)}
                </button>
              ))}
            </div>
          </Group>
        )}
        <TimeRangeEditor db={db} value={range} onChange={(v) => v.start !== null && setRange({ start: v.start, end: v.end })} now={now} />
        <Group label="基础分类（可稍后再定）">
          <CategoryPicker value={categoryId} onChange={setCategoryId} />
        </Group>
        {error && <p className="error">{error}</p>}
      </form>
    </Sheet>
  );
}
