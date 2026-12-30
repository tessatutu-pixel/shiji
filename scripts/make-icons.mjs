// 生成 PWA 图标（PNG）。不依赖任何第三方库：自己栅格化几个圆角矩形，再按 PNG 格式写出。
// 图形与 public/icon.svg 保持一致；改了图标后运行 `node scripts/make-icons.mjs` 重新生成。
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const BG = [0x3d, 0x5a, 0x50];
const PAPER = [0xff, 0xfd, 0xf9];

// 以 512 为基准的图形：一根时间轴，旁边两段活动。
const SHAPES = [
  { x: 150, y: 124, w: 18, h: 264, r: 9, alpha: 0.5 },
  { x: 196, y: 136, w: 170, h: 96, r: 22, alpha: 1 },
  { x: 196, y: 256, w: 118, h: 120, r: 22, alpha: 0.72 },
];

function inRoundRect(px, py, s) {
  const cx = Math.min(Math.max(px, s.x + s.r), s.x + s.w - s.r);
  const cy = Math.min(Math.max(py, s.y + s.r), s.y + s.h - s.r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= s.r ** 2;
}

function render(size) {
  const SS = 4;
  const scale = 512 / size;
  const data = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    data[row] = 0; // 每行的滤波类型：None
    for (let x = 0; x < size; x++) {
      let color = [...BG];
      for (const s of SHAPES) {
        let hit = 0;
        for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) if (inRoundRect((x + (sx + 0.5) / SS) * scale, (y + (sy + 0.5) / SS) * scale, s)) hit++;
        const a = (hit / (SS * SS)) * s.alpha;
        color = color.map((c, i) => c * (1 - a) + PAPER[i] * a);
      }
      const o = row + 1 + x * 4;
      data[o] = Math.round(color[0]);
      data[o + 1] = Math.round(color[1]);
      data[o + 2] = Math.round(color[2]);
      data[o + 3] = 255;
    }
  }
  return png(size, size, data);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}
function png(width, height, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

for (const [name, size] of [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['apple-touch-icon.png', 180],
]) {
  writeFileSync(join(OUT, name), render(size));
  console.log(`${name}  ${size}×${size}`);
}
