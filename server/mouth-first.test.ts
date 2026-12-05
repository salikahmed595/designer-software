/**
 * C4 mouth-first on the real orchestrator (temporary jobs folder, demo agent): when the riskiest part (or the part the
 * designer picked) finishes a stage, the job parks with that part's capture for a quick look. Only a designer action
 * resumes it: never the limit lifting, the queue, the app watchers, a restart or time passing.
 */
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProductionJob } from '../src/state/production';
import { mockConcept, mockCreate, mockPng, mockReviewFinal, mockVerify } from './mock-runner';
import { partLookFile } from './mouth-first';
import { createOrchestrator, type CreatorRun, type OrchestratorDeps } from './orchestrator';

const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A fox knight PFP', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: 'FOX', reference: null,
  plan: {
    understood: 'fox', concept: 'fox knight', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#FF6A1A' }], typography: 'none',
    parts: [{ name: 'Background', app: 'Photoshop', detail: '' }, { name: 'Fox', app: 'Illustrator', detail: '' }, { name: 'Fox mouth', app: 'Illustrator', detail: 'teeth and tongue' }],
    assets: [], assumptions: [], styleNote: null,
  },
};
const CLAUDE_JSON = JSON.stringify({ mcpServers: { photoshop: { command: 'ps.exe', args: ['mcp'] }, illustrator: { command: 'ai.exe', args: ['mcp'] } } });
const PLAN = '[STEP PLAN 1/3 fox-mouth comp] Mouth and teeth\n[STEP PLAN 2/3 background comp] Background\n[STEP PLAN 3/3 fox comp] Fox body';
let tmp: string;
let now: number;

function setup(runCreator: (run: CreatorRun, runs: CreatorRun[]) => Promise<{ exitCode: number | null; account: string | null }>, runs: CreatorRun[] = []) {
  const deps: OrchestratorDeps = {
    jobsDir: path.join(tmp, 'jobs'), now: () => (now += 1000), canRun: () => true, runnerKind: () => 'mock',
    claudeJson: async () => CLAUDE_JSON, nodeBin: process.execPath, thumbnails: 1,
    generateConcept: async (r) => mockConcept(r),
    runCreator: async (run) => {
      runs.push(run);
      return runCreator(run, runs);
    },
    runVerifier: async (r) => mockVerify(r),
    reviewFinal: async (r) => mockReviewFinal(r),
  };
  return { orch: createOrchestrator(deps), runs };
}
const say = (run: CreatorRun, text: string) => run.live?.onLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }));
const init = (run: CreatorRun, session: string) => run.live?.onLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: session }));
const waitAbort = (run: CreatorRun) => new Promise<void>((r) => (run.signal.aborted ? r() : run.signal.addEventListener('abort', () => r())));
const CAPTURE = mockPng(16, 16, 7);

/** The agent finishes one part's comp stage (stage report + capture), then says the step is done. */
async function finishPart(run: CreatorRun, asset: string, n: number) {
  say(run, `[STEP ${n}/3 ${asset} comp] drawing`);
  const capture = `evidence/${asset}/comp/${run.run}/capture.png`;
  await fs.mkdir(path.join(run.paths.production, path.dirname(capture)), { recursive: true });
  await fs.writeFile(path.join(run.paths.production, capture), CAPTURE);
  await fs.mkdir(path.join(run.paths.production, 'stages', asset), { recursive: true });
  await fs.writeFile(path.join(run.paths.production, 'stages', asset, 'comp.json'), JSON.stringify({ status: 'passed', checkpoint: `checkpoints/${asset}/comp/${run.run}/${asset}.ai`, captures: [capture] }));
  say(run, `[STEP ${n}/3 DONE] ${asset} done`);
}

/** Run 1 draws the parts in the agent's order and waits for a stop; later runs finish with the demo agent. */
const drawing = (order: string[]) => async (run: CreatorRun, runs: CreatorRun[]) => {
  init(run, `sess-${runs.length}`);
  // every run says the riskiest part is done again: a part already looked at in this pass never stops the run twice
  const parts = runs.length === 1 ? order : ['fox-mouth'];
  if (!run.resumeSession) say(run, PLAN);
  for (const [i, a] of parts.entries()) {
    await finishPart(run, a, i + 1);
    await Promise.race([waitAbort(run), new Promise((r) => setTimeout(r, 150))]);
    if (run.signal.aborted) return { exitCode: null, account: null };
  }
  return mockCreate(run);
};

async function toConceptReview(s: ReturnType<typeof setup>, settings?: Record<string, unknown>) {
  await s.orch.ready;
  const created = await s.orch.create(JOB);
  await s.orch.idle();
  if (settings) expect((await s.orch.setSettings(created.id, settings)).ok).toBe(true);
  return created.id;
}
async function pickAndApprove(s: ReturnType<typeof setup>, id: string) {
  await s.orch.pickConcept(id, 1);
  await s.orch.idle();
  return s.orch.approveConcept(id, s.orch.get(id)!.orchestration!.concept.versions.at(-1)!.version);
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-mouthfirst-'));
  now = 1_700_000_000_000;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('mouth-first pause (C4)', () => {
  it('the drawing prompt orders the riskiest part first', async () => {
    const s = setup((run) => mockCreate(run));
    const id = await toConceptReview(s, { pauseAfter: 'off' });
    await pickAndApprove(s, id);
    await s.orch.idle();
    const line = s.runs[0].prompt.split('\n').find((l) => l.includes('Draw the parts in this order'))!;
    expect(line.indexOf('"fox-mouth"')).toBeGreaterThan(-1);
    expect(line.indexOf('"fox-mouth"')).toBeLessThan(line.indexOf('"background"'));
  });

  it('by default the job parks after the riskiest part with its capture, and NO code path resumes it — only the designer', async () => {
    const s = setup(drawing(['fox-mouth', 'background', 'fox']));
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    const parked = s.orch.get(id)!.orchestration!;
    expect(parked).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', resumeSession: 'sess-1', resumeTo: 'STAGE_CORRECTING', blocker: expect.stringMatching(/quick look.*Fox mouth/i) });
    expect(parked.limitPaused).toBeFalsy();
    expect(parked.mouthFirst?.look).toMatchObject({ asset: 'fox-mouth', stage: 'comp', capture: true });
    const file = partLookFile(path.join(tmp, 'jobs'), id, parked);
    expect(file).toBeTruthy();
    expect(await fs.readFile(file!)).toEqual(CAPTURE);
    expect(s.runs).toHaveLength(1);

    // Everything the server does by itself: the limit lifting, the queue, the app watchers, time passing.
    s.orch.resumeAfterLimit();
    s.orch.kick();
    s.orch.handsOff('Photoshop');
    s.orch.appClosed('Illustrator');
    now += 48 * 3600_000;
    await s.orch.idle();
    await new Promise((r) => setTimeout(r, 50));
    await s.orch.idle();
    expect(s.orch.get(id)!.orchestration!.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(s.runs).toHaveLength(1);

    // The app restarts: a new server process loads the same folder; the job still waits, nothing runs.
    const again = setup(drawing([]), s.runs);
    await again.orch.ready;
    again.orch.resumeAfterLimit();
    again.orch.kick();
    await again.orch.idle();
    await new Promise((r) => setTimeout(r, 50));
    await again.orch.idle();
    const after = again.orch.get(id)!.orchestration!;
    expect(after.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(after.blocker).toMatch(/quick look/i);
    expect(s.runs).toHaveLength(1);

    // The designer looks and presses Resume: the same session goes on and is not stopped again for the same part.
    expect((await again.orch.resume(id, '')).ok).toBe(true);
    await again.orch.idle();
    expect(s.runs[1].resumeSession).toBe('sess-1');
    expect(again.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
    expect(partLookFile(path.join(tmp, 'jobs'), id, again.orch.get(id)!.orchestration!)).toBeNull();
  });

  it('turned off, the run is not paused', async () => {
    const s = setup(drawing(['fox-mouth', 'background', 'fox']));
    const id = await toConceptReview(s, { pauseAfter: 'off' });
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(s.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
    expect(s.runs).toHaveLength(1);
  });

  it('a part the designer picked: the pause comes after that part, not after the mouth', async () => {
    const s = setup(drawing(['fox-mouth', 'background', 'fox']));
    const id = await toConceptReview(s, { pauseAfter: 'background' });
    await pickAndApprove(s, id);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.mouthFirst?.look?.asset).toBe('background');
    const log = (await fs.readFile(path.join(tmp, 'jobs', id, 'control', 'part-looks.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ asset: 'background', stage: 'comp', capture: true });
  });

  it('the mouth-first module itself never resumes, enqueues or moves a job', () => {
    const src = readFileSync(path.join(__dirname, 'mouth-first.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/\b(resume|continueJob|enqueue|kick|resumeAfterLimit|transition|move|setTimeout|setInterval)\s*\(/);
    expect(src).not.toMatch(/\.state\s*=[^=]/);
    expect(src).not.toMatch(/limitPaused/);
  });
});
