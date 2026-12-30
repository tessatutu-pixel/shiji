/** 项目相关页面共用的文案与小部件。 */

import { activeProjects, isDone } from '../domain/projects';
import { HOUR, formatClock, formatDayShort, formatHours, formatSpan, relativeDayName, weekdayName } from '../domain/time';
import type { Database, ID, Project } from '../domain/types';

/** 表格里的小时数；没有时间时写「0h」而不是留空。 */
export const hoursText = (ms: number) => formatHours(ms) || '0h';

/** 截止时间的写法：「今天 18:00」「明天 18:00」「1/7 周三 18:00」；离现在半年以上、月日会有歧义时才带上年份。 */
export function deadlineText(deadline: number, now: number): string {
  const relative = relativeDayName(deadline, now);
  if (relative) return `${relative} ${formatClock(deadline)}`;
  const far = Math.abs(deadline - now) > 180 * 24 * HOUR;
  return `${far ? `${new Date(deadline).getFullYear()}/` : ''}${formatDayShort(deadline)} ${weekdayName(deadline)} ${formatClock(deadline)}`;
}

/**
 *  - overdue：已过截止时间还没完成
 *  - soon：48 小时内截止
 *  - done：已完成
 */
export type DeadlineTone = 'overdue' | 'soon' | 'normal' | 'done';

export interface DeadlineInfo {
  tone: DeadlineTone;
  /** 列表里的短写法：「2 天」「已过期 3 小时」「按时完成」。 */
  short: string;
  /** 详情里的完整一句。 */
  long: string;
}

/** 距截止还有多久；已完成的项目则说明是否赶在截止之前。只陈述事实。 */
export function deadlineInfo(project: Project, now: number): DeadlineInfo {
  if (project.completedAt !== null) {
    const delta = project.completedAt - project.deadline;
    if (delta <= 0) return { tone: 'done', short: '按时完成', long: delta === 0 ? '在截止时间完成' : `比截止时间早 ${formatSpan(delta)}完成` };
    return { tone: 'done', short: `超期 ${formatSpan(delta)}`, long: `比截止时间晚 ${formatSpan(delta)}完成` };
  }
  const left = project.deadline - now;
  if (left < 0) return { tone: 'overdue', short: `已过期 ${formatSpan(left)}`, long: `已经过了截止时间 ${formatSpan(left)}` };
  return { tone: left <= 48 * HOUR ? 'soon' : 'normal', short: formatSpan(left), long: `距截止还有 ${formatSpan(left)}` };
}

/** 截止时间的统一标记。全站只有这一种写法，一眼就能认出来。 */
export function DdlFlag({ tone = 'normal' }: { tone?: DeadlineTone }) {
  return <span className={`ddl-flag ${tone}`}>DDL</span>;
}

/** 可以选的项目：进行中的，加上当前已经选中的那个（即使它已完成或归档）。 */
export function selectableProjects(db: Database, currentId: ID | null): Project[] {
  const list = activeProjects(db);
  const current = currentId ? db.projects[currentId] : null;
  return current && !list.includes(current) ? [...list, current] : list;
}

export const projectOptionLabel = (p: Project) => `${p.name}${p.archivedAt !== null ? '（已归档）' : isDone(p) ? '（已完成）' : ''}`;

/** 「不属于项目 / 某个项目」的下拉选择。 */
export function ProjectSelect(props: { db: Database; value: ID | null; onChange: (id: ID | null) => void; ariaLabel?: string }) {
  return (
    <select className="input" value={props.value ?? ''} aria-label={props.ariaLabel} onChange={(e) => props.onChange(e.target.value || null)}>
      <option value="">不属于项目</option>
      {selectableProjects(props.db, props.value).map((p) => (
        <option key={p.id} value={p.id}>
          {projectOptionLabel(p)}
        </option>
      ))}
    </select>
  );
}
