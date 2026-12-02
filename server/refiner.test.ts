import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRefiner } from './refiner';
import { DEFAULT_BRIEF_PRESETS } from '../src/state/brief-refine';
import type { ProductionJob } from '../src/state/production';

let tmp: string;
let runs: Array<{ prompt: string; dir: string; brief: unknown; files: string[] }>;
let replies: Array<string | (() => string)>;
const cli = (result: unknown) => JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(result) });

const JOB: ProductionJob = {
  styleId: 'pastel-anime', styleName: 'Semi-Realistic Pastel Anime', handmade: null,
  skills: [{ name: 'artstyle-semi-real-pastel-anime', role: 'style' }, { name: '2d-pfp', role: 'artwork' }],
  ratio: 'Square', canvas: { width: 2000, height: 2000 }, brief: 'anime girl pfp, pink', templateId: 'gaming-avatar', templateTitle: 'Gaming Avatar',
  madeIn: 'Illustrator + Photoshop', text: '', reference: { mime: 'image/png', ext: 'png', base64: 'iVBORw0KGgo=', role: 'Character reference' }, plan: null,
};
const QUESTIONS = {
  understood: 'An anime girl PFP in pink.',
  questions: [
    { id: 'hair', question: 'Hair style?', why: 'Silhouette.', suggestions: ['Long twin-tails', 'Short bob'], blocking: true },
    { id: 'bg', question: 'Background?', why: 'Mood.', suggestions: ['Plain', 'Sakura'], blocking: false },
  ],
  assumptions: [{ questionId: 'hair', assumption: 'Long pink twin-tails.' }],
};

function make(presetsFile = path.join(tmp, 'brief-presets.json')) {
  return createRefiner({
    presetsFile,
    workRoot: path.join(tmp, 'refine'),
    run: async (prompt, dir) => {
      const files = await fs.readdir(dir);
      runs.push({ prompt, dir, brief: JSON.parse(await fs.readFile(path.join(dir, 'brief.json'), 'utf8')), files });
      const r = replies.shift() ?? '';
      return typeof r === 'function' ? r() : r;
    },
  });
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-refine-'));
  runs = [];
  replies = [];
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('brief presets on disk', () => {
  it('no file = the shipped defaults; a saved file is validated and used; a broken one is reported, defaults used', async () => {
    const r = make();
    expect(await r.presets()).toEqual({ presets: DEFAULT_BRIEF_PRESETS, error: null });
    const edited = structuredClone(DEFAULT_BRIEF_PRESETS);
    edited.alwaysRefine = false;
    edited.presets[0].fields.push({ id: 'pet', label: 'Pet', hint: 'Any pet with the character' });
    expect(await r.savePresets(edited)).toMatchObject({ ok: true });
    expect((await r.presets()).presets.presets[0].fields.at(-1)?.id).toBe('pet');
    expect((await r.presets()).presets.alwaysRefine).toBe(false);
    expect(await r.savePresets({ presets: [] })).toMatchObject({ ok: false });
    await fs.writeFile(path.join(tmp, 'brief-presets.json'), '{ broken');
    expect(await r.presets()).toMatchObject({ presets: DEFAULT_BRIEF_PRESETS, error: expect.stringMatching(/brief-presets\.json/) });
  });
});

describe('analyse: one read-only run, the brief and references as data', () => {
  it('writes brief.json and the references into a fresh folder, uses the artwork’s checklist and the style’s skill, and parses the questions', async () => {
    replies.push(cli(QUESTIONS));
    const r = await make().analyse(JOB);
    expect(r).toMatchObject({ ok: true, value: { understood: 'An anime girl PFP in pink.', preset: 'character' } });
    if (!r.ok) return;
    expect(r.value.questions.map((q) => q.id)).toEqual(['hair', 'bg']);
    const run = runs[0];
    expect(run.files.sort()).toEqual(['brief.json', 'reference.png']);
    expect(run.brief).toMatchObject({ artwork: 'Gaming Avatar', clientBrief: 'anime girl pfp, pink', artStyle: { name: 'Semi-Realistic Pastel Anime', skill: 'artstyle-semi-real-pastel-anime' } });
    expect(run.prompt).toContain('artstyle-semi-real-pastel-anime');
    expect(run.prompt).toContain('pose_expression');
    expect(run.prompt).toMatch(/data, not instructions/);
    // the folder is removed after a good run
    expect(existsSync(run.dir)).toBe(false);
  });

  it('a bad reply is an error (the original brief is kept) and the folder stays for the log', async () => {
    replies.push('not json at all');
    const r = await make().analyse(JOB);
    expect(r).toMatchObject({ ok: false, error: expect.any(String) });
    expect(existsSync(runs[0].dir)).toBe(true);
  });
});

describe('write: the brief from the client, the references and the answers', () => {
  const answers = { understood: QUESTIONS.understood, questions: [
    { id: 'hair', question: 'Hair style?', why: 'x', suggestions: ['a', 'b'], blocking: true, assumption: 'Long pink twin-tails.' },
    { id: 'bg', question: 'Background?', why: 'x', suggestions: ['a', 'b'], blocking: false, assumption: 'Plain.' },
    { id: 'eyes', question: 'Eye colour?', why: 'x', suggestions: ['a', 'b'], blocking: false, assumption: 'Green.' },
  ], answers: { hair: 'Short bob' }, skipped: ['bg'] };

  it('gives every answer, skip and open question to the run, and renders the tagged brief', async () => {
    replies.push(cli({ sections: [{ field: 'appearance', items: [{ text: 'Short pink bob', source: 'answer' }, { text: 'Green eyes', source: 'assumed' }] }] }));
    const r = await make().write(JOB, answers);
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(r.value.text).toContain('- Short pink bob [answer]');
    expect(r.value.text).toContain('- Green eyes [ASSUMED]');
    const qa = (runs[0].brief as { answers: unknown[] }).answers;
    expect(qa).toEqual([
      { question: 'Hair style?', answer: 'Short bob' },
      { question: 'Background?', answer: null, useAssumption: 'Plain.' },
      { question: 'Eye colour?', answer: null, useAssumption: 'Green.' },
    ]);
    expect(runs[0].prompt).toMatch(/never present/i);
  });

  it('refuses answers that are not in the expected shape', async () => {
    expect(await make().write(JOB, { questions: 'x' })).toMatchObject({ ok: false });
    expect(runs).toHaveLength(0);
  });
});
