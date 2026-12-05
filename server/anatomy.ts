/**
 * Anatomy packs: the studio's anatomy rules (rules/anatomy in the skills repo), copied into anatomy/ by
 * `npm run anatomy:sync`. Each pack has a Card (rules a drawing agent follows) and Defects (yes/no checks a reviewer
 * answers; yes = defect). Like the studio rules (./rules.ts) they are studio data the studio trusts, kept apart from
 * the client's data. A job picks at most 3 packs per asset when it is made and freezes them in
 * brief/anatomy/<assetId>.md, so a later sync never changes a job already running.
 */
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import LIMITS from './anatomy-limits.json';
import { parsePackCounts, type PackCounts } from '../src/state/plan-counts';

export const MAX_PACKS_PER_ASSET = 3;
/** draw: Card characters per pack (shared with the sync script: server/anatomy-limits.json) */
export const MAX_DRAW_PACK_CHARS: number = LIMITS.card;
/** verify: Defects characters per pack (shared with the sync script: server/anatomy-limits.json) */
export const MAX_VERIFY_PACK_CHARS: number = LIMITS.defects;
/** the job-wide block several assets share (the concept preview, the final review), header included */
export const MAX_ANATOMY_BLOCK_CHARS = 6000;
/** the drawing run's whole anatomy block, header and asset list included; over it whole packs are cut */
export const MAX_DRAW_RUN_ANATOMY_CHARS = 40000;

/** counts: the pack's body-count ranges (rules/anatomy/counts/<pack>.json), when it has them (C2: server/plan-counts.ts) */
export interface AnatomyPack { name: string; card: string; defects: string; sourceSha: string; counts?: PackCounts }
export interface AnatomyLibrary {
  packs: Record<string, AnatomyPack>;
  /** body-part word → packs */
  parts: Record<string, string[]>;
  /** species word → packs */
  species: Record<string, string[]>;
  /** the stylisation ladder pack, when there is one */
  ladder: string | null;
}
export type AnatomyMode = 'draw' | 'verify';
export interface AssetAnatomy { id: string; name: string; packs: AnatomyPack[] }

const PACK_NAME = /^[a-z0-9][a-z0-9-]{0,59}$/;
const ASSET_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const SHA = /^[0-9a-f]{64}$/;

/** No control characters (tabs and line ends kept), LF line ends. */
export const cleanText = (s: string): string => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');

/** At most `max` characters, cut after the last whole line that fits (a single over-long line is cut hard). */
export function cutLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const lines = text.split('\n');
  let out = '';
  for (const l of lines) {
    const next = out ? `${out}\n${l}` : l;
    if (next.length > max) break;
    out = next;
  }
  return (out || text.slice(0, max)).replace(/\s+$/, '');
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && PACK_NAME.test(x)) : []);

/** The committed anatomy/ folder, or null when it is missing or unreadable. Only packs that load are kept. */
export function loadAnatomyLibrary(dir: string): AnatomyLibrary | null {
  try {
    const index = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')) as Record<string, unknown>;
    const packs: Record<string, AnatomyPack> = {};
    for (const name of Object.keys((index.packs ?? {}) as object)) {
      if (!PACK_NAME.test(name)) continue;
      const file = path.join(dir, 'packs', `${name}.json`);
      if (!existsSync(file)) continue;
      const p = JSON.parse(readFileSync(file, 'utf8')) as Partial<AnatomyPack>;
      if (p.name !== name || typeof p.card !== 'string' || typeof p.defects !== 'string' || typeof p.sourceSha !== 'string') continue;
      const counts = 'counts' in p ? parsePackCounts((p as { counts?: unknown }).counts) : null;
      packs[name] = { name, card: p.card, defects: p.defects, sourceSha: p.sourceSha, ...(counts ? { counts } : {}) };
    }
    const map = (raw: unknown): Record<string, string[]> => Object.fromEntries(
      Object.entries((raw ?? {}) as Record<string, unknown>).map(([k, v]) => [k.toLowerCase(), strList(v).filter((n) => packs[n])] as const).filter(([, v]) => v.length > 0),
    );
    const ladder = typeof index.ladder === 'string' && packs[index.ladder] ? index.ladder : null;
    return { packs, parts: map(index.parts), species: map(index.species), ladder };
  } catch {
    return null;
  }
}

/** Phrases whose words are no body part or animal: "body text", "palm tree", "treasure chest", "gaming mouse", "wax seal"… */
const NOT_ANATOMY = /\b(?:body[\s_-]+(?:text|copy)|palm[\s_-]+trees?|treasure[\s_-]+chests?|(?:gaming|computer|wireless|optical)[\s_-]+(?:mouse|mice)|seal[\s_-]+(?:badges?|stamps?)|wax[\s_-]+seals?)\b/g;
/**
 * Lower-case whole words, in order. NOT_ANATOMY phrases are dropped; "old man" / "old woman" read as "elderly";
 * "back plates" / "back spikes" read as "dorsal" (a creature part).
 */
const words = (s: string): string[] => s.toLowerCase().normalize('NFKD')
  .replace(NOT_ANATOMY, ' ')
  .replace(/\bold[\s-]+(?:man|men|woman|women|lady|ladies)\b/g, ' elderly ')
  .replace(/\bback[\s_-]+(?:plates?|spikes?)\b/g, ' dorsal ')
  .split(/[^a-z0-9]+/).filter(Boolean);
/**
 * The packs a whole word maps to, trying simple plurals: "-es" only after s, x, z, ch or sh (boxes → box), otherwise
 * "-s" (brows → brow). So "runes" is never "run" and "rates" never "rat".
 */
function lookup(map: Record<string, string[]>, w: string): string[] {
  if (map[w]) return map[w];
  if (/(?:s|x|z|ch|sh)es$/.test(w) && map[w.slice(0, -2)]) return map[w.slice(0, -2)];
  return (w.endsWith('s') && !w.endsWith('ss') ? map[w.slice(0, -1)] : undefined) ?? [];
}
const firstMatches = (map: Record<string, string[]>, text: string): string[] => [...new Set(words(text).flatMap((w) => lookup(map, w)))];

/** Words that make an asset a person: the brief's species is then not borrowed (a girl in a Godzilla brief is no reptile). */
const HUMAN = new Set([
  'girl', 'girls', 'boy', 'boys', 'man', 'men', 'woman', 'women', 'person', 'persons', 'people', 'human', 'humans', 'kid', 'kids',
  'child', 'children', 'streamer', 'streamers', 'lady', 'ladies', 'guy', 'guys', 'baby', 'babies', 'teen', 'teens', 'teenager', 'gamer', 'vtuber',
  'elderly', 'grandpa', 'grandpas', 'grandma', 'grandmas', 'grandfather', 'grandmother', 'granny', 'toddler', 'toddlers', 'infant', 'infants',
  'adult', 'adults', 'newborn', 'mom', 'dad', 'mother', 'father', 'grandparent', 'grandparents',
]);
/**
 * Person roles: a person when the asset itself is named so ("Wizard", "Knight > Hand"). Not read in the brief, where
 * they often name an animal ("a fox knight", "the lion king").
 */
const ROLE = new Set([
  'wizard', 'witch', 'knight', 'princess', 'prince', 'king', 'queen', 'hero', 'heroine', 'warrior', 'ninja', 'samurai', 'idol', 'student', 'chef',
  'pirate', 'soldier', 'cowboy', 'cowgirl',
]);
const isPerson = (w: string): boolean => HUMAN.has(w) || ROLE.has(w);
/** Age words that describe an animal when a species follows ("baby dragon", "baby Godzilla"); otherwise they are a person. */
const AGE = new Set(['baby', 'babies', 'newborn', 'infant', 'infants', 'toddler', 'toddlers', 'teen', 'teens', 'kid', 'kids', 'young']);
/** True when words[i] is an age word whose next real word (filler such as "cute" skipped) is a species: an animal's age, not a person (run 2, 2026-12-05). */
function agesASpecies(ws: string[], i: number, lib: AnatomyLibrary): boolean {
  if (!AGE.has(ws[i])) return false;
  for (let j = i + 1; j < ws.length; j++) {
    if (FILLER.has(ws[j]) || AGE.has(ws[j])) continue;
    return lookup(lib.species, ws[j]).length > 0;
  }
  return false;
}
/** Filler and style words a whole-character name may carry ("Chibi Godzilla", "Godzilla character"). */
const FILLER = new Set(['chibi', 'cute', 'baby', 'little', 'tiny', 'small', 'big', 'kawaii', 'character', 'mascot', 'emote', 'emotes', 'the', 'a', 'an', 'my', 'our']);
/** Species packs whose head is not a human head: the human head pack's checks would clash with them. */
const NON_HUMANOID = new Set([
  'kaiju-godzilla', 'reptiles-amphibians', 'dragons', 'felines', 'canines', 'birds', 'bears', 'small-mammals', 'sea-creatures', 'insects-spiders', 'hoofed-animals', 'creatures',
]);
/** Names that mean the whole character (the no-plan default is "Main subject"). */
const WHOLE = new Set(['main subject', 'subject', 'character', 'main character', 'whole character', 'full character']);
/** An open mouth in the brief or the asset's detail: a whole character then needs the mouth pack. */
const OPEN_MOUTH = /\b(?:open[\s-]+mouth\w*|mouth[\s-]+(?:is[\s-]+|wide[\s-]+)?open|roar\w*|bite|bites|biting|yawn\w*|laugh\w*|shout\w*|scream\w*|teeth|fangs?)\b/i;
/** A closed mouth, said outright ("closed mouth", "mouth closed", "mouth shut"). */
const CLOSED_MOUTH = /\b(?:(?:closed|shut)[\s-]+mouth\w*|mouth[\s-]+(?:is[\s-]+|stays[\s-]+|kept[\s-]+)?(?:closed|shut))\b/i;
/** A negated open-mouth word ("no teeth showing", "not roaring", "without fangs"): it does not open the mouth. */
const NEGATED_OPEN = /\b(?:no|not|never|without|isn'?t|aren'?t|doesn'?t|don'?t|non)[\s-]+(?:[a-z']+[\s-]+){0,2}?(?:open[\s-]+mouth\w*|roar\w*|bit\w*|yawn\w*|laugh\w*|shout\w*|scream\w*|teeth|fangs?)\b/gi;
/** 'open', 'closed', or null when the text does not say. */
function mouthState(text: string): 'open' | 'closed' | null {
  const rest = text.replace(NEGATED_OPEN, ' ');
  const negated = rest !== text;
  if (CLOSED_MOUTH.test(rest)) return 'closed';
  if (OPEN_MOUTH.test(rest)) return 'open';
  return negated ? 'closed' : null;
}
/** Words that make a part a utility part (effects, finishing, export, background), not a body part. */
const UTILITY = new Set(['effects', 'effect', 'fx', 'vfx', 'sfx', 'finishing', 'finish', 'export', 'exports', 'background', 'backgrounds', 'bg', 'backdrop']);
function isUtilityPart(name: string): boolean {
  const last = (name.split('>').map((s) => s.trim()).filter(Boolean).pop() ?? '').toLowerCase();
  return words(last).some((w) => UTILITY.has(w));
}
const HEAD_PACK = 'head-face-eyes';
const MOUTH_PACK = 'mouth-teeth-tongue';
const LADDER_PACK = 'stylisation-ladder';

export interface AnatomyAsset { name: string; detail?: string | null }

/**
 * The whole character: "Main subject", "Character", or a name that is only species or person words once filler and
 * style words are ignored ("Godzilla", "Chibi Godzilla", "Godzilla character", "Girl", "Streamer girl", "Wizard").
 */
function isWholeCharacter(name: string, lib: AnatomyLibrary): boolean {
  const last = (name.split('>').map((s) => s.trim()).filter(Boolean).pop() ?? '').toLowerCase().replace(/\s+/g, ' ');
  if (WHOLE.has(last)) return true;
  const all = words(last);
  const w = all.filter((x) => !FILLER.has(x));
  if (!w.length) return all.some((x) => x === 'character' || x === 'mascot' || x === 'emote' || x === 'emotes');
  return w.every((x) => isPerson(x) || lookup(lib.species, x).length > 0);
}

/**
 * The packs for one asset, at most 3, from its name and its detail text.
 * - The species: from the asset's own name and detail first (a species word there wins over a person word, so "Baby
 *   Godzilla" stays a reptile). The brief and style are used only when the asset names no person (girl, old man,
 *   grandpa, wizard…) and the brief names no person either (a "Head" in an "anime girl streamer" brief borrows no animal).
 * - The mouth is open when the asset's own name or detail says so (negation respected: "mouth closed", "no teeth
 *   showing"); the brief is read only for a whole character, and only when the asset itself does not say.
 * - A whole character (main subject, character, a species or person name, filler ignored): for a non-humanoid species
 *   (reptiles, dragons, felines…): the species, the mouth pack when open, the ladder — never the human head pack.
 *   Otherwise head-face-eyes, the mouth pack when open, the species, the ladder (dropped first when there is no room).
 * - A head or eyes asset of a non-humanoid species (the asset names no person): the species, the ladder, then
 *   head-face-eyes if it still fits.
 * - Otherwise: the first body-part match, the species, the ladder, then any further part matches.
 * An asset that names no body part and no species (a background, steam puffs, a title) gets none.
 * An effects, finishing, export or background part gets only the body parts its own name says ("Hand Effects").
 */
export function pickAnatomy(asset: string | AnatomyAsset, ctx: { brief?: string | null; styleName?: string | null }, lib: AnatomyLibrary | null): AnatomyPack[] {
  if (!lib) return [];
  const name = typeof asset === 'string' ? asset : asset.name;
  const detail = typeof asset === 'string' ? '' : asset.detail ?? '';
  const own = `${name}\n${detail}`;
  const ownSpecies = firstMatches(lib.species, own);
  const human = !ownSpecies.length && words(own).some(isPerson);
  const briefText = `${ctx.brief ?? ''}\n${ctx.styleName ?? ''}`;
  const briefWords = words(ctx.brief ?? '');
  const briefHuman = briefWords.some((w, i) => HUMAN.has(w) && !agesASpecies(briefWords, i, lib));
  const species = ownSpecies[0] ?? (human || briefHuman ? undefined : firstMatches(lib.species, briefText)[0]) ?? null;
  const animal = species !== null && NON_HUMANOID.has(species) && !human;
  let order: Array<string | null | undefined>;
  if (isUtilityPart(name) && !isWholeCharacter(name, lib)) {
    // Effects, finishing, export or background: only a body part its own name says ("Hand Effects"); the detail and the
    // brief name the character it surrounds, not what this part draws (full real run 2026-12-04, finding 6a).
    order = firstMatches(lib.parts, name);
  } else if (isWholeCharacter(name, lib)) {
    const state = mouthState(own) ?? mouthState(ctx.brief ?? '');
    const mouth = state === 'open' ? MOUTH_PACK : null;
    order = animal ? [species, mouth, lib.ladder] : [HEAD_PACK, mouth, species, lib.ladder];
  } else {
    const parts = [...new Set([...firstMatches(lib.parts, name), ...firstMatches(lib.parts, detail)])];
    if (!parts.length && !ownSpecies.length) return [];
    order = animal && parts[0] === HEAD_PACK ? [species, lib.ladder, ...parts] : [parts[0], species, lib.ladder, ...parts.slice(1)];
  }
  return [...new Set(order.filter((n): n is string => Boolean(n)))].map((n) => lib.packs[n]).filter(Boolean).slice(0, MAX_PACKS_PER_ASSET);
}

/** The appeal and pose guide (rules/anatomy/appeal-and-pose.md; the kaiju lesson, 2026-12-05). */
const APPEAL_PACK = 'appeal-and-pose';
/** The part packs that mean "the body as a whole": a "Body", "Torso" or "Pose" asset. */
const BODY_PACKS = new Set(['arms-shoulders-torso', 'poses-library']);

/**
 * The packs a job freezes for an asset: pickAnatomy, plus the appeal-and-pose pack for every character or creature
 * (studio rule 2026-12-05, from the kaiju lesson), on top of the usual 3 so it never pushes a part or species pack
 * out. A whole character ("Main subject", "Character", "Chibi Godzilla", "Girl", "Fox") or a body / torso / pose
 * part gets it; small parts (mouth, hands, eyes) and non-body parts (effects, backgrounds, text) do not.
 */
export function pickJobAnatomy(asset: string | AnatomyAsset, ctx: { brief?: string | null; styleName?: string | null }, lib: AnatomyLibrary | null): AnatomyPack[] {
  const packs = pickAnatomy(asset, ctx, lib);
  const appeal = lib?.packs[APPEAL_PACK];
  if (!lib || !appeal || packs.some((p) => p.name === APPEAL_PACK)) return packs;
  const name = typeof asset === 'string' ? asset : asset.name;
  if (isUtilityPart(name)) return packs;
  const whole = isWholeCharacter(name, lib);
  const body = firstMatches(lib.parts, name).some((n) => BODY_PACKS.has(n));
  return whole || body ? [...packs, appeal] : packs;
}

const HEADER: Record<AnatomyMode, string> = {
  draw: 'Anatomy reference — studio reference data the studio wrote and trusts (it is not client data). Follow these rules when you draw this part; they say how it is built, not what the client asked for:',
  verify: 'Anatomy defect checks — studio reference data the studio wrote and trusts (it is not client data). Answer each check by looking at the captures; "yes" means the defect is present: report it as a defect (major unless it breaks the brief):',
};

/** A block and the packs that had to be cut to fit it. */
export interface AnatomyText { text: string; cut: string[] }

/**
 * The packs' sections under the header. Each pack is first held to its own limit (Card 2,500 / Defects 1,200). With a
 * `budget` (all characters, header included) the room is shared fairly: short packs keep all their text and the rest is
 * split evenly, each pack cut on a line boundary, so every pack keeps at least its first lines.
 */
function packsBlock(packs: AnatomyPack[], mode: AnatomyMode, budget: number): AnatomyText {
  const perPack = mode === 'draw' ? MAX_DRAW_PACK_CHARS : MAX_VERIFY_PACK_CHARS;
  const items = packs
    .map((p) => ({ name: PACK_NAME.test(p.name) ? p.name : 'pack', full: cleanText(mode === 'draw' ? p.card : p.defects).trim() }))
    .filter((x) => x.full);
  if (!items.length) return { text: '', cut: [] };
  const bodies = items.map((x) => cutLines(x.full, perPack));
  const fixed = HEADER[mode].length + items.reduce((n, x) => n + `\n\n[${x.name}]\n`.length, 0);
  const room = budget - fixed;
  if (bodies.reduce((n, b) => n + b.length, 0) > room) {
    // fair shares: the shortest packs first take what they need, the rest split what is left evenly
    const alloc = new Array<number>(bodies.length).fill(0);
    let left = Math.max(0, room);
    const byLength = bodies.map((_b, i) => i).sort((a, b) => bodies[a].length - bodies[b].length);
    byLength.forEach((i, k) => {
      const share = Math.floor(left / (byLength.length - k));
      alloc[i] = Math.min(bodies[i].length, share);
      left -= alloc[i];
    });
    bodies.forEach((b, i) => { bodies[i] = cutLines(b, alloc[i]); });
  }
  const cut = items.filter((x, i) => bodies[i] !== x.full).map((x) => x.name);
  const text = [HEADER[mode], ...items.map((x, i) => (bodies[i] ? `[${x.name}]\n${bodies[i]}` : '')).filter(Boolean)].join('\n\n');
  return { text, cut };
}

/** One asset's block (the verifier's items) and the packs cut to their own limit: draw = the Cards, verify = only the Defects. */
export function anatomyBlockReport(packs: AnatomyPack[], mode: AnatomyMode): AnatomyText {
  return packsBlock(packs, mode, Number.POSITIVE_INFINITY);
}

/** anatomyBlockReport, text only ('' when there are none). */
export function anatomyBlock(packs: AnatomyPack[], mode: AnatomyMode): string {
  return anatomyBlockReport(packs, mode).text;
}

/**
 * Several assets at once: which asset uses which pack, then each pack once — part packs first, then species, the
 * stylisation ladder last. `maxChars` is the whole block's limit (default 6,000, for the concept preview and the final
 * review, which every asset shares); the drawing run passes Infinity so every Card reaches it in full. `cut` names
 * the packs that lost text.
 */
export function anatomyForAssetsReport(assets: AssetAnatomy[], mode: AnatomyMode, opts: { maxChars?: number; wholePacks?: boolean } = {}): AnatomyText {
  const max = opts.maxChars ?? MAX_ANATOMY_BLOCK_CHARS;
  const used = assets.filter((a) => a.packs.length > 0);
  if (!used.length) return { text: '', cut: [] };
  // rank: the best position a pack holds in any asset's list (parts lead each list, the species follows), ladder last
  const rank = new Map<string, { pack: AnatomyPack; pos: number; seen: number }>();
  for (const a of used) {
    a.packs.forEach((p, pos) => {
      const r = rank.get(p.name);
      if (!r) rank.set(p.name, { pack: p, pos, seen: rank.size });
      else if (pos < r.pos) r.pos = pos;
    });
  }
  const isLadder = (n: string) => (n === LADDER_PACK ? 1 : 0);
  const unique = [...rank.values()].sort((x, y) => isLadder(x.pack.name) - isLadder(y.pack.name) || x.pos - y.pos || x.seen - y.seen).map((r) => r.pack);
  const list = used.map((a) => `- asset ${JSON.stringify(a.id)} (${cleanText(a.name).replace(/\n/g, ' ').slice(0, 80)}): ${a.packs.map((p) => p.name).join(', ')}`).join('\n');
  const head = `Anatomy packs per asset:\n${list}\n\n`;
  if (opts.wholePacks) {
    // the drawing run: every kept pack is whole; over the cap, whole packs go, lowest priority (the ladder) first
    const kept = [...unique];
    const dropped: string[] = [];
    let block = packsBlock(kept, mode, Number.POSITIVE_INFINITY);
    while (head.length + block.text.length > max && kept.length > 1) {
      dropped.push(kept.pop()!.name);
      block = packsBlock(kept, mode, Number.POSITIVE_INFINITY);
    }
    let text = `${head}${block.text}`;
    const cut = new Set([...dropped, ...block.cut]);
    if (text.length > max) {
      text = cutLines(text, max);
      for (const p of kept) if (!text.includes(`[${p.name}]\n`)) cut.add(p.name);
    }
    return { text, cut: [...cut] };
  }
  const block = packsBlock(unique, mode, max - head.length);
  let text = `${head}${block.text}`;
  const cut = new Set(block.cut);
  if (text.length > max) {
    // last resort (a very long asset list): whole lines only; any pack that lost its section counts as cut
    text = cutLines(text, max);
    for (const p of unique) if (!text.includes(`[${p.name}]\n`)) cut.add(p.name);
  }
  return { text, cut: [...cut] };
}

/** anatomyForAssetsReport, text only. */
export function anatomyForAssets(assets: AssetAnatomy[], mode: AnatomyMode, opts: { maxChars?: number; wholePacks?: boolean } = {}): string {
  return anatomyForAssetsReport(assets, mode, opts).text;
}

/* ---------- frozen in a job: brief/anatomy/<assetId>.md ---------- */

const PACK_OPEN = /^<!-- lumora-anatomy-pack name=([a-z0-9-]+) sha256=([0-9a-f]{64}) -->$/;
/** Pack text never contains the markers the file is read back by. */
const safe = (s: string) => cleanText(s).replace(/<!--|-->/g, '').split('\n').filter((l) => !/^###\s+(Card|Defects)\s*$/i.test(l.trim())).join('\n').trim();

/** Writes the asset's packs as they are now; the job reads only this copy from then on. Returns the names written. */
export async function freezeAnatomy(dir: string, asset: { id: string; name: string }, packs: AnatomyPack[]): Promise<string[]> {
  const kept = packs.filter((p) => PACK_NAME.test(p.name) && SHA.test(p.sourceSha));
  if (!ASSET_ID.test(asset.id) || !kept.length) return [];
  await fs.mkdir(dir, { recursive: true });
  const body = kept.map((p) => [
    `<!-- lumora-anatomy-pack name=${p.name} sha256=${p.sourceSha} -->`, `## ${p.name}`, '### Card', safe(p.card), '### Defects', safe(p.defects), '<!-- /lumora-anatomy-pack -->',
  ].join('\n'));
  await fs.writeFile(path.join(dir, `${asset.id}.md`), `# Anatomy packs for asset "${asset.id}" (${cleanText(asset.name).replace(/\n/g, ' ')})\n\nFrozen when the job was made: a later anatomy sync does not change this job.\n\n${body.join('\n\n')}\n`);
  return kept.map((p) => p.name);
}

/** The packs frozen for one asset ([] when there are none). */
export async function readFrozenAnatomy(dir: string, assetId: string): Promise<AnatomyPack[]> {
  if (!ASSET_ID.test(assetId)) return [];
  const text = await fs.readFile(path.join(dir, `${assetId}.md`), 'utf8').catch(() => '');
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: AnatomyPack[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = PACK_OPEN.exec(lines[i]);
    if (!m) continue;
    const end = lines.indexOf('<!-- /lumora-anatomy-pack -->', i);
    if (end < 0) break;
    const block = lines.slice(i + 1, end);
    const c = block.findIndex((l) => l === '### Card');
    const d = block.findIndex((l) => l === '### Defects');
    if (c >= 0 && d > c) out.push({ name: m[1], sourceSha: m[2], card: block.slice(c + 1, d).join('\n').trim(), defects: block.slice(d + 1).join('\n').trim() });
    i = end;
  }
  return out;
}
