// Draws the countdown overlay (site/assets/overlay.js has its look) on a game's icon: a PNG in, a 512×512 PNG out.
// Only Node's zlib, off the main thread; what's left here is a few milliseconds a picture.

import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { SIDE, DIM, overlayPath } from '../../site/assets/overlay.js';

const inflate = promisify(zlib.inflate);
const deflate = promisify(zlib.deflate);
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 }; // grey, RGB, grey + alpha, RGBA
const MAX_SIDE = 2048;

// A PNG -> { width, height, rgb } (see-through parts on black). The 8-bit kinds Roblox's thumbnails come in.
export async function decodePng(buffer) {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("Roblox's picture of the icon isn't a PNG.");
  const width = buffer.readUInt32BE(16), height = buffer.readUInt32BE(20);
  const channels = CHANNELS[buffer[25]];
  if (buffer[24] !== 8 || !channels || buffer[28] !== 0) throw new Error("Roblox's picture of the icon is a kind of PNG that can't be read.");
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) throw new Error("Roblox's picture of the icon has an odd size.");
  const data = [];
  for (let at = 8; at + 8 <= buffer.length;) {
    const length = buffer.readUInt32BE(at);
    if (buffer.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(buffer.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const stride = width * channels;
  const raw = await inflate(Buffer.concat(data), { maxOutputLength: (stride + 1) * height });
  if (raw.length < (stride + 1) * height) throw new Error("Roblox's picture of the icon is cut off.");
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const from = y * (stride + 1) + 1, to = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[to + x - channels] : 0;
      const up = y ? pixels[to + x - stride] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const corner = y && x >= channels ? pixels[to + x - stride - channels] : 0;
        const a = Math.abs(up - corner), b = Math.abs(left - corner), c = Math.abs(left + up - 2 * corner);
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[to + x] = raw[from + x] + add;
    }
  }
  if (channels === 3) return { width, height, rgb: pixels };
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const at = i * channels;
    const alpha = channels === 1 ? 1 : pixels[at + channels - 1] / 255;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.round(pixels[at + (channels > 2 ? c : 0)] * alpha);
  }
  return { width, height, rgb };
}

const CRC = zlib.crc32;
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(CRC(body), body.length + 4);
  return out;
}
export async function encodePng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const to = y * (stride + 1);
    raw[to] = y ? 2 : 0; // each row as its difference from the one above: smaller
    for (let x = 0; x < stride; x++) raw[to + 1 + x] = rgb[y * stride + x] - (y ? rgb[(y - 1) * stride + x] : 0);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([SIGNATURE, chunk('IHDR', head), chunk('IDAT', await deflate(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// A path's edges, curves cut into short lines: [x0, y0, x1, y1]
function edgesOf(path) {
  const edges = [];
  let x = 0, y = 0, startX = 0, startY = 0;
  const line = (a, b) => {
    if (b !== y) edges.push([x, y, a, b]);
    x = a;
    y = b;
  };
  for (const [, command, text] of path.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    const n = (text.match(/-?[\d.]+/g) || []).map(Number);
    if (command === 'M') [x, y, startX, startY] = [n[0], n[1], n[0], n[1]];
    else if (command === 'L') line(n[0], n[1]);
    else if (command === 'Z') line(startX, startY);
    else {
      const [px, py] = [x, y];
      const steps = 16;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        if (command === 'Q') line(u * u * px + 2 * u * t * n[0] + t * t * n[2], u * u * py + 2 * u * t * n[1] + t * t * n[3]);
        else line(u ** 3 * px + 3 * u * u * t * n[0] + 3 * u * t * t * n[2] + t ** 3 * n[4], u ** 3 * py + 3 * u * u * t * n[1] + 3 * u * t * t * n[3] + t ** 3 * n[5]);
      }
    }
  }
  return edges;
}

// How much of each pixel the path covers, 0 to 1 (SVG's own rule: nonzero winding)
export function coverage(path, side = SIDE) {
  const mask = new Float32Array(side * side);
  const edges = edgesOf(path);
  const rows = 5; // lines looked at in each row of pixels
  for (let row = 0; row < side * rows; row++) {
    const y = (row + 0.5) / rows;
    const hits = [];
    for (const [x0, y0, x1, y1] of edges) if ((y0 <= y) !== (y1 <= y)) hits.push([x0 + ((y - y0) / (y1 - y0)) * (x1 - x0), y1 > y0 ? 1 : -1]);
    hits.sort((a, b) => a[0] - b[0]);
    let winding = 0;
    const base = Math.floor(row / rows) * side;
    for (let i = 0; i + 1 < hits.length; i++) {
      winding += hits[i][1];
      if (!winding) continue;
      const from = Math.max(0, hits[i][0]), to = Math.min(side, hits[i + 1][0]);
      for (let x = Math.floor(from); x < to; x++) mask[base + x] += (Math.min(to, x + 1) - Math.max(from, x)) / rows;
    }
  }
  return mask;
}

// icon: decodePng(...) of the game's icon -> the PNG with `minutes` on it
export async function drawOverlay(icon, minutes) {
  const mask = coverage(overlayPath(minutes));
  const out = new Uint8Array(SIDE * SIDE * 3);
  const { width, height, rgb } = icon;
  for (let y = 0; y < SIDE; y++) {
    const fy = Math.min(height - 1, Math.max(0, ((y + 0.5) * height) / SIDE - 0.5)), y0 = Math.floor(fy), y1 = Math.min(height - 1, y0 + 1);
    for (let x = 0; x < SIDE; x++) {
      const fx = Math.min(width - 1, Math.max(0, ((x + 0.5) * width) / SIDE - 0.5)), x0 = Math.floor(fx), x1 = Math.min(width - 1, x0 + 1);
      const at = y * SIDE + x;
      const white = Math.min(1, mask[at]);
      for (let c = 0; c < 3; c++) {
        const top = rgb[(y0 * width + x0) * 3 + c] * (1 - fx + x0) + rgb[(y0 * width + x1) * 3 + c] * (fx - x0);
        const low = rgb[(y1 * width + x0) * 3 + c] * (1 - fx + x0) + rgb[(y1 * width + x1) * 3 + c] * (fx - x0);
        const dimmed = (top * (1 - fy + y0) + low * (fy - y0)) * (1 - DIM);
        out[at * 3 + c] = Math.round(dimmed + (255 - dimmed) * white);
      }
    }
  }
  return encodePng(SIDE, SIDE, out);
}
