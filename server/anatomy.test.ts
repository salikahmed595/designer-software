import { existsSync, promises as fs, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_ANATOMY_BLOCK_CHARS, MAX_DRAW_PACK_CHARS, MAX_VERIFY_PACK_CHARS, anatomyBlock, anatomyForAssets, freezeAnatomy, loadAnatomyLibrary,
  pickAnatomy, readFrozenAnatomy, type AnatomyLibrary, type AnatomyPack,
} from './anatomy';
import { FIXTURE, pack } from './anatomy.fixture';

const names = (packs: AnatomyPack[]) => packs.map((p) => p.name);

describe('pickAnatomy: which anatomy packs an asset gets', () => {
  const table: Array<[string, string, string[]]> = [
    ['Mouth, teeth and tongue', 'chibi Godzilla', ['mouth-teeth-tongue', 'reptiles-amphibians', 'stylisation-ladder']],
    ['Eyes and brows', 'chibi Godzilla', ['head-face-eyes', 'reptiles-amphibians', 'stylisation-ladder']],
    ['Eyes and brows', 'a cosy cafe', ['head-face-eyes', 'stylisation-ladder']],
    ['Steam puffs', 'chibi Godzilla', []],
    ['Background', 'a fox knight', []],
    ['Fox', 'a fox knight', ['canines', 'stylisation-ladder']],
    ['Left leg', 'a dog', ['legs-weight-balance', 'canines', 'stylisation-ladder']],
    ['HANDS', '', ['hands', 'stylisation-ladder']],
  ];
  it.each(table)('"%s" with brief "%s"', (asset, brief, want) => {
    expect(names(pickAnatomy(asset, { brief, styleName: 'Chibi' }, FIXTURE))).toEqual(want);
  });

  it('finds the species in the style name too, and never returns more than 3 packs', () => {
    expect(names(pickAnatomy('Jaw', { brief: 'a mascot', styleName: 'Kaiju cartoon' }, FIXTURE))).toEqual(['mouth-teeth-tongue', 'reptiles-amphibians', 'stylisation-ladder']);
    for (const asset of ['Mouth, eyes, hands and feet', 'legs and teeth of the dragon']) {
      expect(pickAnatomy(asset, { brief: 'godzilla dog dragon', styleName: '' }, FIXTURE).length).toBeLessThanOrEqual(3);
    }
  });

  it('only gives packs that exist, and nothing without a library', () => {
    const noLadder: AnatomyLibrary = { ...FIXTURE, ladder: null, packs: { ...FIXTURE.packs } };
    delete noLadder.packs['stylisation-ladder'];
    delete noLadder.packs['reptiles-amphibians'];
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
      expect(draw.length).toBeLessThanOrEqual(MAX_ANATOMY_BLOCK_CHARS);
      expect(verify.length).toBeLessThanOrEqual(MAX_ANATOMY_BLOCK_CHARS);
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
  it.each([
    ['Mouth, teeth and tongue', 'chibi Godzilla', ['mouth-teeth-tongue', 'reptiles-amphibians', 'stylisation-ladder']],
    ['Eyes and brows', 'chibi Godzilla', ['head-face-eyes', 'reptiles-amphibians', 'stylisation-ladder']],
    ['Dorsal plates, tail and outer rim', 'chibi Godzilla', ['creatures', 'reptiles-amphibians', 'stylisation-ladder']],
    ['Steam puffs', 'chibi Godzilla', []],
  ])('"%s" with brief "%s"', (asset, brief, want) => {
    expect(pickAnatomy(asset, { brief, styleName: 'Chibi' }, lib).map((p) => p.name)).toEqual(want);
  });
  it('the verifier block for a mouth asset carries the real mouth Defects, within the caps', () => {
    const packs = pickAnatomy('Mouth', { brief: 'chibi Godzilla' }, lib);
    const v = anatomyBlock(packs, 'verify');
    expect(v).toContain(lib!.packs['mouth-teeth-tongue'].defects.split('\n')[0]);
    expect(v.length).toBeLessThanOrEqual(MAX_ANATOMY_BLOCK_CHARS);
    expect(anatomyBlock(packs, 'draw').length).toBeLessThanOrEqual(MAX_ANATOMY_BLOCK_CHARS);
  });
});
