/**
 * The job palette, measured by code (build plan 2026-12-05, E4; research 05 §3 idea 4).
 *
 *  - measureReferencePalette: the dominant colours of the character reference pictures (k-means in Lab colour
 *    space on a small copy of each picture), with their share of the picture and which picture they came from.
 *    The designer then assigns swatches to parts (src/state/traits.ts writes the "## Job palette" section).
 *  - runPaletteCheck, after the colour pass: the base fills of artwork.ai (as the Illustrator connector reports
 *    them) against the job palette and the brand colours. Shading, highlights, line art and sketch are left out:
 *    light and shadow legitimately shift colours. A fill further than the threshold (CIEDE2000) from every allowed
 *    colour is reported. Advisory: it never blocks or throws; without fill data it says "not checked".
 *
 * The threshold is a first guess, not tuned on real jobs yet.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { StructureResult } from './structure';
import { jobPaletteFrom, type MeasuredPalette, type PaletteCheck, type PaletteFinding, type Swatch } from '../src/state/traits';
import type { HygienePath, Rgba } from '../src/state/sellable';
import { decodePng, rasterizeSvg, resizeRgba } from './raster';

export type Lab = [number, number, number];

/* ---------- colour maths ---------- */

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fLab = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);

/** sRGB (0–255) to CIE Lab (D65). */
export function rgbToLab(r: number, g: number, b: number): Lab {
  const R = lin(r / 255), G = lin(g / 255), B = lin(b / 255);
  const x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  const y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
  const fx = fLab(x), fy = fLab(y), fz = fLab(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export const hexToRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
export const hexToLab = (hex: string): Lab => rgbToLab(...hexToRgb(hex));
const hexOf = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();

/** The CIEDE2000 colour difference (Sharma, Wu & Dalal 2005). About 2 is barely visible; 10 is clearly another colour. */
export function deltaE2000(a: Lab, b: Lab): number {
  const [L1, a1, b1] = a;
  const [L2, a2, b2] = b;
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const hp = (x: number, y: number) => (x === 0 && y === 0 ? 0 : (Math.atan2(y, x) / rad + 360) % 360);
  const h1p = hp(a1p, b1), h2p = hp(a2p, b2);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * rad);
  const Lmp = (L1 + L2) / 2;
  const Cmp = (C1p + C2p) / 2;
  let hmp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hmp = (h1p + h2p) / 2;
    else hmp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
  }
  const T = 1 - 0.17 * Math.cos((hmp - 30) * rad) + 0.24 * Math.cos(2 * hmp * rad) + 0.32 * Math.cos((3 * hmp + 6) * rad) - 0.2 * Math.cos((4 * hmp - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hmp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lmp - 50) ** 2) / Math.sqrt(20 + (Lmp - 50) ** 2);
  const Sc = 1 + 0.045 * Cmp;
  const Sh = 1 + 0.015 * Cmp * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  return Math.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh));
}

/* ---------- dominant colours ---------- */

interface Bin { w: number; r: number; g: number; b: number; lab: Lab }
const MIN_SHARE = 0.02;
const MERGE_BELOW = 5;

/**
 * The picture's main colours, biggest share first: opaque pixels are put in small colour bins, then k-means in Lab
 * (deterministic start: the biggest bin, then each next centre is the bin furthest from the ones chosen, by weight).
 * Shades closer than ΔE 5 are merged; colours under 2% of the picture are left out.
 */
export function dominantColours(img: Rgba, k = 8): Array<{ hex: string; share: number }> {
  const bins = new Map<number, Bin>();
  let total = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] < 128) continue;
    const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const bin = bins.get(key) ?? { w: 0, r: 0, g: 0, b: 0, lab: [0, 0, 0] as Lab };
    bin.w += 1; bin.r += r; bin.g += g; bin.b += b;
    bins.set(key, bin);
    total += 1;
  }
  if (!total) return [];
  const list = [...bins.entries()].sort((x, y) => y[1].w - x[1].w || x[0] - y[0]).map(([, v]) => {
    v.lab = rgbToLab(v.r / v.w, v.g / v.w, v.b / v.w);
    return v;
  });
  const d2 = (a: Lab, b: Lab) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const centres: Lab[] = [list[0].lab];
  while (centres.length < Math.min(k, list.length)) {
    let best = -1, bestScore = 0;
    list.forEach((v, i) => {
      const s = v.w * Math.min(...centres.map((c) => d2(c, v.lab)));
      if (s > bestScore) { bestScore = s; best = i; }
    });
    if (best < 0) break;
    centres.push(list[best].lab);
  }
  let assign = new Array<number>(list.length).fill(0);
  for (let iter = 0; iter < 20; iter++) {
    const next = list.map((v) => {
      let bi = 0;
      centres.forEach((c, ci) => { if (d2(c, v.lab) < d2(centres[bi], v.lab)) bi = ci; });
      return bi;
    });
    const sums = centres.map(() => ({ w: 0, L: 0, a: 0, b: 0 }));
    list.forEach((v, i) => { const s = sums[next[i]]; s.w += v.w; s.L += v.lab[0] * v.w; s.a += v.lab[1] * v.w; s.b += v.lab[2] * v.w; });
    sums.forEach((s, ci) => { if (s.w) centres[ci] = [s.L / s.w, s.a / s.w, s.b / s.w]; });
    const same = next.every((x, i) => x === assign[i]);
    assign = next;
    if (same && iter > 0) break;
  }
  // each cluster's colour is the average of its real pixels (so a flat colour comes back exactly)
  let groups = centres.map((_, ci) => {
    const s = { w: 0, r: 0, g: 0, b: 0 };
    list.forEach((v, i) => { if (assign[i] === ci) { s.w += v.w; s.r += v.r; s.g += v.g; s.b += v.b; } });
    return s;
  }).filter((s) => s.w > 0);
  // merge shades that are almost the same colour
  for (let merged = true; merged;) {
    merged = false;
    groups.sort((x, y) => y.w - x.w);
    outer: for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
      const A = groups[i], B = groups[j];
      if (deltaE2000(rgbToLab(A.r / A.w, A.g / A.w, A.b / A.w), rgbToLab(B.r / B.w, B.g / B.w, B.b / B.w)) < MERGE_BELOW) {
        groups[i] = { w: A.w + B.w, r: A.r + B.r, g: A.g + B.g, b: A.b + B.b };
        groups = groups.filter((_, x) => x !== j);
        merged = true;
        break outer;
      }
    }
  }
  return groups
    .filter((s) => s.w / total >= MIN_SHARE)
    .sort((x, y) => y.w - x.w)
    .map((s) => ({ hex: hexOf(s.r / s.w, s.g / s.w, s.b / s.w), share: Math.round((s.w / total) * 1000) / 1000 }));
}

/* ---------- the reference pictures ---------- */

type Ref = { mime: string; ext: string; base64: string; role: string };
export interface PaletteDeps {
  /** any picture as a PNG (the default draws it in the browser, so JPEG and WebP work too) */
  toPng?: (mime: string, base64: string) => Promise<Buffer>;
}
const SIDE = 256;
const browserPng = (mime: string, base64: string) => rasterizeSvg(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIDE}" height="${SIDE}" viewBox="0 0 ${SIDE} ${SIDE}"><image href="data:${mime};base64,${base64}" width="${SIDE}" height="${SIDE}" preserveAspectRatio="xMidYMid meet"/></svg>`,
  { width: SIDE, height: SIDE }, true,
);
const MAX_SWATCHES = 24;

/**
 * The dominant colours of the character pictures (picture 1 = the main reference, then the extra ones in order, as
 * the refiner numbers them). Style and background pictures are left out: another style's colours would mislead.
 * With no character picture, every picture that is not a style or background picture is used.
 */
export async function measureReferencePalette(job: { reference: Ref | null; moreReferences?: Ref[] }, deps: PaletteDeps = {}): Promise<MeasuredPalette> {
  const all = [job.reference, ...(job.moreReferences ?? [])].map((r, i) => (r ? { r, label: `picture ${i + 1}` } : null)).filter((x): x is { r: Ref; label: string } => x !== null);
  const is = (x: { r: Ref }, word: string) => x.r.role.toLowerCase().includes(word);
  const character = all.filter((x) => is(x, 'character'));
  const use = character.length ? character : all.filter((x) => !is(x, 'style') && !is(x, 'background'));
  const swatches: Swatch[] = [];
  const notes: string[] = [];
  if (!all.length) notes.push('There are no reference pictures to measure.');
  else if (!use.length) notes.push('Only style or background pictures were sent, so no character colours were measured.');
  for (const { r, label } of use) {
    try {
      let img: Rgba | null = null;
      if (r.ext.toLowerCase() === 'png') {
        try { img = decodePng(Buffer.from(r.base64, 'base64')); } catch { img = null; }
      }
      if (!img) img = decodePng(await (deps.toPng ?? browserPng)(r.mime, r.base64));
      if (Math.max(img.width, img.height) > 160) img = resizeRgba(img, 160);
      for (const s of dominantColours(img)) swatches.push({ ...s, from: label });
    } catch (e) {
      notes.push(`${label} could not be read: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
    }
  }
  return { swatches: swatches.slice(0, MAX_SWATCHES), notes };
}

/* ---------- the check after the colour pass ---------- */

/** Names that are not a base fill: shading and light, line art and sketch, effects. */
const NOT_BASE = /shad|highlight|light|glow|rim|shine|gloss|blush|gradient|texture|effect|\bfx\b|line ?art|lineart|\bink\b|outline|sketch|construction/i;

/** The visible, filled, closed base-fill paths that carry a fill colour, with where they are. */
export function baseFills(paths: HygienePath[]): Array<{ where: string; hex: string }> {
  return paths
    .filter((p) => p.filled && p.closed && !p.hidden && p.fill && !NOT_BASE.test(`${p.layer} ${p.group ?? ''} ${p.name ?? ''}`))
    .map((p) => ({ where: [p.group || p.layer, p.name].filter(Boolean).join(' / '), hex: p.fill! }));
}

/** Each fill further than `threshold` from every allowed colour, with the nearest one (each place and colour once). */
export function paletteFindings(fills: Array<{ where: string; hex: string }>, allowed: Array<{ part: string; hex: string }>, threshold: number): PaletteFinding[] {
  const labs = allowed.map((a) => ({ ...a, lab: hexToLab(a.hex) }));
  const seen = new Set<string>();
  const out: PaletteFinding[] = [];
  for (const f of fills) {
    const key = `${f.where}|${f.hex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const lab = hexToLab(f.hex);
    let nearest: { part: string; hex: string } | null = null;
    let best = Infinity;
    for (const a of labs) {
      const d = deltaE2000(lab, a.lab);
      if (d < best) { best = d; nearest = { part: a.part, hex: a.hex }; }
    }
    if (best > threshold) out.push({ where: f.where, hex: f.hex, nearest, deltaE: Math.round(best * 10) / 10 });
  }
  return out;
}

export const PALETTE_THRESHOLD = 10;

export interface PaletteCheckInput {
  refinedBrief: string | null | undefined;
  /** the job settings' locked (brand) colours: allowed too */
  settingsPalette: string[];
  /** production/output (holds artwork.ai) */
  out: string;
  logs: string;
  run: number;
  /** reads artwork.ai's structure (the Illustrator connector); null when there is none for this job */
  check: ((file: string) => Promise<StructureResult>) | null;
}

/** After the colour pass: base fills against the job palette. Writes logs/palette-run-<n>.json; never throws. */
export async function runPaletteCheck(i: PaletteCheckInput): Promise<PaletteCheck> {
  const allowed = [...jobPaletteFrom(i.refinedBrief), ...i.settingsPalette.filter((h) => /^#[0-9a-f]{6}$/i.test(h)).map((hex) => ({ part: 'brand', hex: hex.toUpperCase() }))];
  const base = { run: i.run, threshold: PALETTE_THRESHOLD, checkedFills: 0, outside: [] as PaletteFinding[] };
  let result: PaletteCheck;
  if (!jobPaletteFrom(i.refinedBrief).length) result = { ...base, status: 'no_palette', reason: null };
  else if (!i.check) result = { ...base, status: 'not_checked', reason: 'only the Illustrator connector reports fill colours, and it is not used for this job' };
  else {
    let st: StructureResult;
    try {
      st = await i.check(path.join(i.out, 'artwork.ai'));
    } catch (e) {
      st = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    const fills = st.ok ? baseFills(st.report.hygiene?.paths ?? []) : [];
    if (!st.ok) result = { ...base, status: 'not_checked', reason: `the structure check could not run: ${st.error.slice(0, 200)}` };
    else if (!fills.length) result = { ...base, status: 'not_checked', reason: 'the Illustrator connector sent no fill colours for the base fills' };
    else result = { ...base, status: 'checked', reason: null, checkedFills: fills.length, outside: paletteFindings(fills, allowed, PALETTE_THRESHOLD) };
  }
  try {
    await fs.mkdir(i.logs, { recursive: true });
    await fs.writeFile(path.join(i.logs, `palette-run-${i.run}.json`), `${JSON.stringify({ ...result, palette: allowed }, null, 2)}\n`);
  } catch {
    /* advisory: a log that cannot be written never stops the job */
  }
  return result;
}
