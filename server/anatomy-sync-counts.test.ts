/**
 * Integration (C2): `npm run anatomy:sync` carries rules/anatomy/counts/<pack>.json into anatomy/packs/<pack>.json
 * as `counts`, folds the counts into the pack's hash (so --check sees a counts change), fails on a broken counts
 * file, and never copies anything else: not the parts kit (library/parts-kit), not stray SVGs or JSON.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadAnatomyLibrary } from './anatomy';

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sync-anatomy.mjs');
let tmp: string;
let src: string;
let out: string;

const rule = (title: string) => `# ${title}\n\n## Card\n- ${title} card\n\n## Defects\n- ${title} defect (yes = defect)\n`;
const sync = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ANATOMY_SRC: '' } });
const readJson = async (f: string) => JSON.parse(await fs.readFile(f, 'utf8'));
const handsCounts = (over: Record<string, unknown> = {}) => ({
  pack: 'hands', style: 'any',
  counts: { fingersPerHand: { min: 4, max: 5 }, toesPerFoot: null, legs: null, upperTeeth: null, lowerTeeth: null, tongueWidthPctOfMouth: null, eyes: null },
  byStyle: { anime: { fingersPerHand: { min: 5, max: 5 } }, chibi: { fingersPerHand: { min: 4, max: 5 } } },
  notes: ['fingersPerHand counts every digit including the thumb.'],
  source: 'rules/anatomy/hands.md',
  ...over,
});

async function listAll(dir: string): Promise<string[]> {
  const outFiles: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) outFiles.push(...(await listAll(p)));
    else outFiles.push(path.relative(out, p).replace(/\\/g, '/'));
  }
  return outFiles.sort();
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-anatomy-counts-'));
  src = path.join(tmp, 'rules', 'anatomy');
  out = path.join(tmp, 'out');
  await fs.mkdir(path.join(src, 'counts'), { recursive: true });
  await fs.writeFile(path.join(src, 'hands.md'), rule('Hands'));
  await fs.writeFile(path.join(src, 'ears-nose.md'), rule('Ears'));
  await fs.writeFile(path.join(src, 'counts', 'hands.json'), JSON.stringify(handsCounts(), null, 2));
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('anatomy sync: counts', () => {
  it('carries the counts file into the pack (nulls dropped) and leaves packs without one unchanged', async () => {
    const r = sync(src, '--out', out);
    expect(r.status, r.stderr).toBe(0);
    const hands = await readJson(path.join(out, 'packs', 'hands.json'));
    expect(hands.counts).toEqual({
      base: { fingersPerHand: { min: 4, max: 5 } },
      byStyle: { anime: { fingersPerHand: { min: 5, max: 5 } }, chibi: { fingersPerHand: { min: 4, max: 5 } } },
      notes: ['fingersPerHand counts every digit including the thumb.'],
      source: 'rules/anatomy/hands.md',
    });
    const ears = await readJson(path.join(out, 'packs', 'ears-nose.json'));
    expect(Object.keys(ears).sort()).toEqual(['card', 'defects', 'name', 'sourceSha']);
    // the app loads the counts with the pack
    const lib = loadAnatomyLibrary(out);
    expect(lib?.packs.hands.counts?.byStyle.chibi.fingersPerHand).toEqual({ min: 4, max: 5 });
    expect(lib?.packs['ears-nose'].counts).toBeUndefined();
  });

  it('--check fails when only the counts file changed, and passes again after a re-sync', async () => {
    expect(sync(src, '--out', out).status).toBe(0);
    expect(sync(src, '--out', out, '--check').status).toBe(0);
    await fs.writeFile(path.join(src, 'counts', 'hands.json'), JSON.stringify(handsCounts({ counts: { fingersPerHand: { min: 3, max: 5 } } })));
    const r = sync(src, '--out', out, '--check');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/hands: the source changed/);
    expect(sync(src, '--out', out).status).toBe(0);
    expect(sync(src, '--out', out, '--check').status).toBe(0);
  });

  it('fails and writes nothing when a counts file is broken (bad JSON, wrong pack, unknown key, min over max)', async () => {
    for (const bad of [
      '{ not json',
      JSON.stringify(handsCounts({ pack: 'feet' })),
      JSON.stringify(handsCounts({ counts: { wings: { min: 2, max: 2 } } })),
      JSON.stringify(handsCounts({ counts: { fingersPerHand: { min: 6, max: 4 } } })),
    ]) {
      await fs.writeFile(path.join(src, 'counts', 'hands.json'), bad);
      const r = sync(src, '--out', out);
      expect(r.status, bad).toBe(1);
      expect(r.stderr).toMatch(/counts\/hands\.json/);
      await expect(fs.stat(path.join(out, 'index.json'))).rejects.toThrow();
    }
  });

  it('lists a counts file whose pack does not exist as skipped (other threads add packs later)', async () => {
    await fs.writeFile(path.join(src, 'counts', 'legs-weight-balance.json'), JSON.stringify({ ...handsCounts(), pack: 'legs-weight-balance' }));
    const r = sync(src, '--out', out);
    expect(r.status, r.stderr).toBe(0);
    const index = await readJson(path.join(out, 'index.json'));
    expect(index.skipped).toContainEqual({ source: 'counts/legs-weight-balance.json', reason: expect.stringMatching(/no pack/) });
  });

  it('never copies the parts kit (library/parts-kit) or any other file: only index.json and packs/<name>.json', async () => {
    // the parts kit next to the rules (its real place) and, by mistake, inside the source folder and its counts folder
    for (const kit of [path.join(tmp, 'library', 'parts-kit', 'chibi', 'hands'), path.join(src, 'parts-kit', 'chibi', 'hands'), path.join(src, 'counts', 'parts-kit')]) {
      await fs.mkdir(kit, { recursive: true });
      await fs.writeFile(path.join(kit, 'open-hand.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>');
      await fs.writeFile(path.join(kit, 'index.json'), JSON.stringify({ status: 'awaiting designer approval', items: ['open-hand.svg'] }));
    }
    await fs.writeFile(path.join(src, 'stray.svg'), '<svg/>');
    const r = sync(src, '--out', out);
    expect(r.status, r.stderr).toBe(0);
    expect(await listAll(out)).toEqual(['index.json', 'packs/ears-nose.json', 'packs/hands.json']);
    for (const f of await listAll(out)) {
      const text = await fs.readFile(path.join(out, f), 'utf8');
      expect(text).not.toMatch(/<svg|awaiting designer approval|parts-kit|open-hand/);
    }
  });
});

describe('the committed anatomy/ folder', () => {
  it('carries the studio counts for hands and mouth-teeth-tongue (synced from rules/anatomy/counts)', () => {
    const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'));
    expect(lib?.packs.hands.counts?.base.fingersPerHand).toEqual({ min: 4, max: 5 });
    expect(lib?.packs.hands.counts?.byStyle.anime.fingersPerHand).toEqual({ min: 5, max: 5 });
    expect(lib?.packs['mouth-teeth-tongue'].counts?.base.upperTeeth).toBeDefined();
  });
});
