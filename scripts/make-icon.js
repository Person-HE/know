// scripts/make-icon.js — 从 build/icon-source.png 生成多尺寸 ICO（PNG 压缩格式，Windows Vista+）
// 产物：build/icon.ico（16/24/32/48/64/128/256） + build/icon.png（256）
// 用法：node scripts/make-icon.js
import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'build', 'icon-source.png');
const OUT_ICO = path.join(ROOT, 'build', 'icon.ico');
const OUT_PNG = path.join(ROOT, 'build', 'icon.png');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

const pngs = [];
for (const s of SIZES) {
  const buf = await sharp(SRC).resize(s, s, { fit: 'cover' }).png().toBuffer();
  pngs.push({ size: s, buf });
  console.log(`[icon] ${s}x${s}: ${buf.length} bytes`);
}

// ── ICO 容器（Vista+ PNG-compressed entries）──
const count = pngs.length;
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(count, 4);

const entries = [];
let offset = 6 + 16 * count;
for (const { size, buf } of pngs) {
  const e = Buffer.alloc(16);
  e.writeUInt8(size === 256 ? 0 : size, 0); // width (0 = 256)
  e.writeUInt8(size === 256 ? 0 : size, 1); // height
  e.writeUInt8(0, 2); // color count
  e.writeUInt8(0, 3); // reserved
  e.writeUInt16LE(1, 4); // planes
  e.writeUInt16LE(32, 6); // bpp
  e.writeUInt32LE(buf.length, 8); // bytes in res
  e.writeUInt32LE(offset, 12); // offset
  offset += buf.length;
  entries.push(e);
}

const ico = Buffer.concat([header, ...entries, ...pngs.map((p) => p.buf)]);
writeFileSync(OUT_ICO, ico);
console.log(`[icon] ICO written: ${OUT_ICO} (${ico.length} bytes, ${count} sizes)`);

// 256 PNG 供 BrowserWindow icon / Linux 备用
const png256 = await sharp(SRC).resize(256, 256, { fit: 'cover' }).png().toBuffer();
writeFileSync(OUT_PNG, png256);
console.log(`[icon] PNG written: ${OUT_PNG} (${png256.length} bytes)`);
