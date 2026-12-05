/**
 * The sellable-file check (idea E7) at the final review: does the finished art still read at the sizes clients
 * see it, and is the file a designer opens clean? Advisory only for now (thresholds are estimates until the
 * designers tune them): every finding is a warning, never a block, and anything we have no data for is
 * "not checked" — never "clean".
 *
 * Pure rules only, so the server, the browser and the tests share one source of truth. The pixel work (PNG
 * decode, resize) lives in server/raster.ts; the run itself in server/sellable.ts.
 */
import { getTemplate } from './catalog';

/* ---------- inputs ---------- */

/** An 8-bit RGBA image, rows top to bottom, not premultiplied. */
export interface Rgba { width: number; height: number; data: Uint8Array }

/** One path as the Illustrator connector's `doc structure` reports it (optional `hygiene` data). Units: points. */
export interface HygienePath {
  layer: string;
  group?: string;
  name?: string;
  points: number;
  closed: boolean;
  filled: boolean;
  stroked: boolean;
  strokeWidth: number;
  hidden: boolean;
  locked: boolean;
  area: number;
  /** the fill colour as #RRGGBB, when the connector sends it (the palette check after the colour pass reads it) */
  fill?: string;
}
export interface StructureHygiene {
  artboard: { width: number; height: number } | null;
  paths: HygienePath[];
  emptyGroups: string[];
  emptyLayers: string[];
}

/* ---------- platform presets ---------- */

export const EMOTE_SIZES = [28, 56, 112, 128] as const;

/** Chat backgrounds the emote is shown on (Twitch light chat, Twitch dark chat). */
export const BACKGROUNDS = {
  light: { name: 'light chat', rgb: [247, 247, 248] as [number, number, number] },
  dark: { name: 'dark chat', rgb: [24, 24, 27] as [number, number, number] },
} as const;
export type Background = keyof typeof BACKGROUNDS;

export interface PlatformLimit { id: string; platform: string; sizes: number[]; maxBytes: number; verified: boolean; source: string; label: string }

export const PLATFORM_LIMITS: PlatformLimit[] = [
  {
    id: 'twitch', platform: 'Twitch emote', sizes: [28, 56, 112], maxBytes: 1024 * 1024, verified: false,
    source: 'https://www.kapwing.com/resources/twitch-emote-size-how-to-resize-pictures-for-twitch-emotes/',
    label: 'Twitch emote: 28/56/112 px, up to 1 MB each (from third-party guides, unverified: check Twitch’s upload page)',
  },
  {
    id: 'discord', platform: 'Discord emoji', sizes: [128], maxBytes: 256 * 1024, verified: true,
    source: 'https://support.discord.com/hc/articles/360036479811',
    label: 'Discord emoji: 128 px, under 256 KB (Discord support article)',
  },
];

/** Estimates, to be tuned by the designers. */
export const THRESHOLDS = {
  /** share of the silhouette edge that must stand out (3:1, WCAG non-text contrast) from the chat background at 28 px */
  edgeShare: 0.5,
  edgeContrast: 3,
  /** thinnest line at 28 px, in pixels */
  minLinePx: 1,
  /** a closed path smaller than this (pt²) is a speck */
  tinyArea: 1,
} as const;

/** Artwork types judged at emote size (readability warnings); everything else only gets the numbers. */
export function isEmoteSize(templateId: string | null | undefined): boolean {
  if (!templateId) return false;
  return getTemplate(templateId)?.categoryId === 'emotes' || /emote|badge|sticker|emoji/i.test(templateId);
}

/* ---------- results ---------- */

export type CheckStatus = 'ok' | 'warn' | 'info' | 'not checked';
export interface SellableItem { id: string; label: string; status: CheckStatus; detail: string }
export interface SellableSize { size: number; background: Background; contrast: number; details: number; bytes: number; file: string }
export interface SellableReport {
  run: number;
  at: string;
  emoteSize: boolean;
  sizes: SellableSize[];
  items: SellableItem[];
  /** the warn items as one line each */
  warnings: string[];
  limits: PlatformLimit[];
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (x: number) => String(Math.round(x * 100) / 100);
const list = (xs: string[], max = 8) => `${xs.slice(0, max).join(', ')}${xs.length > max ? ` and ${xs.length - max} more` : ''}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pathName = (p: HygienePath) => [p.layer, p.group, p.name ?? '(unnamed)'].filter(Boolean).join('/');

/* ---------- raster readability ---------- */

const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrastRatio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/**
 * Share (0-1) of the silhouette's edge pixels that stand out at least 3:1 from the background, after blending
 * each pixel onto it. The edge is every opaque-enough pixel next to a see-through one or the image border.
 */
export function silhouetteContrast(img: Rgba, bg: readonly [number, number, number]): number {
  const { width: w, height: h, data } = img;
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] >= 128;
  const bgL = luminance(bg[0], bg[1], bg[2]);
  let edges = 0;
  let strong = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!solid(x, y)) continue;
    if (solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1)) continue;
    edges++;
    const i = (y * w + x) * 4;
    const a = data[i + 3] / 255;
    const mix = (k: number) => data[i + k] * a + bg[k] * (1 - a);
    if (contrastRatio(luminance(mix(0), mix(1), mix(2)), bgL) >= THRESHOLDS.edgeContrast) strong++;
  }
  return edges ? strong / edges : 0;
}

/** Separate shapes (same colour, 8 levels per channel, 4-connected) of at least 2 pixels: the detail that survives. */
export function detailCount(img: Rgba): number {
  const { width: w, height: h, data } = img;
  const key = new Int32Array(w * h).fill(-1);
  for (let i = 0; i < w * h; i++) if (data[i * 4 + 3] >= 128) key[i] = ((data[i * 4] >> 5) << 6) | ((data[i * 4 + 1] >> 5) << 3) | (data[i * 4 + 2] >> 5);
  const seen = new Uint8Array(w * h);
  let count = 0;
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (key[start] < 0 || seen[start]) continue;
    let area = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      area++;
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || seen[j] || key[j] !== key[start]) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (area >= 2) count++;
  }
  return count;
}

export function readabilityItem(rows: Array<Pick<SellableSize, 'size' | 'background' | 'contrast' | 'details'>>, emoteSize: boolean): SellableItem {
  const label = 'Readability at emote size (28/56/112/128 px, light and dark chat)';
  if (!rows.length) return { id: 'readability', label, status: 'not checked', detail: 'No preview to shrink.' };
  const smallest = Math.min(...rows.map((r) => r.size));
  const weak = rows.filter((r) => r.size === smallest && r.contrast < THRESHOLDS.edgeShare);
  const details = rows.filter((r) => r.background === 'light').map((r) => `${r.size} px: ${plural(r.details, 'shape')}`).join(', ');
  const edge = rows.filter((r) => r.size === smallest).map((r) => `${BACKGROUNDS[r.background].name} ${pct(r.contrast)}`).join(', ');
  const summary = `Edge that stands out at ${smallest} px: ${edge}. Detail kept: ${details}.`;
  if (!weak.length) return { id: 'readability', label, status: emoteSize ? 'ok' : 'info', detail: summary };
  const fade = `At ${smallest} px the outline fades into the ${weak.map((r) => BACKGROUNDS[r.background].name.replace(' chat', '')).join(' and ')} chat background (under ${pct(THRESHOLDS.edgeShare)} of the edge stands out 3:1; estimate). A contrasting outline or sticker border helps. ${summary}`;
  return { id: 'readability', label, status: emoteSize ? 'warn' : 'info', detail: emoteSize ? fade : `Not an emote-size artwork, for information: ${fade}` };
}

/* ---------- Illustrator data ---------- */

const NO_DATA = 'The Illustrator connector did not report path data for this file.';
const visibleStrokes = (h: StructureHygiene) => h.paths.filter((p) => !p.hidden && p.stroked && p.strokeWidth > 0);

/** The thinnest visible stroke, scaled to 28 px: under about 1 px it disappears. */
export function thinnestLineItem(h: StructureHygiene | null): SellableItem {
  const label = 'Thinnest line at 28 px';
  if (!h) return { id: 'thinnest_line', label, status: 'not checked', detail: NO_DATA };
  if (!h.artboard || !(Math.max(h.artboard.width, h.artboard.height) > 0)) return { id: 'thinnest_line', label, status: 'not checked', detail: 'No artboard size reported, so strokes cannot be scaled.' };
  const strokes = visibleStrokes(h);
  if (!strokes.length) return { id: 'thinnest_line', label, status: 'not checked', detail: 'No stroked paths (lines drawn as filled shapes cannot be measured from stroke data).' };
  const thin = strokes.reduce((a, b) => (b.strokeWidth < a.strokeWidth ? b : a));
  const px = (thin.strokeWidth * 28) / Math.max(h.artboard.width, h.artboard.height);
  const detail = `The thinnest line (${pathName(thin)}, ${num(thin.strokeWidth)} pt) is ${num(px)} px at 28 px.`;
  return px >= THRESHOLDS.minLinePx
    ? { id: 'thinnest_line', label, status: 'ok', detail }
    : { id: 'thinnest_line', label, status: 'warn', detail: `${detail} Under about ${THRESHOLDS.minLinePx} px it disappears (estimate); thicken it or drop it from the small sizes.` };
}

const TIERS = ['outer', 'inner', 'detail'] as const;
type Tier = (typeof TIERS)[number];
function tierOf(p: HygienePath): Tier | null {
  const s = `${p.group ?? ''}/${p.name ?? ''}`.toLowerCase();
  if (/outer|silhouette/.test(s)) return 'outer';
  if (/inner/.test(s)) return 'inner';
  if (/detail/.test(s)) return 'detail';
  return null;
}

/** Line-weight levels: outer lines thicker than inner ones, inner thicker than detail; never one uniform weight. */
export function lineWeightItem(h: StructureHygiene | null): SellableItem {
  const label = 'Line-weight levels (outer thicker than inner)';
  if (!h) return { id: 'line_weight', label, status: 'not checked', detail: NO_DATA };
  const strokes = visibleStrokes(h);
  if (strokes.length < 2) return { id: 'line_weight', label, status: 'not checked', detail: 'Fewer than two stroked paths (lines drawn as filled shapes cannot be measured from stroke data).' };
  const tiers = new Map<Tier, number[]>();
  for (const p of strokes) {
    const t = tierOf(p);
    if (t) tiers.set(t, [...(tiers.get(t) ?? []), p.strokeWidth]);
  }
  if (tiers.size >= 2) {
    const bad: string[] = [];
    for (let i = 0; i < TIERS.length; i++) for (let j = i + 1; j < TIERS.length; j++) {
      const hi = tiers.get(TIERS[i]);
      const lo = tiers.get(TIERS[j]);
      if (hi && lo && !(Math.min(...hi) > Math.max(...lo))) bad.push(`${TIERS[i]} lines (thinnest ${num(Math.min(...hi))} pt) are not thicker than ${TIERS[j]} lines (thickest ${num(Math.max(...lo))} pt)`);
    }
    const found = TIERS.filter((t) => tiers.has(t)).map((t) => `${t} ${num(Math.min(...tiers.get(t)!))}-${num(Math.max(...tiers.get(t)!))} pt`).join(', ');
    return bad.length ? { id: 'line_weight', label, status: 'warn', detail: `${bad.join('; ')}. (${found})` } : { id: 'line_weight', label, status: 'ok', detail: `Levels in order: ${found}.` };
  }
  const weights = [...new Set(strokes.map((p) => num(p.strokeWidth)))];
  if (weights.length === 1) return { id: 'line_weight', label, status: 'warn', detail: `One uniform weight (${weights[0]} pt) for all ${strokes.length} lines: a sign of machine-made line. Make the outer silhouette heavier than the inside lines.` };
  return { id: 'line_weight', label, status: 'ok', detail: `${weights.length} different weights. Name line groups line/outer, line/inner, line/detail so their order can be checked.` };
}

/** Stray points, open paths that have a fill, specks, empty groups/layers and hidden items. */
export function hygieneItems(h: StructureHygiene | null): SellableItem[] {
  const labels: Record<string, string> = {
    stray_points: 'Stray points', open_filled: 'Open paths that have a fill', tiny_paths: 'Tiny or zero-area paths', empty: 'Empty groups and layers', hidden: 'Hidden items',
  };
  if (!h) return Object.entries(labels).map(([id, label]) => ({ id, label, status: 'not checked' as const, detail: NO_DATA }));
  const item = (id: string, names: string[], what: (n: number) => string, fix: string): SellableItem =>
    names.length ? { id, label: labels[id], status: 'warn', detail: `${what(names.length)}: ${list(names)}. ${fix}` } : { id, label: labels[id], status: 'ok', detail: 'None found.' };
  const stray = h.paths.filter((p) => p.points <= 1);
  const open = h.paths.filter((p) => p.points > 1 && !p.closed && p.filled);
  const tiny = h.paths.filter((p) => p.points > 1 && p.closed && p.area < THRESHOLDS.tinyArea);
  const hidden = h.paths.filter((p) => p.hidden);
  return [
    item('stray_points', stray.map(pathName), (n) => `${plural(n, 'stray point')} (a path with one anchor)`, 'Delete them (Select > Object > Stray Points misses ones inside groups).'),
    item('open_filled', open.map(pathName), (n) => `${plural(n, 'open path has', 'open paths have')} a fill`, 'Close each path so the fill has a clean edge.'),
    item('tiny_paths', tiny.map(pathName), (n) => `${plural(n, 'tiny path')} (under ${THRESHOLDS.tinyArea} pt²)`, 'Delete the specks.'),
    item('empty', [...h.emptyLayers.map((l) => `layer ${l}`), ...h.emptyGroups.map((g) => `group ${g}`)], (n) => `${plural(n, 'empty group or layer', 'empty groups and layers')}`, 'Delete them.'),
    item('hidden', hidden.map(pathName), (n) => `${plural(n, 'hidden item')} would ship to the client`, 'Delete them or make them visible on purpose.'),
  ];
}

/** Layer names follow `character/part/stage`, for example `fox/mouth/lineart`. */
export const LAYER_NAME_PATTERN = /^[^/\s][^/]*\/[^/]+\/(comp|sketch|line ?art|line_art|colou?r|shading|text)$/i;

export function layerNamingItem(layers: string[] | null): SellableItem {
  const label = 'Layer names (character/part/stage, e.g. fox/mouth/lineart)';
  if (!layers || !layers.length) return { id: 'layer_names', label, status: 'not checked', detail: 'No layer list from the structure check.' };
  const off = layers.filter((l) => !LAYER_NAME_PATTERN.test(l.trim()));
  return off.length
    ? { id: 'layer_names', label, status: 'warn', detail: `${plural(off.length, 'layer')} of ${layers.length} not named character/part/stage: ${list(off)}.` }
    : { id: 'layer_names', label, status: 'ok', detail: `All ${layers.length} layers follow the pattern.` };
}

/* ---------- file size ---------- */

const kb = (b: number) => `${Math.round(b / 1024).toLocaleString('en-US')} KB`;

/** The emote PNG at each size against each platform's limit. */
export function fileSizeItems(rows: Array<{ size: number; bytes: number }>): SellableItem[] {
  return PLATFORM_LIMITS.map((l) => {
    const id = `file_size_${l.id}`;
    const label = `File size: ${l.label}`;
    const mine = rows.filter((r) => l.sizes.includes(r.size));
    if (!mine.length) return { id, label, status: 'not checked' as const, detail: 'No emote-size PNG was made.' };
    const over = mine.filter((r) => r.bytes > l.maxBytes);
    const sizes = mine.map((r) => `${r.size} px ${kb(r.bytes)}`).join(', ');
    return over.length
      ? { id, label, status: 'warn' as const, detail: `Over the ${kb(l.maxBytes)} limit: ${over.map((r) => `${r.size} px is ${kb(r.bytes)}`).join(', ')}. Simplify the art or reduce colours.` }
      : { id, label, status: 'ok' as const, detail: `Within the ${kb(l.maxBytes)} limit (${sizes}; our own PNG export, an estimate of the uploaded file).` };
  });
}

/** One line per warning, for the log and the designer. */
export const sellableWarnings = (items: SellableItem[]): string[] => items.filter((i) => i.status === 'warn').map((i) => `${i.label}: ${i.detail}`);
