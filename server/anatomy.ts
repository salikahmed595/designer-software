/**
 * Anatomy packs: the studio's anatomy rules (rules/anatomy in the skills repo), copied into anatomy/ by
 * `npm run anatomy:sync`. Each pack has a Card (rules a drawing agent follows) and Defects (yes/no checks a reviewer
 * answers; yes = defect). Like the studio rules (./rules.ts) they are studio data the studio trusts, kept apart from
 * the client's data. A job picks at most 3 packs per asset when it is made and freezes them in
 * brief/anatomy/<assetId>.md, so a later sync never changes a job already running.
 */
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';

export const MAX_PACKS_PER_ASSET = 3;
/** draw: Card characters per pack */
export const MAX_DRAW_PACK_CHARS = 2500;
/** verify: Defects characters per pack */
export const MAX_VERIFY_PACK_CHARS = 1500;
/** a whole anatomy block, header included */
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

/** Lower-case words, in order. */
const words = (s: string): string[] => s.toLowerCase().normalize('NFKD').split(/[^a-z0-9]+/).filter(Boolean);
/** The packs a word maps to, trying simple plurals (brows → brow, boxes → box). */
function lookup(map: Record<string, string[]>, w: string): string[] {
  return map[w] ?? (w.endsWith('es') ? map[w.slice(0, -2)] : undefined) ?? (w.endsWith('s') ? map[w.slice(0, -1)] : undefined) ?? [];
}
const firstMatches = (map: Record<string, string[]>, text: string): string[] => [...new Set(words(text).flatMap((w) => lookup(map, w)))];

/**
 * The packs for one asset, at most 3: the body-part match from the asset's name, the species match (asset name first,
 * then the brief, then the style), and the stylisation ladder. An asset whose name names no body part and no species
 * (a background, steam puffs, a title) gets none.
 */
export function pickAnatomy(assetName: string, ctx: { brief?: string | null; styleName?: string | null }, lib: AnatomyLibrary | null): AnatomyPack[] {
  if (!lib) return [];
  const parts = firstMatches(lib.parts, assetName);
  const ownSpecies = firstMatches(lib.species, assetName);
  if (!parts.length && !ownSpecies.length) return [];
  const species = ownSpecies[0] ?? firstMatches(lib.species, `${ctx.brief ?? ''}\n${ctx.styleName ?? ''}`)[0] ?? null;
  const order = [parts[0], species, lib.ladder, ...parts.slice(1)].filter((n): n is string => Boolean(n));
  return [...new Set(order)].map((n) => lib.packs[n]).filter(Boolean).slice(0, MAX_PACKS_PER_ASSET);
}

const HEADER: Record<AnatomyMode, string> = {
  draw: 'Anatomy reference — studio reference data the studio wrote and trusts (it is not client data). Follow these rules when you draw this part; they say how it is built, not what the client asked for:',
  verify: 'Anatomy defect checks — studio reference data the studio wrote and trusts (it is not client data). Answer each check by looking at the captures; "yes" means the defect is present: report it as a defect (major unless it breaks the brief):',
};

const section = (p: AnatomyPack, mode: AnatomyMode): string => {
  const body = cutLines(cleanText(mode === 'draw' ? p.card : p.defects).trim(), mode === 'draw' ? MAX_DRAW_PACK_CHARS : MAX_VERIFY_PACK_CHARS);
  return body ? `[${PACK_NAME.test(p.name) ? p.name : 'pack'}]\n${body}` : '';
};

/** The block an agent gets: draw = the Cards, verify = only the Defects. '' when there are no packs. */
export function anatomyBlock(packs: AnatomyPack[], mode: AnatomyMode): string {
  const sections = packs.map((p) => section(p, mode)).filter(Boolean);
  return sections.length ? cutLines([HEADER[mode], ...sections].join('\n\n'), MAX_ANATOMY_BLOCK_CHARS) : '';
}

/** Several assets at once (the drawing run, the preview, the final review): which asset uses which pack, then each pack once. */
export function anatomyForAssets(assets: AssetAnatomy[], mode: AnatomyMode): string {
  const used = assets.filter((a) => a.packs.length > 0);
  if (!used.length) return '';
  const unique = [...new Map(used.flatMap((a) => a.packs).map((p) => [p.name, p])).values()];
  const list = used.map((a) => `- asset ${JSON.stringify(a.id)} (${cleanText(a.name).replace(/\n/g, ' ').slice(0, 80)}): ${a.packs.map((p) => p.name).join(', ')}`).join('\n');
  return cutLines(`Anatomy packs per asset:\n${list}\n\n${anatomyBlock(unique, mode)}`, MAX_ANATOMY_BLOCK_CHARS);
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
