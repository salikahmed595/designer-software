/**
 * Body counts in the design plan (C2). Before anything is drawn, the plan states how many fingers, toes, legs, teeth
 * and eyes each body part has, and how wide the tongue is. Code (server/plan-counts.ts) checks those numbers against
 * the anatomy packs' ranges for the job's style. Ranges, not single values: correct stylised art (a 4-finger chibi
 * hand) passes, a six-finger hand does not. Research 03: vision models miss counts, so code does the counting.
 *
 * The ranges come from rules/anatomy/counts/<pack>.json, carried into anatomy/packs/<pack>.json by the sync as
 * `counts: { base, byStyle, notes, source }` (null keys dropped).
 */

export const COUNT_KEYS = ['fingersPerHand', 'toesPerFoot', 'legs', 'upperTeeth', 'lowerTeeth', 'tongueWidthPctOfMouth', 'eyes'] as const;
export type CountKey = (typeof COUNT_KEYS)[number];
export interface CountRange { min: number; max: number }
export type CountRanges = Partial<Record<CountKey, CountRange>>;
/** A pack's counts as synced: the base ("any" style) ranges, per-style ranges, and notes for the planner. */
export interface PackCounts { base: CountRanges; byStyle: Record<string, CountRanges>; notes: string[]; source?: string }
/** What the plan states for one part, e.g. {part: "Character > Hand", fingersPerHand: 4}. */
export type PlanPartCounts = { part: string } & Partial<Record<CountKey, number>>;

/** How each count reads in a sentence ("6 fingers per hand"). */
export const COUNT_LABEL: Record<CountKey, string> = {
  fingersPerHand: 'fingers per hand (thumb included)',
  toesPerFoot: 'toes per foot',
  legs: 'legs',
  upperTeeth: 'upper teeth',
  lowerTeeth: 'lower teeth',
  tongueWidthPctOfMouth: '% tongue width (of the mouth width)',
  eyes: 'eyes',
};
/** Counts that must be whole numbers (the tongue width is a percent). */
export const WHOLE_COUNT: Record<CountKey, boolean> = {
  fingersPerHand: true, toesPerFoot: true, legs: true, upperTeeth: true, lowerTeeth: true, tongueWidthPctOfMouth: false, eyes: true,
};

const MAX_PARTS = 30;
const MAX_PART_NAME = 120;
const MAX_VALUE = 1000;
const STYLE_NAME = /^[a-z0-9][a-z0-9-]{0,59}$/;

const isKey = (k: string): k is CountKey => (COUNT_KEYS as readonly string[]).includes(k);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_VALUE ? v : null);

/** The plan's "counts" list, checked and trimmed: a part name and the known keys with numbers; anything else is dropped. */
export function parsePlanCounts(raw: unknown): PlanPartCounts[] {
  if (!Array.isArray(raw)) return [];
  const out: PlanPartCounts[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const part = typeof o.part === 'string' ? o.part.trim().slice(0, MAX_PART_NAME) : '';
    if (!part) continue;
    const entry: PlanPartCounts = { part };
    let any = false;
    for (const k of COUNT_KEYS) {
      const v = num(o[k]);
      if (v !== null) { entry[k] = v; any = true; }
    }
    if (any) out.push(entry);
    if (out.length >= MAX_PARTS) break;
  }
  return out;
}

/** For parsePlan: `{counts}` when the plan states any, otherwise nothing (older plans stay as they were). */
export function planCountsField(raw: unknown): { counts?: PlanPartCounts[] } {
  const counts = parsePlanCounts(raw);
  return counts.length ? { counts } : {};
}

/** The lines the planner prompt adds: the counts list and how to fill it. */
export const PLAN_COUNTS_PROMPT: readonly string[] = [
  'Body counts: add "counts" to the JSON, one entry per body part you plan (hands, feet, legs, mouth, eyes, a whole character), using the part\'s exact name from "parts":',
  '  "counts": [{"part": "Character > Hand", "fingersPerHand": 5}, {"part": "Character > Mouth", "upperTeeth": 1, "lowerTeeth": 0, "tongueWidthPctOfMouth": 45}]',
  `  Keys: ${COUNT_KEYS.join(', ')}. fingersPerHand includes the thumb; a single teeth band counts as 1 tooth; tongueWidthPctOfMouth is the tongue's width as a percent of the inner mouth. Leave out keys that do not apply. Code checks these numbers against the studio's anatomy ranges for the art style before anything is drawn.`,
];

/** Lumora style id → the style names the counts files use (byStyle keys). Unknown styles use the wide base range. */
const STYLE_KEY: Record<string, string> = {
  chibi: 'chibi',
  'anime-cel': 'anime', manga: 'anime', 'pastel-anime': 'anime', 'vtuber-model': 'anime',
  'semi-real': 'semi-real', 'pfp-cinematic': 'semi-real', 'digital-painting': 'semi-real',
  cartoon: 'cartoon', 'flat-vector': 'cartoon', 'esports-mascot': 'cartoon', sticker: 'cartoon', 'comic-ink': 'cartoon',
};
export function styleKeyFor(styleId: string | null | undefined): string | null {
  return styleId ? STYLE_KEY[styleId] ?? null : null;
}

/** The ranges for a style: the style's own ranges replace the base ones key by key (an exact style id is tried first). */
export function rangesFor(counts: PackCounts, styleId: string | null | undefined): CountRanges {
  const key = styleId && counts.byStyle[styleId] ? styleId : styleKeyFor(styleId);
  return { ...counts.base, ...(key ? counts.byStyle[key] ?? {} : {}) };
}

function parseRanges(raw: unknown): CountRanges | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: CountRanges = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isKey(k)) return null;
    if (v === null) continue;
    const r = (v ?? {}) as Record<string, unknown>;
    const min = num(r.min);
    const max = num(r.max);
    if (min === null || max === null || min > max) return null;
    out[k] = { min, max };
  }
  return out;
}

/** A pack's `counts` as loaded from anatomy/packs (studio data, still checked): null when it is malformed. */
export function parsePackCounts(raw: unknown): PackCounts | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const base = parseRanges(o.base ?? {});
  if (!base) return null;
  const byStyle: Record<string, CountRanges> = {};
  for (const [style, v] of Object.entries((o.byStyle ?? {}) as Record<string, unknown>)) {
    const r = STYLE_NAME.test(style) ? parseRanges(v) : null;
    if (!r) return null;
    byStyle[style] = r;
  }
  const notes = Array.isArray(o.notes) ? o.notes.filter((n): n is string => typeof n === 'string').slice(0, 20) : [];
  return { base, byStyle, notes, ...(typeof o.source === 'string' ? { source: o.source } : {}) };
}

/** "4 to 5", or "exactly 5" when the range is one number. */
export const rangeText = (r: CountRange): string => (r.min === r.max ? `exactly ${r.min}` : `${r.min} to ${r.max}`);
