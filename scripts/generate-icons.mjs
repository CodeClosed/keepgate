import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assetsDir = path.resolve(__dirname, '..', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

// Precompute CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function roundedRectSdf(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

function segmentDist(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / len2));
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const srcA = Math.min(1, Math.max(0, a));
  const dstR = buf[idx];
  const dstG = buf[idx + 1];
  const dstB = buf[idx + 2];
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * srcA + dstR * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + dstG * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + dstB * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function renderKeepGateIcon(size, { pendingDot = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 1.0;

  // Slightly inset rounded square so badge reads crisp at small sizes
  const pad = size * 0.04;
  const half = (size - pad * 2) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.22;

  // Arrow geometry in normalized coordinates
  const stroke = Math.max(1.6, size * 0.095);
  const halfStroke = stroke / 2;

  const ax1 = size * 0.27;
  const ax2 = size * 0.72;
  const ay = size * 0.50;
  const headDx = size * 0.20;
  const headDy = size * 0.20;

  // Pending dot geometry (top-right corner)
  const dotCx = size * 0.78;
  const dotCy = size * 0.22;
  const dotR = size * 0.19;
  const ringR = size * 0.255;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const idx = (y * size + x) * 4;

      // Vertical cobalt -> sky gradient (#2563eb top-left to #60cdff bottom-right sheen)
      const t = Math.max(0, Math.min(1, ((px / size) * 0.35 + (py / size) * 0.65)));
      const bgR = Math.round(37 + (96 - 37) * t * 0.65);
      const bgG = Math.round(99 + (205 - 99) * t * 0.52);
      const bgB = Math.round(235 + (255 - 235) * t * 0.45);

      const dBox = roundedRectSdf(px, py, cx, cy, half, half, radius);
      const boxAlpha = Math.max(0, Math.min(1, 0.5 - dBox / aa));
      if (boxAlpha > 0) {
        blendPixel(rgba, idx, bgR, bgG, bgB, boxAlpha);

        // Subtle inner highlight border near top edge
        if (dBox > -Math.max(1, size * 0.045) && dBox <= 0 && py < size * 0.45) {
          const edgeAlpha = (1 - py / (size * 0.45)) * 0.28 * boxAlpha;
          blendPixel(rgba, idx, 255, 255, 255, edgeAlpha);
        }
      }

      // Crisp white one-way arrow glyph (→)
      const dShaft = segmentDist(px, py, ax1, ay, ax2, ay);
      const dTop = segmentDist(px, py, ax2 - headDx, ay - headDy, ax2, ay);
      const dBot = segmentDist(px, py, ax2 - headDx, ay + headDy, ax2, ay);
      const dArrow = Math.min(dShaft, dTop, dBot) - halfStroke;
      const arrowAlpha = Math.max(0, Math.min(1, 0.5 - dArrow / aa));
      if (arrowAlpha > 0) {
        blendPixel(rgba, idx, 255, 255, 255, arrowAlpha);
      }

      // Amber pending-deletion dot overlay for tray icon
      if (pendingDot) {
        const dDotCenter = Math.hypot(px - dotCx, py - dotCy);
        const ringAlpha = Math.max(0, Math.min(1, 0.5 - (dDotCenter - ringR) / aa));
        if (ringAlpha > 0) {
          blendPixel(rgba, idx, 32, 32, 32, ringAlpha); // dark #202020 cutout ring
        }
        const dotAlpha = Math.max(0, Math.min(1, 0.5 - (dDotCenter - dotR) / aa));
        if (dotAlpha > 0) {
          blendPixel(rgba, idx, 247, 201, 72, dotAlpha); // #f7c948 amber
        }
      }
    }
  }

  return encodePng(size, size, rgba);
}

function encodeIcoFromPngs(entries) {
  // entries: array of { size, png }
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;

  for (let i = 0; i < entries.length; i++) {
    const { size, png } = entries[i];
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;     // width (0 means 256)
    dir[base + 1] = size >= 256 ? 0 : size; // height (0 means 256)
    dir[base + 2] = 0;                      // color count
    dir[base + 3] = 0;                      // reserved
    dir.writeUInt16LE(1, base + 4);         // planes
    dir.writeUInt16LE(32, base + 6);        // bit count
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

const icon256 = renderKeepGateIcon(256);
const icon48 = renderKeepGateIcon(48);
const icon32 = renderKeepGateIcon(32);
const icon16 = renderKeepGateIcon(16);
const trayOk = renderKeepGateIcon(32, { pendingDot: false });
const trayPending = renderKeepGateIcon(32, { pendingDot: true });

fs.writeFileSync(path.join(assetsDir, 'icon.png'), icon256);
fs.writeFileSync(
  path.join(assetsDir, 'icon.ico'),
  encodeIcoFromPngs([
    { size: 16, png: icon16 },
    { size: 32, png: icon32 },
    { size: 48, png: icon48 },
    { size: 256, png: icon256 }
  ])
);
fs.writeFileSync(path.join(assetsDir, 'tray-ok.png'), trayOk);
fs.writeFileSync(path.join(assetsDir, 'tray-pending.png'), trayPending);

console.log('Generated KeepGate icons in', assetsDir);
