/** 洞察各子页面共用的部件：子页面外框、时间范围选择。 */

import type { ReactNode } from 'react';
import { resolveRange } from '../domain/stats';
import { addDays, dayKey, formatDayShort, fromDateInput } from '../domain/time';
import type { RangePreset, RangeSpec } from '../domain/types';
import { Icons } from './components';

export function SubPage(props: { title: string; onBack: () => void; children: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <header className="page-head">
        <div className="page-head-row">
          <button type="button" className="icon-btn" onClick={props.onBack} aria-label="返回">
            {Icons.back}
          </button>
          <h1 className="page-title">{props.title}</h1>
          <span className="spacer" />
          {props.actions}
        </div>
      </header>
      <div className="page-body padded">{props.children}</div>
    </>
  );
}

const PRESETS: Array<{ value: RangePreset; label: string }> = [
  { value: 'today', label: '今天' },
  { value: 'week', label: '本周' },
  { value: 'month', label: '本月' },
  { value: 'last30', label: '近 30 天' },
  { value: 'last90', label: '近 90 天' },
  { value: 'year', label: '今年' },
  { value: 'custom', label: '自定义' },
];

export function rangeLabel(spec: RangeSpec, now: number): string {
  if (spec.preset !== 'custom') return PRESETS.find((p) => p.value === spec.preset)?.label ?? '';
  const r = resolveRange(spec, now);
  return `${formatDayShort(r.from)} – ${formatDayShort(addDays(r.to, -1))}`;
}

export function RangePicker({ value, onChange, now }: { value: RangeSpec; onChange: (v: RangeSpec) => void; now: number }) {
  const range = resolveRange(value, now);
  return (
    <div className="stack tight">
      <div className="chips" role="group" aria-label="时间范围">
        {PRESETS.map((p) => (
          <button
            key={p.value}
            type="button"
            className="chip"
            aria-pressed={value.preset === p.value}
            onClick={() => onChange(p.value === 'custom' ? { preset: 'custom', from: range.from, to: range.to } : { preset: p.value })}
          >
            {p.label}
          </button>
        ))}
      </div>
      {value.preset === 'custom' && (
        <div className="field-row">
          <label className="field">
            <span className="field-label">从</span>
            <input
              type="date"
              className="input"
              value={dayKey(range.from)}
              onChange={(e) => {
                const from = fromDateInput(e.target.value);
                if (from !== null) onChange({ preset: 'custom', from, to: Math.max(range.to, addDays(from, 1)) });
              }}
            />
          </label>
          <label className="field">
            <span className="field-label">到（含当天）</span>
            <input
              type="date"
              className="input"
              value={dayKey(addDays(range.to, -1))}
              onChange={(e) => {
                const last = fromDateInput(e.target.value);
                if (last !== null) onChange({ preset: 'custom', from: Math.min(range.from, last), to: addDays(last, 1) });
              }}
            />
          </label>
        </div>
      )}
    </div>
  );
}
