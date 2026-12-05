/**
 * Renders a checked SVG to PNG in a real browser (the installed Chrome by default, as the E2E tests use;
 * LUMORA_BROWSER_CHANNEL="" uses Playwright's own Chromium). JavaScript is off and every network request is
 * refused, so the render can only draw what is in the SVG itself.
 */
import { chromium, type Browser } from '@playwright/test';
import { deflateSync, inflateSync } from 'node:zlib';
import type { Rgba } from '../src/state/sellable';

export interface RasterSize { width: number; height: number }

async function launch(): Promise<Browser> {
  const channel = process.env.LUMORA_BROWSER_CHANNEL ?? 'chrome';
  try {
    return await chromium.launch(channel ? { channel } : {});
  } catch (e) {
    if (!channel) throw e;
    return chromium.launch();
  }
}

/** One PNG per SVG, in order; `transparent` keeps empty canvas see-through (for single assets). */
export async function rasterizeSvgs(items: Array<{ svg: string; transparent?: boolean }>, size: RasterSize): Promise<Buffer[]> {
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: size, javaScriptEnabled: false, deviceScaleFactor: 1 });
    await context.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
    const page = await context.newPage();
    const out: Buffer[] = [];
    for (const item of items) {
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent}svg{display:block;width:${size.width}px;height:${size.height}px}</style></head><body>${item.svg}</body></html>`;
      await page.setContent(html, { waitUntil: 'load' });
      out.push(await page.screenshot({ type: 'png', omitBackground: item.transparent === true, clip: { x: 0, y: 0, ...size } }));
    }
    return out;
  } finally {
    await browser.close();
  }
}

export async function rasterizeSvg(svg: string, size: RasterSize, transparent = false): Promise<Buffer> {
  return (await rasterizeSvgs([{ svg, transparent }], size))[0];
}

/* ---------- PNG decode / encode / resize (pure Node; the sellable-file check shrinks the preview with these) ---------- */


const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** An 8- or 16-bit, non-interlaced PNG (grey, RGB, palette, grey+alpha, RGBA) as 8-bit RGBA. Throws on anything else. */
export function decodePng(buf: Buffer): Rgba {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Not a PNG file.');
  let pos = 8;
  let w = 0, h = 0, depth = 0, type = -1, interlace = 0;
  let palette: Buffer | null = null;
  let trns: Buffer | null = null;
  const idat: Buffer[] = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.subarray(pos + 4, pos + 8).toString('latin1');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (data.length !== len) throw new Error('Truncated PNG file.');
    if (name === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (name === 'PLTE') palette = data;
    else if (name === 'tRNS') trns = data;
    else if (name === 'IDAT') idat.push(data);
    else if (name === 'IEND') break;
    pos += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!w || !h || !channels || interlace !== 0 || !(depth === 8 || (depth === 16 && type !== 3)) || (type === 3 && !palette)) {
    throw new Error(`Unsupported PNG (colour type ${type}, ${depth}-bit${interlace ? ', interlaced' : ''}).`);
  }
  if (w * h > 64_000_000) throw new Error('PNG too large to check.');
  const bpp = (channels * depth) / 8;
  const stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < h * (stride + 1)) throw new Error('Truncated PNG image data.');
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[row + i - bpp] : 0;
      const b = y > 0 ? px[row - stride + i] : 0;
      const c = i >= bpp && y > 0 ? px[row - stride + i - bpp] : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (f !== 0) throw new Error(`Bad PNG row filter ${f}.`);
      px[row + i] = (raw[src + i] + pred) & 0xff;
    }
  }
  const out = new Uint8Array(w * h * 4);
  const step = depth / 8;
  const sample = (i: number, ch: number) => px[i * bpp + ch * step]; // the high byte of 16-bit samples
  const trnsGrey = trns && type === 0 && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
  const trnsRgb = trns && type === 2 && trns.length >= 6 ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)] : null;
  const full = (i: number, ch: number) => (depth === 16 ? px.readUInt16BE(i * bpp + ch * 2) : px[i * bpp + ch]);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (type === 6) out.set([sample(i, 0), sample(i, 1), sample(i, 2), sample(i, 3)], o);
    else if (type === 2) out.set([sample(i, 0), sample(i, 1), sample(i, 2), trnsRgb && trnsRgb.every((v, k) => v === full(i, k)) ? 0 : 255], o);
    else if (type === 4) out.set([sample(i, 0), sample(i, 0), sample(i, 0), sample(i, 1)], o);
    else if (type === 0) out.set([sample(i, 0), sample(i, 0), sample(i, 0), full(i, 0) === trnsGrey ? 0 : 255], o);
    else {
      const k = px[i];
      out.set([palette![k * 3] ?? 0, palette![k * 3 + 1] ?? 0, palette![k * 3 + 2] ?? 0, trns && k < trns.length ? trns[k] : 255], o);
    }
  }
  return { width: w, height: h, data: out };
}

function pngChunk(name: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** An 8-bit RGBA PNG. */
export function encodePng(img: Rgba): Buffer {
  const { width: w, height: h, data } = img;
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) Buffer.from(data.buffer, data.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

/** Source index ranges and weights for an area-average from n to m samples. */
function areaWeights(n: number, m: number): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  for (let t = 0; t < m; t++) {
    const s0 = (t * n) / m;
    const s1 = ((t + 1) * n) / m;
    const ws: Array<[number, number]> = [];
    for (let s = Math.floor(s0); s < Math.min(n, Math.ceil(s1)); s++) {
      const wgt = Math.min(s + 1, s1) - Math.max(s, s0);
      if (wgt > 1e-9) ws.push([s, wgt]);
    }
    out.push(ws);
  }
  return out;
}

/**
 * Shrinks (or grows) the image to fit a size×size square, centred, with see-through padding, averaging areas
 * with premultiplied alpha so see-through pixels never bleed their colour into the edges.
 */
export function resizeRgba(img: Rgba, size: number): Rgba {
  const { width: w, height: h, data } = img;
  const scale = size / Math.max(w, h);
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  const ox = Math.floor((size - tw) / 2);
  const oy = Math.floor((size - th) / 2);
  const wx = areaWeights(w, tw);
  const wy = areaWeights(h, th);
  // horizontal pass: tw × h, premultiplied
  const mid = new Float64Array(tw * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < tw; x++) {
    const o = (y * tw + x) * 4;
    for (const [s, wgt] of wx[x]) {
      const i = (y * w + s) * 4;
      const a = (data[i + 3] / 255) * wgt;
      mid[o] += data[i] * a; mid[o + 1] += data[i + 1] * a; mid[o + 2] += data[i + 2] * a; mid[o + 3] += a;
    }
  }
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    let r = 0, g = 0, b = 0, a = 0, area = 0;
    for (const [s, wgt] of wy[y]) {
      const i = (s * tw + x) * 4;
      r += mid[i] * wgt; g += mid[i + 1] * wgt; b += mid[i + 2] * wgt; a += mid[i + 3] * wgt;
    }
    for (const [, wgt] of wy[y]) area += wgt;
    area *= wx[x].reduce((sum, [, wgt]) => sum + wgt, 0);
    const o = ((y + oy) * size + x + ox) * 4;
    if (a <= 1e-9) continue;
    out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); out[o + 3] = Math.round((a / area) * 255);
  }
  return { width: size, height: size, data: out };
}

/** The image blended onto a solid background (what a chat shows). */
export function flattenOn(img: Rgba, rgb: readonly [number, number, number]): Rgba {
  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < img.data.length; i += 4) {
    const a = img.data[i + 3] / 255;
    for (let k = 0; k < 3; k++) out[i + k] = Math.round(img.data[i + k] * a + rgb[k] * (1 - a));
    out[i + 3] = 255;
  }
  return { width: img.width, height: img.height, data: out };
}

/**
 * C5 part checks: a plain background for a capture. The most common colour on the picture's border is taken as the
 * background, and every pixel of that colour (within `tolerance` per channel) connected to the border becomes
 * see-through, so the part can be cropped and put on plain white (concept-critique's zoomCrop). A picture that is
 * already see-through on its border is returned as it is.
 */
export function knockOutBackground(img: Rgba, tolerance = 24): Rgba {
  const { width: w, height: h, data } = img;
  if (w === 0 || h === 0) return img;
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1);
  if (border.some((p) => data[p * 4 + 3] < 255)) return img;
  const tally = new Map<number, number>();
  for (const p of border) {
    const k = ((data[p * 4] >> 3) << 10) | ((data[p * 4 + 1] >> 3) << 5) | (data[p * 4 + 2] >> 3);
    tally.set(k, (tally.get(k) ?? 0) + 1);
  }
  const top = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const sample = border.find((p) => (((data[p * 4] >> 3) << 10) | ((data[p * 4 + 1] >> 3) << 5) | (data[p * 4 + 2] >> 3)) === top)!;
  const bg = [data[sample * 4], data[sample * 4 + 1], data[sample * 4 + 2]];
  const near = (p: number) => Math.abs(data[p * 4] - bg[0]) <= tolerance && Math.abs(data[p * 4 + 1] - bg[1]) <= tolerance && Math.abs(data[p * 4 + 2] - bg[2]) <= tolerance;
  const out = new Uint8Array(data);
  const seen = new Uint8Array(w * h);
  const stack = border.filter(near);
  for (const p of stack) seen[p] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    out[p * 4 + 3] = 0;
    const x = p % w, y = (p - x) / w;
    for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
      if (q >= 0 && !seen[q] && near(q)) { seen[q] = 1; stack.push(q); }
    }
  }
  return { width: w, height: h, data: out };
}
