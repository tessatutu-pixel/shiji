/**
 * 与「装在手机上使用」有关的环境判断和动作：
 * 是否已装到主屏幕、安装入口、把文件交给系统保存、新版本提示、上次备份时间。
 * 这些都是设备上的状态，不属于时间数据，所以不进数据库。
 */

import { useSyncExternalStore } from 'react';

// ---------- 环境 ----------

/** 是否以主屏幕应用的方式运行（而不是浏览器标签页）。 */
export function isStandalone(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches === true || (navigator as { standalone?: boolean }).standalone === true;
}

export function isIOS(): boolean {
  const ua = navigator.userAgent;
  // iPadOS 的 Safari 默认自称 Mac，用触摸点数区分
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

// ---------- 一个极小的可订阅状态 ----------

interface DeviceState {
  /** 新版本已经下载并接管，刷新后生效。 */
  updateReady: boolean;
  /** 浏览器给出的安装入口（Android / 桌面 Chrome 才有）。 */
  canInstall: boolean;
}

let state: DeviceState = { updateReady: false, canInstall: false };
const listeners = new Set<() => void>();
function set(patch: Partial<DeviceState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useDevice(): DeviceState {
  return useSyncExternalStore(subscribe, () => state);
}

// ---------- 安装到主屏幕 ----------

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let installEvent: InstallPromptEvent | null = null;

export async function promptInstall(): Promise<void> {
  if (!installEvent) return;
  const event = installEvent;
  installEvent = null;
  set({ canInstall: false });
  await event.prompt();
  await event.userChoice.catch(() => undefined);
}

// ---------- 离线缓存与新版本 ----------

const UPDATE_CHECK_INTERVAL = 15 * 60 * 1000;

/** 启动时调用一次。 */
export function setupDevice(enableOffline: boolean) {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e as InstallPromptEvent;
    set({ canInstall: true });
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    set({ canInstall: false });
  });

  if (!enableOffline || !('serviceWorker' in navigator)) return;
  const sw = navigator.serviceWorker;
  // 第一次安装时也会触发 controllerchange，那不算「有新版本」
  const hadController = sw.controller !== null;
  sw.addEventListener('controllerchange', () => {
    if (hadController) set({ updateReady: true });
  });
  window.addEventListener('load', () => {
    void sw
      .register('./sw.js')
      .then((registration) => {
        // 主屏幕应用常常只是从后台回到前台、并不重新加载，所以回到前台时顺便查一下有没有新版本
        let checkedAt = Date.now();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible' || Date.now() - checkedAt < UPDATE_CHECK_INTERVAL) return;
          checkedAt = Date.now();
          void registration.update().catch(() => undefined);
        });
      })
      .catch(() => undefined);
  });
}

// ---------- 把文件交给系统保存 ----------

export type SaveResult = 'shared' | 'downloaded' | 'cancelled';

/**
 * 手机上优先走系统的分享面板（存到「文件」、隔空投送、发给自己都可以）——
 * 主屏幕应用里直接下载并不可靠；不支持分享这种文件的浏览器退回普通下载。
 */
export async function saveFile(filename: string, content: string, mime: string): Promise<SaveResult> {
  const touch = window.matchMedia?.('(pointer: coarse)').matches === true;
  if (touch && typeof navigator.share === 'function' && typeof navigator.canShare === 'function') {
    const file = new File([content], filename, { type: mime.split(';')[0] });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return 'shared';
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
        // 其他失败（比如系统拒绝了这种文件）：继续走下载
      }
    }
  }
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}

// ---------- 上次备份时间 ----------

const BACKUP_KEY = 'shiji.lastBackupAt';

export function lastBackupAt(): number | null {
  try {
    const value = Number(window.localStorage.getItem(BACKUP_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function markBackup(now: number) {
  try {
    window.localStorage.setItem(BACKUP_KEY, String(now));
  } catch {
    // 存不了就算了：只影响「上次备份」这行提示
  }
}
