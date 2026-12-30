/** 数据与备份：完整 JSON 备份与恢复、CSV 导出。数据只在本机。 */

import { useEffect, useRef, useState } from 'react';
import { activitiesCSV, exportBackup, messagesCSV, parseBackup, plansCSV } from '../domain/backup';
import { DAY, dayKey, formatDay, startOfDay } from '../domain/time';
import type { Database } from '../domain/types';
import { actions } from '../store/actions';
import { useDb } from '../store/store';
import { isIOS, isStandalone, lastBackupAt, markBackup, promptInstall, saveFile, useDevice } from './device';
import { SubPage } from './InsightsShared';
import { useUi } from './ui-state';

const count = (table: object) => Object.keys(table).length;

function describe(db: Database): string {
  return `${count(db.messages)} 条原始消息、${count(db.activities)} 条活动、${Object.values(db.plans).filter((p) => p.deletedAt === null).length} 项计划、${count(db.tags)} 个标签`;
}

function backupText(at: number | null): string {
  if (at === null) return '这台设备上还没有导出过备份。';
  const days = Math.round((startOfDay(Date.now()) - startOfDay(at)) / DAY);
  return `上次导出备份：${days === 0 ? '今天' : days === 1 ? '昨天' : `${days} 天前`}（${formatDay(at)}）。`;
}

function buildText(): string {
  const t = new Date(__BUILD_TIME__);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

export function DataView({ onBack }: { onBack: () => void }) {
  const db = useDb();
  const ui = useUi();
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ name: string; db: Database } | null>(null);
  const [error, setError] = useState('');
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [backupAt, setBackupAt] = useState<number | null>(lastBackupAt);
  const device = useDevice();
  const standalone = isStandalone();

  useEffect(() => {
    void navigator.storage
      ?.persisted?.()
      .then(setPersisted)
      .catch(() => undefined);
  }, []);

  const stamp = dayKey(Date.now());

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      setPending({ name: file.name, db: parseBackup(await file.text()) });
      setError('');
    } catch (e) {
      setPending(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportBackupFile = async () => {
    const now = Date.now();
    const result = await saveFile(`时迹备份-${stamp}.json`, exportBackup(db, now), 'application/json');
    if (result === 'cancelled') return;
    markBackup(now);
    setBackupAt(now);
  };

  const exportCSV = (name: string, content: string) => void saveFile(`时迹-${name}-${stamp}.csv`, content, 'text/csv;charset=utf-8');

  const restore = async () => {
    if (!pending) return;
    await actions.restore(pending.db);
    setPending(null);
    ui.toast('已从备份恢复');
  };

  return (
    <SubPage title="数据与备份" onBack={onBack}>
      <div className="stack">
        <section className="card stack tight">
          <h2 className="section-title">数据在哪里</h2>
          <p className="small">
            全部数据保存在这台设备、这个浏览器的本地存储（IndexedDB）里，不会上传到任何服务器。当前有 {describe(db)}。
          </p>
          <p className="small muted">
            清除浏览器的网站数据、卸载浏览器或更换设备都会带走这些数据，建议定期导出备份。
            {persisted === true && ' 浏览器已允许持久保存，不会因存储空间紧张被自动清理。'}
            {persisted === false && ' 浏览器尚未授予持久保存，空间紧张时本地数据有被自动清理的可能。'}
          </p>
        </section>

        <section className="card stack tight">
          <h2 className="section-title">完整备份（JSON）</h2>
          <p className="small muted">包含原始消息、活动、计划及其全部历史版本、关联关系、标签与每一条判断、已保存的分析视图，可原样恢复。</p>
          <div className="row wrap">
            <button type="button" className="btn primary" onClick={() => void exportBackupFile()}>
              导出备份
            </button>
            <button type="button" className="btn" onClick={() => fileInput.current?.click()}>
              从备份恢复…
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              className="visually-hidden"
              aria-label="选择备份文件"
              onChange={(e) => {
                void onFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
          <p className="small muted num">{backupText(backupAt)}</p>
          {error && <p className="error">无法读取这个文件：{error}</p>}
          {pending && (
            <div className="note stack tight">
              <span>
                「{pending.name}」里有 {describe(pending.db)}。恢复会用它<strong>替换</strong>当前的全部数据（{describe(db)}），无法撤销。需要的话，请先导出一份当前数据的备份。
              </span>
              <div className="row">
                <button type="button" className="btn sm primary" onClick={() => void restore()}>
                  替换并恢复
                </button>
                <button type="button" className="btn sm quiet" onClick={() => setPending(null)}>
                  取消
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="card stack tight">
          <h2 className="section-title">导出表格（CSV）</h2>
          <p className="small muted">可用 Excel、Numbers 等打开，或导入其他工具。CSV 用于查看和迁移，不能用来恢复。</p>
          <div className="row wrap">
            <button type="button" className="btn" onClick={() => exportCSV('活动', activitiesCSV(db))}>
              活动
            </button>
            <button type="button" className="btn" onClick={() => exportCSV('原始消息', messagesCSV(db))}>
              原始消息
            </button>
            <button type="button" className="btn" onClick={() => exportCSV('计划', plansCSV(db))}>
              计划
            </button>
          </div>
        </section>

        <section className="card stack tight">
          <h2 className="section-title">装到手机主屏幕</h2>
          {standalone ? (
            <p className="small muted">现在就是从主屏幕打开的，可以离线使用。</p>
          ) : isIOS() ? (
            <>
              <p className="small">用 Safari 打开这个页面，点底部的分享按钮，选「添加到主屏幕」。</p>
              <p className="note">
                主屏幕上的时迹和 Safari 标签页各存各的数据，互不相通。请<strong>先添加，再从主屏幕图标打开并开始记录</strong>；已经在这里记了内容的话，先导出备份，到主屏幕的时迹里恢复。
              </p>
            </>
          ) : device.canInstall ? (
            <div className="row wrap">
              <button type="button" className="btn primary" onClick={() => void promptInstall()}>
                安装到主屏幕
              </button>
              <span className="small muted">安装后可以全屏、离线使用。</span>
            </div>
          ) : (
            <p className="small muted">在浏览器菜单里选择「安装应用」或「添加到主屏幕」，之后可以全屏、离线使用。</p>
          )}
        </section>

        <p className="tiny faint num" style={{ textAlign: 'center' }}>
          版本 {buildText()}
        </p>
      </div>
    </SubPage>
  );
}
