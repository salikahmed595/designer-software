/**
 * Slice S2: read an intake brief and PROPOSE an art style and a size. The designer always confirms;
 * nothing here starts a job. Pure functions, no AI call: plain keyword rules, so the reason shown on
 * the confirm screen is exactly the words that triggered it.
 *
 * The brief is untrusted client text. It is only searched, never followed, and only short quoted
 * snippets of it come back (for display).
 */
import { ART_STYLES } from './styles';

export type Confidence = 'high' | 'medium' | 'low' | 'none';

export interface StyleProposal {
  /** best guess, an id from styles.ts; null = no clear match, the designer picks */
  styleId: string | null;
  confidence: Confidence;
  /** every style the brief pointed at, best first */
  candidates: string[];
  /** the exact words from the brief that triggered the pick(s) */
  triggers: string[];
  /** plain sentence for the confirm screen */
  reason: string;
}

export const FROM_BRIEF = 'from the brief' as const;
export const SUGGESTED = 'suggested, not in the brief' as const;
export type SizeSource = typeof FROM_BRIEF | typeof SUGGESTED | 'unknown';

export interface SizeProposal {
  width: number | null;
  height: number | null;
  /** extra export sizes (square px), largest first; empty when there are none */
  exports: number[];
  /** bigger canvas to draw on before exporting, when the item has one */
  workingCanvas?: number;
  source: SizeSource;
  /** the exact text the size was read from; only set when source is FROM_BRIEF */
  matchedText?: string;
  reason: string;
}

/** Only the start of a very long brief is read (keeps the regexes cheap on hostile input). */
const READ_LIMIT = 20_000;
const SNIPPET_MAX = 60;

// ---------------------------------------------------------------- style

interface StyleRule {
  id: string;
  /** a named style: one is enough for a confident pick */
  strong: RegExp[];
  /** a hint only: counts when no rule has a strong match */
  weak?: RegExp[];
}

/**
 * Order matters: a longer, more specific phrase is checked first and blanked out, so
 * "semi-realistic pastel anime" is pastel-anime only, not also semi-real and anime.
 */
const RULES: StyleRule[] = [
  { id: 'pastel-anime', strong: [/\b(?:semi[- ]?realistic\s+)?pastel[- ]anime\b/gi, /\bsoft\s+pastel\b/gi] },
  { id: 'vtuber-model', strong: [/\bv[- ]?tuber\s+(?:model|rig)\b/gi, /\blive\s?2d\b/gi], weak: [/\bv[- ]?tubers?\b/gi] },
  { id: 'pfp-cinematic', strong: [/\bcinematic\s+(?:pfp|portrait|avatar)\b/gi, /\bcinematic\b/gi, /\brim[- ]light(?:ing)?\b/gi, /\bhero\s+portrait\b/gi], weak: [/\bpfp\b/gi, /\bprofile\s+picture\b/gi] },
  { id: 'semi-real', strong: [/\bsemi[- ]?real(?:istic)?\b/gi], weak: [/\brealistic\b/gi] },
  { id: 'anime-cel', strong: [/\banime\b/gi, /\bcel[- ]shad(?:ed|ing)\b/gi] },
  { id: 'manga', strong: [/\bmanga\b/gi, /\bscreentones?\b/gi] },
  { id: 'chibi', strong: [/\bchibi\b/gi, /\bsuper[- ]deformed\b/gi] },
  { id: 'cartoon', strong: [/\bcartoon(?:y|ish)?\b/gi] },
  { id: 'flat-vector', strong: [/\bflat\s+vector\b/gi, /\bvector(?:\s+art(?:work)?)?\b/gi, /\bflat\s+design\b/gi] },
  // "500 pixels" is a size, not the style: plural and number-led uses never match
  { id: 'pixel-art', strong: [/(?<!\d\s?)\bpixel(?:[- ]?art)?\b/gi, /\b(?:8|16)[- ]bit\b/gi, /\bsprites?\b/gi] },
  { id: 'digital-painting', strong: [/\bdigital\s+painting\b/gi, /\bpainterly\b/gi, /\bconcept\s+art\b/gi] },
  { id: 'viking', strong: [/\bvikings?\b/gi, /\bnorse\b/gi, /\bmedieval\b/gi, /\brunes?\b/gi, /\bknotwork\b/gi] },
];

/** "not chibi", "no pixel art", "without anime", "don't want cartoon" */
const NEGATION_BEFORE = /\b(?:not|no|without|avoid|don'?t\s+want|never)\s+(?:\w+\s+){0,1}$/i;

interface Hit { id: string; text: string; index: number; strong: boolean }

function findHits(text: string): Hit[] {
  let masked = text;
  const hits: Hit[] = [];
  for (const rule of RULES) {
    for (const [list, strong] of [[rule.strong, true], [rule.weak ?? [], false]] as const) {
      for (const re of list) {
        re.lastIndex = 0;
        for (const m of masked.matchAll(re)) {
          const index = m.index ?? 0;
          const before = text.slice(Math.max(0, index - 30), index);
          masked = masked.slice(0, index) + ' '.repeat(m[0].length) + masked.slice(index + m[0].length);
          if (NEGATION_BEFORE.test(before)) continue;
          hits.push({ id: rule.id, text: text.slice(index, index + m[0].length), index, strong });
        }
      }
    }
  }
  return hits;
}

/** the trigger plus the next word, e.g. "chibi emotes" */
function snippet(text: string, hit: Hit): string {
  const rest = text.slice(hit.index + hit.text.length).match(/^\s+[\w'-]+/)?.[0] ?? '';
  return `${hit.text}${rest}`.replace(/\s+/g, ' ').trim().slice(0, SNIPPET_MAX);
}

const styleName = (id: string): string => ART_STYLES.find((s) => s.id === id)?.name ?? id;

export function proposeStyle(brief: string): StyleProposal {
  const text = (brief ?? '').slice(0, READ_LIMIT);
  const all = findHits(text);
  const anyStrong = all.some((h) => h.strong);
  const hits = all.filter((h) => h.strong === anyStrong).sort((a, b) => a.index - b.index);
  if (hits.length === 0) {
    return { styleId: null, confidence: 'none', candidates: [], triggers: [], reason: 'No style is named in the brief; please pick one.' };
  }

  const byStyle = new Map<string, Hit[]>();
  for (const h of hits) byStyle.set(h.id, [...(byStyle.get(h.id) ?? []), h]);
  // most triggers first, then whichever the brief mentions first
  const candidates = [...byStyle.keys()].sort((a, b) => byStyle.get(b)!.length - byStyle.get(a)!.length || byStyle.get(a)![0].index - byStyle.get(b)![0].index);
  const triggers = hits.map((h) => h.text);
  const quote = (id: string) => `'${snippet(text, byStyle.get(id)![0])}'`;

  if (candidates.length === 1) {
    const id = candidates[0];
    return { styleId: id, confidence: anyStrong ? 'high' : 'medium', candidates, triggers, reason: `${styleName(id)}, because the brief says ${quote(id)}` };
  }
  const reason = `Not sure: the brief points at ${candidates.map((id) => `${styleName(id)} (${quote(id)})`).join(' and ')}. ${styleName(candidates[0])} is suggested; please check.`;
  return { styleId: candidates[0], confidence: 'low', candidates, triggers, reason };
}

// ---------------------------------------------------------------- size

const MIN_SIDE = 16;
const MAX_SIDE = 16_384;

/**
 * "1920x1080", "1920 × 1080", "500 by 500 px", "500px x 500px". Each side is 2 to 5 digits; a
 * third dimension ("1920x1080x60") or a number glued on either side means it is not a size.
 */
const SIZE_RE = /(?<![\d.,x×*])(\d{2,5})\s*(?:px|pixels?)?\s*(?:x|×|by|\*)\s*(\d{2,5})(?:\s*(?:px|pixels?))?(?![\d.]|\s*[x×*]\s*\d)/gi;

function sizeInBrief(text: string): SizeProposal | null {
  for (const m of text.matchAll(SIZE_RE)) {
    const width = Number(m[1]);
    const height = Number(m[2]);
    if (width < MIN_SIDE || height < MIN_SIDE || width > MAX_SIDE || height > MAX_SIDE) continue;
    const matchedText = m[0];
    return { width, height, exports: [], source: FROM_BRIEF, matchedText, reason: `${width} × ${height} px, from the brief ('${matchedText}')` };
  }
  return null;
}

interface Standard { width: number; height: number; exports?: number[]; workingCanvas?: number; label: string }

/*
 * Platform standards (checked 2026-12 against the platforms' own creator help pages unless noted):
 * - Twitch emote: upload 112×112, 56×56, 28×28 (Twitch "Emote guidelines"). We draw on a 1120 px
 *   canvas (10× the largest export) so the small sizes stay crisp.
 * - Twitch subscriber badge: 72×72, 36×36, 18×18 (Twitch "Subscriber badge guide").
 * - YouTube thumbnail: 1280×720, 16:9 (YouTube Help "Add video thumbnails").
 * - YouTube channel banner: 2560×1440 (YouTube Help "Manage your channel's branding").
 * - Twitch profile banner: 1200×480 (Twitch channel settings, "recommended 1200x480").
 * - Kick channel banner: 1920×1080 (common Kick creator guides; NOT confirmed on an official Kick page).
 * - Discord emoji: 128×128 (Discord Help "Custom emoji").
 * - PFP / profile picture: 800×800 (YouTube recommends 800×800; Twitch's minimum is 256×256, so
 *   800 covers both).
 */
type Kind = 'emote' | 'badge' | 'thumbnail' | 'banner' | 'pfp';

const STANDARDS: Record<string, Standard> = {
  'twitch:emote': { width: 112, height: 112, exports: [112, 56, 28], workingCanvas: 1120, label: 'Twitch emote' },
  'twitch:badge': { width: 72, height: 72, exports: [72, 36, 18], label: 'Twitch sub badge' },
  'discord:emote': { width: 128, height: 128, label: 'Discord emoji' },
  '*:thumbnail': { width: 1280, height: 720, label: 'YouTube thumbnail' },
  'youtube:banner': { width: 2560, height: 1440, label: 'YouTube banner' },
  'twitch:banner': { width: 1200, height: 480, label: 'Twitch profile banner' },
  'kick:banner': { width: 1920, height: 1080, label: 'Kick banner' },
  '*:pfp': { width: 800, height: 800, label: 'profile picture' },
};

function kindOf(item: string): Kind | null {
  if (/emote|emoji/.test(item)) return 'emote';
  if (/badge/.test(item)) return 'badge';
  if (/thumbnail/.test(item)) return 'thumbnail';
  if (/banner/.test(item)) return 'banner';
  if (/pfp|profile|avatar/.test(item)) return 'pfp';
  return null;
}

const PLATFORMS = ['twitch', 'kick', 'youtube', 'discord'] as const;
/** The studio's default platform for emotes and badges when nobody names one (most clients stream on Twitch). */
const DEFAULT_PLATFORM: Partial<Record<Kind, string>> = { emote: 'twitch', badge: 'twitch' };

/** Platform standard for the item. The portal's platform wins; else a platform named in the brief that has a
 *  standard for this kind; else the studio default (stated in the reason as an assumption). */
function platformStandard(platform: string, item: string, brief: string): { std: Standard; assumed: string | null } | null {
  const kind = kindOf(item);
  if (!kind) return null;
  const direct = platform ? STANDARDS[`${platform}:${kind}`] : undefined;
  if (direct) return { std: direct, assumed: null };
  if (!platform) {
    const text = brief.toLowerCase();
    for (const p of PLATFORMS) {
      const std = new RegExp(`\\b${p}\\b`).test(text) ? STANDARDS[`${p}:${kind}`] : undefined;
      if (std) return { std, assumed: null };
    }
  }
  const any = STANDARDS[`*:${kind}`];
  if (any) return { std: any, assumed: null };
  const fallback = !platform && DEFAULT_PLATFORM[kind] ? STANDARDS[`${DEFAULT_PLATFORM[kind]}:${kind}`] : undefined;
  return fallback ? { std: fallback, assumed: DEFAULT_PLATFORM[kind]! } : null;
}

export function proposeSize(brief: string, platform?: string, item?: string): SizeProposal {
  const fromBrief = sizeInBrief((brief ?? '').slice(0, READ_LIMIT));
  if (fromBrief) return fromBrief;

  const found = platformStandard((platform ?? '').trim().toLowerCase(), (item ?? '').trim().toLowerCase(), (brief ?? '').slice(0, READ_LIMIT));
  if (found) {
    const { std, assumed } = found;
    const exports = std.exports ?? [];
    const extra = exports.length ? ` (exports ${exports.join(' / ')} px${std.workingCanvas ? `, drawn at ${std.workingCanvas} px` : ''})` : '';
    const note = assumed ? `; no platform named; assumed ${assumed[0].toUpperCase()}${assumed.slice(1)}` : '';
    return {
      width: std.width, height: std.height, exports, ...(std.workingCanvas ? { workingCanvas: std.workingCanvas } : {}),
      source: SUGGESTED, reason: `${std.width} × ${std.height} px, the ${std.label} standard${extra}${note}; suggested, not in the brief`,
    };
  }
  return { width: null, height: null, exports: [], source: 'unknown', reason: 'No size in the brief and no standard for this item; please type one.' };
}

// ---------------------------------------------------------------- both

export interface IntakePickInput { brief: string; platform?: string; item?: string }
export interface IntakePick { style: StyleProposal; size: SizeProposal }

export function proposeIntake({ brief, platform, item }: IntakePickInput): IntakePick {
  return { style: proposeStyle(brief), size: proposeSize(brief, platform, item) };
}
