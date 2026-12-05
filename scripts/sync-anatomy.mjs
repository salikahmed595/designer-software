#!/usr/bin/env node
/**
 * npm run anatomy:sync [-- <source folder>] [--check] [--out <folder>]
 *
 * Copies the studio's anatomy rules into Lumora as "anatomy packs". Each rule file (rules/anatomy/*.md and
 * rules/anatomy/species/*.md) ends with two machine sections, "## Card" (what a drawing agent follows) and
 * "## Defects" (yes/no checks for a reviewer; yes = defect). This writes:
 *   anatomy/packs/<name>.json   {name, card, defects, sourceSha}
 *   anatomy/index.json          the packs, the part and species keyword maps, and the files that were skipped
 * Files without both sections are skipped and listed. A Card or Defects over the shared limit (server/anatomy-limits.json)
 * fails the sync (and --check) and writes nothing. The source folder is read only, never changed.
 * Counts: rules/anatomy/counts/<pack>.json (body-count ranges: fingers, toes, legs, teeth, tongue width, eyes) is
 * carried into the pack as `counts: {base, byStyle, notes, source}` (null keys dropped) and folded into the pack's
 * sourceSha, so --check sees a counts change. A broken counts file fails the sync; a counts file without a pack is
 * listed as skipped. Only *.md in the source, species/*.md and counts/*.json are read: nothing else (never the
 * parts kit, library/parts-kit) is ever copied.
 * --check writes nothing and exits 1 when the committed packs no longer match the source (hash differs, pack
 * added or removed). The anatomy/ folder is committed, so the app and its tests never need the source folder.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SRC = 'D:\\Salik\\software2.0 - Salik-omair\\rules\\anatomy';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_OUT = path.resolve(HERE, '..', 'anatomy');
/** One shared limit file with the app (server/anatomy-limits.json): a source over it fails the sync. */
const LIMITS = JSON.parse(readFileSync(path.resolve(HERE, '..', 'server', 'anatomy-limits.json'), 'utf8'));
export const CARD_LIMIT = LIMITS.card;
export const DEFECTS_LIMIT = LIMITS.defects;
export const LADDER = 'stylisation-ladder';
const NAME = /^[a-z0-9][a-z0-9-]{0,59}$/;

/** Body-part words in an asset's name → the packs it needs (a word may need two packs). */
export const PART_KEYWORDS = {
  'mouth-teeth-tongue': ['mouth', 'teeth', 'tooth', 'tongue', 'jaw', 'lip', 'lips', 'fang', 'fangs', 'gum', 'gums', 'smile', 'grin', 'grinning',
    'roar', 'roaring', 'bite', 'biting', 'yawn', 'yawning', 'laugh', 'laughing', 'shout', 'shouting', 'scream', 'screaming'],
  hands: ['hand', 'fist', 'finger', 'thumb', 'palm', 'paw', 'claw', 'wrist'],
  'head-face-eyes': ['eye', 'eyes', 'brow', 'eyebrow', 'eyelash', 'lash', 'pupil', 'iris', 'face', 'head'],
  'ears-nose': ['ear', 'nose', 'snout', 'muzzle', 'nostril'],
  'legs-weight-balance': ['leg', 'foot', 'feet', 'toe', 'knee', 'thigh', 'ankle'],
  'feet-toes-footwear': ['foot', 'feet', 'toe', 'shoe', 'boot', 'sneaker', 'sandal', 'heel', 'ankle'],
  'arms-shoulders-torso': ['arm', 'shoulder', 'torso', 'chest', 'elbow', 'forearm', 'body', 'waist', 'hip'],
  'clothing-folds': ['clothing', 'clothes', 'shirt', 'jacket', 'coat', 'dress', 'hoodie', 'cape', 'robe', 'sleeve', 'outfit', 'skirt', 'pants', 'trousers', 'scarf', 'cloth'],
  'hair-neck': ['hair', 'ponytail', 'braid', 'bangs', 'fringe', 'beard', 'moustache', 'mustache', 'neck'],
  // only from the asset's own name or detail (an elderly person, a muscular arm); "old man" / "old woman" are read as "elderly"
  'body-types-ages': ['baby', 'toddler', 'child', 'kid', 'teen', 'elderly', 'grandma', 'grandpa', 'muscular', 'chubby', 'petite'],
  expressions: ['expression', 'emotion'],
  'holding-objects-and-groups': ['holding', 'grip', 'grasp'],
  'walk-run-cycles': ['walk', 'walking', 'run', 'running', 'stride'],
  'poses-library': ['pose', 'posing'],
  // no "plate(s)" (licence plate, name plates) and no "scale" (scale bar): "dorsal" and "scales" cover them;
  // "back plates" / "back spikes" are read as "dorsal", and "palm tree", "treasure chest", "gaming mouse", "wax seal"…
  // are dropped before matching (server/anatomy.ts NOT_ANATOMY)
  creatures: ['tail', 'dorsal', 'spine', 'spines', 'scales', 'horn', 'horns', 'wing', 'wings', 'mane', 'fin', 'fins'],
};

/** Species words in the asset name, brief or style → the species pack. */
export const SPECIES_KEYWORDS = {
  // owner rule 2026-12-05: Godzilla / kaiju jobs always get the studio's Godzilla guide
  'kaiju-godzilla': ['godzilla', 'kaiju', 'gojira', 'shin godzilla', 'chibi godzilla'],
  'reptiles-amphibians': ['dinosaur', 'dino', 'trex', 'lizard', 'crocodile', 'alligator', 'gecko', 'iguana', 'chameleon', 'snake', 'serpent', 'turtle', 'tortoise', 'frog', 'toad', 'axolotl', 'reptile', 'amphibian'],
  dragons: ['dragon', 'wyvern', 'drake'],
  felines: ['cat', 'kitten', 'kitty', 'lion', 'tiger', 'leopard', 'panther', 'cheetah', 'lynx', 'feline'],
  canines: ['dog', 'puppy', 'pup', 'wolf', 'fox', 'husky', 'corgi', 'shiba', 'canine'],
  bears: ['bear', 'panda', 'grizzly'],
  birds: ['bird', 'owl', 'eagle', 'hawk', 'parrot', 'penguin', 'chicken', 'duck', 'crow', 'raven', 'pigeon', 'phoenix'],
  'hoofed-animals': ['horse', 'pony', 'donkey', 'deer', 'reindeer', 'moose', 'cow', 'bull', 'goat', 'sheep', 'lamb', 'pig', 'unicorn', 'zebra'],
  'small-mammals': ['mouse', 'rat', 'hamster', 'rabbit', 'bunny', 'squirrel', 'ferret', 'hedgehog', 'otter', 'raccoon'],
  'sea-creatures': ['fish', 'shark', 'whale', 'dolphin', 'octopus', 'squid', 'crab', 'jellyfish', 'seal'],
  'insects-spiders': ['insect', 'bug', 'spider', 'bee', 'ant', 'beetle', 'butterfly', 'moth'],
  'fantasy-humanoids': ['elf', 'orc', 'goblin', 'dwarf', 'demon', 'angel', 'vampire', 'fairy', 'troll'],
  'robots-objects': ['robot', 'mech', 'android', 'cyborg', 'droid'],
  skulls: ['skull', 'skeleton'],
  anthro: ['anthro', 'furry', 'kemono'],
  'mascots-cartoon': ['mascot'],
  // camel feet are pads and a giraffe is no farm hoof: both use the general creatures pack
  creatures: ['creature', 'monster', 'beast', 'camel', 'giraffe'],
};

/** The body counts a counts file may hold (src/state/plan-counts.ts COUNT_KEYS). */
export const COUNT_KEYS = ['fingersPerHand', 'toesPerFoot', 'legs', 'upperTeeth', 'lowerTeeth', 'tongueWidthPctOfMouth', 'eyes'];
const MAX_COUNT = 1000;

function parseRanges(raw, where) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where} must be an object`);
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!COUNT_KEYS.includes(k)) throw new Error(`${where}: unknown count "${k}" (known: ${COUNT_KEYS.join(', ')})`);
    if (v === null) continue;
    const ok = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= MAX_COUNT;
    if (!v || typeof v !== 'object' || !ok(v.min) || !ok(v.max) || v.min > v.max) throw new Error(`${where}: "${k}" needs {min, max} numbers from 0 to ${MAX_COUNT} with min <= max`);
    out[k] = { min: v.min, max: v.max };
  }
  return out;
}

/** One counts file -> the pack's `counts`; throws an Error saying what is wrong. */
export function parseCountsFile(text, name) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('is not valid JSON'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('is not a JSON object');
  if (raw.pack !== name) throw new Error(`says pack "${raw.pack}", but the file is for "${name}"`);
  const base = parseRanges(raw.counts, '"counts"');
  const byStyle = {};
  for (const [style, v] of Object.entries(raw.byStyle ?? {})) {
    if (!NAME.test(style)) throw new Error(`"byStyle": "${style}" is not a plain lower-case style name`);
    byStyle[style] = parseRanges(v, `"byStyle.${style}"`);
  }
  const notes = Array.isArray(raw.notes) ? raw.notes.filter((n) => typeof n === 'string').map((n) => cleanSection(n).slice(0, 400)).filter(Boolean).slice(0, 20) : [];
  return { base, byStyle, notes, ...(typeof raw.source === 'string' ? { source: cleanSection(raw.source).slice(0, 400) } : {}) };
}

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
/** Plain text: no HTML comments, no control characters, no trailing spaces, LF line ends. */
export function cleanSection(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .split('\n').map((l) => l.replace(/\s+$/, '')).join('\n')
    .trim();
}

/** The Card and Defects of one rule file, or why it was skipped. */
export function parseRuleFile(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const at = (re) => lines.findIndex((l) => re.test(l.trim()));
  const card = at(/^##\s+Card$/i);
  const defects = at(/^##\s+Defects$/i);
  if (card < 0) return { ok: false, reason: 'no "## Card" section' };
  if (defects < 0) return { ok: false, reason: 'no "## Defects" section' };
  if (defects < card) return { ok: false, reason: '"## Defects" comes before "## Card"' };
  const next = lines.findIndex((l, i) => i > defects && /^##\s/.test(l.trim()));
  const cardText = cleanSection(lines.slice(card + 1, defects).join('\n'));
  const defectsText = cleanSection(lines.slice(defects + 1, next < 0 ? lines.length : next).join('\n'));
  if (!cardText) return { ok: false, reason: 'the "## Card" section is empty' };
  if (!defectsText) return { ok: false, reason: 'the "## Defects" section is empty' };
  return { ok: true, card: cardText, defects: defectsText };
}

function ruleFiles(src) {
  const out = [];
  for (const [dir, rel] of [[src, ''], [path.join(src, 'species'), 'species/']]) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith('.md') || f.startsWith('_') || f.toLowerCase() === 'readme.md') continue;
      out.push({ file: path.join(dir, f), source: `${rel}${f}`, name: f.slice(0, -3).toLowerCase() });
    }
  }
  return out;
}

/** What the anatomy/ folder should hold for this source folder. */
export function buildSnapshot(src) {
  if (!existsSync(src) || !statSync(src).isDirectory()) throw new Error(`The anatomy source folder was not found: ${src}`);
  const packs = {};
  const skipped = [];
  const errors = [];
  for (const { file, source, name } of ruleFiles(src)) {
    if (!NAME.test(name)) { skipped.push({ source, reason: 'the file name is not a plain lower-case name' }); continue; }
    if (packs[name]) { skipped.push({ source, reason: `a pack named "${name}" already exists` }); continue; }
    const text = readFileSync(file, 'utf8');
    const r = parseRuleFile(text);
    if (!r.ok) { skipped.push({ source, reason: r.reason }); continue; }
    if (r.card.length > CARD_LIMIT) errors.push(`${source}: the Card is ${r.card.length} characters (limit ${CARD_LIMIT}); shorten it in the source`);
    if (r.defects.length > DEFECTS_LIMIT) errors.push(`${source}: the Defects are ${r.defects.length} characters (limit ${DEFECTS_LIMIT}); shorten them in the source`);
    const md = text.replace(/\r\n?/g, '\n');
    const countsFile = path.join(src, 'counts', `${name}.json`);
    let counts = null;
    let countsText = '';
    if (existsSync(countsFile) && statSync(countsFile).isFile()) {
      countsText = readFileSync(countsFile, 'utf8').replace(/\r\n?/g, '\n');
      try { counts = parseCountsFile(countsText, name); } catch (e) { errors.push(`counts/${name}.json ${e.message}`); }
    }
    // a pack without counts keeps the hash it always had; with counts, the counts file is part of its source
    const sourceSha = counts ? sha256(`${md}\n\u0000counts/${name}.json\n${countsText}`) : sha256(md);
    packs[name] = { pack: { name, card: r.card, defects: r.defects, sourceSha, ...(counts ? { counts } : {}) }, source };
  }
  const countsDir = path.join(src, 'counts');
  if (existsSync(countsDir) && statSync(countsDir).isDirectory()) {
    for (const f of readdirSync(countsDir).sort()) {
      if (!f.endsWith('.json') || !statSync(path.join(countsDir, f)).isFile()) continue;
      if (!packs[f.slice(0, -5)]) skipped.push({ source: `counts/${f}`, reason: `no pack named "${f.slice(0, -5)}" (no rule file with a Card and Defects)` });
    }
  }
  const map = (table) => {
    const out = {};
    for (const [pack, words] of Object.entries(table)) {
      if (!packs[pack]) continue;
      for (const w of words) out[w] = [...(out[w] ?? []), pack];
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
  };
  const index = {
    version: 1,
    note: 'Made by `npm run anatomy:sync` from the studio rules/anatomy folder. Do not edit by hand.',
    packs: Object.fromEntries(Object.entries(packs).sort(([a], [b]) => a.localeCompare(b)).map(([n, p]) => [n, { file: `packs/${n}.json`, source: p.source, sourceSha: p.pack.sourceSha }])),
    parts: map(PART_KEYWORDS),
    species: map(SPECIES_KEYWORDS),
    ladder: packs[LADDER] ? LADDER : null,
    skipped,
  };
  return { index, packs: Object.fromEntries(Object.entries(packs).map(([n, p]) => [n, p.pack])), errors };
}

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

/** Writes the snapshot; packs that left the source are removed from anatomy/packs. */
export function writeSnapshot(out, snap) {
  const dir = path.join(out, 'packs');
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f.endsWith('.json') && !snap.packs[f.slice(0, -5)]) rmSync(path.join(dir, f));
  for (const [n, p] of Object.entries(snap.packs)) writeFileSync(path.join(dir, `${n}.json`), json(p));
  writeFileSync(path.join(out, 'index.json'), json(snap.index));
}

/** Differences between the committed anatomy/ folder and the source ([] = up to date). */
export function checkSnapshot(out, snap) {
  const problems = [];
  let index = null;
  try { index = JSON.parse(readFileSync(path.join(out, 'index.json'), 'utf8')); } catch { return ['anatomy/index.json is missing or unreadable']; }
  const have = index?.packs ?? {};
  for (const [n, p] of Object.entries(snap.packs)) {
    if (!have[n]) { problems.push(`${n}: new in the source`); continue; }
    if (have[n].sourceSha !== p.sourceSha) { problems.push(`${n}: the source changed`); continue; }
    let stored = null;
    try { stored = JSON.parse(readFileSync(path.join(out, 'packs', `${n}.json`), 'utf8')); } catch { /* missing */ }
    if (!stored || stored.sourceSha !== p.sourceSha) problems.push(`${n}: packs/${n}.json is missing or out of date`);
  }
  for (const n of Object.keys(have)) if (!snap.packs[n]) problems.push(`${n}: no longer in the source (or lost its Card/Defects)`);
  if (JSON.stringify(index.parts) !== JSON.stringify(snap.index.parts) || JSON.stringify(index.species) !== JSON.stringify(snap.index.species)) problems.push('the keyword maps changed');
  return problems;
}

function main(argv) {
  const args = argv.slice(2);
  const check = args.includes('--check');
  const o = args.indexOf('--out');
  const out = o >= 0 && args[o + 1] ? path.resolve(args[o + 1]) : DEFAULT_OUT;
  const positional = args.filter((a, i) => !a.startsWith('--') && !(o >= 0 && i === o + 1));
  const src = path.resolve(positional[0] || process.env.ANATOMY_SRC || DEFAULT_SRC);
  let snap;
  try { snap = buildSnapshot(src); } catch (e) { console.error(e.message); return 2; }
  if (snap.errors.length) {
    // fail, do not just warn: an over-limit pack would reach the agents cut short
    console.error(`The anatomy source has problems (a pack over the limit or a broken counts file); nothing was written:\n${snap.errors.map((e) => `- ${e}`).join('\n')}`);
    return 1;
  }
  if (check) {
    const problems = checkSnapshot(out, snap);
    if (problems.length) {
      console.log(`The anatomy packs are out of date (run npm run anatomy:sync):\n${problems.map((p) => `- ${p}`).join('\n')}`);
      return 1;
    }
    console.log(`The anatomy packs match the source (${Object.keys(snap.packs).length} packs).`);
    return 0;
  }
  writeSnapshot(out, snap);
  console.log(`Synced ${Object.keys(snap.packs).length} anatomy pack(s): ${Object.keys(snap.packs).sort().join(', ') || '(none)'}`);
  console.log(`Skipped ${snap.index.skipped.length} file(s) without a Card and Defects:${snap.index.skipped.map((s) => `\n- ${s.source}: ${s.reason}`).join('')}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv);
