/** 「数据与备份」页里的多设备同步设置：连接到自己的 GitHub 私有仓库、查看同步状态、断开。 */

import { useEffect, useState } from 'react';
import { MINUTE, formatMoment } from '../domain/time';
import { SYNC_FILE, syncEngine, useSyncStatus } from '../store/sync';
import { useUi } from './ui-state';

function lastSyncText(at: number, now: number): string {
  const ago = now - at;
  if (ago < MINUTE) return '刚刚';
  if (ago < 60 * MINUTE) return `${Math.floor(ago / MINUTE)} 分钟前`;
  return formatMoment(at, now);
}

export function SyncCard() {
  const status = useSyncStatus();
  const ui = useUi();
  const [repo, setRepo] = useState('');
  const [token, setToken] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // 「3 分钟前」这类文字需要随时间更新
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => setNow(Date.now()), [status.lastSyncAt, status.busy]);

  const connect = async () => {
    setConnecting(true);
    setError('');
    try {
      await syncEngine.connect(repo, token);
      setRepo('');
      setToken('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConnecting(false);
    }
  };

  if (status.repo) {
    return (
      <section className="card stack tight">
        <h2 className="section-title">多设备同步</h2>
        <p className="small">
          已连接到你的 GitHub 私有仓库 <span className="num">{status.repo}</span>。打开应用和每次修改后会自动同步，其他设备上的记录会合并进来。
        </p>
        <p className="small muted num" role="status">
          {status.busy ? '正在同步…' : status.lastSyncAt ? `上次同步：${lastSyncText(status.lastSyncAt, now)}` : '还没有同步成功过。'}
        </p>
        {status.error && !status.busy && (
          <p className="error">
            同步没有成功：{status.error.message}。
            {status.error.kind === 'auth' && '换新令牌的办法：先断开连接，再用新令牌重新连接，这台设备上的数据不受影响。'}
          </p>
        )}
        {confirmingDisconnect ? (
          <div className="note stack tight">
            <span>断开后这台设备不再同步，也不再保存访问令牌。这台设备上的数据和仓库里的数据都会原样保留。</span>
            <div className="row">
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  syncEngine.disconnect();
                  setConfirmingDisconnect(false);
                  ui.toast('已断开同步');
                }}
              >
                断开
              </button>
              <button type="button" className="btn sm quiet" onClick={() => setConfirmingDisconnect(false)}>
                取消
              </button>
            </div>
          </div>
        ) : (
          <div className="row wrap">
            <button type="button" className="btn" disabled={status.busy} onClick={() => void syncEngine.syncNow()}>
              立即同步
            </button>
            <button type="button" className="btn quiet" onClick={() => setConfirmingDisconnect(true)}>
              断开连接
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="card stack tight">
      <h2 className="section-title">多设备同步</h2>
      <p className="small">把数据同步到你自己的 GitHub 私有仓库，手机和电脑上的记录会自动合并。不开启时，数据只在这台设备上。</p>
      <p className="small muted">
        数据以明文保存在那个仓库的 {SYNC_FILE} 里，只有你的 GitHub 账号能看到。访问令牌只保存在这台设备上，不会进入备份文件。
      </p>
      <details className="disclosure">
        <summary>怎么准备仓库和令牌</summary>
        <ol className="disclosure-body steps">
          <li>
            在 GitHub 新建一个<strong>私有</strong>仓库，比如 shiji-data。
          </li>
          <li>
            在 GitHub 的 Settings → Developer settings → Personal access tokens → Fine-grained tokens 里生成新令牌：Repository access 选「Only select repositories」并只勾选这个仓库；Repository permissions 里把 Contents 设为「Read and write」。
          </li>
          <li>在每一台要同步的设备上，把仓库名和令牌填到下面。</li>
        </ol>
      </details>
      <label className="field">
        <span className="field-label">仓库</span>
        <input
          className="input"
          value={repo}
          onChange={(e) => setRepo(e.target.value)}
          placeholder="用户名/仓库名"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
        />
      </label>
      <label className="field">
        <span className="field-label">访问令牌</span>
        <input
          className="input"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="github_pat_…"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      {error && <p className="error">无法连接：{error}。</p>}
      <div className="row">
        <button type="button" className="btn primary" disabled={connecting || !repo.trim() || !token.trim()} onClick={() => void connect()}>
          {connecting ? '正在连接…' : '连接并同步'}
        </button>
      </div>
    </section>
  );
}
