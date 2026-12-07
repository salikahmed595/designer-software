/**
 * C3 part checks on the real orchestrator (temporary jobs folder, demo agent) and C5 reviewer crops.
 * C3: when a risky part's stage report lands (run-map's part-done hook), code counts its named shapes against the plan
 * at once and the live view gets one result line — while the run is still drawing, and without stopping it.
 * C5: the stage verifier gets zoomed plain-background crops of each risky part, numbered, with one yes/no question per
 * check and without the subject's name.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProductionJob } from '../src/state/production';
import type { Rgba } from '../src/state/sellable';
import { jobPaths } from './gate';
import { mockConcept, mockCreate, mockReviewFinal, mockVerify } from './mock-runner';
import { createOrchestrator, type CreatorRun, type OrchestratorDeps, type VerifierRun } from './orchestrator';
import { partCropBlock } from './part-checks';
import { decodePng, encodePng, knockOutBackground } from './raster';

const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A fox knight PFP', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: 'FOX', reference: null,
  plan: {
    understood: 'fox', concept: 'fox knight', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#FF6A1A' }], typography: 'none',
    parts: [{ name: 'Background', app: 'Photoshop', detail: '' }, { name: 'Fox paw', app: 'Illustrator', detail: 'raised paw' }, { name: 'Fox', app: 'Illustrator', detail: '' }],
    counts: [{ part: 'Fox paw', fingersPerHand: 5 }],
    assets: [], assumptions: [], styleNote: null,
  },
};
const CLAUDE_JSON = JSON.stringify({ mcpServers: { photoshop: { command: 'ps.exe', args: ['mcp'] }, illustrator: { command: 'ai.exe', args: ['mcp'] } } });
const PLAN = '[STEP PLAN 1/3 fox-paw comp] Paw\n[STEP PLAN 2/3 background comp] Background\n[STEP PLAN 3/3 fox comp] Fox body';
const finger = (i: number) => ({ name: `hand-L/finger-${i + 1}`, bounds: [i * 12, 0, 10, 40] });
let tmp: string;
let now: number;

/** Waits (up to 10 s) until the job's live run map has n check lines. */
async function checksOf(orch: { live: (id: string) => { runMap?: { checks?: unknown[] } } | undefined }, id: string, n: number) {
  for (let i = 0; i < 200 && (orch.live(id)?.runMap?.checks?.length ?? 0) < n; i++) await new Promise((r) => setTimeout(r, 50));
  return orch.live(id)?.runMap?.checks;
}
const say = (run: CreatorRun, text: string) => run.live?.onLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }));

/** The agent finishes one part's comp stage (stage report with optional shapes), then says the step is done. */
async function finishPart(run: CreatorRun, asset: string, n: number, shapes?: unknown) {
  say(run, `[STEP ${n}/3 ${asset} comp] drawing`);
  await fs.mkdir(path.join(run.paths.production, 'stages', asset), { recursive: true });
  await fs.writeFile(path.join(run.paths.production, 'stages', asset, 'comp.json'), JSON.stringify({ status: 'passed', checkpoint: `checkpoints/${asset}/comp/${run.run}/${asset}.ai`, captures: [], ...(shapes ? { shapes } : {}) }));
  say(run, `[STEP ${n}/3 DONE] ${asset} done`);
}

function setup(runCreator: (run: CreatorRun) => Promise<{ exitCode: number | null; account: string | null }>) {
  const deps: OrchestratorDeps = {
    jobsDir: path.join(tmp, 'jobs'), now: () => (now += 1000), canRun: () => true, runnerKind: () => 'mock',
    claudeJson: async () => CLAUDE_JSON, nodeBin: process.execPath, thumbnails: 1,
    generateConcept: async (r) => mockConcept(r),
    runCreator, runVerifier: async (r) => mockVerify(r), reviewFinal: async (r) => mockReviewFinal(r),
  };
  return createOrchestrator(deps);
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-partchecks-'));
  now = 1_700_000_000_000;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('C3: each risky part is checked when its stage report lands', () => {
  it('six fingers on the paw are reported at once, while the run is still drawing, and the run is not stopped', async () => {
    let id = '';
    let seenDuringRun: unknown = null;
    let jsonlDuringRun = '';
    let prompt = '';
    let orch: ReturnType<typeof setup> | null = null;
    orch = setup(async (run) => {
      if (run.run === 1) {
        prompt = run.prompt;
        say(run, PLAN);
        await finishPart(run, 'fox-paw', 1, Array.from({ length: 6 }, (_, i) => finger(i)));
        await finishPart(run, 'background', 2);
        await finishPart(run, 'fox', 3, [{ name: 'body', bounds: [0, 0, 100, 100] }]);
        await checksOf(orch!, id, 1);
        await new Promise((r) => setTimeout(r, 300)); // the background and the plain body add no line
        seenDuringRun = orch!.live(id)?.runMap?.checks;
        jsonlDuringRun = await fs.readFile(path.join(run.paths.control, 'part-checks.jsonl'), 'utf8').catch(() => '');
        expect(run.signal.aborted).toBe(false);
      }
      return mockCreate(run);
    });
    await orch.ready;
    id = (await orch.create(JOB)).id;
    await orch.idle();
    expect((await orch.setSettings(id, { pauseAfter: 'off' })).ok).toBe(true);
    await orch.pickConcept(id, 1);
    await orch.idle();
    await orch.approveConcept(id, orch.get(id)!.orchestration!.concept.versions.at(-1)!.version);
    await orch.idle();

    // one line for the paw (fail, with the count and the plan), none for the background, none for the plain body
    expect(seenDuringRun).toEqual([expect.objectContaining({ asset: 'fox-paw', stage: 'comp', status: 'fail', text: expect.stringMatching(/Fox paw.*hand-L has 6 fingers; the plan says 5/) })]);
    const lines = jsonlDuringRun.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toEqual([expect.objectContaining({ asset: 'fox-paw', stage: 'comp', status: 'fail', problems: [expect.stringMatching(/6 fingers/)] })]);
    expect(orch.get(id)!.orchestration!.state).not.toBe('HUMAN_INTERVENTION_REQUIRED');
    // the drawing agent is asked for the shape list of risky parts
    expect(prompt).toMatch(/also put "shapes" in its passed stage report.*hand-L\/finger-1/);
  }, 60_000);

  it('a risky part without shape data is "not checked", never "ok"; five separate fingers are OK', async () => {
    let id = '';
    let seen: unknown = null;
    let orch: ReturnType<typeof setup> | null = null;
    orch = setup(async (run) => {
      if (run.run === 1) {
        say(run, PLAN);
        await finishPart(run, 'fox-paw', 1);
        await checksOf(orch!, id, 1);
        await finishPart(run, 'fox-paw', 1, Array.from({ length: 5 }, (_, i) => finger(i)));
        seen = await checksOf(orch!, id, 2);
      }
      return mockCreate(run);
    });
    await orch.ready;
    id = (await orch.create(JOB)).id;
    await orch.idle();
    await orch.setSettings(id, { pauseAfter: 'off' });
    await orch.pickConcept(id, 1);
    await orch.idle();
    await orch.approveConcept(id, orch.get(id)!.orchestration!.concept.versions.at(-1)!.version);
    await orch.idle();
    expect(seen).toEqual([
      expect.objectContaining({ asset: 'fox-paw', status: 'not_checked', text: expect.stringMatching(/not checked/) }),
      expect.objectContaining({ asset: 'fox-paw', status: 'ok', text: expect.stringMatching(/5 fingers/) }),
    ]);
  }, 60_000);
});

/* ---------- C5 ---------- */

/** A 200×200 opaque picture: light grey background with a red block (the part) in the middle. */
function capture(): Buffer {
  const w = 200, h = 200, data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const part = x >= 80 && x < 120 && y >= 70 && y < 130;
    data.set(part ? [220, 20, 20, 255] : [236, 236, 240, 255], i);
  }
  return encodePng({ width: w, height: h, data });
}
const px = (img: Rgba, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

describe('C5: the stage verifier gets zoomed plain-background crops, numbered, one yes/no question each', () => {
  it('knockOutBackground makes the border-connected background see-through and keeps the part', () => {
    const img = knockOutBackground(decodePng(capture()));
    expect(px(img, 2, 2)[3]).toBe(0);
    expect(px(img, 100, 100)).toEqual([220, 20, 20, 255]);
  });

  it('only risky parts get a crop; the block numbers crops and questions and never names the subject', async () => {
    const paths = jobPaths(path.join(tmp, 'job'));
    const rel = 'evidence/fox-paw/line_art/2/capture-detail.png';
    await fs.mkdir(path.dirname(path.join(paths.production, rel)), { recursive: true });
    await fs.writeFile(path.join(paths.production, rel), capture());
    await fs.mkdir(paths.control, { recursive: true });
    await fs.writeFile(path.join(paths.control, 'part-checks.jsonl'), `${JSON.stringify({ run: 2, at: 1, asset: 'fox-paw', stage: 'line_art', status: 'fail', problems: ['hand-L has 6 fingers; the plan says 5.'] })}\n`);
    const run = {
      jobId: 'abcdefabcdef', paths, run: 2, contract: null, concept: null, signal: new AbortController().signal, brief: 'A fox knight with a raised paw',
      items: [
        { asset: 'background', name: 'Background', app: 'Photoshop', stage: 'line_art', claimed: 'passed', reason: null, evidence: ['evidence/background/line_art/2/capture.png'], checkpoint: null, defectsBefore: [] },
        { asset: 'fox-paw', name: 'Fox paw', app: 'Illustrator', stage: 'line_art', claimed: 'passed', reason: null, evidence: ['evidence/fox-paw/line_art/2/capture.png', rel], checkpoint: null, defectsBefore: [] },
        { asset: 'fox-mouth', name: 'Fox mouth', app: 'Illustrator', stage: 'line_art', claimed: 'passed', reason: null, evidence: [], checkpoint: null, defectsBefore: [] },
      ],
    } as VerifierRun;
    const dir = path.join(tmp, 'verify');
    const block = await partCropBlock(run, dir);
    const text = block.join('\n');
    expect(text).toMatch(/Crop 1 \(item 2\).*a hand or paw/);
    expect(text).toMatch(/1\.1 .*\? \(yes\/no\)/);
    expect(text).toMatch(/1\.4 /);
    expect(text).not.toMatch(/Crop 2/); // the mouth has no capture: no crop, no error
    expect(text).not.toMatch(/fox|Fox|knight/);
    expect(text).toMatch(/code counted.*6 fingers; the plan says 5/i);
    const file = path.join(dir, 'crops', 'crop-1.png');
    expect(text).toContain(file);
    const crop = decodePng(await fs.readFile(file));
    expect(crop.width).toBe(768);
    expect(px(crop, 3, 3)).toEqual([255, 255, 255, 255]); // plain white background
    expect(px(crop, 384, 384).slice(0, 3)).toEqual([220, 20, 20]); // the part, zoomed to fill the crop
  });

  it('"the counts match the plan" only when code really compared a count with the plan', async () => {
    const paths = jobPaths(path.join(tmp, 'job3'));
    const rel = 'evidence/fox-paw/line_art/2/capture-detail.png';
    await fs.mkdir(path.dirname(path.join(paths.production, rel)), { recursive: true });
    await fs.writeFile(path.join(paths.production, rel), capture());
    await fs.mkdir(paths.control, { recursive: true });
    const run = {
      jobId: 'abcdefabcdef', paths, run: 2, signal: new AbortController().signal,
      items: [{ asset: 'fox-paw', name: 'Fox paw', app: 'Illustrator', stage: 'line_art', claimed: 'passed', reason: null, evidence: [rel], checkpoint: null, defectsBefore: [] }],
    } as unknown as VerifierRun;
    const log = (r: object) => fs.writeFile(path.join(paths.control, 'part-checks.jsonl'), `${JSON.stringify({ run: 2, at: 1, asset: 'fox-paw', stage: 'line_art', ...r })}\n`);
    const block = async (dir: string) => (await partCropBlock(run, path.join(tmp, dir))).join('\n');
    // counted with no plan number: not checked, so no "match" line
    await log({ status: 'not_checked', problems: [], counted: ['hand-L: 7 fingers'], compared: false });
    expect(await block('v3')).not.toMatch(/match the plan/);
    // an old log line that says ok without saying it compared anything: no "match" line either
    await log({ status: 'ok', problems: [], counted: ['hand-L: 7 fingers'] });
    expect(await block('v4')).not.toMatch(/match the plan/);
    await log({ status: 'ok', problems: [], counted: ['hand-L: 5 fingers'], compared: true });
    expect(await block('v5')).toMatch(/the counts match the plan/);
  });

  it('no risky part, no block', async () => {
    const run = { jobId: 'abcdefabcdef', paths: jobPaths(path.join(tmp, 'job2')), run: 1, items: [{ asset: 'background', name: 'Background', app: 'Photoshop', stage: 'comp', claimed: 'passed', reason: null, evidence: [], checkpoint: null, defectsBefore: [] }] } as unknown as VerifierRun;
    expect(await partCropBlock(run, path.join(tmp, 'v2'))).toEqual([]);
  });
});
