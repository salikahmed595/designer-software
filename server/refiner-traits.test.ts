import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRefiner } from './refiner';
import type { ProductionJob } from '../src/state/production';

let tmp: string;
let runs: Array<{ prompt: string; dir: string; files: string[] }>;
const cli = (result: unknown) => JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(result) });

const JOB: ProductionJob = {
  styleId: 'chibi', styleName: 'Chibi', handmade: null, skills: [{ name: 'artstyle-chibi-sd', role: 'style' }],
  ratio: 'Square', canvas: null, brief: 'A kaiju mascot with blue scales', templateId: 'mascot', templateTitle: 'Mascot', madeIn: 'Illustrator', text: '',
  reference: { mime: 'image/png', ext: 'png', base64: 'iVBORw0KGgo=', role: 'Character reference' },
  moreReferences: [{ mime: 'image/jpeg', ext: 'jpg', base64: '/9j/', role: 'Style reference' }],
  plan: null,
};
const CARD = {
  body: [{ key: 'view_angle', value: 'three-quarter', from: ['picture 1'] }, { key: 'head_type', value: 'snout past the eyes', from: ['picture 1'] }],
  traits: [{ kind: 'skin', label: 'Scale colour', value: 'green scales', from: ['picture 1'] }],
  conflicts: [],
};

function make(reply: string, measured: string[] = []) {
  return createRefiner({
    presetsFile: path.join(tmp, 'presets.json'),
    workRoot: path.join(tmp, 'refine'),
    run: async (prompt, dir) => {
      runs.push({ prompt, dir, files: (await fs.readdir(dir)).sort() });
      return reply;
    },
    measurePalette: async (job) => {
      measured.push(...[job.reference, ...(job.moreReferences ?? [])].map((r) => r?.role ?? ''));
      return { swatches: [{ hex: '#3FA34D', share: 0.6, from: 'picture 1' }], notes: [] };
    },
  });
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-traits-'));
  runs = [];
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('the character card run (E3) and the measured palette (E4)', () => {
  it('one read-only run sees every picture, numbered; the card comes back with the code-found conflict and the measured swatches', async () => {
    const measured: string[] = [];
    const r = await make(cli(CARD), measured).traits(JOB);
    if (!r.ok) throw new Error(r.error);
    expect(runs).toHaveLength(1);
    expect(runs[0].files).toEqual(['brief.json', 'reference-more-1.jpg', 'reference.png']);
    expect(runs[0].prompt).toMatch(/picture 1 = .*reference\.png \(Character reference\); picture 2 = .*reference-more-1\.jpg \(Style reference\)/);
    expect(runs[0].prompt).toMatch(/view_angle/);
    expect(r.value.card.items.find((i) => i.kind === 'head_type')).toMatchObject({ value: 'snout past the eyes', from: ['picture 1'] });
    // the brief says blue scales, the picture shows green: stop and ask
    expect(r.value.card.conflicts).toEqual([expect.objectContaining({ about: 'Scale colour', answer: null })]);
    expect(r.value.palette.swatches).toEqual([{ hex: '#3FA34D', share: 0.6, from: 'picture 1' }]);
    expect(measured).toEqual(['Character reference', 'Style reference']);
    expect(existsSync(runs[0].dir)).toBe(false); // a good run's folder is removed
  });

  it('a bad reply is an error; the folder is kept for its log', async () => {
    const r = await make('not json').traits(JOB);
    expect(r).toMatchObject({ ok: false });
    expect(existsSync(runs[0].dir)).toBe(true);
  });
});
