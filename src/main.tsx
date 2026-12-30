import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { store } from './store/store';
import { syncEngine } from './store/sync';
import { App } from './ui/App';
import { setupDevice } from './ui/device';
import './ui/styles.css';

// 数据加载完成后再启动同步（没有开启同步时什么都不做）。
void store.init().then(() => syncEngine.start());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// 软键盘弹出时，让应用的位置和高度跟随可视区域，输入框始终贴在键盘上方；
// 同时收起底部导航，把地方让给内容（像聊天应用那样）。
const viewport = window.visualViewport;
if (viewport) {
  const root = document.documentElement;
  let tallest = viewport.height;
  const sync = () => {
    tallest = Math.max(tallest, viewport.height);
    root.style.setProperty('--app-height', `${viewport.height}px`);
    root.style.setProperty('--vv-top', `${viewport.offsetTop}px`);
    const el = document.activeElement;
    const typing = el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
    // 可视区域明显变矮、且正在输入，才认为是软键盘（外接键盘、地址栏收起都不算）
    root.toggleAttribute('data-keyboard', typing && tallest - viewport.height > 120);
  };
  viewport.addEventListener('resize', sync);
  viewport.addEventListener('scroll', sync);
  document.addEventListener('focusin', sync);
  document.addEventListener('focusout', () => window.setTimeout(sync, 0));
  window.addEventListener('orientationchange', () => {
    tallest = 0;
  });
  sync();
}

// 仅在正式构建中启用离线缓存，开发时不干扰热更新。
setupDevice(import.meta.env.PROD);
