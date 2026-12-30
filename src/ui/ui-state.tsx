/** 界面状态：当前页面、弹层栈、各页面需要跨切换保留的视图状态。不涉及任何业务数据。 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CompareBasis } from '../domain/compare';
import { EMPTY_FILTER } from '../domain/stats';
import { addDays, startOfDay } from '../domain/time';
import type { ActivityFilter, ID, RangeSpec } from '../domain/types';

export type Tab = 'record' | 'timeline' | 'plan' | 'insights';
const TABS: Tab[] = ['record', 'timeline', 'plan', 'insights'];

export type SheetState =
  | { kind: 'activity'; id: ID }
  | { kind: 'new-activity'; start: number; end: number }
  | { kind: 'plan'; id: ID; focus: 'edit' | 'review'; day?: number; basis?: CompareBasis }
  | { kind: 'new-plan'; start: number; end: number }
  | { kind: 'activity-list'; title: string; ids: ID[] };

export type TimelineView = 'day' | 'week' | 'month';

export type InsightsView =
  | { kind: 'home' }
  | { kind: 'tags' }
  | { kind: 'tag'; id: ID }
  | { kind: 'analysis'; savedId?: ID }
  | { kind: 'calibration'; name?: string }
  | { kind: 'data' };

interface UiValue {
  tab: Tab;
  setTab(tab: Tab): void;

  sheet: SheetState | null;
  openSheet(sheet: SheetState): void;
  replaceSheet(sheet: SheetState): void;
  closeSheet(): void;

  timelineDay: number;
  timelineView: TimelineView;
  timelineCompare: boolean;
  /** 对照时以哪一版计划为准；换日期、切页面都保留。 */
  timelineBasis: CompareBasis;
  timelineFilter: ActivityFilter;
  setTimeline(patch: Partial<{ day: number; view: TimelineView; compare: boolean; basis: CompareBasis; filter: ActivityFilter }>): void;
  /** 跳到时间线的某一天。 */
  goToDay(day: number): void;

  planDay: number;
  setPlanDay(day: number): void;

  insightsRange: RangeSpec;
  setInsightsRange(range: RangeSpec): void;
  insightsView: InsightsView;
  setInsightsView(view: InsightsView): void;

  toastMessage: string | null;
  /** 提示里附带的一个动作（比如「撤销」）。 */
  toastAction: ToastAction | null;
  toast(message: string, action?: ToastAction): void;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

const UiContext = createContext<UiValue | null>(null);

function tabFromHash(): Tab {
  const name = window.location.hash.replace(/^#\/?/, '');
  return (TABS as string[]).includes(name) ? (name as Tab) : 'record';
}

export function UiProvider({ children }: { children: ReactNode }) {
  const [tab, setTabState] = useState<Tab>(tabFromHash);
  const [sheets, setSheets] = useState<SheetState[]>([]);
  const [timeline, setTimelineState] = useState(() => ({
    day: startOfDay(Date.now()),
    view: 'day' as TimelineView,
    compare: false,
    // 默认与当前计划对照：计划常常是当天才排、排完又顺手改的，那些修改不该算作偏离。
    basis: 'current' as CompareBasis,
    filter: EMPTY_FILTER,
  }));
  const [planDay, setPlanDay] = useState(() => {
    // 晚上打开计划页，多半是在安排第二天。
    const now = new Date();
    return now.getHours() >= 20 ? addDays(startOfDay(now.getTime()), 1) : startOfDay(now.getTime());
  });
  const [insightsRange, setInsightsRange] = useState<RangeSpec>({ preset: 'week' });
  const [insightsView, setInsightsView] = useState<InsightsView>({ kind: 'home' });
  const [toastState, setToastState] = useState<{ message: string; action: ToastAction | null } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    // 地址栏直接换页签时，收起还开着的面板，避免它盖在另一个页面上
    const onHash = () => {
      setTabState(tabFromHash());
      setSheets([]);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const setTab = useCallback((next: Tab) => {
    setTabState(next);
    const hash = `#/${next}`;
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  }, []);

  const toast = useCallback((message: string, action?: ToastAction) => {
    window.clearTimeout(toastTimer.current);
    // 带动作的提示多留一会儿，来得及点；点过之后立刻收起
    const dismiss = () => {
      window.clearTimeout(toastTimer.current);
      setToastState(null);
    };
    setToastState({
      message,
      action: action
        ? {
            label: action.label,
            run: () => {
              dismiss();
              action.run();
            },
          }
        : null,
    });
    toastTimer.current = window.setTimeout(dismiss, action ? 6000 : 2400);
  }, []);

  const openSheet = useCallback((sheet: SheetState) => setSheets((s) => [...s, sheet]), []);
  const replaceSheet = useCallback((sheet: SheetState) => setSheets((s) => [...s.slice(0, -1), sheet]), []);
  const closeSheet = useCallback(() => setSheets((s) => s.slice(0, -1)), []);
  const setTimeline = useCallback<UiValue['setTimeline']>((patch) => setTimelineState((t) => ({ ...t, ...patch })), []);
  const goToDay = useCallback(
    (day: number) => {
      setTimelineState((t) => ({ ...t, day: startOfDay(day), view: 'day' }));
      setSheets([]);
      setTab('timeline');
    },
    [setTab],
  );

  const value = useMemo<UiValue>(
    () => ({
      tab,
      setTab,
      sheet: sheets[sheets.length - 1] ?? null,
      openSheet,
      replaceSheet,
      closeSheet,
      timelineDay: timeline.day,
      timelineView: timeline.view,
      timelineCompare: timeline.compare,
      timelineBasis: timeline.basis,
      timelineFilter: timeline.filter,
      setTimeline,
      goToDay,
      planDay,
      setPlanDay,
      insightsRange,
      setInsightsRange,
      insightsView,
      setInsightsView,
      toastMessage: toastState?.message ?? null,
      toastAction: toastState?.action ?? null,
      toast,
    }),
    [tab, setTab, sheets, openSheet, replaceSheet, closeSheet, timeline, setTimeline, goToDay, planDay, insightsRange, insightsView, toastState, toast],
  );

  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}

export function useUi(): UiValue {
  const value = useContext(UiContext);
  if (!value) throw new Error('useUi 需要在 UiProvider 内使用');
  return value;
}

/** 当前时间，每半分钟以及页面重新可见时刷新。 */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [intervalMs]);
  return now;
}
