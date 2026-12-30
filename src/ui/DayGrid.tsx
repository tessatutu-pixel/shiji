/**
 * 纵向时间轴：一天 24 小时等比例铺开，可并排多列（如「原始计划 | 实际」），
 * 各列共用同一时间尺度。没有记录的时间自然留白。
 */

import { useLayoutEffect, useRef } from 'react';
import { DAY, HOUR, MINUTE, addDays } from '../domain/time';

export interface GridBlock {
  id: string;
  /** null 表示开始时间未知。 */
  start: number | null;
  end: number;
  title: string;
  meta?: string;
  tone: 'basic' | 'extended' | 'none';
  kind?: 'actual' | 'plan' | 'ghost';
  dimmed?: boolean;
  onClick?: () => void;
}

export interface GridColumn {
  key: string;
  label?: string;
  blocks: GridBlock[];
  /** 点击空白处，参数为点击位置对应的时刻（取整到 5 分钟）。 */
  onEmptyClick?: (time: number) => void;
}

const HOUR_HEIGHT = 56;
const MIN_HEIGHT = 18;
/** 开始时间未知的活动，在结束时刻上方画一小段示意。 */
const UNKNOWN_STUB = 26;

interface Placed {
  block: GridBlock;
  top: number;
  height: number;
  lane: number;
  lanes: number;
}

function place(blocks: GridBlock[], dayStart: number): Placed[] {
  const dayEnd = addDays(dayStart, 1);
  const px = (t: number) => ((t - dayStart) / HOUR) * HOUR_HEIGHT;
  const items: Placed[] = [];

  for (const block of blocks) {
    if (block.start === null) {
      if (block.end <= dayStart || block.end > dayEnd) continue;
      const bottom = px(block.end);
      const top = Math.max(0, bottom - UNKNOWN_STUB);
      items.push({ block, top, height: Math.max(MIN_HEIGHT, bottom - top - 1), lane: 0, lanes: 1 });
      continue;
    }
    const s = Math.max(block.start, dayStart);
    const e = Math.min(block.end, dayEnd);
    if (e < s || block.end < dayStart || block.start >= dayEnd) continue;
    if (e === s && block.start !== block.end) continue;
    items.push({ block, top: px(s), height: Math.max(MIN_HEIGHT, px(e) - px(s) - 1), lane: 0, lanes: 1 });
  }

  // 视觉上重叠的块并排显示（很短的活动有最小高度，也按视觉范围判断）。
  items.sort((a, b) => a.top - b.top || b.height - a.height);
  let cluster: Placed[] = [];
  let clusterBottom = -Infinity;
  const laneEnds: number[] = [];
  const flush = () => {
    for (const it of cluster) it.lanes = laneEnds.length;
    cluster = [];
    laneEnds.length = 0;
  };
  for (const it of items) {
    if (it.top >= clusterBottom - 0.5) flush();
    let lane = laneEnds.findIndex((end) => end <= it.top + 0.5);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = it.top + it.height;
    it.lane = lane;
    cluster.push(it);
    clusterBottom = Math.max(clusterBottom, it.top + it.height);
  }
  flush();
  return items;
}

export function DayGrid(props: { dayStart: number; columns: GridColumn[]; now: number }) {
  const { dayStart, columns, now } = props;
  const root = useRef<HTMLDivElement>(null);
  const height = 24 * HOUR_HEIGHT;
  const showNow = now >= dayStart && now < dayStart + DAY;
  const nowTop = ((now - dayStart) / HOUR) * HOUR_HEIGHT;

  // 换日期时，把当天最早开始的一条内容（没有则是此刻或早上 8 点）滚到视野上方。
  // 从前一天延续过来的活动（比如睡觉）以它的结束时刻为准，免得一打开全是半夜。
  const firstStart = Math.min(
    ...columns
      .flatMap((c) => c.blocks.map((b) => (b.start !== null && b.start >= dayStart ? b.start : b.end - 30 * MINUTE)))
      .filter((t) => t >= dayStart - HOUR && t < dayStart + DAY),
  );
  const focus = Number.isFinite(firstStart) ? firstStart : showNow ? now - HOUR : dayStart + 8 * HOUR;
  const focusRef = useRef(focus);
  focusRef.current = focus;
  useLayoutEffect(() => {
    const scroller = root.current?.closest('.page-body');
    if (scroller) scroller.scrollTop = Math.max(0, ((focusRef.current - dayStart) / HOUR) * HOUR_HEIGHT - 16);
  }, [dayStart]);

  return (
    <div className="grid-wrap" ref={root}>
      {columns.some((c) => c.label) && (
        <div className="grid-headers">
          {columns.map((c) => (
            <div key={c.key} className="grid-header">
              {c.label}
            </div>
          ))}
        </div>
      )}
      <div className="grid" style={{ height }}>
        <div className="grid-hours" aria-hidden="true">
          {Array.from({ length: 25 }, (_, h) => (
            <span key={h} className="grid-hour" style={{ top: h * HOUR_HEIGHT }}>
              {String(h).padStart(2, '0')}:00
            </span>
          ))}
        </div>
        <div className="grid-lines" style={{ backgroundSize: `100% ${HOUR_HEIGHT}px` }} aria-hidden="true" />
        {columns.map((col) => (
          <div
            key={col.key}
            className={`grid-col${col.onEmptyClick ? ' clickable' : ''}`}
            onClick={(e) => {
              if (!col.onEmptyClick || e.target !== e.currentTarget) return;
              const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
              const minutes = Math.round(((y / HOUR_HEIGHT) * 60) / 5) * 5;
              col.onEmptyClick(dayStart + Math.max(0, Math.min(24 * 60 - 5, minutes)) * MINUTE);
            }}
          >
            {place(col.blocks, dayStart).map(({ block, top, height: h, lane, lanes }) => {
              const classes = ['block', block.tone];
              if (block.kind === 'plan') classes.push('plan');
              if (block.kind === 'ghost') classes.push('plan', 'ghost');
              if (block.start === null) classes.push('unknown-start');
              if (block.dimmed) classes.push('dimmed');
              if (h < 34) classes.push('compact');
              return (
                <button
                  key={block.id}
                  type="button"
                  className={classes.join(' ')}
                  style={{
                    top,
                    height: h,
                    left: `calc(${(lane / lanes) * 100}% + ${lane ? 2 : 0}px)`,
                    width: `calc(${100 / lanes}% - ${lanes > 1 ? 2 : 0}px)`,
                  }}
                  onClick={block.onClick}
                  aria-label={`${block.title}${block.meta ? `，${block.meta}` : ''}`}
                >
                  <span className="block-title">{block.title}</span>
                  {h >= 34 && block.meta && <span className="block-meta">{block.meta}</span>}
                </button>
              );
            })}
          </div>
        ))}
        {showNow && <div className="grid-now" style={{ top: nowTop }} aria-hidden="true" />}
      </div>
    </div>
  );
}
