/**
 * 从消息原文中识别用户「明确写出」的开始时间、结束时间和时长。
 *
 * 这是确定性的规则解析，不依赖任何 AI 服务，且刻意保守：
 * 只认位置和写法都很明确的表达，拿不准的一律不解析，交给默认推算规则。
 *
 * 认得的写法：
 *  - 时间段：「12:00-12:40 吃饭」「从9点到11点开会」「下午3点半~5点」
 *  - 单个时间：消息开头或结尾的时刻视为结束时间（记录发生在做完之后）；
 *    「从9点…」「9点开始…」视为开始时间；「…到3点」「3点结束」视为结束时间
 *  - 时长：「40分钟」「1.5小时」「一个半小时」「2小时30分」「1h30m」
 */

import { DAY, MINUTE, HOUR, startOfDay } from './time';

export interface ParsedMessage {
  /** 去掉首尾时间表达后的活动名称；若去完为空则保留原文。 */
  name: string;
  start?: number;
  end?: number;
  durationMs?: number;
}

/** 允许写出的时刻略晚于发送时间（提前几分钟记一笔），超过则认为指的是前一天。 */
const FUTURE_TOLERANCE = 10 * MINUTE;

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_NUM = '[零〇一二两三四五六七八九十]{1,3}';

/** 阿拉伯数字、「半」或 0–99 的中文数字。 */
export function parseNumber(s: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (s === '半') return 0.5;
  if (s.length === 1 && s in CN_DIGIT) return CN_DIGIT[s];
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
  return null;
}

// ---------- 时刻 ----------

interface TimeToken {
  index: number;
  end: number;
  /** 候选小时（24 小时制）。「3点」没有上下午修饰时有两个候选。 */
  hours: number[];
  minute: number;
  yesterday: boolean;
  /** 是否为「12:40」这样的冒号写法。 */
  colon: boolean;
}

const PERIODS = '凌晨|清晨|早上|早晨|上午|今早|中午|下午|傍晚|晚上|夜里|今晚|昨晚';

// 分组：1 昨天 · 2 时段 · 3,4 HH:MM · 5 X点 · 6 半 · 7 一刻 · 8 三刻 · 9 N分 · 10 两位数字 · 11 中文N分
const TIME_RE = new RegExp(
  `(昨天)?\\s*(${PERIODS})?\\s*` +
    `(?:(\\d{1,2})[:：](\\d{2})(?!\\d)` +
    `|(\\d{1,2}|${CN_NUM})\\s*点(?:钟|(半)|(一刻)|(三刻)|(\\d{1,2})分|(\\d{2})(?!\\d)|(${CN_NUM})分)?)`,
  'g',
);

function candidateHours(period: string | undefined, h: number, colon: boolean): number[] | null {
  if (h > 24) return null;
  if (h === 24) h = 0;
  switch (period) {
    case '凌晨':
    case '清晨':
      return [h === 12 ? 0 : h];
    case '早上':
    case '早晨':
    case '上午':
    case '今早':
      return [h];
    case '中午':
      return [h <= 2 ? h + 12 : h];
    case '下午':
    case '傍晚':
      return [h < 12 ? h + 12 : h];
    case '晚上':
    case '夜里':
    case '今晚':
    case '昨晚':
      return [h === 12 ? 0 : h >= 5 && h < 12 ? h + 12 : h];
    default:
      // 冒号写法按 24 小时制字面理解；「X点」不带修饰时上下午都有可能。
      if (colon || h >= 13 || h === 0) return [h];
      return [h % 12, (h % 12) + 12];
  }
}

function findTimeTokens(text: string): TimeToken[] {
  const tokens: TimeToken[] = [];
  TIME_RE.lastIndex = 0;
  for (let m = TIME_RE.exec(text); m; m = TIME_RE.exec(text)) {
    const lead = m[0].length - m[0].trimStart().length;
    const index = m.index + lead;
    const end = m.index + m[0].length;
    const hasPrefix = Boolean(m[1] || m[2]);
    const colon = m[3] !== undefined;
    const hourText = colon ? m[3] : m[5];
    const hasMinutePart = Boolean(m[6] || m[7] || m[8] || m[9] || m[10] || m[11]);

    // 紧贴在数字、小数点、冒号或「第」之后的不是时刻（如「第3点」「1.5点」）。
    if (!hasPrefix && index > 0 && /[\d.:：第]/.test(text[index - 1])) continue;
    // 中文数字小时极易与「一点」「两点」这类日常说法混淆，必须带时段或分钟才认。
    if (!colon && !/^\d/.test(hourText) && !hasPrefix && !hasMinutePart) continue;

    const hour = parseNumber(hourText);
    if (hour === null) continue;
    let minute = 0;
    if (colon) minute = Number(m[4]);
    else if (m[6]) minute = 30;
    else if (m[7]) minute = 15;
    else if (m[8]) minute = 45;
    else if (m[9] ?? m[10] ?? m[11]) minute = parseNumber((m[9] ?? m[10] ?? m[11])!) ?? -1;
    if (minute < 0 || minute > 59) continue;

    const hours = candidateHours(m[2], hour, colon);
    if (!hours || hours.some((h) => h > 23)) continue;
    tokens.push({ index, end, hours, minute, colon, yesterday: m[1] !== undefined || (m[2] === '昨晚' && hours[0] >= 12) });
  }
  return tokens;
}

function clockOn(dayStart: number, hour: number, minute: number): number {
  const d = new Date(dayStart);
  d.setHours(hour, minute, 0, 0);
  return d.getTime();
}

/**
 * 把时刻落到具体日期上：取不晚于 limit 的最近一个候选。
 * @param strict 为 true 时要求严格早于 limit。
 */
function resolve(token: TimeToken, sentAt: number, limit: number, strict: boolean): number | null {
  const today = startOfDay(sentAt);
  const days = token.yesterday ? [today - DAY] : [today, startOfDay(today - 1), startOfDay(limit)];
  let best: number | null = null;
  for (const day of days) {
    for (const hour of token.hours) {
      const t = clockOn(startOfDay(day), hour, token.minute);
      if (strict ? t >= limit : t > limit) continue;
      if (best === null || t > best) best = t;
    }
  }
  // 最多回溯到前一天，再早就不认了。
  return best !== null && limit - best <= 2 * DAY ? best : null;
}

// ---------- 时长 ----------

interface DurationToken {
  index: number;
  end: number;
  ms: number;
}

// 分组：1 小时数 · 2 个/个半 · 3 半（X小时半）· 4 小时后的分钟数 · 5 单独的分钟数
const DURATION_RE = new RegExp(
  `(\\d+(?:\\.\\d+)?|${CN_NUM}|半)\\s*(个半|个)?\\s*(?:小时|钟头|hours?(?![a-z])|hrs?(?![a-z])|h(?![a-z]))` +
    `(?:(半)|\\s*(\\d{1,2}|${CN_NUM})(?:\\s*(?:分钟|分|mins?(?![a-z])|m(?![a-z]))|(?=$|[\\s，,。.!！])))?` +
    `|(\\d{1,3}|${CN_NUM})\\s*(?:分钟|mins?(?![a-z]))`,
  'gi',
);

function findDurations(text: string): DurationToken[] {
  const tokens: DurationToken[] = [];
  DURATION_RE.lastIndex = 0;
  for (let m = DURATION_RE.exec(text); m; m = DURATION_RE.exec(text)) {
    const index = m.index;
    const end = index + m[0].length;
    if (index > 0 && /[\d.:：]/.test(text[index - 1])) continue;
    // 「20分钟后开会」「还有半小时下班」说的不是这项活动花了多久。
    if (/^\s*(?:之?后|之?前|以后|以前|以内|内)/.test(text.slice(end))) continue;
    if (/(?:还有|再过|还剩|每天|每次|每|提前了?|推迟了?|晚了|早了|迟到了?)\s*$/.test(text.slice(0, index))) continue;

    let ms: number;
    if (m[5] !== undefined) {
      const minutes = parseNumber(m[5]);
      if (minutes === null) continue;
      ms = minutes * MINUTE;
    } else {
      const hours = parseNumber(m[1]);
      if (hours === null) continue;
      const extraHalf = m[2] === '个半' || m[3] ? 0.5 : 0;
      const minutes = m[4] !== undefined ? parseNumber(m[4]) : 0;
      if (minutes === null || minutes > 59) continue;
      ms = (hours + extraHalf) * HOUR + minutes * MINUTE;
    }
    if (ms <= 0 || ms > DAY) continue;
    tokens.push({ index, end, ms: Math.round(ms / MINUTE) * MINUTE });
  }
  return tokens;
}

// ---------- 名称清理 ----------

type Span = [number, number];

const EDGE_CHAR = /[\s，,。:：;；、\-—–~～]/;

/** 只去掉贴着首尾的时间表达，句子中间的保持原样。 */
function cleanName(text: string, spans: Span[]): string {
  let s = 0;
  let e = text.length;
  let stripped = false;
  for (let changed = true; changed; ) {
    changed = false;
    if (stripped) {
      while (s < e && EDGE_CHAR.test(text[s])) s++;
      while (e > s && EDGE_CHAR.test(text[e - 1])) e--;
    }
    for (const [a, b] of spans) {
      if (s >= e) break;
      if (a < b && a <= s && b > s) {
        s = Math.min(b, e);
        changed = stripped = true;
      } else if (a < b && b >= e && a < e && a >= s) {
        e = Math.max(a, s);
        changed = stripped = true;
      }
    }
  }
  return stripped ? text.slice(s, e) : text;
}

function extend(text: string, [a, b]: Span, left: RegExp, right: RegExp): Span {
  const l = left.exec(text.slice(0, a));
  const r = right.exec(text.slice(b));
  return [l ? a - l[0].length : a, r ? b + r[0].length : b];
}

const TIME_LEFT = /(?:从|一直到|直到|到|至)\s*$/;
const TIME_RIGHT = /^\s*(?:开始|结束|为止)/;
const DURATION_LEFT = /(?:一共|总共|共|花了|用了|花|用|持续了?|大概|大约|约)\s*$/;
const NOTHING = /^(?!)/;

// ---------- 入口 ----------

export function parseMessage(text: string, sentAt: number): ParsedMessage {
  const raw = text.trim();
  const tokens = findTimeTokens(raw);
  const spans: Span[] = [];
  let start: number | undefined;
  let end: number | undefined;
  let durationMs: number | undefined;

  // 1. 时间段：两个时刻之间只隔着一个连接符。
  for (let i = 0; i + 1 < tokens.length && start === undefined; i++) {
    const a = tokens[i];
    const b = tokens[i + 1];
    if (!/^\s*(?:-|—|–|~|～|到|至)\s*$/.test(raw.slice(a.end, b.index))) continue;
    const e = resolve(b, sentAt, sentAt + FUTURE_TOLERANCE, false);
    if (e === null) continue;
    const s = resolve(a, sentAt, e, true);
    if (s === null) continue;
    start = s;
    end = e;
    spans.push(extend(raw, [a.index, b.end], /从\s*$/, TIME_RIGHT));
  }

  // 2. 单个时刻：必须能从位置或关键词判断它是开始还是结束。
  if (start === undefined) {
    let startToken: TimeToken | undefined;
    let endToken: TimeToken | undefined;
    for (const t of tokens) {
      const before = raw.slice(0, t.index);
      const after = raw.slice(t.end);
      const isStart = /从\s*$/.test(before) || /^\s*开始/.test(after);
      // 开头的时刻：冒号写法（「12:40吃完饭了」）本身就像时间戳；「X点」则要求与正文隔开，
      // 否则像「2点睡的」这种自然语句无法判断说的是开始还是结束。
      const leading =
        before.trim() === '' &&
        (t.colon ? !/^\s*(?:的|多|来|几|前|后|以|之|左右的)/.test(after) : /^(?:[\s，,：:]|$)/.test(after));
      const trailing = /^[\s。.!！]*$/.test(after) && /[\s，,]$/.test(before);
      const isEnd = /到\s*$/.test(before) || /^\s*(?:结束|为止)/.test(after) || leading || trailing;
      if (isStart && !startToken) startToken = t;
      else if (!isStart && isEnd && !endToken) endToken = t;
    }
    if (endToken) {
      const e = resolve(endToken, sentAt, sentAt + FUTURE_TOLERANCE, false);
      if (e !== null) {
        end = e;
        spans.push(extend(raw, [endToken.index, endToken.end], TIME_LEFT, TIME_RIGHT));
      }
    }
    if (startToken) {
      const s = resolve(startToken, sentAt, end ?? sentAt, true);
      if (s !== null) {
        start = s;
        spans.push(extend(raw, [startToken.index, startToken.end], TIME_LEFT, TIME_RIGHT));
      }
    }
  }

  // 3. 时长：只在恰好出现一个、且尚未得到完整时间段时采用。
  const durations = findDurations(raw).filter((d) => !tokens.some((t) => d.index < t.end && t.index < d.end));
  if (durations.length === 1 && !(start !== undefined && end !== undefined)) {
    const d = durations[0];
    // 已知开始时间时，「开始 + 时长」不能落到未来。
    if (start === undefined || start + d.ms <= sentAt + FUTURE_TOLERANCE) {
      durationMs = d.ms;
      spans.push(extend(raw, [d.index, d.end], DURATION_LEFT, NOTHING));
    }
  }

  const name = cleanName(raw, spans) || raw;
  return { name, start, end, durationMs };
}
