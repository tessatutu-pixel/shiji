/**
 * 纵向时间轴：一天 24 小时等比例铺开，可并排多列（如「原始计划 | 实际」），
 * 各列共用同一时间尺度。没有记录的时间自然留白。
 *
 * 手势（以 10 分钟为一格，靠近别的块的边界或此刻时贴上去）：
 *  - 触屏：长按空白处再上下滑，划出一段时间；长按一个块把它提起来整体拖动，
 *    松手后保持选中，露出上下两个把手，拖把手改开始 / 结束；轻点和滑动滚屏照旧。
 *  - 鼠标：按住直接拖，不用长按；块的上下边缘可以拉伸。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { STEP, snapMove, snapTime } from '../domain/backfill';
import { DAY, HOUR, MINUTE, addDays, floorToMinute, formatClock, formatDuration } from '../domain/time';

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
  /** 提供后这个块可以拖动、拉伸；松手且时间确有变化时调用。开始未知的块只会改结束时间。 */
  onMove?: (start: number | null, end: number) => void;
}

export interface GridColumn {
  key: string;
  label?: string;
  blocks: GridBlock[];
  /** 点击空白处，参数为点击位置对应的时刻（取整到 10 分钟）。 */
  onEmptyClick?: (time: number) => void;
  /** 在空白处划出一段时间，松手时调用。 */
  onCreate?: (start: number, end: number) => void;
  /** 长按后没有滑动就松手时用的时长，默认半小时。 */
  createDefaultMs?: number;
}

const HOUR_HEIGHT = 56;
const MIN_HEIGHT = 18;
/** 开始时间未知的活动，在结束时刻上方画一小段示意。 */
const UNKNOWN_STUB = 26;

const LONG_PRESS_MS = 380;
/** 长按计时期间手指挪动超过这么多，就当作是在滚屏。 */
const TOUCH_SLOP = 9;
const MOUSE_SLOP = 4;
/** 拖到离可视区域上下边缘这么近时自动滚动。 */
const SCROLL_ZONE = 56;
const SCROLL_SPEED = 12;

const px = (t: number, dayStart: number) => ((t - dayStart) / HOUR) * HOUR_HEIGHT;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

interface Placed {
  block: GridBlock;
  top: number;
  height: number;
  lane: number;
  lanes: number;
}

function place(blocks: GridBlock[], dayStart: number): Placed[] {
  const dayEnd = addDays(dayStart, 1);
  const items: Placed[] = [];

  for (const block of blocks) {
    if (block.start === null) {
      if (block.end <= dayStart || block.end > dayEnd) continue;
      const bottom = px(block.end, dayStart);
      const top = Math.max(0, bottom - UNKNOWN_STUB);
      items.push({ block, top, height: Math.max(MIN_HEIGHT, bottom - top - 1), lane: 0, lanes: 1 });
      continue;
    }
    const s = Math.max(block.start, dayStart);
    const e = Math.min(block.end, dayEnd);
    if (e < s || block.end < dayStart || block.start >= dayEnd) continue;
    if (e === s && block.start !== block.end) continue;
    items.push({ block, top: px(s, dayStart), height: Math.max(MIN_HEIGHT, px(e, dayStart) - px(s, dayStart) - 1), lane: 0, lanes: 1 });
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

// ---------- 拖动 ----------

type DragKind = 'create' | 'move' | 'start' | 'end';

/** 拖动过程中要画出来的东西。 */
interface DragView {
  kind: DragKind;
  col: string;
  /** 被拖的块；划新时间段时为 null。 */
  blockId: string | null;
  start: number | null;
  end: number;
  /** 划新时间段：长按后还没有滑动。 */
  pristine: boolean;
}

type PressTarget = { type: 'empty' } | { type: 'block'; block: GridBlock } | { type: 'handle'; block: GridBlock; edge: 'start' | 'end' };

interface Press {
  source: 'touch' | 'mouse';
  touchId: number;
  x0: number;
  y0: number;
  y: number;
  col: GridColumn;
  colEl: HTMLElement;
  target: PressTarget;
  timer: number;
  drag: {
    kind: DragKind;
    /** 按下时手指所在的时刻。 */
    t0: number;
    /** 划新时间段时固定不动的那一头。 */
    anchor: number;
    edges: number[];
    moved: boolean;
    view: DragView;
  } | null;
  /** 松手或取消时解除这次按压挂上的监听。 */
  release: () => void;
}

const sameView = (a: DragView | null, b: DragView | null) =>
  a === b || (a !== null && b !== null && a.kind === b.kind && a.col === b.col && a.blockId === b.blockId && a.start === b.start && a.end === b.end && a.pristine === b.pristine);

function readout(view: DragView): string {
  if (view.kind === 'create' && view.pristine) return `${formatClock(view.start as number)} 起 · 上下滑动划出时长`;
  const range = `${view.start === null ? '?' : formatClock(view.start)} – ${formatClock(view.end)}`;
  return view.start === null ? range : `${range} · ${formatDuration(view.end - view.start)}`;
}

export function DayGrid(props: { dayStart: number; columns: GridColumn[]; now: number }) {
  const { dayStart, columns, now } = props;
  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const height = 24 * HOUR_HEIGHT;
  const dayEnd = dayStart + DAY;
  const showNow = now >= dayStart && now < dayEnd;
  const nowTop = px(now, dayStart);

  const [drag, setDrag] = useState<DragView | null>(null);
  const [selected, setSelected] = useState<{ col: string; id: string } | null>(null);

  // 手势监听只挂一次，通过 ref 读到最新的属性。
  const latest = useRef(props);
  latest.current = props;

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

  useEffect(() => {
    const gridEl = grid.current;
    if (!gridEl) return;
    let press: Press | null = null;
    let shown: DragView | null = null;
    let raf = 0;
    let swallowClick = false;
    let swallowTimer = 0;

    const show = (view: DragView | null) => {
      if (sameView(shown, view)) return;
      shown = view;
      setDrag(view);
    };

    const timeAt = (p: Press, clientY: number) => latest.current.dayStart + ((clientY - p.colEl.getBoundingClientRect().top) / HOUR_HEIGHT) * HOUR;

    /** 按当前手指位置算出拖动结果。 */
    const update = (p: Press) => {
      const d = p.drag;
      if (!d) return;
      const day = latest.current.dayStart;
      const end = day + DAY;
      const t = timeAt(p, p.y);
      const delta = t - d.t0;
      const still = Math.abs(delta) < STEP / 2;
      const view = { ...d.view };

      if (d.kind === 'create') {
        const cur = clamp(snapTime(clamp(t, day, end), day, d.edges), day, end);
        if (Math.abs(cur - d.anchor) >= STEP) d.moved = true;
        let s = Math.min(d.anchor, cur);
        let e = Math.max(d.anchor, cur);
        if (e - s < STEP) {
          if (cur < d.anchor) s = e - STEP;
          else e = s + STEP;
        }
        if (e > end) [s, e] = [end - STEP, end];
        if (s < day) [s, e] = [day, day + STEP];
        view.start = s;
        view.end = e;
        view.pristine = !d.moved;
      } else {
        const block = (p.target as { block: GridBlock }).block;
        if (d.kind === 'move' && block.start !== null) {
          const duration = block.end - block.start;
          const s = still ? block.start : snapMove(block.start + delta, duration, day, d.edges);
          // 不把块推得比原来更出格：本来就跨天的保持原样，其余留在当天之内
          view.start = clamp(s, Math.min(block.start, day), Math.max(block.end, end) - duration);
          view.end = view.start + duration;
        } else if (d.kind === 'start' && block.start !== null) {
          const s = still ? block.start : snapTime(block.start + delta, day, d.edges);
          view.start = clamp(s, day, Math.max(block.start, block.end - STEP));
        } else {
          // 拉结束时刻；开始未知的块整体拖动时也只改结束时刻
          const e = still ? block.end : snapTime(block.end + delta, day, d.edges);
          const lowest = block.start === null ? day + STEP : Math.min(block.end, block.start + STEP);
          view.end = clamp(e, lowest, Math.max(block.end, end));
        }
      }
      d.view = view;
      show(view);
    };

    const autoScroll = () => {
      raf = requestAnimationFrame(autoScroll);
      const p = press;
      const scroller = root.current?.closest('.page-body');
      if (!p?.drag || !scroller) return;
      const rect = scroller.getBoundingClientRect();
      let speed = 0;
      // 手指确实朝那个方向拖过去才滚，免得在边缘长按时自己滚起来
      if (p.y > rect.bottom - SCROLL_ZONE && p.y - p.y0 > 12) speed = Math.min(1, (p.y - (rect.bottom - SCROLL_ZONE)) / SCROLL_ZONE);
      else if (p.y < rect.top + SCROLL_ZONE && p.y0 - p.y > 12) speed = -Math.min(1, (rect.top + SCROLL_ZONE - p.y) / SCROLL_ZONE);
      if (speed === 0) return;
      const before = scroller.scrollTop;
      scroller.scrollTop = before + speed * SCROLL_SPEED;
      if (scroller.scrollTop !== before) update(p);
    };

    const begin = (p: Press, kind: DragKind) => {
      const { dayStart: day, now: current } = latest.current;
      const block = p.target.type === 'empty' ? null : p.target.block;
      const edges: number[] = [];
      for (const b of p.col.blocks) {
        if (b.id === block?.id) continue;
        if (b.start !== null) edges.push(b.start);
        edges.push(b.end);
      }
      if (current >= day && current < day + DAY) edges.push(floorToMinute(current));
      const t0 = timeAt(p, p.y0);
      const anchor = clamp(snapTime(t0, day, edges), day, day + DAY);
      p.drag = {
        kind,
        t0,
        anchor,
        edges,
        moved: false,
        view: { kind, col: p.col.key, blockId: block?.id ?? null, start: block ? block.start : anchor, end: block ? block.end : anchor + STEP, pristine: kind === 'create' },
      };
      update(p);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(autoScroll);
    };

    const finish = (commit: boolean) => {
      const p = press;
      if (!p) return;
      press = null;
      window.clearTimeout(p.timer);
      cancelAnimationFrame(raf);
      p.release();
      const d = p.drag;
      if (!d) return;
      show(null);
      if (!commit) return;
      const { start, end } = d.view;
      if (d.kind === 'create' && start !== null) {
        let to = end;
        if (!d.moved) {
          // 没有滑动：给一个默认时长，但不压到后面紧跟着的那一段上
          to = Math.min(start + (p.col.createDefaultMs ?? 30 * MINUTE), latest.current.dayStart + DAY);
          for (const e of d.edges) if (e >= start + STEP && e < to) to = e;
        }
        p.col.onCreate?.(start, to);
      } else if (p.target.type !== 'empty') {
        const block = p.target.block;
        if (start !== block.start || end !== block.end) block.onMove?.(start, end);
      }
    };

    /** 拖动结束后浏览器可能补发一次点击，吞掉它，免得又打开一个面板。 */
    const swallowNextClick = () => {
      swallowClick = true;
      window.clearTimeout(swallowTimer);
      swallowTimer = window.setTimeout(() => {
        swallowClick = false;
      }, 350);
    };

    const hitTest = (el: EventTarget | null): Pick<Press, 'col' | 'colEl' | 'target'> | null => {
      if (!(el instanceof Element)) return null;
      const colEl = el.closest<HTMLElement>('[data-col]');
      if (!colEl || !gridEl.contains(colEl)) return null;
      const col = latest.current.columns.find((c) => c.key === colEl.dataset.col);
      if (!col) return null;
      const handleEl = el.closest<HTMLElement>('[data-handle]');
      const blockEl = handleEl ?? el.closest<HTMLElement>('[data-block]');
      if (blockEl) {
        const block = col.blocks.find((b) => b.id === blockEl.dataset.block);
        if (!block?.onMove) return null;
        if (handleEl) return { col, colEl, target: { type: 'handle', block, edge: handleEl.dataset.handle === 'start' ? 'start' : 'end' } };
        return { col, colEl, target: { type: 'block', block } };
      }
      if (el !== colEl || !col.onCreate) return null;
      return { col, colEl, target: { type: 'empty' } };
    };

    // ----- 触屏 -----

    const touchOf = (list: TouchList, id: number) => Array.from(list).find((t) => t.identifier === id);

    const onTouchMove = (e: TouchEvent) => {
      const p = press;
      const touch = p && touchOf(e.touches, p.touchId);
      if (!p || !touch) return;
      p.y = touch.clientY;
      if (!p.drag) {
        // 长按还没成立就动了：是在滚屏，放手让浏览器去滚
        if (Math.hypot(touch.clientX - p.x0, touch.clientY - p.y0) > TOUCH_SLOP) finish(false);
        return;
      }
      if (e.cancelable) e.preventDefault();
      update(p);
    };

    const onTouchEnd = (e: TouchEvent) => {
      const p = press;
      if (!p || !touchOf(e.changedTouches, p.touchId)) return;
      if (p.drag) {
        if (e.cancelable) e.preventDefault();
        swallowNextClick();
      }
      finish(true);
    };

    const onTouchCancel = () => finish(false);

    const onTouchStart = (e: TouchEvent) => {
      // 第二根手指落下：放弃正在进行的拖动
      if (press) finish(false);
      if (e.touches.length !== 1) return;
      const hit = hitTest(e.target);
      const origin = e.target;
      if (!hit || !(origin instanceof Element)) return;
      const touch = e.changedTouches[0];
      // 之后的触摸事件只会发给按下时的那个元素；直接挂在它身上，即使它中途被移出页面也收得到
      origin.addEventListener('touchmove', onTouchMove as EventListener, { passive: false });
      origin.addEventListener('touchend', onTouchEnd as EventListener, { passive: false });
      origin.addEventListener('touchcancel', onTouchCancel);
      const p: Press = {
        source: 'touch',
        touchId: touch.identifier,
        x0: touch.clientX,
        y0: touch.clientY,
        y: touch.clientY,
        ...hit,
        timer: 0,
        drag: null,
        release: () => {
          origin.removeEventListener('touchmove', onTouchMove as EventListener);
          origin.removeEventListener('touchend', onTouchEnd as EventListener);
          origin.removeEventListener('touchcancel', onTouchCancel);
        },
      };
      press = p;
      if (hit.target.type === 'handle') return begin(p, hit.target.edge);
      p.timer = window.setTimeout(() => {
        if (press !== p) return;
        // 等待期间手指的细微挪动不算数，从长按成立的位置算起
        p.y0 = p.y;
        begin(p, hit.target.type === 'empty' ? 'create' : 'move');
        if (hit.target.type === 'block') setSelected({ col: hit.col.key, id: hit.target.block.id });
        try {
          navigator.vibrate?.(8);
        } catch {
          // 没有震动反馈也无妨
        }
      }, LONG_PRESS_MS);
    };

    // ----- 鼠标 / 触控笔 -----

    const onPointerMove = (e: PointerEvent) => {
      const p = press;
      if (!p || p.source !== 'mouse') return;
      p.y = e.clientY;
      if (!p.drag) {
        if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < MOUSE_SLOP) return;
        begin(p, p.target.type === 'empty' ? 'create' : 'move');
      }
      e.preventDefault();
      update(p);
    };

    const onPointerUp = () => {
      if (press?.source !== 'mouse') return;
      if (press.drag) swallowNextClick();
      finish(true);
    };

    const onPointerCancel = () => {
      if (press?.source === 'mouse') finish(false);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.button !== 0 || press) return;
      const hit = hitTest(e.target);
      if (!hit) return;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      const p: Press = {
        source: 'mouse',
        touchId: -1,
        x0: e.clientX,
        y0: e.clientY,
        y: e.clientY,
        ...hit,
        timer: 0,
        drag: null,
        release: () => {
          window.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('pointerup', onPointerUp);
          window.removeEventListener('pointercancel', onPointerCancel);
        },
      };
      press = p;
      if (hit.target.type === 'handle') {
        e.preventDefault();
        begin(p, hit.target.edge);
      }
    };

    const onClickCapture = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.stopPropagation();
      e.preventDefault();
    };

    // 安卓上长按会触发上下文菜单并打断触摸，拖动期间不要它
    const onContextMenu = (e: Event) => {
      if (press?.source === 'touch') e.preventDefault();
    };

    // iOS Safari：触摸开始之后才挂上的 touchmove 监听要想拦得住滚动，
    // 必须事先就存在一个非被动的 touchmove 监听。
    const noop = () => undefined;

    gridEl.addEventListener('touchstart', onTouchStart, { passive: true });
    gridEl.addEventListener('touchmove', noop, { passive: false });
    gridEl.addEventListener('pointerdown', onPointerDown);
    gridEl.addEventListener('click', onClickCapture, true);
    gridEl.addEventListener('contextmenu', onContextMenu);
    return () => {
      finish(false);
      window.clearTimeout(swallowTimer);
      gridEl.removeEventListener('touchstart', onTouchStart);
      gridEl.removeEventListener('touchmove', noop);
      gridEl.removeEventListener('pointerdown', onPointerDown);
      gridEl.removeEventListener('click', onClickCapture, true);
      gridEl.removeEventListener('contextmenu', onContextMenu);
    };
  }, []);

  // 选中的块：它不在了（被删、换了列）就当作没有选中。
  const selectedBlock = selected ? columns.find((c) => c.key === selected.col)?.blocks.find((b) => b.id === selected.id && b.onMove) : undefined;
  const hasSelection = selectedBlock !== undefined;

  // 选中后点别处取消选中；点在时间轴空白处只是取消，不顺手新建。
  useEffect(() => {
    if (!hasSelection) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[data-handle]')) return;
      setSelected(null);
      if (target && grid.current?.contains(target) && !target.closest('[data-block]')) {
        e.stopPropagation();
        e.preventDefault();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelected(null);
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [hasSelection]);

  return (
    <div className="grid-wrap" ref={root}>
      <div className="grid-readout" aria-hidden="true">
        {drag && <span className="num">{readout(drag)}</span>}
      </div>
      {columns.some((c) => c.label) && (
        <div className="grid-headers">
          {columns.map((c) => (
            <div key={c.key} className="grid-header">
              {c.label}
            </div>
          ))}
        </div>
      )}
      <div className={`grid${drag ? ' dragging' : ''}`} style={{ height }} ref={grid}>
        <div className="grid-hours" aria-hidden="true">
          {Array.from({ length: 25 }, (_, h) => (
            <span key={h} className="grid-hour" style={{ top: h * HOUR_HEIGHT }}>
              {String(h).padStart(2, '0')}:00
            </span>
          ))}
          {drag && drag.start !== null && drag.start >= dayStart && (
            <span className="grid-edge-label start" style={{ top: px(drag.start, dayStart) }}>
              {formatClock(drag.start)}
            </span>
          )}
          {drag && !drag.pristine && drag.end <= dayEnd && (
            <span className="grid-edge-label end" style={{ top: px(drag.end, dayStart) }}>
              {formatClock(drag.end)}
            </span>
          )}
        </div>
        <div className="grid-lines" style={{ backgroundSize: `100% ${HOUR_HEIGHT}px` }} aria-hidden="true" />
        {columns.map((col) => {
          const placed = place(col.blocks, dayStart);
          const colDrag = drag?.col === col.key ? drag : null;
          const dragged = colDrag?.blockId != null ? col.blocks.find((b) => b.id === colDrag.blockId) : undefined;

          // 正在拖的块浮在整列上，其余的块留在原位不重新排布，拖的时候不会跳来跳去。
          let preview: { top: number; height: number } | null = null;
          if (colDrag) {
            const bottom = px(Math.min(colDrag.end, dayEnd), dayStart);
            const top = colDrag.start === null ? Math.max(0, bottom - UNKNOWN_STUB) : px(Math.max(colDrag.start, dayStart), dayStart);
            preview = { top, height: Math.max(colDrag.kind === 'create' ? 3 : MIN_HEIGHT, bottom - top - 1) };
          }

          return (
            <div
              key={col.key}
              data-col={col.key}
              className={`grid-col${col.onEmptyClick ? ' clickable' : ''}`}
              onClick={(e) => {
                if (!col.onEmptyClick || e.target !== e.currentTarget) return;
                const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                const minutes = Math.round(((y / HOUR_HEIGHT) * 60) / 10) * 10;
                col.onEmptyClick(dayStart + Math.max(0, Math.min(24 * 60 - 10, minutes)) * MINUTE);
              }}
            >
              {placed.map(({ block, top, height: h, lane, lanes }) => {
                const classes = ['block', block.tone];
                if (block.kind === 'plan') classes.push('plan');
                if (block.kind === 'ghost') classes.push('plan', 'ghost');
                if (block.start === null) classes.push('unknown-start');
                if (block.dimmed) classes.push('dimmed');
                if (h < 34) classes.push('compact');
                if (block.onMove) classes.push('movable');
                if (dragged?.id === block.id) classes.push('lifted');
                else if (selectedBlock?.id === block.id && selected?.col === col.key) classes.push('selected');
                return (
                  <button
                    key={block.id}
                    type="button"
                    data-block={block.id}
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

              {/* 可拉伸的上下边缘：鼠标下是一条细边；触屏上只有选中的块才露出把手 */}
              {placed.flatMap(({ block, top, height: h, lane, lanes }) => {
                if (!block.onMove) return [];
                const isSelected = selectedBlock?.id === block.id && selected?.col === col.key;
                const floating = dragged?.id === block.id && preview !== null;
                const box = floating ? { top: preview!.top, height: preview!.height, lane: 0, lanes: 1 } : { top, height: h, lane, lanes };
                const edges: Array<'start' | 'end'> = [];
                if (block.start !== null && block.start >= dayStart) edges.push('start');
                if (block.end <= dayEnd) edges.push('end');
                return edges.map((edge) => {
                  const y = edge === 'start' ? box.top : box.top + box.height;
                  const style = isSelected
                    ? // 两个把手一右一左错开，短的块上也不会叠在一起
                      { top: y, left: edge === 'start' ? `calc(${((box.lane + 1) / box.lanes) * 100}% - 46px)` : `calc(${(box.lane / box.lanes) * 100}% + 2px)` }
                    : { top: y, left: `calc(${(box.lane / box.lanes) * 100}% + ${box.lane ? 2 : 0}px)`, width: `calc(${100 / box.lanes}% - ${box.lanes > 1 ? 2 : 0}px)` };
                  return <span key={`${block.id}-${edge}`} data-block={block.id} data-handle={edge} className={`block-edge${isSelected ? ' knob' : ''}`} style={style} aria-hidden="true" />;
                });
              })}

              {colDrag && preview && colDrag.kind === 'create' && (
                <div className="grid-ghost" style={{ top: preview.top, height: preview.height }} aria-hidden="true">
                  {preview.height >= 24 && colDrag.start !== null && <span className="num">{formatDuration(colDrag.end - colDrag.start)}</span>}
                </div>
              )}
              {colDrag && preview && dragged && (
                <div
                  className={['block', dragged.tone, dragged.kind === 'plan' ? 'plan' : '', dragged.start === null ? 'unknown-start' : '', preview.height < 34 ? 'compact' : '', 'preview'].filter(Boolean).join(' ')}
                  style={{ top: preview.top, height: preview.height, left: 0, width: '100%' }}
                  aria-hidden="true"
                >
                  <span className="block-title">{dragged.title}</span>
                  {preview.height >= 34 && <span className="block-meta">{readout(colDrag)}</span>}
                </div>
              )}
            </div>
          );
        })}
        {showNow && <div className="grid-now" style={{ top: nowTop }} aria-hidden="true" />}
      </div>
    </div>
  );
}
