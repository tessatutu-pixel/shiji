/**
 * 起止时间的编辑，补记和活动详情共用。
 * 除了直接改钟点，还可以：前后 10 分钟步进、一键接到上一段的结束 / 下一段的开始 / 此刻、选常用时长。
 * 结束的钟点不晚于开始时算作次日，所以跨零点的活动（比如睡觉）不用另外选日期。
 */

import { neighborEdges, setEndClock, setStartClock, stepTime } from '../domain/backfill';
import { HOUR, MINUTE, atClock, dayKey, floorToMinute, formatClock, formatDay, formatDuration, formatMoment, fromDateInput, relativeDayName, startOfDay } from '../domain/time';
import type { Database, ID } from '../domain/types';

export interface TimeRange {
  /** null 表示开始时间未知。 */
  start: number | null;
  end: number;
}

const DURATIONS = [10, 20, 30, 45, 60, 90, 120, 180];

const parseClock = (value: string): [number, number] | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(value);
  return m ? [+m[1], +m[2]] : null;
};

function Stepper(props: { label: string; value: number; onClock: (hour: number, minute: number) => void; onStep: (dir: 1 | -1) => void; canStepBack?: boolean }) {
  return (
    <span className="time-step">
      <button type="button" onClick={() => props.onStep(-1)} disabled={props.canStepBack === false} aria-label={`${props.label}提前 10 分钟`}>
        −10
      </button>
      <input
        type="time"
        className="input"
        aria-label={`${props.label}时间`}
        value={formatClock(props.value)}
        onChange={(e) => {
          const clock = parseClock(e.target.value);
          if (clock) props.onClock(clock[0], clock[1]);
        }}
      />
      <button type="button" onClick={() => props.onStep(1)} aria-label={`${props.label}推后 10 分钟`}>
        +10
      </button>
    </span>
  );
}

export function TimeRangeEditor(props: {
  db: Database;
  value: TimeRange;
  onChange: (next: TimeRange) => void;
  now: number;
  /** 编辑已有活动时传入，找相邻活动时跳过它自己。 */
  excludeId?: ID;
  /** 是否提供常用时长（以开始为准改结束）。编辑从消息生成的活动时结束更可信，不提供。 */
  durations?: boolean;
}) {
  const { db, value, onChange, now } = props;
  const { start, end } = value;
  const day = startOfDay(start ?? end);
  const relative = relativeDayName(day, now);
  const { prevEnd, nextStart } = neighborEdges(db, start, end, props.excludeId);
  const current = floorToMinute(now);

  // 「到现在」只在此刻确实接得上时出现：在开始之后，且中间没有隔着别的活动
  const canEndNow = current > (start ?? end - MINUTE) && current - (start ?? end) <= 18 * HOUR && (nextStart === null || current <= nextStart);

  const moveDay = (picked: number) => {
    if (start === null) {
      const d = new Date(end);
      return onChange({ start: null, end: atClock(picked, d.getHours(), d.getMinutes()) });
    }
    const d = new Date(start);
    const nextStartTime = atClock(picked, d.getHours(), d.getMinutes());
    onChange({ start: nextStartTime, end: nextStartTime + (end - start) });
  };

  return (
    <div className="time-editor">
      <div className="time-row">
        <span className="time-label">日期</span>
        <span className="chip time-date num">
          {relative ? `${relative} · ` : ''}
          {formatDay(day)}
          <input
            type="date"
            aria-label="选择日期"
            value={dayKey(day)}
            onChange={(e) => {
              const picked = fromDateInput(e.target.value);
              if (picked !== null) moveDay(picked);
            }}
          />
        </span>
      </div>

      <div className="time-row">
        <span className="time-label">开始</span>
        {start === null ? (
          <button type="button" className="chip dashed" onClick={() => onChange({ start: end - 30 * MINUTE, end })}>
            未知 · 补充
          </button>
        ) : (
          <Stepper
            label="开始"
            value={start}
            onClock={(h, m) => onChange(setStartClock({ start, end }, h, m))}
            onStep={(dir) => {
              const next = stepTime(start, dir);
              // 步进到不早于结束时，保持时长整体后移
              onChange(next < end ? { start: next, end } : { start: next, end: next + (end - start) });
            }}
          />
        )}
        {prevEnd !== null && (
          <button type="button" className="chip" aria-pressed={start === prevEnd} onClick={() => onChange({ start: prevEnd, end })}>
            接上一段 {formatMoment(prevEnd, day)}
          </button>
        )}
      </div>

      <div className="time-row">
        <span className="time-label">结束</span>
        <Stepper
          label="结束"
          value={end}
          canStepBack={start === null || stepTime(end, -1) > start}
          onClock={(h, m) => onChange({ start, end: start === null ? atClock(startOfDay(end), h, m) : setEndClock(start, h, m) })}
          onStep={(dir) => {
            const next = stepTime(end, dir);
            if (start === null || next > start) onChange({ start, end: next });
          }}
        />
        {nextStart !== null && (start === null || nextStart > start) && (
          <button type="button" className="chip" aria-pressed={end === nextStart} onClick={() => onChange({ start, end: nextStart })}>
            到下一段 {formatMoment(nextStart, day)}
          </button>
        )}
        {canEndNow && (
          <button type="button" className="chip" aria-pressed={end === current} onClick={() => onChange({ start, end: current })}>
            到现在
          </button>
        )}
      </div>

      {start !== null && (
        <div className="time-row">
          <span className="time-label">时长</span>
          <span className="num">
            {formatDuration(end - start)}
            {startOfDay(end) !== day && '（到次日）'}
          </span>
        </div>
      )}
      {start !== null && props.durations !== false && (
        <div className="chips" role="group" aria-label="常用时长">
          {DURATIONS.map((m) => (
            <button key={m} type="button" className="chip" aria-pressed={end - start === m * MINUTE} onClick={() => onChange({ start, end: start + m * MINUTE })}>
              {formatDuration(m * MINUTE)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
