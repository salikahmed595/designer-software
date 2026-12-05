/**
 * E6 run map on the real orchestrator (temporary jobs folder, demo agent): the step-plan prompt block, the live
 * step list, "stop after this part" (a breakpoint park that only a person resumes), the part-done hook, unsure pins.
 */
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProductionJob } from '../src/state/production';
import { mockConcept, mockCreate, mockReviewFinal, mockVerify } from './mock-runner';
import { createOrchestrator, type CreatorRun, type OrchestratorDeps } from './orchestrator';
import { addPartStageHook } from './run-map';

const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A fox knight PFP', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: 'FOX', reference: null,
  plan: {
    understood: 'fox', concept: 'fox knight', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#FF6A1A' }], typography: 'none',
    parts: [{ name: 'Background', app: 'Photoshop', detail: '' }, { name: 'Fox', app: 'Illustrator', detail: '' }], assets: [], assumptions: [], styleNote: null,
  },
};
const CLAUDE_JSON = JSON.stringify({ mcpServers: { photoshop: { command: 'ps.exe', args: ['mcp'] }, illustrator: { command: 'ai.exe', args: ['mcp'] } } });
let tmp: string;
let now: number;

function setup(runCreator: (run: CreatorRun, runs: CreatorRun[]) => Promise<{ exitCode: number | null; account: string | null }>) {
  const runs: CreatorRun[] = [];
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
const PLAN = '[STEP PLAN 1/2 background comp] Background shapes\n[STEP PLAN 2/2 fox comp] Fox body';

async function toConceptReview(s: ReturnType<typeof setup>) {
  await s.orch.ready;
  const created = await s.orch.create(JOB);
  await s.orch.idle();
  return created.id;
}

/** B1 (concept gate): pick thumbnail v1, then approve the final concept drawn from it. */
async function pickAndApprove(s: ReturnType<typeof setup>, id: string) {
  await s.orch.pickConcept(id, 1);
  await s.orch.idle();
  return s.orch.approveConcept(id, s.orch.get(id)!.orchestration!.concept.versions.at(-1)!.version);
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-runmap-'));
  now = 1_700_000_000_000;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('run map (E6)', () => {
  it('every drawing prompt asks for the step plan and the step tags, naming the parts and the designer’s stops', async () => {
    const s = setup((run) => mockCreate(run));
    const id = await toConceptReview(s);
    expect((await s.orch.setBreakpoints(id, ['fox/comp'])).ok).toBe(true);
    await pickAndApprove(s, id);
    await s.orch.idle();
    const p = s.runs[0].prompt;
    expect(p).toMatch(/RUN MAP/);
    expect(p).toContain('[STEP PLAN n/N <asset id> <stage>]');
    expect(p).toContain('[STEP n/N DONE]');
    expect(p).toContain('[UNSURE <asset id or -> <low|med>]');
    expect(p).toMatch(/Parts: background, fox/);
    expect(p).toMatch(/stop after: fox\/comp/i);
  });

  it('the live view gets the step list from the running agent; a part not in the job shows "plan drifted"', async () => {
    let seen: unknown;
    const s = setup(async (run) => {
      init(run, 'sess-1');
      say(run, PLAN);
      say(run, '[STEP 1/2 background comp] Background shapes');
      say(run, '[STEP PLAN 3/3 dragon comp] A dragon');
      seen = structuredClone(s.orch.live(run.jobId)!.runMap);
      return mockCreate(run);
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(seen).toMatchObject({ parts: ['background', 'fox'], stages: ['comp'], steps: [{ n: 1, status: 'now' }, { n: 2, status: 'planned' }, { n: 3, asset: 'dragon' }], drift: expect.stringMatching(/dragon/) });
    expect(s.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
  });

  it('"stop after this part": the job parks with the session kept after that part, and NO code path resumes it — only the designer', async () => {
    const s = setup(async (run, runs) => {
      init(run, 'sess-bp');
      if (runs.length === 1) {
        say(run, PLAN);
        say(run, '[STEP 1/2 background comp] Background shapes');
        await fs.mkdir(path.join(run.paths.production, 'stages', 'background'), { recursive: true });
        await fs.writeFile(path.join(run.paths.production, 'stages', 'background', 'comp.json'), JSON.stringify({ status: 'passed', checkpoint: 'checkpoints/background/comp/1/background.psd' }));
        say(run, '[STEP 1/2 DONE] Sky blocked in');
        await waitAbort(run);
        return { exitCode: null, account: null };
      }
      return mockCreate(run);
    });
    const id = await toConceptReview(s);
    expect((await s.orch.setBreakpoints(id, ['background/comp'])).ok).toBe(true);
    await pickAndApprove(s, id);
    await s.orch.idle();
    const parked = s.orch.get(id)!.orchestration!;
    expect(parked).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', resumeSession: 'sess-bp', resumeTo: 'STAGE_CORRECTING', blocker: expect.stringMatching(/Stopped after Background · Colour comp/) });
    expect(parked.limitPaused).toBeFalsy();
    expect(parked.breakpoints).toEqual([]); // a stop is used once
    const log = (await fs.readFile(path.join(tmp, 'jobs', id, 'control', 'breakpoints.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(log[0]).toMatchObject({ run: 1, asset: 'background', stage: 'comp', step: 1, summary: 'Sky blocked in', checkpoint: 'checkpoints/background/comp/1/background.psd' });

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

    // the designer looks and presses Resume: the same session goes on, the step list is kept
    expect((await s.orch.resume(id, '')).ok).toBe(true);
    await s.orch.idle();
    expect(s.runs[1].resumeSession).toBe('sess-bp');
    expect(s.orch.live(id)!.runMap!.steps[0]).toMatchObject({ n: 1, status: 'done' });
    expect(s.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
  });

  it('the run-map module itself never resumes, enqueues or moves a job', () => {
    const src = readFileSync(path.join(__dirname, 'run-map.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/\b(resume|continueJob|enqueue|kick|resumeAfterLimit|transition|move)\s*\(/);
    expect(src).not.toMatch(/\.state\s*=[^=]/);
  });

  it('onPartStageDone runs once per finished part (after its last step), and a failing hook never breaks the run', async () => {
    const calls: string[] = [];
    const off1 = addPartStageHook('test-calls', (job, asset, stage) => void calls.push(`${job.id}:${asset}/${stage}`));
    const off2 = addPartStageHook('test-throws', () => { throw new Error('boom'); });
    try {
      const s = setup(async (run) => {
        say(run, '[STEP PLAN 1/3 fox comp] Fox body\n[STEP PLAN 2/3 fox comp] Fox tail\n[STEP PLAN 3/3 background comp] Back');
        say(run, '[STEP 1/3 fox comp] x');
        say(run, '[STEP 1/3 DONE]');
        say(run, '[STEP 2/3 fox comp] x');
        say(run, '[STEP 2/3 DONE]');
        return mockCreate(run);
      });
      const id = await toConceptReview(s);
      await pickAndApprove(s, id);
      await s.orch.idle();
      expect(calls).toEqual([`${id}:fox/comp`]);
      expect(s.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
    } finally {
      off1();
      off2();
    }
  });

  it('an unsure flag is pinned in the live view and does not stop the run', async () => {
    const s = setup(async (run) => {
      say(run, PLAN);
      say(run, '[STEP 2/2 fox comp] Fox body');
      say(run, '[UNSURE fox low] Left hand may read as 6 fingers at 28 px');
      return mockCreate(run);
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(s.orch.live(id)!.runMap!.flags).toEqual([expect.objectContaining({ asset: 'fox', confidence: 'low', step: 2 })]);
    expect(s.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
  });

  it('breakpoints are checked: only parts and stages of this job', async () => {
    const s = setup((run) => mockCreate(run));
    const id = await toConceptReview(s);
    expect(await s.orch.setBreakpoints(id, ['dragon/comp'])).toMatchObject({ ok: false, status: 400 });
    expect(await s.orch.setBreakpoints(id, ['fox/shading'])).toMatchObject({ ok: false, status: 400 });
    expect(await s.orch.setBreakpoints(id, 'fox/comp')).toMatchObject({ ok: false, status: 400 });
    expect(await s.orch.setBreakpoints('nope', [])).toMatchObject({ ok: false, status: 404 });
    const r = await s.orch.setBreakpoints(id, ['fox/comp', 'fox/comp', 'background/line_art']);
    expect(r.ok && r.job.orchestration!.breakpoints).toEqual(['fox/comp', 'background/line_art']);
  });
});
