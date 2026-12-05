/**
 * Integration: `npm run anatomy:sync` (scripts/sync-anatomy.mjs) on a temporary source folder. It copies the "## Card" and
 * "## Defects" sections of each rule file into anatomy/packs/<name>.json, writes anatomy/index.json with the keyword maps,
 * skips (and lists) files without those sections, and `--check` fails when the source changed.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sync-anatomy.mjs');
let tmp: string;
let src: string;
let out: string;

const rule = (title: string, card: string, defects: string) => `# ${title}\n\n## Rules\n- long guide\n\n## Card\n${card}\n\n## Defects\n${defects}\n`;
const sync = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ANATOMY_SRC: '' } });
const readJson = async (f: string) => JSON.parse(await fs.readFile(f, 'utf8'));

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-anatomy-sync-'));
  src = path.join(tmp, 'anatomy');
  out = path.join(tmp, 'out');
  await fs.mkdir(path.join(src, 'species'), { recursive: true });
  await fs.writeFile(path.join(src, 'mouth-teeth-tongue.md'), rule('Mouth', '- Teeth in one row\r\n- Tongue behind the teeth', '- Teeth differ in size (yes = defect)'));
  await fs.writeFile(path.join(src, 'hands.md'), '# Hands\n\n## Rules\n- five fingers\n');
  await fs.writeFile(path.join(src, '_TEMPLATE.md'), rule('T', '- x', '- y'));
  await fs.writeFile(path.join(src, 'README.md'), '# readme');
  await fs.writeFile(path.join(src, 'species', 'reptiles-amphibians.md'), rule('Reptiles', '- Scales <!-- note --> follow form\u0007', '- Scales are random (yes = defect)'));
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('npm run anatomy:sync', () => {
  it('writes a pack per file with a Card and Defects, the index with keyword maps, and lists the skipped files', async () => {
    const r = sync(src, '--out', out);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/skipped[\s\S]*hands\.md/i);
    const mouth = await readJson(path.join(out, 'packs', 'mouth-teeth-tongue.json'));
    expect(mouth).toEqual({ name: 'mouth-teeth-tongue', card: '- Teeth in one row\n- Tongue behind the teeth', defects: '- Teeth differ in size (yes = defect)', sourceSha: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const rep = await readJson(path.join(out, 'packs', 'reptiles-amphibians.json'));
    expect(rep.card).toBe('- Scales  follow form');
    const index = await readJson(path.join(out, 'index.json'));
    expect(Object.keys(index.packs).sort()).toEqual(['mouth-teeth-tongue', 'reptiles-amphibians']);
    expect(index.packs['mouth-teeth-tongue'].sourceSha).toBe(mouth.sourceSha);
    expect(index.parts.mouth).toEqual(['mouth-teeth-tongue']);
    expect(index.parts.jaw).toEqual(['mouth-teeth-tongue']);
    expect(index.species.godzilla).toBeUndefined(); // godzilla maps to the kaiju-godzilla pack, which this test source lacks
    expect(index.species.crocodile).toEqual(['reptiles-amphibians']);
    // maps only point at packs that exist
    expect(index.parts.hand).toBeUndefined();
    expect(index.ladder).toBeNull();
    expect(index.skipped.map((s: { source: string }) => s.source)).toEqual(['hands.md']);
    await expect(fs.stat(path.join(out, 'packs', 'hands.json'))).rejects.toThrow();
  });

  it('--check passes while the source is unchanged and fails once it changes; a re-sync removes packs that left', async () => {
    expect(sync(src, '--out', out).status).toBe(0);
    expect(sync(src, '--out', out, '--check').status).toBe(0);
    await fs.appendFile(path.join(src, 'mouth-teeth-tongue.md'), '- Lips cover the gums (yes = defect)\n');
    const r = sync(src, '--out', out, '--check');
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(/mouth-teeth-tongue/);
    await fs.rm(path.join(src, 'species', 'reptiles-amphibians.md'));
    expect(sync(src, '--out', out).status).toBe(0);
    expect(sync(src, '--out', out, '--check').status).toBe(0);
    await expect(fs.stat(path.join(out, 'packs', 'reptiles-amphibians.json'))).rejects.toThrow();
    expect((await readJson(path.join(out, 'index.json'))).species.godzilla).toBeUndefined();
  });

  it('takes the source from ANATOMY_SRC and fails plainly when the folder is missing', async () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--out', out], { encoding: 'utf8', env: { ...process.env, ANATOMY_SRC: src } });
    expect(r.status, r.stderr).toBe(0);
    expect(Object.keys((await readJson(path.join(out, 'index.json'))).packs)).toHaveLength(2);
    const bad = sync(path.join(tmp, 'nope'), '--out', out);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/not found|missing|does not exist/i);
  });

  it('fails (does not just warn) when a source Card or Defects is over the limit, and writes nothing', async () => {
    const long = Array.from({ length: 30 }, (_, i) => `- defect check ${i} ${'x'.repeat(60)} (yes = defect)`).join('\n');
    await fs.writeFile(path.join(src, 'hands.md'), rule('Hands', '- five fingers', long));
    const r = sync(src, '--out', out);
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toMatch(/hands\.md[\s\S]*Defects[\s\S]*1200/);
    await expect(fs.stat(path.join(out, 'index.json'))).rejects.toThrow();
    expect(sync(src, '--out', out, '--check').status).not.toBe(0);
  });
});

describe('G3: camel and giraffe are creatures, not hoofed animals', () => {
  it('maps camel and giraffe to creatures, horse still to hoofed-animals', async () => {
    await fs.writeFile(path.join(src, 'species', 'hoofed-animals.md'), rule('Hoofed', '- hooves', '- hooves wrong (yes = defect)'));
    await fs.writeFile(path.join(src, 'creatures.md'), rule('Creatures', '- tails', '- tail wrong (yes = defect)'));
    expect(sync(src, '--out', out).status).toBe(0);
    const index = await readJson(path.join(out, 'index.json'));
    expect(index.species.camel).toEqual(['creatures']);
    expect(index.species.giraffe).toEqual(['creatures']);
    expect(index.species.horse).toEqual(['hoofed-animals']);
  });
});
