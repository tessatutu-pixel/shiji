/**
 * 记录页：像发消息一样记下刚刚做完的事。
 * 这里只负责记录——不出现评分、完成率、累计时长等任何分析信息，发送后也没有回复。
 */

import { useLayoutEffect, useRef, useState } from 'react';
import { activitiesOfMessage, messagesSorted } from '../domain/db';
import { projectIdOfActivity } from '../domain/projects';
import { findAnchor } from '../domain/record';
import { HOUR, MINUTE, floorToMinute, formatClock, formatDay, formatDuration, formatMoment, relativeDayName, startOfDay } from '../domain/time';
import type { Activity, Database, RawMessage, TimeSource } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { Icons, projectMark } from './components';
import { useNow, useUi } from './ui-state';

const PAGE = 60;

function Time({ t, source, day }: { t: number | null; source: TimeSource; day: number }) {
  if (t === null) return <span title="开始时间未知">?</span>;
  const byUser = source === 'explicit' || source === 'manual';
  return (
    <span className={byUser ? 't-user' : undefined} title={byUser ? '你提供的时间' : '系统推算的时间'}>
      {formatMoment(t, day)}
    </span>
  );
}

function Meta({ db, activities, day }: { db: Database; activities: Activity[]; day: number }) {
  if (activities.length === 0) return <>已从时间线移除</>;
  // 事后归到项目里的记录，在这里带一个不起眼的标注；几段分属不同项目时不写。
  const projectIds = new Set(activities.map((a) => projectIdOfActivity(db, a.id)));
  const projectId = projectIds.size === 1 ? [...projectIds][0] : null;
  const first = activities[0];
  const last = activities[activities.length - 1];
  const total = activities.reduce((sum, a) => (a.start === null ? sum : sum + (a.end - a.start)), 0);
  const known = activities.some((a) => a.start !== null);
  return (
    <>
      <Time t={first.start} source={first.startSource} day={day} /> – <Time t={last.end} source={last.endSource} day={day} />
      {known && ` · ${formatDuration(total)}`}
      {activities.length > 1 && ` · 已拆为 ${activities.length} 段`}
      {activities.length === 1 && first.messageIds.length > 1 && ' · 已合并'}
      {projectId && ` · ${projectMark(db.projects[projectId].name)}`}
    </>
  );
}

function MessageRow({ db, message }: { db: Database; message: RawMessage }) {
  const ui = useUi();
  if (message.kind === 'marker') {
    return <div className="marker num">{formatClock(message.sentAt)} 重置了时间起点</div>;
  }
  const activities = activitiesOfMessage(db, message.id);
  return (
    <div className="msg">
      <div className="msg-line">
        <span className="msg-sent">{formatClock(message.sentAt)}</span>
        {activities.length ? (
          <button type="button" className="bubble" onClick={() => ui.openSheet({ kind: 'activity', id: activities[0].id })} aria-label={`${message.text}，查看或修改`}>
            {message.text}
          </button>
        ) : (
          <div className="bubble removed">{message.text}</div>
        )}
      </div>
      <div className="msg-meta">
        <Meta db={db} activities={activities} day={startOfDay(message.sentAt)} />
      </div>
    </div>
  );
}

function Composer({ db }: { db: Database }) {
  const ui = useUi();
  const [text, setText] = useState('');
  const [menu, setMenu] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 120)}px`;
  }, [text]);

  const send = () => {
    if (!text.trim()) return;
    actions.send(text);
    setText('');
    input.current?.focus();
  };

  const backfill = () => {
    setMenu(false);
    const end = floorToMinute(Date.now());
    const anchor = findAnchor(db, end);
    const start = anchor !== null && end - anchor <= 6 * HOUR && end - anchor >= 5 * MINUTE ? anchor : end - 30 * MINUTE;
    ui.openSheet({ kind: 'new-activity', start, end });
  };

  return (
    <div className="composer-wrap">
      {menu && (
        <>
          <button type="button" className="visually-hidden" style={{ position: 'fixed', inset: 0, width: 'auto', height: 'auto', clipPath: 'none', zIndex: 15 }} onClick={() => setMenu(false)} aria-label="关闭菜单" />
          <div className="popover" role="menu">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(false);
                actions.resetAnchor();
                ui.toast('下一条记录将从现在算起');
              }}
            >
              重置时间起点
              <span className="tiny muted" style={{ display: 'block' }}>
                中间这段不记了，下一条从现在算起
              </span>
            </button>
            <button type="button" role="menuitem" onClick={backfill}>
              补记一段活动
              <span className="tiny muted" style={{ display: 'block' }}>
                手动填写名称和起止时间
              </span>
            </button>
          </div>
        </>
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <button type="button" className="icon-btn" onClick={() => setMenu((m) => !m)} aria-label="更多操作" aria-expanded={menu}>
          {Icons.plus}
        </button>
        <textarea
          ref={input}
          rows={1}
          value={text}
          placeholder="刚刚做了什么…"
          aria-label="记录刚刚做完的事"
          enterKeyHint="send"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // 输入法选字时的回车不发送。
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button type="submit" className="send-btn" disabled={!text.trim()} aria-label="发送">
          {Icons.send}
        </button>
      </form>
    </div>
  );
}

export function RecordPage() {
  const db = useDb();
  const now = useNow();
  const all = messagesSorted(db);
  const [limit, setLimit] = useState(PAGE);
  const messages = all.slice(-limit);
  const scroller = useRef<HTMLDivElement>(null);
  const heightBeforeLoad = useRef<number | null>(null);

  // 新消息出现时滚到底部。
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [all.length]);

  // 加载更早的记录时保持当前阅读位置。
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && heightBeforeLoad.current !== null) {
      el.scrollTop += el.scrollHeight - heightBeforeLoad.current;
      heightBeforeLoad.current = null;
    }
  }, [limit]);

  const rows: React.ReactNode[] = [];
  let lastDay = -1;
  for (const m of messages) {
    const day = startOfDay(m.sentAt);
    if (day !== lastDay) {
      lastDay = day;
      const relative = relativeDayName(day, now);
      rows.push(
        <div key={`day-${day}`} className="day-sep">
          {relative ? `${relative} · ` : ''}
          {formatDay(day)}
        </div>,
      );
    }
    rows.push(<MessageRow key={m.id} db={db} message={m} />);
  }

  return (
    <>
      <div className="page-body" ref={scroller}>
        {all.length === 0 ? (
          <div className="center-note" style={{ minHeight: '100%' }}>
            <p style={{ fontSize: 17, color: 'var(--ink)' }}>做完一件事，回来说一声。</p>
            <p className="small">
              不用提前计时，也不用选分类。
              <br />
              每条记录会自动从上一条结束的时候算起。
            </p>
          </div>
        ) : (
          <div className="chat">
            <div className="chat-fill" />
            {all.length > messages.length && (
              <button
                type="button"
                className="btn quiet sm"
                style={{ alignSelf: 'center' }}
                onClick={() => {
                  heightBeforeLoad.current = scroller.current?.scrollHeight ?? null;
                  setLimit((l) => l + PAGE);
                }}
              >
                查看更早的记录
              </button>
            )}
            {rows}
          </div>
        )}
      </div>
      <Composer db={db} />
    </>
  );
}
