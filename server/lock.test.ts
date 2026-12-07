/**
 * D1 lock a part ("approved, don't touch"): the rules on the registry, the creator prompt line, the action, and the
 * whole flow on the real orchestrator (temporary jobs folder, demo agent, recorded verifier items).
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyStageReports, applyVerdicts, buildRegistry, markExecuting, newOrchestration, notStarted, openDefects, registrySummary, reopenStages,
  type AssetRecord, type Orchestration,
} from '../src/state/orchestration';
import { buildOrchestratedPrompt, type ProductionJob } from '../src/state/production';
import { redoPartRule } from '../src/state/studio-live';
import { lockedParts, lockPart, setPartLock, type LockRec } from './lock';
import { mockConcept, mockCreate, mockReviewFinal, mockVerify } from './mock-runner';
import { createOrchestrator, type OrchestratorDeps } from './orchestrator';
import type { VerifierItem } from './orchestrator';

const PLAN = {
  understood: 'fox', concept: 'fox knight', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#FF6A1A' }], typography: 'none',
  parts: [{ name: 'Background', app: 'Photoshop' as const, detail: '' }, { name: 'Fox', app: 'Illustrator' as const, detail: '' }],
  assets: [], assumptions: [], styleNote: null,
};
const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A fox knight PFP', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: '', reference: null, plan: PLAN,
};

/** background: comp passed (locked); fox: comp verifying. */
function registry(): AssetRecord[] {
  const r = buildRegistry(PLAN, { text: '' });
  const passed = { status: 'passed' as const, attempt: 0, reason: null, checkpoint: { file: 'c.psd', sha256: 'x' }, evidence: ['e.png'], defects: [] };
  return r.map((a) => ({
    ...a,
    ...(a.id === 'background' ? { locked: { by: 'designer', at: 1 } } : {}),
    stages: { ...a.stages, comp: a.id === 'background' ? passed : { ...passed, status: 'verifying' as const } },
  }));
}
const bg = (r: AssetRecord[]) => r.find((a) => a.id === 'background')!;

describe('D1 locked parts in the registry rules', () => {
  it('applyVerdicts leaves a locked part alone (even a verifying stage and a failing verdict)', () => {
    const r = registry().map((a) => (a.id === 'background' ? { ...a, stages: { ...a.stages, comp: { ...a.stages.comp, status: 'verifying' as const } } } : a));
    const out = applyVerdicts(r, [{ asset: 'background', stage: 'comp', pass: false, defects: ['[major] sky is wrong'] }, { asset: 'fox', stage: 'comp', pass: true, defects: [] }]);
    expect(bg(out)).toEqual(bg(r));
    expect(out.find((a) => a.id === 'fox')!.stages.comp.status).toBe('passed');
  });

  it('reopenStages never reopens a locked part; unlocked parts still reopen', () => {
    const out = reopenStages(registry(), [{ asset: 'background', stage: 'comp', defect: 'redo sky' }, { asset: 'fox', stage: 'comp', defect: 'ears' }]);
    expect(bg(out).stages.comp.status).toBe('passed');
    expect(out.find((a) => a.id === 'fox')!.stages.comp).toMatchObject({ status: 'correcting', defects: ['ears'] });
  });

  it('a new run does not mark a locked part executing, and its stage reports are ignored', () => {
    const r = registry();
    expect(bg(markExecuting(r)).stages.color.status).toBe('pending');
    const reports = { background: { color: { stage: 'color' as const, status: 'passed' as const, reason: null, checkpoint: { file: 'c.psd', ok: true, sha256: 'y' }, captures: [{ file: 'x.png', ok: true }] } } };
    expect(bg(applyStageReports(r, reports, ['color'])).stages.color.status).toBe('pending');
  });

  it('a locked part does not hold the pass back: no open defects, not "not started", summary ignores it', () => {
    // fox: comp + colour passed; background (locked): colour never drawn
    const r = registry().map((a) => (a.id === 'fox' ? { ...a, stages: { ...a.stages, comp: { ...a.stages.comp, status: 'passed' as const }, color: { ...a.stages.comp, status: 'passed' as const } } } : a));
    expect(registrySummary(r, ['comp', 'color'])).toBe('all_done');
    const bgColourOpen = r.map((a) => (a.id === 'background' ? { ...a, stages: { ...a.stages, comp: { ...a.stages.comp, status: 'blocked' as const, reason: 'x', defects: ['[major] y'] } } } : a));
    expect(registrySummary(bgColourOpen, ['comp'])).toBe('all_done');
    expect(openDefects(bgColourOpen, ['comp'])).toEqual([]);
    expect(notStarted(bgColourOpen, ['comp'])).toEqual([]);
  });

  it('the designer cannot redo or rewind a locked part until it is unlocked', () => {
    const o: Orchestration = { ...newOrchestration(0), state: 'PASS_REVIEW', registry: registry() };
    const r = redoPartRule(o, { asset: 'background', stage: 'comp', note: 'darker sky' }, 5);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/locked.*Unlock it first/i) });
  });
});

describe('D1 setPartLock / lockedParts', () => {
  it('locks a part with at least one finished stage, and unlocks it again', () => {
    const r = buildRegistry(PLAN, { text: '' }).map((a) => ({ ...a, stages: { ...a.stages, comp: { ...a.stages.comp, status: 'passed' as const } } }));
    const locked = setPartLock(r, 'fox', true, 'designer', 7);
    expect(locked.ok).toBe(true);
    if (!locked.ok) return;
    expect(locked.registry.find((a) => a.id === 'fox')!.locked).toEqual({ by: 'designer', at: 7 });
    expect(lockedParts(locked.registry)).toEqual([{ id: 'fox', name: 'Fox' }]);
    const unlocked = setPartLock(locked.registry, 'fox', false, 'designer', 8);
    expect(unlocked.ok && unlocked.registry.find((a) => a.id === 'fox')!.locked).toBeFalsy();
    expect(unlocked.ok && lockedParts(unlocked.registry)).toEqual([]);
  });

  it('refuses an unknown part and a part with nothing finished yet', () => {
    const r = buildRegistry(PLAN, { text: '' });
    expect(setPartLock(r, 'nope', true, 'designer', 1)).toEqual({ ok: false, error: expect.stringMatching(/no part/i) });
    expect(setPartLock(r, 'fox', true, 'designer', 1)).toEqual({ ok: false, error: expect.stringMatching(/nothing.*finished/i) });
  });

  it('a stage being drawn when the part is locked goes back to waiting, and the running agent is told to leave it alone', async () => {
    const r = buildRegistry(PLAN, { text: '' }).map((a) => ({ ...a, stages: { ...a.stages, comp: { ...a.stages.comp, status: 'passed' as const }, color: { ...a.stages.color, status: 'executing' as const } } }));
    const out = setPartLock(r, 'fox', true, 'designer', 2);
    expect(out.ok && out.registry.find((a) => a.id === 'fox')!.stages.color.status).toBe('pending');
    // the same lock through the action while a run is drawing: the live session gets a message about it
    const sent: string[] = [];
    const rec: LockRec = { o: { ...newOrchestration(0), state: 'PRODUCTION', registry: r }, send: (t) => { sent.push(t); return true; } };
    const io = { save: async () => undefined, okView: () => true, fail: () => false, now: () => 3 };
    expect(await lockPart(rec, { asset: 'fox', locked: true }, io)).toBe(true);
    expect(rec.o.registry.find((a) => a.id === 'fox')!.stages.color.status).toBe('pending');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/Fox/);
    expect(sent[0]).toMatch(/"fox"/);
    expect(sent[0]).toMatch(/locked/i);
    expect(sent[0]).toMatch(/do not (touch|redraw)/i);
    // no run drawing (send is null): nothing is sent, the lock still lands on the goal card for the next run
    const idle: LockRec = { o: { ...newOrchestration(0), state: 'PASS_REVIEW', registry: r }, send: null };
    expect(await lockPart(idle, { asset: 'fox', locked: true }, io)).toBe(true);
    expect(idle.o.goal!.locks.some((l) => l.includes('Fox'))).toBe(true);
  });
});

describe('D1 the creator prompt', () => {
  it('lists locked parts as off-limits, and says nothing when none are locked', () => {
    const base = { run: 2, referenceFile: null, pass: 'color' as const };
    const withLock = buildOrchestratedPrompt(JOB, '/p', { ...base, locked: [{ id: 'background', name: 'Background' }] });
    const line = withLock.split('\n').find((l) => /locked/i.test(l) && l.includes('"background"'));
    expect(line).toMatch(/do not (touch|redraw)/i);
    expect(buildOrchestratedPrompt(JOB, '/p', base)).not.toMatch(/Locked by the designer/);
  });
});

describe('D1 lockPart action', () => {
  type Res = { ok: true; job: never } | { ok: false; status: number; error: string };
  const io = {
    save: async () => undefined,
    okView: (): Res => ({ ok: true, job: {} as never }),
    fail: (status: number, error: string): Res => ({ ok: false, status, error }),
    now: () => 9,
  };
  const rec = (state: Orchestration['state']): LockRec => {
    const r = buildRegistry(PLAN, { text: '' }).map((a) => ({ ...a, stages: { ...a.stages, comp: { ...a.stages.comp, status: 'passed' as const } } }));
    return { o: { ...newOrchestration(0), state, registry: r } };
  };

  it('locks and unlocks through the action, and validates the body', async () => {
    const r = rec('PASS_REVIEW');
    expect((await lockPart(r, { asset: 'fox', locked: true }, io)).ok).toBe(true);
    expect(r.o.registry.find((a) => a.id === 'fox')!.locked).toEqual({ by: 'designer', at: 9 });
    expect((await lockPart(r, { asset: 'fox', locked: false }, io)).ok).toBe(true);
    expect(r.o.registry.find((a) => a.id === 'fox')!.locked).toBeFalsy();
    expect(await lockPart(r, { asset: 'fox', locked: 'yes' }, io)).toMatchObject({ ok: false, status: 400 });
    expect(await lockPart(undefined, { asset: 'fox', locked: true }, io)).toMatchObject({ ok: false, status: 404 });
  });

  it('the End goal card lists locked parts by name, and drops them again on unlock (designer lines stay)', async () => {
    const r = rec('PASS_REVIEW');
    r.o = { ...r.o, goal: { mustHave: [], mustAvoid: [], answers: [], locks: ['the logo colours'] } };
    await lockPart(r, { asset: 'fox', locked: true }, io);
    expect(r.o.goal!.locks).toEqual(['the logo colours', expect.stringContaining('Fox')]);
    await lockPart(r, { asset: 'fox', locked: true }, io);
    expect(r.o.goal!.locks.filter((l) => l.includes('Fox'))).toHaveLength(1);
    await lockPart(r, { asset: 'fox', locked: false }, io);
    expect(r.o.goal!.locks).toEqual(['the logo colours']);
  });

  it('refuses while the checker is judging, and on finished jobs', async () => {
    expect(await lockPart(rec('STAGE_VERIFYING'), { asset: 'fox', locked: true }, io)).toMatchObject({ ok: false, status: 409 });
    expect(await lockPart(rec('DELIVERED'), { asset: 'fox', locked: true }, io)).toMatchObject({ ok: false, status: 409 });
  });

  it('never resumes, enqueues or moves a job', async () => {
    const src = (await fs.readFile(path.join(__dirname, 'lock.ts'), 'utf8')).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/\b(resume|enqueue|kick|transition|move|setTimeout)\s*\(/);
    expect(src).not.toMatch(/\.state\s*=[^=]/);
  });
});

/* ---------- the whole flow on the real orchestrator ---------- */

let tmp: string;
let now: number;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-lock-'));
  now = 1_700_000_000_000;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('D1 lock a part on the real orchestrator', () => {
  it('a locked part is listed as locked to the creator, left out of the verifier items, and comes back after unlock', async () => {
    const items: VerifierItem[][] = [];
    const prompts: string[] = [];
    const deps: OrchestratorDeps = {
      jobsDir: path.join(tmp, 'jobs'), now: () => (now += 1000), canRun: () => true, runnerKind: () => 'mock',
      claudeJson: async () => JSON.stringify({ mcpServers: { photoshop: { command: 'ps.exe', args: [] }, illustrator: { command: 'ai.exe', args: [] } } }),
      nodeBin: process.execPath, thumbnails: 1,
      generateConcept: async (r) => mockConcept(r),
      runCreator: async (run) => { prompts.push(run.prompt); return mockCreate(run); },
      runVerifier: async (r) => { items.push(r.items); return mockVerify(r); },
      reviewFinal: async (r) => mockReviewFinal(r),
    };
    const orch = createOrchestrator(deps);
    await orch.ready;
    const { id } = await orch.create(JOB);
    await orch.idle();
    expect((await orch.setSettings(id, { pauseAfter: 'off' })).ok).toBe(true);
    await orch.pickConcept(id, 1);
    await orch.idle();
    await orch.approveConcept(id, orch.get(id)!.orchestration!.concept.versions.at(-1)!.version);
    await orch.idle();
    expect(orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');

    // Gate 1: the designer locks the background, then approves the pass
    expect((await orch.lockPart(id, { asset: 'background', locked: true })).ok).toBe(true);
    expect(orch.get(id)!.orchestration!.registry.find((a) => a.id === 'background')!.locked).toBeTruthy();
    expect(orch.get(id)!.orchestration!.goal!.locks.some((l) => l.includes('Background'))).toBe(true);
    expect((await orch.approvePass(id, orch.get(id)!.orchestration!.passCandidate!.sha256)).ok).toBe(true);
    await orch.idle();
    expect(prompts).toHaveLength(2);
    expect(prompts[1].split('\n').some((l) => /locked/i.test(l) && l.includes('"background"'))).toBe(true);
    expect(items[1].map((i) => i.asset)).not.toContain('background');
    expect(items[1].map((i) => i.asset)).toContain('fox');
    const o = orch.get(id)!.orchestration!;
    expect(o.state).toBe('PASS_REVIEW');
    expect(o.registry.find((a) => a.id === 'background')!.stages.color.status).toBe('pending');

    // a whole-pass rejection reopens only the unlocked parts
    expect((await orch.lockPart(id, { asset: 'background', locked: false })).ok).toBe(true);
    expect(orch.get(id)!.orchestration!.registry.find((a) => a.id === 'background')!.locked).toBeFalsy();
    expect((await orch.rejectPass(id, 'warmer colours please')).ok).toBe(true);
    await orch.idle();
    expect(prompts[2]).not.toMatch(/Locked by the designer/);
    expect(items.at(-1)!.map((i) => i.asset)).toContain('background');
  });
});
