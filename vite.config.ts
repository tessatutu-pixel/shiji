import { createHash } from 'node:crypto';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * 构建时生成 Service Worker：把本次构建的全部静态资源写入预缓存清单，
 * 首次访问后即可离线打开。清单内容变化时缓存名随之变化，旧缓存被清理。
 */
function serviceWorker(): Plugin {
  const PUBLIC_FILES = ['manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
  return {
    name: 'shiji-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const built = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const assets = ['./', ...[...built, ...PUBLIC_FILES].map((f) => `./${f}`)];
      const hash = createHash('sha256');
      for (const file of built) {
        const item = bundle[file];
        hash.update(file);
        hash.update(item.type === 'chunk' ? item.code : String(item.source));
      }
      const version = hash.digest('hex').slice(0, 12);
      const source = `// 由 vite.config.ts 在构建时生成，请勿手动修改。
const CACHE = 'shiji-${version}';
const ASSETS = ${JSON.stringify(assets)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    // cache: 'reload' 绕过浏览器的 HTTP 缓存：否则可能把上一版的 index.html 存进新缓存，指向已不存在的旧文件
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('shiji-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(
      (hit) => hit || fetch(request).catch(() => (request.mode === 'navigate' ? caches.match('./') : Response.error())),
    ),
  );
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), serviceWorker()],
  // 构建时间：显示在「数据与备份」页底部，用来确认手机上跑的是哪一版
  define: { __BUILD_TIME__: JSON.stringify(new Date().toISOString()) },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
