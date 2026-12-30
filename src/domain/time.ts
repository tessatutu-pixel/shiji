/** 时间工具：全部基于设备本地时区，纯函数。 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const pad = (n: number) => String(n).padStart(2, '0');

export const floorToMinute = (t: number) => Math.floor(t / MINUTE) * MINUTE;

export function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 按日历加减天数（而不是加减 24 小时），夏令时切换日也正确。 */
export function addDays(t: number, n: number): number {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/** 周一为一周的开始。 */
export function startOfWeek(t: number): number {
  const d = new Date(startOfDay(t));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export function startOfMonth(t: number): number {
  const d = new Date(startOfDay(t));
  d.setDate(1);
  return d.getTime();
}

/** 入参应为某月 1 日，避免月末溢出。 */
export function addMonths(t: number, n: number): number {
  const d = new Date(t);
  d.setMonth(d.getMonth() + n);
  return d.getTime();
}

export function startOfYear(t: number): number {
  const d = new Date(startOfDay(t));
  d.setMonth(0, 1);
  return d.getTime();
}

export function atClock(dayStart: number, hour: number, minute = 0): number {
  const d = new Date(dayStart);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

export function isSameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

// ---------- 格式化 ----------

export function formatClock(t: number): string {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 「1 小时 40 分」「40 分钟」「2 小时」。 */
export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 1) return '不到 1 分钟';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h && m) return `${h} 小时 ${m} 分`;
  if (h) return `${h} 小时`;
  return `${m} 分钟`;
}

/** 紧凑写法，用于图表和窄列：「1时40分」「40分」「0分」。 */
export function formatDurationCompact(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h && m) return `${h}时${m}分`;
  if (h) return `${h}时`;
  return `${m}分`;
}

/** 以小时为单位的最短写法，用于表格里的窄格子：「2h」「1.5h」「2:20」，没有时间时为空串。 */
export function formatHours(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes <= 0) return '';
  if (minutes % 30 === 0) return `${minutes / 60}h`;
  return `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`;
}

/** 一段间隔有多长，用于「距截止还有多久」：「3 天」「1 天 5 小时」「5 小时 20 分」「40 分钟」。 */
export function formatSpan(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / MINUTE);
  const d = Math.floor(minutes / (24 * 60));
  const h = Math.floor((minutes % (24 * 60)) / 60);
  const m = minutes % 60;
  if (d >= 2) return `${d} 天`;
  if (d === 1) return h ? `1 天 ${h} 小时` : '1 天';
  if (h) return m && h < 6 ? `${h} 小时 ${m} 分` : `${h} 小时`;
  return `${Math.max(1, m)} 分钟`;
}

/** 带符号的时长差：「+15 分钟」「−1 小时 5 分」「一致」。 */
export function formatDelta(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  if (minutes === 0) return '一致';
  return `${minutes > 0 ? '+' : '−'}${formatDuration(Math.abs(minutes) * MINUTE)}`;
}

export function formatDay(t: number): string {
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`;
}

export function formatDayShort(t: number): string {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatMonth(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

export function weekdayName(t: number): string {
  return WEEKDAYS[new Date(t).getDay()];
}

/** 今天 / 昨天 / 明天 / 前天 / 后天，其余返回空串。 */
export function relativeDayName(t: number, now: number): string {
  const diff = Math.round((startOfDay(t) - startOfDay(now)) / DAY);
  return ({ '-2': '前天', '-1': '昨天', '0': '今天', '1': '明天', '2': '后天' } as Record<string, string>)[String(diff)] ?? '';
}

/** 带日期的时刻；与参照日同一天时只显示时钟。 */
export function formatMoment(t: number, referenceDay?: number): string {
  if (referenceDay !== undefined && isSameDay(t, referenceDay)) return formatClock(t);
  return `${formatDayShort(t)} ${formatClock(t)}`;
}

export function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------- 表单输入互转 ----------

/** <input type="datetime-local"> 的值。 */
export function toLocalInput(t: number): string {
  return `${dayKey(t)}T${formatClock(t)}`;
}

export function fromLocalInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0).getTime();
}

/** <input type="date"> 的值 → 当天 00:00。 */
export function fromDateInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0).getTime();
}

/** <input type="time"> 的值 + 某一天 → 时间戳。 */
export function fromTimeInput(dayStart: number, value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!m) return null;
  return atClock(dayStart, +m[1], +m[2]);
}
