import { existsSync, promises as fs, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_ANATOMY_BLOCK_CHARS, MAX_DRAW_PACK_CHARS, MAX_VERIFY_PACK_CHARS, anatomyBlock, anatomyForAssets, freezeAnatomy, loadAnatomyLibrary,
  anatomyForAssetsReport, anatomyBlockReport, MAX_DRAW_RUN_ANATOMY_CHARS, pickAnatomy, readFrozenAnatomy, type AnatomyLibrary, type AnatomyPack,
} from './anatomy';
import { FIXTURE, pack } from './anatomy.fixture';

const names = (packs: AnatomyPack[]) => packs.map((p) => p.name);

describe('pickAnatomy: which anatomy packs an asset gets', () => {
  const table: Array<[string, string, string[]]> = [
    ['Mouth, teeth and tongue', 'chibi Godzilla', ['mouth-teeth-tongue', 'kaiju-godzilla', 'stylisation-ladder']],
    ['Eyes and brows', 'chibi Godzilla', ['kaiju-godzilla', 'stylisation-ladder', 'head-face-eyes']], // G3: a non-humanoid species leads
    ['Eyes and brows', 'a cosy cafe', ['head-face-eyes', 'stylisation-ladder']],
    ['Steam puffs', 'chibi Godzilla', []],
    ['Background', 'a fox knight', []],
    ['Fox', 'a fox knight', ['canines', 'stylisation-ladder']], // a name that is the species = the whole character; G3: no human head pack
    ['Left leg', 'a dog', ['legs-weight-balance', 'canines', 'stylisation-ladder']],
    ['HANDS', '', ['hands', 'stylisation-ladder']],
  ];
  it.each(table)('"%s" with brief "%s"', (asset, brief, want) => {
    expect(names(pickAnatomy(asset, { brief, styleName: 'Chibi' }, FIXTURE))).toEqual(want);
  });

  it('finds the species in the style name too, and never returns more than 3 packs', () => {
    expect(names(pickAnatomy('Jaw', { brief: 'a mascot', styleName: 'Kaiju cartoon' }, FIXTURE))).toEqual(['mouth-teeth-tongue', 'kaiju-godzilla', 'stylisation-ladder']);
    for (const asset of ['Mouth, eyes, hands and feet', 'legs and teeth of the dragon']) {
      expect(pickAnatomy(asset, { brief: 'godzilla dog dragon', styleName: '' }, FIXTURE).length).toBeLessThanOrEqual(3);
    }
  });

  it('effects, finishing, export and background parts get no packs unless their own name says a body part', () => {
    const ctx = { brief: 'a roaring chibi Godzilla emote', styleName: 'Chibi' };
    expect(pickAnatomy({ name: 'Rage Effects', detail: 'stomp lines around the legs, godzilla breath' }, ctx, FIXTURE)).toEqual([]);
    expect(pickAnatomy({ name: 'Finishing and Export', detail: 'final pass on the hands and eyes, export PNG' }, ctx, FIXTURE)).toEqual([]);
    expect(pickAnatomy({ name: 'Background', detail: 'a city the dragon stomps through' }, ctx, FIXTURE)).toEqual([]);
    expect(pickAnatomy({ name: 'Emote > FX', detail: 'mouth glow' }, ctx, FIXTURE)).toEqual([]);
    // the name says a body part: that part only, no species read from the detail or the brief
    expect(names(pickAnatomy({ name: 'Hand Effects', detail: 'godzilla claws glowing, legs shaking' }, ctx, FIXTURE))).toEqual(['hands']);
  });

  it('only gives packs that exist, and nothing without a library', () => {
    const noLadder: AnatomyLibrary = { ...FIXTURE, ladder: null, packs: { ...FIXTURE.packs } };
    delete noLadder.packs['stylisation-ladder'];
    delete noLadder.packs['kaiju-godzilla'];
    expect(names(pickAnatomy('Mouth', { brief: 'godzilla', styleName: '' }, noLadder))).toEqual(['mouth-teeth-tongue']);
    expect(pickAnatomy('Mouth', { brief: '', styleName: '' }, null)).toEqual([]);
  });
});

describe('anatomyBlock: the text agents get', () => {
  it('draw uses the Card, verify uses only the Defects, framed as trusted studio reference data', () => {
    const packs = [FIXTURE.packs['mouth-teeth-tongue']];
    const draw = anatomyBlock(packs, 'draw');
    expect(draw).toContain('- Teeth follow one row');
    expect(draw).not.toContain('Teeth differ in size');
    expect(draw).toMatch(/studio reference data/i);
    expect(draw).toMatch(/not client data/i);
    const verify = anatomyBlock(packs, 'verify');
    expect(verify).toContain('Teeth differ in size or spacing');
    expect(verify).not.toContain('Teeth follow one row');
    expect(anatomyBlock([], 'draw')).toBe('');
  });

  it('never exceeds the caps, and cuts on a line boundary', () => {
    const line = (i: number) => `- rule ${i} ${'x'.repeat(90)}`;
    const long = Array.from({ length: 200 }, (_, i) => line(i)).join('\n');
    const packs = ['a', 'b', 'c', 'd'].map((n) => pack(n, long, long));
    for (const n of [1, 2, 3, 4]) {
      const draw = anatomyBlock(packs.slice(0, n), 'draw');
      const verify = anatomyBlock(packs.slice(0, n), 'verify');
      // one asset's block holds each pack to its own limit (at most 3 packs per asset)
      expect(draw.length).toBeLessThanOrEqual(400 + n * (MAX_DRAW_PACK_CHARS + 10));
      expect(verify.length).toBeLessThanOrEqual(400 + n * (MAX_VERIFY_PACK_CHARS + 10));
      // every kept rule line is whole
      for (const l of [...draw.split('\n'), ...verify.split('\n')]) if (l.startsWith('- rule')) expect(l).toMatch(/^- rule \d+ x{90}$/);
    }
    const one = anatomyBlock([pack('a', long, long)], 'draw');
    const body = one.slice(one.indexOf('[a]') + 4);
    expect(body.length).toBeLessThanOrEqual(MAX_DRAW_PACK_CHARS);
    const v = anatomyBlock([pack('a', long, long)], 'verify');
    expect(v.slice(v.indexOf('[a]') + 4).length).toBeLessThanOrEqual(MAX_VERIFY_PACK_CHARS);
    const forAssets = anatomyForAssets(['p', 'q', 'r', 's'].map((id, i) => ({ id, name: id, packs: [packs[i]] })), 'draw');
    expect(forAssets.length).toBeLessThanOrEqual(MAX_ANATOMY_BLOCK_CHARS);
  });

  it('strips control characters', () => {
    const out = anatomyBlock([pack('a', '- one\u0000two\u0007\u001b[31m\r\n- three')], 'draw');
    expect(out).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\r]/);
    expect(out).toContain('- one two');
    expect(out).toContain('- three');
  });

  it('anatomyForAssets says which asset uses which pack and gives each pack once', () => {
    const m = FIXTURE.packs['mouth-teeth-tongue'];
    const r = FIXTURE.packs['reptiles-amphibians'];
    const out = anatomyForAssets([{ id: 'mouth', name: 'Mouth', packs: [m, r] }, { id: 'jaw', name: 'Jaw', packs: [m] }, { id: 'sky', name: 'Sky', packs: [] }], 'verify');
    expect(out).toContain('"mouth" (Mouth): mouth-teeth-tongue, reptiles-amphibians');
    expect(out).toContain('"jaw" (Jaw): mouth-teeth-tongue');
    expect(out).not.toContain('"sky"');
    expect(out.split('Teeth differ in size').length - 1).toBe(1);
    expect(anatomyForAssets([{ id: 'sky', name: 'Sky', packs: [] }], 'draw')).toBe('');
  });
});

describe('freezing packs into a job', () => {
  let tmp: string;
  beforeEach(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-anatomy-')); });
  afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

  it('writes brief/anatomy/<asset>.md and reads the same packs back', async () => {
    const packs = [FIXTURE.packs['mouth-teeth-tongue'], FIXTURE.packs['reptiles-amphibians']];
    await freezeAnatomy(tmp, { id: 'mouth', name: 'Mouth' }, packs);
    const text = await fs.readFile(path.join(tmp, 'mouth.md'), 'utf8');
    expect(text).toContain('## mouth-teeth-tongue');
    expect(await readFrozenAnatomy(tmp, 'mouth')).toEqual(packs);
    expect(await readFrozenAnatomy(tmp, 'nothing')).toEqual([]);
    expect(await readFrozenAnatomy(tmp, '../escape')).toEqual([]);
  });
});

describe('the committed anatomy snapshot (anatomy/)', () => {
  const dir = path.resolve(__dirname, '..', 'anatomy');
  it('is complete: every index entry has a pack, and every pack has a sourceSha', () => {
    expect(existsSync(path.join(dir, 'index.json'))).toBe(true);
    const index = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8'));
    for (const [name, entry] of Object.entries(index.packs as Record<string, { file: string; sourceSha: string }>)) {
      const p = JSON.parse(readFileSync(path.join(dir, entry.file), 'utf8'));
      expect(p.name).toBe(name);
      expect(p.sourceSha).toMatch(/^[0-9a-f]{64}$/);
      expect(p.sourceSha).toBe(entry.sourceSha);
      expect(p.card.length).toBeGreaterThan(0);
      expect(p.defects.length).toBeGreaterThan(0);
    }
    for (const map of [index.parts, index.species] as Array<Record<string, string[]>>) {
      for (const targets of Object.values(map)) for (const t of targets) expect(index.packs[t]).toBeDefined();
    }
    if (index.ladder) expect(index.packs[index.ladder]).toBeDefined();
    for (const f of readdirJson(path.join(dir, 'packs'))) expect(index.packs[f.replace(/\.json$/, '')]).toBeDefined();
    const lib = loadAnatomyLibrary(dir);
    expect(lib).not.toBeNull();
    expect(Object.keys(lib!.packs).sort()).toEqual(Object.keys(index.packs).sort());
  });
});

function readdirJson(d: string): string[] {
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')) : [];
}

describe('the real synced packs', () => {
  const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'));
  it('run 2 bug: "baby" before an animal is an age, not a person ("an original chibi baby dragon" gets the dragons pack)', () => {
    const ctx = { brief: 'an original chibi baby dragon called Ember', styleName: 'Chibi' };
    for (const part of ['Hands and claws', 'Head', 'Main subject', 'Wings']) expect(names(pickAnatomy(part, ctx, lib!))).toContain('dragons');
    expect(names(pickAnatomy('Hands', { brief: 'baby Godzilla stomping', styleName: '' }, lib!))).toContain('kaiju-godzilla');
    // a real baby or person is still a person: no animal borrowed from the brief
    expect(names(pickAnatomy('Head', { brief: 'a baby hugging a dragon plush', styleName: '' }, lib!))).not.toContain('dragons');
    expect(names(pickAnatomy('Head', { brief: 'a girl and her baby dragon', styleName: '' }, lib!))).not.toContain('dragons');
  });
  it('owner rule 2026-12-05: every Godzilla or kaiju body part gets the Godzilla guide; a lizard still gets the reptile guide', () => {
    for (const part of ['Hands and claws', 'Body and legs', 'Mouth, teeth and tongue', 'Head']) {
      for (const brief of ['a chibi Godzilla emote', 'giant kaiju roaring', 'Gojira sticker']) {
        expect(names(pickAnatomy(part, { brief, styleName: 'Chibi' }, lib!))).toContain('kaiju-godzilla');
      }
    }
    expect(names(pickAnatomy('Hands', { brief: 'a cute lizard', styleName: '' }, lib!))).toContain('reptiles-amphibians');
    expect(names(pickAnatomy('Hands', { brief: 'a cute lizard', styleName: '' }, lib!))).not.toContain('kaiju-godzilla');
  });
  it.each([
    ['Mouth, teeth and tongue', 'chibi Godzilla', ['mouth-teeth-tongue', 'kaiju-godzilla', 'stylisation-ladder']],
    ['Eyes and brows', 'chibi Godzilla', ['kaiju-godzilla', 'stylisation-ladder', 'head-face-eyes']], // G3: a non-humanoid species leads
    ['Dorsal plates, tail and outer rim', 'chibi Godzilla', ['creatures', 'kaiju-godzilla', 'stylisation-ladder']],
    ['Steam puffs', 'chibi Godzilla', []],
  ])('"%s" with brief "%s"', (asset, brief, want) => {
    expect(pickAnatomy(asset, { brief, styleName: 'Chibi' }, lib).map((p) => p.name)).toEqual(want);
  });
  it('the verifier block for a mouth asset carries the real mouth Defects, within the caps', () => {
    const packs = pickAnatomy('Mouth', { brief: 'chibi Godzilla' }, lib);
    const v = anatomyBlock(packs, 'verify');
    expect(v).toContain(lib!.packs['mouth-teeth-tongue'].defects.split('\n')[0]);
    expect(v.length).toBeLessThanOrEqual(MAX_ANATOMY_BLOCK_CHARS);
    expect(anatomyBlock(packs, 'draw').length).toBeLessThanOrEqual(400 + packs.length * (MAX_DRAW_PACK_CHARS + 30));
  });
});

/* ---------- review fixes (G2) ---------- */

const GODZILLA_PLAN = [
  { id: 'head', name: 'Head', detail: 'big round chibi head' },
  { id: 'body', name: 'Body', detail: 'stubby body, belly plates' },
  { id: 'mouth', name: 'Mouth', detail: 'open roaring mouth with little teeth' },
  { id: 'eyes', name: 'Eyes', detail: 'two big eyes' },
  { id: 'tail', name: 'Tail', detail: 'short tail with dorsal spikes' },
];

describe('finding 1: every picked pack survives the job-wide block', () => {
  const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'))!;
  const assets = GODZILLA_PLAN.map((a) => ({ id: a.id, name: a.name, packs: pickAnatomy(a, { brief: 'a roaring chibi Godzilla emote', styleName: 'Chibi' }, lib) }));

  it('the concept block (6,000 chars in all) keeps the first Card line of every picked pack, cut on line boundaries', () => {
    const used = [...new Set(assets.flatMap((a) => a.packs.map((p) => p.name)))];
    expect(used).toContain('mouth-teeth-tongue');
    const r = anatomyForAssetsReport(assets, 'draw', { maxChars: MAX_ANATOMY_BLOCK_CHARS });
    expect(r.text.length).toBeLessThanOrEqual(MAX_ANATOMY_BLOCK_CHARS);
    for (const n of used) expect(r.text).toContain(lib.packs[n].card.split('\n')[0]);
    // over budget: the cut packs are named
    expect(r.cut.length).toBeGreaterThan(0);
    for (const c of r.cut) expect(used).toContain(c);
    // part packs come before species, the ladder last
    const order = used.filter((n) => r.text.includes(`[${n}]`)).sort((a, b) => r.text.indexOf(`[${a}]`) - r.text.indexOf(`[${b}]`));
    expect(order[order.length - 1]).toBe('stylisation-ladder');
    // G3: the species leads the head and eyes lists, so it ranks before the mouth part
    expect(r.text.indexOf('[kaiju-godzilla]')).toBeLessThan(r.text.indexOf('[mouth-teeth-tongue]'));
  });

  it('without a total cap (the drawing run) every Card is given in full', () => {
    const r = anatomyForAssetsReport(assets, 'draw', { maxChars: Number.POSITIVE_INFINITY });
    for (const a of assets) for (const p of a.packs) expect(r.text).toContain(p.card);
    expect(r.cut).toEqual([]);
  });

  it('one asset\'s block carries its own Cards in full (3 packs × 2,500)', () => {
    const line = (i: number) => `- rule ${i} ${'x'.repeat(90)}`;
    const full = Array.from({ length: 200 }, (_, i) => line(i)).join('\n');
    const card = cutLinesForTest(full, MAX_DRAW_PACK_CHARS);
    const packs = ['a', 'b', 'c'].map((n) => pack(n, card, card));
    const draw = anatomyBlock(packs, 'draw');
    expect(draw.split(card).length - 1).toBe(3);
  });
});

function cutLinesForTest(text: string, max: number): string {
  let out = '';
  for (const l of text.split('\n')) { const n = out ? `${out}\n${l}` : l; if (n.length > max) break; out = n; }
  return out;
}

describe('finding 2: whole-character assets and the detail text', () => {
  it.each([
    ['Main subject', '', 'a roaring chibi Godzilla', ['kaiju-godzilla', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Character', '', 'a calm chibi Godzilla', ['kaiju-godzilla', 'stylisation-ladder']],
    ['Godzilla', '', 'Godzilla biting a skyscraper', ['kaiju-godzilla', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Godzilla', 'open mouth, tiny teeth', 'chibi kaiju', ['kaiju-godzilla', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Main subject', '', 'a girl laughing', ['head-face-eyes', 'mouth-teeth-tongue', 'stylisation-ladder']],
  ])('"%s" (detail "%s", brief "%s")', (name, detail, brief, want) => {
    expect(names(pickAnatomy({ name, detail }, { brief, styleName: 'Chibi' }, FIXTURE))).toEqual(want);
  });

  it('matches the detail text too', () => {
    expect(names(pickAnatomy({ name: 'Top part', detail: 'the dog paw' }, { brief: '', styleName: '' }, FIXTURE))).toEqual(['hands', 'canines', 'stylisation-ladder']);
    expect(names(pickAnatomy({ name: 'Steam puffs', detail: 'soft white puffs' }, { brief: 'chibi Godzilla', styleName: '' }, FIXTURE))).toEqual([]);
  });
});

describe('finding 3: no species leak, no false part or species words (real packs)', () => {
  const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'))!;
  const pick = (name: string, brief = 'a chibi Godzilla emote', detail = '') => names(pickAnatomy({ name, detail }, { brief, styleName: 'Chibi' }, lib));
  it('a human asset in a Godzilla brief gets no reptile pack', () => {
    const got = pick('Girl > Laughing face', 'a girl hugging Godzilla');
    expect(got).not.toContain('kaiju-godzilla');
    expect(got).toContain('head-face-eyes');
    expect(pick('Streamer face', 'streamer with a Godzilla plush')).not.toContain('kaiju-godzilla');
  });
  it.each(['Body text', 'Licence plate', 'Name plates', 'Scale bar', 'Runes', 'Rates table', 'Mousepad', 'Sealed envelope'])('"%s" gets no pack', (name) => {
    expect(pick(name, 'a cosy cafe')).toEqual([]);
  });
  it('dorsal plates and scales still count', () => {
    expect(pick('Dorsal plates')).toContain('creatures');
    expect(pick('Scales')).toContain('creatures');
    expect(pick('Body')).toContain('arms-shoulders-torso');
  });
  it('the mouth keywords include roar, bite, yawn, laugh, shout, scream and grin', () => {
    for (const w of ['Roar', 'Bite', 'Yawn', 'Laugh', 'Shout', 'Scream', 'Grin']) expect(pick(w)).toContain('mouth-teeth-tongue');
  });
});

describe('finding 4: one shared Defects limit', () => {
  it('runtime and sync use the same 1,200', async () => {
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./scripts/sync-anatomy.mjs').then((m) => console.log(JSON.stringify([m.CARD_LIMIT, m.DEFECTS_LIMIT])))"], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
    const [card, defects] = JSON.parse(out.stdout) as [number, number];
    expect(MAX_VERIFY_PACK_CHARS).toBe(1200);
    expect(defects).toBe(MAX_VERIFY_PACK_CHARS);
    expect(card).toBe(MAX_DRAW_PACK_CHARS);
  });
});

describe('new packs: hair-neck, body-types-ages, hoofed-animals (real packs)', () => {
  const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'))!;
  const pick = (name: string, brief = '', detail = '') => names(pickAnatomy({ name, detail }, { brief, styleName: '' }, lib));
  it('matches whole words only, and body types only from the asset itself', () => {
    expect(pick('Ponytail')).toContain('hair-neck');
    expect(pick('Beard and neck')).toContain('hair-neck');
    expect(pick('Old man > Face')).toContain('body-types-ages');
    expect(pick('Arm', '', 'muscular arm')).toContain('body-types-ages');
    expect(pick('Head', 'a chubby baby')).not.toContain('body-types-ages');
    expect(pick('Horse')).toContain('hoofed-animals');
    expect(pick('Head', 'a unicorn foal')).toContain('hoofed-animals');
    for (const n of ['Horseshoe', 'Pigment swatch', 'Bullet points', 'Deerstalker hat']) expect(pick(n, 'a cosy cafe')).toEqual([]);
  });
});

/* ---------- review fixes (G3) ---------- */

describe('G3 finding 1: no species leak from the brief (real packs)', () => {
  const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'))!;
  const pick = (name: string, brief: string, detail = '') => names(pickAnatomy({ name, detail }, { brief, styleName: 'Chibi' }, lib));
  it.each(['Old man', 'Grandpa', 'Grandma', 'Toddler', 'Adult', 'Elderly woman', 'Infant'])('"%s" in a Godzilla or dragon brief gets no animal species', (name) => {
    for (const brief of ['chibi Godzilla roaring', 'a dragon and its keeper']) {
      const got = pick(name, brief);
      expect(got).not.toContain('kaiju-godzilla');
      expect(got).not.toContain('dragons');
    }
  });
  it('a body part in a human brief does not borrow a species word from it', () => {
    expect(pick('Head', 'anime girl streamer holding a bunny plush next to her gaming setup')).not.toContain('small-mammals');
    expect(pick('Hand', 'a boy walking his dog')).not.toContain('canines');
    // the asset's own species still wins
    expect(pick('Dog > Head', 'a boy walking his dog')).toContain('canines');
  });
  it('a species word in the asset name wins over a human word ("Baby Godzilla" stays a reptile)', () => {
    const got = pick('Baby Godzilla', 'chibi Godzilla roaring');
    expect(got[0]).toBe('kaiju-godzilla');
    expect(got).not.toContain('body-types-ages');
  });
});

describe('G3 findings 2 and 3: whole characters (real packs)', () => {
  const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'))!;
  const pick = (name: string, brief: string, detail = '') => names(pickAnatomy({ name, detail }, { brief, styleName: 'Chibi' }, lib));
  it.each([
    ['Mouth, teeth and tongue', ['mouth-teeth-tongue', 'kaiju-godzilla', 'stylisation-ladder']],
    ['Head', ['kaiju-godzilla', 'stylisation-ladder', 'head-face-eyes']],
    ['Eyes', ['kaiju-godzilla', 'stylisation-ladder', 'head-face-eyes']],
    ['Main subject', ['kaiju-godzilla', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Chibi Godzilla', ['kaiju-godzilla', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Godzilla character', ['kaiju-godzilla', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Cute little Godzilla mascot', ['kaiju-godzilla', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Girl', ['head-face-eyes', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Old man', ['head-face-eyes', 'mouth-teeth-tongue', 'stylisation-ladder']],
    ['Palm trees', []],
    ['Gaming mouse', []],
  ])('"%s" with brief "chibi Godzilla roaring"', (name, want) => {
    expect(pick(name, 'chibi Godzilla roaring')).toEqual(want);
  });
  it('a human-only name is a whole character, without the mouth pack when the mouth is not open', () => {
    expect(pick('Streamer girl', 'a cosy stream overlay')).toEqual(['head-face-eyes', 'stylisation-ladder']);
    expect(pick('Wizard', 'a wizard casting a spell')).toEqual(['head-face-eyes', 'stylisation-ladder']);
  });
  it('a non-humanoid whole creature never gets the human head pack, the ladder kept', () => {
    expect(pick('Fox', 'a calm fox knight')).toEqual(['canines', 'stylisation-ladder']);
    expect(pick('Main subject', 'a calm chibi dragon')).toEqual(['dragons', 'stylisation-ladder']);
  });
  it('a human head in a Godzilla brief keeps the head pack first', () => {
    expect(pick('Girl > Head', 'a girl hugging Godzilla')[0]).toBe('head-face-eyes');
  });
});

describe('G3 finding 4: false keywords (real packs)', () => {
  const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'))!;
  const pick = (name: string, brief = 'a cosy cafe') => names(pickAnatomy({ name, detail: '' }, { brief, styleName: '' }, lib));
  it.each(['Palm trees', 'Palm tree', 'Treasure chest', 'Treasure chests', 'Gaming mouse', 'Computer mouse', 'Seal badge', 'Wax seal'])('"%s" gets no pack', (name) => {
    expect(pick(name)).toEqual([]);
  });
  it('the real words still count', () => {
    expect(pick('Palm')).toContain('hands');
    expect(pick('Chest')).toContain('arms-shoulders-torso');
    expect(pick('Mouse')).toContain('small-mammals');
    expect(pick('Seal')).toContain('sea-creatures');
  });
  it('back plates and back spikes are creature parts', () => {
    expect(pick('Back plates', 'chibi Godzilla')).toContain('creatures');
    expect(pick('Back spikes', 'chibi Godzilla')).toContain('creatures');
  });
  it('a gaming mouse in the brief is no species', () => {
    expect(pick('Hand', 'a desk with a gaming mouse')).not.toContain('small-mammals');
  });
});

describe('G3 finding 5: an open mouth respects negation', () => {
  const pick = (name: string, brief: string, detail = '') => names(pickAnatomy({ name, detail }, { brief, styleName: 'Chibi' }, FIXTURE));
  it.each(['mouth closed', 'no teeth showing', 'closed mouth', 'not roaring'])('detail "%s" on a roaring brief: no mouth pack', (detail) => {
    expect(pick('Godzilla', 'chibi Godzilla roaring', detail)).not.toContain('mouth-teeth-tongue');
  });
  it.each(['a chibi Godzilla, mouth closed', 'chibi Godzilla, closed mouth, no teeth showing'])('brief "%s": no mouth pack', (brief) => {
    expect(pick('Godzilla', brief)).not.toContain('mouth-teeth-tongue');
  });
  it('the asset\'s own detail is read first; the brief only for a whole character', () => {
    expect(pick('Godzilla', 'a calm chibi Godzilla', 'roaring, mouth open')).toContain('mouth-teeth-tongue');
    expect(pick('Godzilla', 'chibi Godzilla roaring')).toContain('mouth-teeth-tongue');
    expect(pick('Left leg', 'chibi Godzilla roaring')).not.toContain('mouth-teeth-tongue');
  });
});

describe('G3 finding 6: the drawing run anatomy block is capped, cutting whole packs', () => {
  it('drops whole packs, lowest priority (the ladder) first, and names them', () => {
    const big = (n: string) => pack(n, Array.from({ length: 20 }, (_, i) => `- ${n} rule ${i} ${'x'.repeat(90)}`).join('\n'));
    const assets = Array.from({ length: 20 }, (_, i) => ({ id: `a${i}`, name: `A${i}`, packs: [big(`part-${i}`), big('stylisation-ladder')] }));
    const r = anatomyForAssetsReport(assets, 'draw', { maxChars: MAX_DRAW_RUN_ANATOMY_CHARS, wholePacks: true });
    expect(r.text.length).toBeLessThanOrEqual(MAX_DRAW_RUN_ANATOMY_CHARS);
    expect(r.cut[0]).toBe('stylisation-ladder');
    expect(r.text).not.toContain('[stylisation-ladder]');
    // every pack kept is whole
    for (const a of assets) for (const p of a.packs) if (r.text.includes(`[${p.name}]`)) expect(r.text).toContain(p.card);
    expect(r.cut.length).toBeGreaterThan(1);
    expect(MAX_DRAW_RUN_ANATOMY_CHARS).toBe(40000);
  });
  it('under the cap nothing is cut', () => {
    const r = anatomyForAssetsReport([{ id: 'm', name: 'Mouth', packs: [FIXTURE.packs['mouth-teeth-tongue']] }], 'draw', { maxChars: MAX_DRAW_RUN_ANATOMY_CHARS, wholePacks: true });
    expect(r.cut).toEqual([]);
  });
  it('anatomyBlockReport names a verifier pack cut to its own limit', () => {
    const long = Array.from({ length: 30 }, (_, i) => `- check ${i} ${'x'.repeat(60)}`).join('\n');
    expect(anatomyBlockReport([pack('mouth-teeth-tongue', '- c', long)], 'verify').cut).toEqual(['mouth-teeth-tongue']);
    expect(anatomyBlockReport([FIXTURE.packs['mouth-teeth-tongue']], 'verify').cut).toEqual([]);
  });
});

describe('G3: role words in the brief do not hide its animal', () => {
  it('"Left leg" in "a fox knight" keeps the fox; "Knight > Hand" is a person', () => {
    expect(names(pickAnatomy('Left leg', { brief: 'a fox knight', styleName: '' }, FIXTURE))).toContain('canines');
    expect(names(pickAnatomy('Knight > Hand', { brief: 'a fox knight', styleName: '' }, FIXTURE))).not.toContain('canines');
  });
});
