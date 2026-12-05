import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { decodePng, encodePng, resizeRgba } from './raster';
import { runSellableCheck } from './sellable';
import { structureChecker } from './structure';
import type { Rgba } from '../src/state/sellable';
import type { StructureReport } from '../src/state/quality';

/* ---------- fixtures ---------- */

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

/** An independent 8-bit RGB PNG writer that uses every row filter (0-4), so the decoder's un-filtering is tested. */
function rgbPngAllFilters(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Buffer {
  const bpp = 3;
  const raw: number[] = [];
  let prev = new Array(w * bpp).fill(0);
  for (let y = 0; y < h; y++) {
    const row: number[] = [];
    for (let x = 0; x < w; x++) row.push(...px(x, y));
    const f = y % 5;
    raw.push(f);
    for (let i = 0; i < row.length; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      raw.push((row[i] - pred + 256) & 0xff);
    }
    prev = row;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(raw))), chunk('IEND', Buffer.alloc(0))]);
}

/** A transparent canvas with an opaque filled circle and a thin ring. */
function emoteArt(size: number, fill: [number, number, number]): Rgba {
  const data = new Uint8Array(size * size * 4);
  const c = size / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
    if (d < size * 0.4) data.set([...fill, 255], (y * size + x) * 4);
  }
  return { width: size, height: size, data };
}

async function jobDirs() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-sellable-'));
  const out = path.join(root, 'output');
  const logs = path.join(root, 'logs');
  await fs.mkdir(out, { recursive: true });
  await fs.mkdir(logs, { recursive: true });
  return { root, out, logs };
}

/* ---------- raster helpers ---------- */

describe('PNG helpers in raster.ts (decode, encode, resize)', () => {
  it('decodes an independently written PNG that uses every row filter', () => {
    const png = rgbPngAllFilters(7, 6, (x, y) => [x * 30, y * 40, (x * y * 7) & 0xff]);
    const img = decodePng(png);
    expect([img.width, img.height]).toEqual([7, 6]);
    for (let y = 0; y < 6; y++) for (let x = 0; x < 7; x++) {
      expect(Array.from(img.data.subarray((y * 7 + x) * 4, (y * 7 + x) * 4 + 4))).toEqual([x * 30, y * 40, (x * y * 7) & 0xff, 255]);
    }
  });

  it('round-trips RGBA through encode and decode', () => {
    const img = emoteArt(20, [200, 40, 90]);
    const back = decodePng(encodePng(img));
    expect(back.width).toBe(20);
    expect(Buffer.from(back.data).equals(Buffer.from(img.data))).toBe(true);
  });

  it('refuses what is not a PNG', () => {
    expect(() => decodePng(Buffer.from('not a png at all'))).toThrow(/PNG/);
  });

  it('shrinks to a square emote size, keeping the aspect with transparent padding and averaging colours', () => {
    const half = { width: 40, height: 20, data: new Uint8Array(40 * 20 * 4) };
    for (let i = 0; i < 40 * 20; i++) half.data.set(i % 40 < 20 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
    const small = resizeRgba(half, 28);
    expect([small.width, small.height]).toEqual([28, 28]);
    const at = (x: number, y: number) => Array.from(small.data.subarray((y * 28 + x) * 4, (y * 28 + x) * 4 + 4));
    expect(at(0, 0)[3]).toBe(0); // padding above
    expect(at(3, 14)).toEqual([255, 0, 0, 255]);
    expect(at(24, 14)).toEqual([0, 0, 255, 255]);
    // a fully transparent pixel never bleeds its (black) colour into the edge
    const edge = resizeRgba(emoteArt(112, [250, 250, 250]), 28);
    for (let i = 0; i < edge.data.length; i += 4) if (edge.data[i + 3] > 0) expect(edge.data[i]).toBeGreaterThan(240);
  });
});

/* ---------- the Illustrator data the structure check may carry ---------- */

describe('the structure check reads the optional hygiene data', () => {
  const node = (script: string) => ({ command: process.execPath, args: ['-e', script, '--'] });
  const base = { compoundPaths: 0, clipping: 0, layers: ['fox/mouth/lineart'], groups: ['fox'], generic: [] };

  it('keeps well-formed path data (points, closed, fill, strokeWidth, hidden) and the artboard', async () => {
    const hygiene = {
      artboard: { width: 1120, height: 1120 },
      paths: [{ layer: 'fox', group: 'line/outer', name: 'outline', points: 12, closed: true, filled: false, stroked: true, strokeWidth: 6, hidden: false, locked: false, area: 900 }],
      emptyGroups: [], emptyLayers: ['Layer 2'],
    };
    const r = await structureChecker(node(`console.log(JSON.stringify({ ok: true, result: ${JSON.stringify({ ...base, hygiene })} }))`))({ file: 'a.ai', jobId: 'x' });
    expect(r.ok && r.report.hygiene).toEqual(hygiene);
  });

  it('drops malformed hygiene data (not checked), but still never calls a bad base reply clean', async () => {
    const r = await structureChecker(node(`console.log(JSON.stringify({ ok: true, result: ${JSON.stringify({ ...base, hygiene: { paths: [{ points: 'many' }] } })} }))`))({ file: 'a.ai', jobId: 'x' });
    expect(r.ok).toBe(true);
    expect(r.ok && r.report.hygiene).toBeUndefined();
    const plain = await structureChecker(node(`console.log(JSON.stringify({ ok: true, result: ${JSON.stringify(base)} }))`))({ file: 'a.ai', jobId: 'x' });
    expect(plain.ok && plain.report).toEqual(base);
  });
});

/* ---------- the whole check, as the final review runs it ---------- */

describe('runSellableCheck at the final review', () => {
  it('exports 28/56/112/128 px on light and dark backgrounds, writes the report, and flags a dark emote on the dark chat', async () => {
    const { out, logs } = await jobDirs();
    await fs.writeFile(path.join(out, 'preview.png'), encodePng(emoteArt(448, [12, 12, 14])));
    const report = await runSellableCheck({ out, logs, run: 2, structure: null, templateId: 'static-emotes' });
    expect(report.emoteSize).toBe(true);
    expect(report.sizes.map((s) => `${s.size}-${s.background}`)).toEqual(['28-light', '28-dark', '56-light', '56-dark', '112-light', '112-dark', '128-light', '128-dark']);
    const dark28 = report.sizes.find((s) => s.size === 28 && s.background === 'dark');
    const light28 = report.sizes.find((s) => s.size === 28 && s.background === 'light');
    expect(dark28!.contrast).toBeLessThan(0.5);
    expect(light28!.contrast).toBeGreaterThan(0.9);
    const by = Object.fromEntries(report.items.map((i) => [i.id, i]));
    expect(by.readability.status).toBe('warn');
    expect(report.warnings.some((w) => /dark/.test(w))).toBe(true);
    // no Illustrator data: those checks say so instead of passing
    for (const id of ['line_weight', 'thinnest_line', 'stray_points', 'open_filled', 'layer_names']) expect(by[id].status).toBe('not checked');
    expect(by.file_size_twitch.label).toMatch(/unverified/i);
    // the files the designer can look at
    const files = await fs.readdir(path.join(logs, 'sellable-run-2'));
    expect(files).toEqual(expect.arrayContaining(['emote-28-light.png', 'emote-28-dark.png', 'emote-128-dark.png']));
    const saved = JSON.parse(await fs.readFile(path.join(logs, 'sellable-run-2.json'), 'utf8'));
    expect(saved.items.length).toBe(report.items.length);
    const strip = decodePng(await fs.readFile(path.join(logs, 'sellable-run-2', 'emote-28-dark.png')));
    expect([strip.width, strip.height]).toEqual([28, 28]);
  });

  it('uses the structure report for line weights, stray points and layer names', async () => {
    const { out, logs } = await jobDirs();
    await fs.writeFile(path.join(out, 'preview.png'), encodePng(emoteArt(112, [240, 120, 40])));
    const structure: StructureReport = {
      compoundPaths: 0, clipping: 0, layers: ['fox/mouth/lineart', 'Layer 7'], groups: ['fox'], generic: [],
      hygiene: {
        artboard: { width: 1120, height: 1120 },
        paths: [
          { layer: 'fox', group: 'line/outer', name: 'outline', points: 20, closed: true, filled: false, stroked: true, strokeWidth: 2, hidden: false, locked: false, area: 500 },
          { layer: 'fox', group: 'line/inner', name: 'brow', points: 6, closed: false, filled: false, stroked: true, strokeWidth: 5, hidden: false, locked: false, area: 0 },
          { layer: 'fox', name: 'dot', points: 1, closed: false, filled: false, stroked: false, strokeWidth: 0, hidden: false, locked: false, area: 0 },
        ],
        emptyGroups: [], emptyLayers: [],
      },
    };
    const report = await runSellableCheck({ out, logs, run: 1, structure, templateId: 'static-emotes' });
    const by = Object.fromEntries(report.items.map((i) => [i.id, i]));
    expect(by.line_weight.status).toBe('warn');
    expect(by.thinnest_line.status).toBe('warn');
    expect(by.stray_points.status).toBe('warn');
    expect(by.layer_names.detail).toMatch(/Layer 7/);
    expect(by.open_filled.status).toBe('ok');
  });

  it('never throws: a missing or broken preview makes the raster checks "not checked"', async () => {
    const { out, logs } = await jobDirs();
    const none = await runSellableCheck({ out, logs, run: 1, structure: null, templateId: 'static-emotes' });
    expect(none.items.find((i) => i.id === 'readability')?.status).toBe('not checked');
    expect(none.sizes).toEqual([]);
    await fs.writeFile(path.join(out, 'preview.png'), 'garbage');
    const broken = await runSellableCheck({ out, logs, run: 2, structure: null, templateId: null });
    expect(broken.items.find((i) => i.id === 'readability')?.detail).toMatch(/could not read/i);
  });

  it('only informs (no readability warning) for artwork that is not emote-sized', async () => {
    const { out, logs } = await jobDirs();
    await fs.writeFile(path.join(out, 'preview.png'), encodePng(emoteArt(112, [12, 12, 14])));
    const report = await runSellableCheck({ out, logs, run: 1, structure: null, templateId: 'stream-overlay' });
    expect(report.emoteSize).toBe(false);
    expect(report.items.find((i) => i.id === 'readability')?.status).toBe('info');
    expect(report.warnings.some((w) => /dark/.test(w))).toBe(false);
  });
});
