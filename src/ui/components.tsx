/** 通用界面部件。全站只用这一套，保持统一的视觉语言。 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { projectIdOfActivity } from '../domain/projects';
import { activityHasTag, tagsSorted } from '../domain/tags';
import { type CategoryKey } from '../domain/stats';
import { dayKey, formatClock, formatDayShort, formatDuration, formatMoment, fromDateInput, isSameDay } from '../domain/time';
import type { Activity, CategoryId, Database, ID } from '../domain/types';

// ---------- 文案 ----------

export const CATEGORY_LABEL: Record<CategoryKey, string> = { basic: '基础性', extended: '拓展性', none: '未分类' };
export const CATEGORY_FULL: Record<CategoryKey, string> = { basic: '基础性时间', extended: '拓展性时间', none: '未分类' };

export function rangeText(start: number | null, end: number, referenceDay?: number): string {
  return `${start === null ? '?' : formatMoment(start, referenceDay)} – ${formatMoment(end, referenceDay)}`;
}

/** 带日期的时间区间，用于跨多天的列表：跨天的活动两端都写出日期，避免把前一晚的时刻读成当天。 */
export function datedRangeText(start: number | null, end: number): string {
  if (start === null) return `${formatDayShort(end)} ? – ${formatClock(end)}`;
  if (isSameDay(start, end)) return `${formatDayShort(end)} ${formatClock(start)} – ${formatClock(end)}`;
  return `${formatDayShort(start)} ${formatClock(start)} – ${formatDayShort(end)} ${formatClock(end)}`;
}

export function durationText(a: Pick<Activity, 'start' | 'end'>): string {
  return a.start === null ? '时长未知' : formatDuration(a.end - a.start);
}

/** 一行文字里提到项目时的统一写法，和标签、分类区分开。 */
export const projectMark = (name: string) => `◆ ${name}`;

// ---------- 图标 ----------

const path = (d: string) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={d} />
  </svg>
);

export const Icons = {
  record: path('M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v6a2.5 2.5 0 0 1-2.5 2.5H11l-4 3.5V15A2.5 2.5 0 0 1 5 12.5z'),
  timeline: path('M7 4v16M11 5.5h7v4h-7zM11 13h5v5.5h-5z'),
  plan: path('M5 7.5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2zM5 10.5h14M9 3.5v3.5M15 3.5v3.5'),
  project: path('M6.5 20.5V4M6.5 5h11l-2.6 3.75L17.5 12.5h-11'),
  insights: path('M5 19v-7M10 19V5M15 19v-5M20 19V9'),
  close: path('M6 6l12 12M18 6L6 18'),
  plus: path('M12 5v14M5 12h14'),
  prev: path('M14.5 5.5L8 12l6.5 6.5'),
  next: path('M9.5 5.5L16 12l-6.5 6.5'),
  send: path('M12 19V5M5.5 11.5L12 5l6.5 6.5'),
  back: path('M14.5 5.5L8 12l6.5 6.5'),
  filter: path('M4 6h16M7 12h10M10 18h4'),
};

// ---------- 弹层 ----------

export function Sheet(props: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const { title, onClose, children, footer } = props;
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      className="sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={panel} style={{ outline: 'none' }}>
        <div className="sheet-head">
          <h2 className="sheet-title">{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            {Icons.close}
          </button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- 小控件 ----------

export function Segmented<T extends string>(props: { options: Array<{ value: T; label: string }>; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === props.value} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field(props: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{props.label}</span>
      {props.children}
      {props.hint && <span className="tiny muted">{props.hint}</span>}
    </label>
  );
}

/** 不用 <label> 包裹的分组（里面有多个按钮时用）。 */
export function Group(props: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="field" role="group" aria-label={props.label}>
      <span className="field-label">{props.label}</span>
      {props.children}
      {props.hint && <span className="tiny muted">{props.hint}</span>}
    </div>
  );
}

export function CategoryDot({ category }: { category: CategoryKey }) {
  return <span className={`dot ${category}`} aria-hidden="true" />;
}

/** 三选一：基础性 / 拓展性 / 未分类。 */
export function CategoryPicker(props: { value: CategoryId | null; onChange: (v: CategoryId | null) => void }) {
  const options: Array<{ key: CategoryKey; value: CategoryId | null }> = [
    { key: 'basic', value: 'basic' },
    { key: 'extended', value: 'extended' },
    { key: 'none', value: null },
  ];
  return (
    <div className="chips" role="radiogroup" aria-label="基础分类">
      {options.map((o) => (
        <button key={o.key} type="button" className="chip" role="radio" aria-checked={props.value === o.value} onClick={() => props.onChange(o.value)}>
          <CategoryDot category={o.key} />
          {CATEGORY_FULL[o.key]}
        </button>
      ))}
    </div>
  );
}

/** 多选的分类筛选。 */
export function CategoryFilter(props: { value: CategoryKey[]; onChange: (v: CategoryKey[]) => void }) {
  const toggle = (k: CategoryKey) => props.onChange(props.value.includes(k) ? props.value.filter((x) => x !== k) : [...props.value, k]);
  return (
    <div className="chips">
      {(['basic', 'extended', 'none'] as CategoryKey[]).map((k) => (
        <button key={k} type="button" className="chip" aria-pressed={props.value.includes(k)} onClick={() => toggle(k)}>
          <CategoryDot category={k} />
          {CATEGORY_LABEL[k]}
        </button>
      ))}
    </div>
  );
}

/** 多选的标签筛选。 */
export function TagFilter(props: { db: Database; value: ID[]; onChange: (v: ID[]) => void; empty?: ReactNode }) {
  const tags = tagsSorted(props.db);
  if (!tags.length) return <span className="small muted">{props.empty ?? '还没有标签'}</span>;
  const toggle = (id: ID) => props.onChange(props.value.includes(id) ? props.value.filter((x) => x !== id) : [...props.value, id]);
  return (
    <div className="chips">
      {tags.map((t) => (
        <button key={t.id} type="button" className="chip" aria-pressed={props.value.includes(t.id)} onClick={() => toggle(t.id)}>
          {t.name}
        </button>
      ))}
    </div>
  );
}

/** 需要再点一次确认的按钮，用于删除等不可撤销的操作。 */
export function ConfirmButton(props: { label: string; confirmLabel: string; onConfirm: () => void; className?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(id);
  }, [armed]);
  return (
    <button
      type="button"
      className={props.className ?? 'btn quiet caution'}
      onClick={() => {
        if (armed) props.onConfirm();
        else setArmed(true);
      }}
    >
      {armed ? props.confirmLabel : props.label}
    </button>
  );
}

/** 前后翻页 + 可点开系统日期选择器的标题。 */
export function DateNav(props: {
  label: string;
  day: number;
  onPrev: () => void;
  onNext: () => void;
  onPick: (dayStart: number) => void;
  prevLabel?: string;
  nextLabel?: string;
}) {
  return (
    <div className="datenav">
      <button type="button" className="icon-btn" onClick={props.onPrev} aria-label={props.prevLabel ?? '前一天'}>
        {Icons.prev}
      </button>
      <span className="datenav-label num">
        {props.label}
        <input
          type="date"
          aria-label="选择日期"
          value={dayKey(props.day)}
          onChange={(e) => {
            const picked = fromDateInput(e.target.value);
            if (picked !== null) props.onPick(picked);
          }}
        />
      </span>
      <button type="button" className="icon-btn" onClick={props.onNext} aria-label={props.nextLabel ?? '后一天'}>
        {Icons.next}
      </button>
    </div>
  );
}

/**
 * 失焦或回车时才提交的输入框。提交成功后模型值变化，输入框随之重置；
 * 提交失败（onCommit 抛错）时保留用户输入，由调用方显示错误。
 */
export function CommitInput(props: {
  value: string;
  onCommit: (value: string) => void;
  type?: string;
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  min?: string;
  max?: string;
}) {
  return (
    <input
      key={props.value}
      ref={props.inputRef}
      type={props.type ?? 'text'}
      className={props.className ?? 'input'}
      defaultValue={props.value}
      placeholder={props.placeholder}
      aria-label={props.ariaLabel}
      min={props.min}
      max={props.max}
      onBlur={(e) => {
        if (e.target.value !== props.value) props.onCommit(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
      }}
    />
  );
}

// ---------- 活动列表行 ----------

export function ActivityRow(props: { db: Database; activity: Activity; onClick?: () => void; leading?: ReactNode; trailing?: ReactNode; hideProject?: boolean }) {
  const { db, activity: a } = props;
  const tags = tagsSorted(db).filter((t) => activityHasTag(db, a.id, t.id));
  const projectId = props.hideProject ? null : projectIdOfActivity(db, a.id);
  const main = (
    <>
      <CategoryDot category={a.categoryId ?? 'none'} />
      <span className="list-main">
        <span className="list-title" style={{ display: 'block' }}>
          {a.name}
        </span>
        <span className="list-sub num">
          {datedRangeText(a.start, a.end)}
          {projectId && ` · ${projectMark(db.projects[projectId].name)}`}
          {tags.length > 0 && ` · ${tags.map((t) => t.name).join('、')}`}
        </span>
      </span>
      <span className="list-value">{durationText(a)}</span>
    </>
  );
  return (
    <div className="list-row">
      {props.leading}
      {props.onClick ? (
        <button type="button" className="row" style={{ flex: 1, minWidth: 0, textAlign: 'left', gap: 10 }} onClick={props.onClick}>
          {main}
        </button>
      ) : (
        <span className="row" style={{ flex: 1, minWidth: 0, gap: 10 }}>
          {main}
        </span>
      )}
      {props.trailing}
    </div>
  );
}
