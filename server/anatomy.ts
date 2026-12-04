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

export const MAX_PACKS_PER_ASSET = 3;
/** draw: Card characters per pack (shared with the sync script: server/anatomy-limits.json) */
export const MAX_DRAW_PACK_CHARS: number = LIMITS.card;
/** verify: Defects characters per pack (shared with the sync script: server/anatomy-limits.json) */
export const MAX_VERIFY_PACK_CHARS: number = LIMITS.defects;
/** the job-wide block several assets share (the concept preview, the final review), header included */
export const MAX_ANATOMY_BLOCK_CHARS = 6000;

export interface AnatomyPack { name: string; card: string; defects: string; sourceSha: string }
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
      packs[name] = { name, card: p.card, defects: p.defects, sourceSha: p.sourceSha };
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

/** Lower-case whole words, in order. "body text" / "body copy" (a layout word) is not a body; "old man" / "old woman" read as "elderly". */
const words = (s: string): string[] => s.toLowerCase().normalize('NFKD').replace(/\bbody[\s_-]+(text|copy)\b/g, ' ').replace(/\bold[\s-]+(?:man|men|woman|women|lady|ladies)\b/g, ' elderly ').split(/[^a-z0-9]+/).filter(Boolean);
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
]);
/** Names that mean the whole character (the no-plan default is "Main subject"). */
const WHOLE = new Set(['main subject', 'subject', 'character', 'main character', 'whole character', 'full character']);
/** An open mouth in the brief or the asset's detail: a whole character then needs the mouth pack. */
const OPEN_MOUTH = /\b(?:open[\s-]+mouth\w*|mouth[\s-]+open|roar\w*|bite|bites|biting|yawn\w*|laugh\w*|shout\w*|scream\w*|teeth)\b/i;
const HEAD_PACK = 'head-face-eyes';
const MOUTH_PACK = 'mouth-teeth-tongue';
const LADDER_PACK = 'stylisation-ladder';

export interface AnatomyAsset { name: string; detail?: string | null }

/** The whole character: "Main subject", "Character", or a name that is only species words ("Godzilla"). */
function isWholeCharacter(name: string, lib: AnatomyLibrary): boolean {
  const last = (name.split('>').map((s) => s.trim()).filter(Boolean).pop() ?? '').toLowerCase().replace(/\s+/g, ' ');
  if (WHOLE.has(last)) return true;
  const w = words(last);
  return w.length > 0 && w.every((x) => lookup(lib.species, x).length > 0);
}

/**
 * The packs for one asset, at most 3, from its name and its detail text.
 * - A whole character (main subject, character, a name that is the species): head-face-eyes, mouth-teeth-tongue when
 *   the brief or detail shows an open mouth (roar, bite, yawn, laugh, shout, scream, teeth), the species, then the
 *   stylisation ladder (dropped first when there is no room).
 * - Otherwise: the first body-part match, the species, the ladder, then any further part matches.
 * The species comes from the asset's own name and detail first; the brief and style are used only when the asset names
 * no person (girl, boy, man, woman, streamer…). An asset that names no body part and no species (a background, steam
 * puffs, a title) gets none.
 */
export function pickAnatomy(asset: string | AnatomyAsset, ctx: { brief?: string | null; styleName?: string | null }, lib: AnatomyLibrary | null): AnatomyPack[] {
  if (!lib) return [];
  const name = typeof asset === 'string' ? asset : asset.name;
  const detail = typeof asset === 'string' ? '' : asset.detail ?? '';
  const own = `${name}\n${detail}`;
  const ownSpecies = firstMatches(lib.species, own);
  const human = words(own).some((w) => HUMAN.has(w));
  const species = ownSpecies[0] ?? (human ? undefined : firstMatches(lib.species, `${ctx.brief ?? ''}\n${ctx.styleName ?? ''}`)[0]) ?? null;
  let order: Array<string | null | undefined>;
  if (isWholeCharacter(name, lib)) {
    order = [HEAD_PACK, OPEN_MOUTH.test(`${ctx.brief ?? ''}\n${detail}`) ? MOUTH_PACK : null, species, lib.ladder];
  } else {
    const parts = [...new Set([...firstMatches(lib.parts, name), ...firstMatches(lib.parts, detail)])];
    if (!parts.length && !ownSpecies.length) return [];
    order = [parts[0], species, lib.ladder, ...parts.slice(1)];
  }
  return [...new Set(order.filter((n): n is string => Boolean(n)))].map((n) => lib.packs[n]).filter(Boolean).slice(0, MAX_PACKS_PER_ASSET);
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

/** One asset's block (the verifier's items): draw = the Cards, verify = only the Defects, each pack whole up to its own limit. '' when there are none. */
export function anatomyBlock(packs: AnatomyPack[], mode: AnatomyMode): string {
  return packsBlock(packs, mode, Number.POSITIVE_INFINITY).text;
}

/**
 * Several assets at once: which asset uses which pack, then each pack once — part packs first, then species, the
 * stylisation ladder last. `maxChars` is the whole block's limit (default 6,000, for the concept preview and the final
 * review, which every asset shares); the drawing run passes Infinity so every Card reaches it in full. `cut` names
 * the packs that lost text.
 */
export function anatomyForAssetsReport(assets: AssetAnatomy[], mode: AnatomyMode, opts: { maxChars?: number } = {}): AnatomyText {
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
export function anatomyForAssets(assets: AssetAnatomy[], mode: AnatomyMode, opts: { maxChars?: number } = {}): string {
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
