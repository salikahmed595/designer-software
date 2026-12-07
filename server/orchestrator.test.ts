/**
 * Integration: the orchestrator on a real temporary jobs folder, with the demo runner's well-behaved agent and
 * test verifiers. Proves the server — not the agent — moves every job through the spec states, persists them,
 * and keeps production away from the concept.
 */
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CONCEPT_ATTEMPTS, type Verdict } from '../src/state/orchestration';
import type { ProductionJob } from '../src/state/production';
import { cleanSettings } from '../src/state/job-settings';
import { mockConcept, mockCreate, mockPng, mockReviewFinal, mockVerify, type MockCreatorOptions } from './mock-runner';
import { createOrchestrator, type CreatorRun, type FinalReviewRun, type OrchestratorDeps, type VerifierRun } from './orchestrator';
import type { FinalReviewReply } from '../src/state/quality';
import { FIXTURE, pack } from './anatomy.fixture';
import { speedPlan } from './speed';
import { loadAnatomyLibrary, type AnatomyLibrary } from './anatomy';

const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A fox knight PFP', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: 'FOX', reference: null,
  plan: {
    understood: 'fox', concept: 'fox knight', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#FF6A1A' }], typography: 'none',
    parts: [{ name: 'Background', app: 'Photoshop', detail: '' }, { name: 'Fox', app: 'Illustrator', detail: '' }], assets: [], assumptions: [], styleNote: null,
  },
};

let tmp: string;
let now: number;
const CLAUDE_JSON = JSON.stringify({ mcpServers: { photoshop: { command: 'ps.exe', args: ['mcp', '--allowed-root', 'D:\\'] }, illustrator: { command: 'ai.exe', args: ['mcp', '--allowed-root', 'D:\\'] } } });

function setup(over: Partial<OrchestratorDeps> & { creator?: MockCreatorOptions } = {}) {
  const creatorRuns: CreatorRun[] = [];
  const verifierRuns: VerifierRun[] = [];
  const conceptCalls: Array<{ prompt: string }> = [];
  const deps: OrchestratorDeps = {
    jobsDir: path.join(tmp, 'jobs'),
    now: () => (now += 1000),
    canRun: () => true,
    runnerKind: () => 'mock',
    claudeJson: async () => CLAUDE_JSON,
    nodeBin: process.execPath,
    generateConcept: async (r) => {
      conceptCalls.push({ prompt: r.prompt });
      return mockConcept(r);
    },
    runCreator: async (run) => {
      creatorRuns.push(run);
      return mockCreate(run, over.creator);
    },
    // most tests look at one concept; the thumbnail tests below ask for the real three
    thumbnails: 1,
    runVerifier: async (run) => {
      verifierRuns.push(run);
      return mockVerify(run);
    },
    reviewFinal: async (run) => {
      reviewRuns.push(run);
      return mockReviewFinal(run);
    },
    ...over,
  };
  return { orch: createOrchestrator(deps), creatorRuns, verifierRuns, conceptCalls, reviewRuns, deps };
}
const reviewRuns: FinalReviewRun[] = [];

const state = (o: ReturnType<typeof setup>['orch'], id: string) => o.get(id)?.orchestration?.state;
const readJson = async (f: string) => JSON.parse(await fs.readFile(f, 'utf8'));

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-orch-'));
  now = 1_700_000_000_000;
  reviewRuns.length = 0;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

async function gates(s: ReturnType<typeof setup>, id: string) {
  for (let i = 0; i < 12 && state(s.orch, id) === 'PASS_REVIEW'; i++) {
    const c = s.orch.get(id)!.orchestration!.passCandidate!;
    expect((await s.orch.approvePass(id, c.sha256)).ok).toBe(true);
    await s.orch.idle();
  }
}

async function toConceptReview(s: ReturnType<typeof setup>, job = JOB) {
  await s.orch.ready;
  const created = await s.orch.create(job);
  await s.orch.idle();
  return created.id;
}

/** B1: the designer picks a thumbnail (one final concept is drawn from it), then approves that final concept. */
async function pickAndApprove(s: ReturnType<typeof setup>, id: string, version = 1) {
  const picked = await s.orch.pickConcept(id, version);
  if (!picked.ok) return picked;
  await s.orch.idle();
  const final = s.orch.get(id)!.orchestration!.concept.versions.at(-1)!;
  return s.orch.approveConcept(id, final.version);
}

describe('B1: pick a thumbnail, then approve the final concept (owner rule: nothing is drawn before the final concept is approved)', () => {
  it('a pick draws ONE final concept on the stronger model from the picked thumbnail and does NOT start production', async () => {
    const calls: Array<{ role?: string; startFrom?: { png: string; svg: string | null; description: string | null } | null; prompt: string }> = [];
    const s = setup({ thumbnails: 3, generateConcept: async (r) => { calls.push({ role: r.role, startFrom: r.startFrom ?? null, prompt: r.prompt }); return mockConcept(r); } });
    const id = await toConceptReview(s);
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => (c.role ?? 'preview') === 'preview')).toBe(true);
    expect((await s.orch.pickConcept(id, 2)).ok).toBe(true);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(calls).toHaveLength(4);
    expect(calls[3].role).toBe('concept');
    expect(calls[3].startFrom?.png).toMatch(/concept-v2\.png$/);
    expect(calls[3].prompt).toMatch(/FINAL concept/);
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept).toMatchObject({ step: 'final', picked: 2, locked: null });
    expect(o.concept.versions.at(-1)).toMatchObject({ version: 4, kind: 'final', option: 'Final' });
    expect(s.orch.get(id)!.message).toMatch(/final concept is ready/i);
    // production was not enqueued: no drawing run, no registry, no lock file
    expect(s.creatorRuns).toHaveLength(0);
    expect(o.registry).toEqual([]);
    expect(existsSync(path.join(tmp, 'jobs', id, 'approvals', 'concept.json'))).toBe(false);
  });

  it('a thumbnail cannot be approved for production; only "Approve final concept" starts it', async () => {
    const s = setup({ thumbnails: 3 });
    const id = await toConceptReview(s);
    const r = await s.orch.approveConcept(id, 1);
    expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/Pick it first/) });
    await s.orch.idle();
    expect(s.creatorRuns).toHaveLength(0);
    expect((await s.orch.pickConcept(id, 1)).ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns).toHaveLength(0);
    // the thumbnail itself still cannot be approved in the final step
    expect((await pickAndApprove(s, id)).ok).toBe(false);
    expect((await s.orch.approveConcept(id, 4)).ok).toBe(true);
    await s.orch.idle();
    expect(s.orch.get(id)!.orchestration!.concept.locked).toMatchObject({ version: 4 });
    expect(s.creatorRuns.length).toBeGreaterThan(0);
  });

  it('the final concept can be redrawn with a note (same pick), or the designer can go back to new thumbnails', async () => {
    const s = setup({ thumbnails: 3 });
    const id = await toConceptReview(s);
    expect((await s.orch.pickConcept(id, 3)).ok).toBe(true);
    await s.orch.idle();
    expect((await s.orch.rejectConcept(id, 'Bigger eyes, show the teeth')).ok).toBe(true);
    await s.orch.idle();
    let o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept).toMatchObject({ step: 'final', picked: 3 });
    expect(o.concept.versions.map((v) => v.kind ?? 'thumbnail')).toEqual(['thumbnail', 'thumbnail', 'thumbnail', 'final', 'final']);
    expect(s.conceptCalls.at(-1)!.prompt).toContain('Bigger eyes, show the teeth');
    expect(s.creatorRuns).toHaveLength(0);
    expect((await s.orch.rejectConcept(id, 'None of these directions work', undefined, { thumbnails: true })).ok).toBe(true);
    await s.orch.idle();
    o = s.orch.get(id)!.orchestration!;
    expect(o.concept).toMatchObject({ step: 'thumbnails', picked: null });
    expect(o.concept.versions.slice(5).map((v) => v.option)).toEqual(['A', 'B', 'C']);
    expect(s.creatorRuns).toHaveLength(0);
  });

  it('a final concept interrupted by the usage limit or a restart resumes as the final concept, never as production', async () => {
    let fail = false;
    const s = setup({ generateConcept: async (r) => (fail ? { ok: false, error: 'could not be rendered (is Chrome installed?)' } : mockConcept(r)) });
    const id = await toConceptReview(s);
    fail = true;
    expect((await s.orch.pickConcept(id, 1)).ok).toBe(true);
    await s.orch.idle();
    expect(s.orch.get(id)!.orchestration!.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    fail = false;
    expect((await s.orch.resume(id, 'try again')).ok).toBe(true);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept.versions.at(-1)!.kind).toBe('final');
    expect(s.creatorRuns).toHaveLength(0);
  });
});

describe('brief → concept → designer review', () => {
  it('generates the concept server-side into the reference-only folder and waits for the designer', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    const view = s.orch.get(id)!;
    expect(view.orchestration!.state).toBe('CONCEPT_REVIEW');
    expect(view.status).toBe('review');
    expect(view.orchestration!.history.map((h) => h.to)).toEqual(['ART_DIRECTION_READY', 'CONCEPT_GENERATING', 'CONCEPT_QA', 'CONCEPT_REVIEW']);
    const v1 = view.orchestration!.concept.versions[0];
    expect(v1).toMatchObject({ version: 1, file: 'concepts/reference_only/concept-v1.png', attempt: 1, qa: { passed: true, problems: [] } });
    const root = path.join(tmp, 'jobs', id);
    expect(existsSync(path.join(root, v1.file))).toBe(true);
    expect(existsSync(path.join(root, 'plans', 'style_contract.json'))).toBe(true);
    // persisted with its history, and the transitions are in an append-only log
    expect((await readJson(path.join(root, 'status.json'))).orchestration.state).toBe('CONCEPT_REVIEW');
    expect((await fs.readFile(path.join(root, 'logs', 'transitions.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(4);
    // the concept prompt carries the style contract; nothing was drawn
    expect(s.conceptCalls[0].prompt).toMatch(/Concept is reference only/);
    expect(s.creatorRuns).toHaveLength(0);
  });

  it('copies the studio rules (rules.md) into the job and gives them to the preview, the drawing agent and both reviewers', async () => {
    const RULES = '- Never add lens flare\n- Hands need five fingers';
    const s = setup({ studioRules: async () => RULES });
    const id = await toConceptReview(s);
    const root = path.join(tmp, 'jobs', id);
    expect(await fs.readFile(path.join(root, 'brief', 'rules.md'), 'utf8')).toBe(RULES);
    expect(s.conceptCalls[0].prompt).toContain('- Never add lens flare');
    expect((await pickAndApprove(s, id)).ok).toBe(true);
    await s.orch.idle();
    await gates(s, id);
    expect((await readJson(path.join(root, 'production', 'job.json'))).studioRules).toBe(RULES);
    expect(s.verifierRuns[0].rules).toBe(RULES);
    expect(reviewRuns[0].rules).toBe(RULES);
  });

  it('keeps the client’s brief and the refined brief side by side; the preview, the agent and the reviewers get the refined one', async () => {
    const REFINED = '## Appearance\n- Orange fur, silver armour [answer]\n- Green eyes [ASSUMED]';
    const s = setup();
    const id = await toConceptReview(s, { ...JOB, refinedBrief: REFINED });
    const root = path.join(tmp, 'jobs', id);
    const stored = await readJson(path.join(root, 'brief', 'job.json'));
    expect(stored.brief).toBe('A fox knight PFP');
    expect(stored.refinedBrief).toBe(REFINED);
    expect(s.conceptCalls[0].prompt).toContain('Orange fur, silver armour');
    expect((await pickAndApprove(s, id)).ok).toBe(true);
    await s.orch.idle();
    await gates(s, id);
    const agentJob = await readJson(path.join(root, 'production', 'job.json'));
    expect(agentJob).toMatchObject({ clientBrief: 'A fox knight PFP', refinedBrief: REFINED });
    expect(s.verifierRuns[0].brief).toContain('Green eyes [ASSUMED]');
    expect(reviewRuns[0].brief).toContain('Green eyes [ASSUMED]');
    expect(reviewRuns[0].brief).toContain('A fox knight PFP');
  });

  it('keeps every extra reference with its role and hands them to the drawing agent', async () => {
    const png = Buffer.from('iVBORw0KGgo=', 'base64').toString('base64');
    const s = setup();
    const id = await toConceptReview(s, { ...JOB, moreReferences: [{ mime: 'image/png', ext: 'png', base64: png, role: 'Character reference' }, { mime: 'image/png', ext: 'png', base64: png, role: 'Background reference' }] });
    const root = path.join(tmp, 'jobs', id);
    expect(existsSync(path.join(root, 'brief', 'reference-more-1.png'))).toBe(true);
    expect(existsSync(path.join(root, 'brief', 'reference-more-2.png'))).toBe(true);
    const stored = await readJson(path.join(root, 'brief', 'job.json'));
    expect(stored.moreReferences).toEqual([{ file: 'reference-more-1.png', ext: 'png', role: 'Character reference' }, { file: 'reference-more-2.png', ext: 'png', role: 'Background reference' }]);
    expect((await pickAndApprove(s, id)).ok).toBe(true);
    await s.orch.idle();
    await gates(s, id);
    const job = await readJson(path.join(root, 'production', 'job.json'));
    expect(job.clientReferences).toEqual([{ file: 'client-reference-more-1.png', role: 'Character reference' }, { file: 'client-reference-more-2.png', role: 'Background reference' }]);
    expect(existsSync(path.join(root, 'production', 'client-reference-more-2.png'))).toBe(true);
    expect(s.creatorRuns[0].prompt).toContain('client-reference-more-1.png');
    expect(s.creatorRuns[0].prompt).toContain('Background reference');
  });

  it('a vector preview keeps every asset as its own SVG and PNG beside the merged image; the request names the planned assets', async () => {
    const calls: Array<Parameters<OrchestratorDeps['generateConcept']>[0]> = [];
    const box = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"></svg>';
    const s = setup({
      generateConcept: async (r) => {
        calls.push(r);
        const c = await mockConcept(r);
        return { ...c, model: 'Claude vector preview', description: 'A fox knight on orange',
          vector: { finalSvg: box, assets: [{ id: 'background', name: 'Background', svg: box, png: mockPng(8, 8, 1) }, { id: 'fox', name: 'Fox', svg: box, png: mockPng(8, 8, 2) }] } };
      },
    });
    const png = Buffer.from('iVBORw0KGgo=', 'base64').toString('base64');
    const id = await toConceptReview(s, { ...JOB, reference: { mime: 'image/png', ext: 'png', base64: png, role: 'Style reference' }, moreReferences: [{ mime: 'image/png', ext: 'png', base64: png, role: 'Character reference' }] });
    const root = path.join(tmp, 'jobs', id);
    expect(calls[0].parts.map((p) => p.id)).toEqual(['background', 'fox']);
    expect(calls[0].canvas).toEqual({ width: 1024, height: 1024 });
    expect(calls[0].references).toEqual([
      { file: path.join(root, 'brief', 'reference.png'), role: 'Style reference' },
      { file: path.join(root, 'brief', 'reference-more-1.png'), role: 'Character reference' },
    ]);
    const v = s.orch.get(id)!.orchestration!.concept.versions[0];
    expect(v.description).toBe('A fox knight on orange');
    expect(v.vector?.assets.map((a) => a.id)).toEqual(['background', 'fox']);
    expect(v.vector!.final.startsWith('concepts/reference_only/')).toBe(true);
    expect(await fs.readFile(path.join(root, v.vector!.final), 'utf8')).toBe(box);
    expect(existsSync(path.join(root, v.vector!.assets[1].svg))).toBe(true);
    expect(s.orch.conceptAssetFile(id, 1, 'fox')).toBe(path.join(root, v.vector!.assets[1].png));
    expect(s.orch.conceptAssetFile(id, 1, '../brief')).toBeNull();
    expect(s.orch.conceptAssetFile(id, 2, 'fox')).toBeNull();
  });

  it('after approval, production gets the approved vector preview as a blueprint: SVGs only, never a PNG, with the scale to the real canvas', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    expect((await pickAndApprove(s, id)).ok).toBe(true);
    await s.orch.idle();
    await gates(s, id);
    const prod = path.join(tmp, 'jobs', id, 'production');
    expect((await fs.readdir(path.join(prod, 'blueprint'))).sort()).toEqual(['background.svg', 'final.svg', 'fox.svg']);
    const job = await readJson(path.join(prod, 'job.json'));
    expect(job.blueprint).toEqual({ scale: 2000 / 1024, final: 'blueprint/final.svg', assets: [{ id: 'background', name: 'Background', file: 'blueprint/background.svg' }, { id: 'fox', name: 'Fox', file: 'blueprint/fox.svg' }] });
    expect(s.creatorRuns[0].prompt).toContain('blueprint/fox.svg');
  });

  it('a job made while there is no rules file says so instead of failing', async () => {
    const s = setup({ studioRules: async () => null });
    const id = await toConceptReview(s);
    expect(state(s.orch, id)).toBe('CONCEPT_REVIEW');
    expect(s.conceptCalls[0].prompt).toMatch(/no studio rules file/i);
  });

  it('retries a concept that fails QA, at most 4 times, then asks a human', async () => {
    let calls = 0;
    const s = setup({ generateConcept: async () => ({ ok: true, png: mockPng(100, 100, calls++), model: 'test' }) });
    const id = await toConceptReview(s);
    expect(calls).toBe(MAX_CONCEPT_ATTEMPTS);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.resumeTo).toBe('CONCEPT_GENERATING');
    expect(o.blocker).toMatch(/4 automatic/);
    expect(o.concept.versions).toHaveLength(4);
    // the designer resumes with a note: a fresh round of attempts
    const r = await s.orch.resume(id, 'Make it bigger');
    expect(r.ok).toBe(true);
    await s.orch.idle();
    expect(calls).toBe(MAX_CONCEPT_ATTEMPTS * 2);
  });

  it('a generator failure (no key, API error) is recorded and escalated, never faked', async () => {
    const s = setup({ generateConcept: async () => ({ ok: false, error: 'No OpenAI key was found.' }) });
    const id = await toConceptReview(s);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toBe('No OpenAI key was found.');
    expect(o.concept.versions).toHaveLength(0);
  });

  it('reject with feedback makes a new version that answers the feedback; only the newest can be approved', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    expect((await s.orch.rejectConcept(id, '  ')).ok).toBe(false);
    expect((await s.orch.rejectConcept(id, 'Silver armour, not gold')).ok).toBe(true);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept.versions.map((v) => [v.version, v.feedback])).toEqual([[1, null], [2, 'Silver armour, not gold']]);
    expect(s.conceptCalls[1].prompt).toContain('Silver armour, not gold');
    expect((await pickAndApprove(s, id)).ok).toBe(false);
  });

  it('refuses to approve a concept whose file changed after it was made', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await fs.appendFile(path.join(tmp, 'jobs', id, 'concepts', 'reference_only', 'concept-v1.png'), 'tampered');
    const r = await pickAndApprove(s, id);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/changed/) });
    expect(s.creatorRuns).toHaveLength(0);
  });
});

describe('three thumbnails, the designer picks one (flow diagram)', () => {
  it('the three thumbnails are drawn at the same time and still recorded A, B, C; a retry waits its turn', async () => {
    let running = 0;
    let most = 0;
    let bFirst = true;
    const s = setup({
      speed: speedPlan({}), thumbnails: 3,
      generateConcept: async (r) => {
        running++;
        most = Math.max(most, running);
        await new Promise((ok) => setTimeout(ok, 30));
        running--;
        // B's first reply is unusable: it is retried after the others, with the reason
        if (/Option B of 3/.test(r.prompt) && bFirst) {
          bFirst = false;
          return { ok: false, retry: true, error: 'no assets in the reply' };
        }
        return mockConcept(r);
      },
    });
    const id = await toConceptReview(s);
    expect(most).toBe(3);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept.versions.map((v) => [v.option, v.attempt])).toEqual([['A', 1], ['B', 2], ['C', 1]]);
  });

  it('one round makes options A, B and C with their own directions; the designer picks B and production uses B', async () => {
    const s = setup({ thumbnails: 3 });
    const id = await toConceptReview(s);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept.versions.map((v) => [v.version, v.round, v.option])).toEqual([[1, 1, 'A'], [2, 1, 'B'], [3, 1, 'C']]);
    expect(s.conceptCalls[0].prompt).toMatch(/Option A of 3/);
    expect(s.conceptCalls[1].prompt).toMatch(/Option B of 3/);
    expect(s.conceptCalls[2].prompt).toMatch(/Option C of 3/);
    expect(s.orch.get(id)!.message).toMatch(/Pick one/);
    // B1: picking B draws the final concept (v4) from B; approving that locks it and starts production
    const r = await pickAndApprove(s, id, 2);
    expect(r.ok).toBe(true);
    await s.orch.idle();
    const after = s.orch.get(id)!.orchestration!;
    expect(after.concept.picked).toBe(2);
    expect(after.concept.locked).toMatchObject({ version: 4, sha256: after.concept.versions[3].sha256 });
    expect(s.creatorRuns).toHaveLength(1);
  });

  it('an option that keeps failing its checks is left out; the others are still offered', async () => {
    let call = 0;
    const s = setup({
      thumbnails: 3,
      generateConcept: async (r) => {
        const c = await mockConcept(r);
        // option B (calls 2..5) is always the wrong size
        call++;
        return call >= 2 && call <= 1 + 4 ? { ...c, png: mockPng(100, 100, call) } : c;
      },
    });
    const id = await toConceptReview(s);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept.versions.filter((v) => v.qa.passed).map((v) => v.option)).toEqual(['A', 'C']);
    expect((await s.orch.approveConcept(id, 2)).ok).toBe(false);
  });

  // Seen in the slice C real run: thumbnail C replied without its assets and the whole job went to a human
  // after one try, although the README promises up to 4 attempts per thumbnail.
  it('an unusable preview reply is retried with the reason, up to 4 times, then that option is left out', async () => {
    const prompts: string[] = [];
    let call = 0;
    const s = setup({
      thumbnails: 3,
      generateConcept: async (r) => {
        call++;
        prompts.push(r.prompt);
        // option B (calls 2..5) never gives its assets; option C fails once, then works
        if ((call >= 2 && call <= 5) || call === 6) return { ok: false, error: 'The preview could not be used: "fox" is missing.', retry: true };
        return mockConcept(r);
      },
    });
    const id = await toConceptReview(s);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept.versions.map((v) => v.option)).toEqual(['A', 'C']);
    expect(call).toBe(7);
    expect(prompts[2]).toMatch(/previous attempt could not be used: The preview could not be used: .{0,2}fox.{0,2} is missing/);
  });

  it('every option unusable: the job asks a human with the last reason', async () => {
    const s = setup({ thumbnails: 3, generateConcept: async () => ({ ok: false, error: 'The preview agent did not reply with the assets as JSON.', retry: true }) });
    const id = await toConceptReview(s);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toMatch(/did not reply with the assets as JSON/);
  });

  it('a problem that a retry cannot fix (no Chrome, no account) still asks a human at once', async () => {
    let call = 0;
    const s = setup({ thumbnails: 3, generateConcept: async () => { call++; return { ok: false, error: 'could not be rendered (is Chrome installed?)' }; } });
    const id = await toConceptReview(s);
    expect(s.orch.get(id)!.orchestration!.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(call).toBe(1);
  });

  it('changes at the pick make a new round of three that answers the note; older rounds can no longer be picked', async () => {
    const s = setup({ thumbnails: 3 });
    const id = await toConceptReview(s);
    expect((await s.orch.rejectConcept(id, 'Warmer light, closer camera')).ok).toBe(true);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.concept.versions.map((v) => [v.round, v.option])).toEqual([[1, 'A'], [1, 'B'], [1, 'C'], [2, 'A'], [2, 'B'], [2, 'C']]);
    expect(s.conceptCalls.slice(3).every((c) => c.prompt.includes('Warmer light, closer camera'))).toBe(true);
    expect((await pickAndApprove(s, id)).ok).toBe(false);
    expect((await pickAndApprove(s, id, 6)).ok).toBe(true);
  });
});

describe('structure check before Gate 4 (flow diagram)', () => {
  const clean = { compoundPaths: 0, clipping: 0, layers: ['Artwork'], groups: [] as string[], generic: [] as string[] };

  it('a compound path in artwork.ai sends the job back for a correction run; once clean it reaches final review', async () => {
    const checks: string[] = [];
    let n = 0;
    const s = setup({
      checkStructure: async (r) => {
        checks.push(r.file);
        const reg = s.orch.get(r.jobId)!.orchestration!.registry.map((a) => a.name);
        return { ok: true, report: { ...clean, groups: reg, compoundPaths: n++ === 0 ? 2 : 0 } };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('FINAL_REVIEW');
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatch(/production[\\/]output[\\/]artwork\.ai$/);
    expect(o.history.some((h) => /Structure check: 1 problem/.test(h.reason))).toBe(true);
    expect(((await readJson(path.join(s.creatorRuns.at(-1)!.paths.production, 'job.json'))).corrections as string[]).join(' ')).toMatch(/2 compound paths/);
    expect(o.structure).toMatchObject({ problems: [] });
    expect(existsSync(path.join(tmp, 'jobs', id, 'logs', `structure-run-${o.productionRuns}.json`))).toBe(true);
  });

  it('when the structure check cannot run, nothing reaches the designer: a human is asked', async () => {
    const s = setup({ checkStructure: async () => ({ ok: false, error: 'Illustrator did not answer.' }) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toMatch(/structure check could not run.*Illustrator did not answer/i);
    expect(o.finalCandidate).toBeNull();
  });

  it('the sellable-file check runs at final review, is logged with the structure data, and only advises (never blocks)', async () => {
    const s = setup({
      checkStructure: async (r) => {
        const reg = s.orch.get(r.jobId)!.orchestration!.registry.map((a) => a.name);
        return { ok: true, report: { ...clean, groups: reg, hygiene: { artboard: { width: 1000, height: 1000 }, paths: [{ layer: 'x', name: 'dot', points: 1, closed: false, filled: false, stroked: false, strokeWidth: 0, hidden: false, locked: false, area: 0 }], emptyGroups: [], emptyLayers: [] } } };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('FINAL_REVIEW');
    const log = await readJson(path.join(tmp, 'jobs', id, 'logs', `sellable-run-${o.productionRuns}.json`));
    expect((log.items as Array<{ id: string; status: string }>).find((i) => i.id === 'stray_points')?.status).toBe('warn');
  });
});

describe('production gate', () => {
  it('no drawing run before the designer approves; then one run with the locked concept, both skills, and the per-job gate', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    expect(s.creatorRuns).toHaveLength(0);
    const r = await pickAndApprove(s, id);
    expect(r.ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns).toHaveLength(1);
    const run = s.creatorRuns[0];
    const o = s.orch.get(id)!.orchestration!;
    // the lock is on the approved final concept (v2, drawn from thumbnail v1), never on the thumbnail
    expect(o.concept.locked).toMatchObject({ version: 2, sha256: o.concept.versions[1].sha256, by: 'designer' });
    expect(o.concept.versions[1].kind).toBe('final');
    expect(existsSync(path.join(tmp, 'jobs', id, 'approvals', 'concept.json'))).toBe(true);

    // master orchestration first, then the style skill
    expect(run.job.skills.map((x) => x.name)).toEqual(['universal-artwork-production-agent', '2d-pfp']);
    expect(run.prompt).toContain('"universal-artwork-production-agent"');
    // the run's connectors only reach the production folder; the guard is wired in; control is outside production
    const mcp = await readJson(run.files.mcp);
    expect(mcp.mcpServers.photoshop.args).toEqual(['mcp', '--allowed-root', run.paths.production]);
    const settings = await readJson(run.files.settings);
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain('production-guard.mjs');
    expect(path.relative(run.paths.production, run.files.mcp).startsWith('..')).toBe(true);
    // the agent's data has the registry and no concept path
    const data = await fs.readFile(path.join(run.paths.production, 'job.json'), 'utf8');
    expect(JSON.parse(data).registry.map((a: { id: string }) => a.id)).toEqual(['background', 'fox']);
    expect(data).not.toMatch(/reference_only|concept-v1/);
  });

  it('a PhotoCraft + VectorCraft job gets only the Craft connectors, rooted in production, and the Craft guard', async () => {
    const craftJson = JSON.stringify({
      mcpServers: {
        ...JSON.parse(CLAUDE_JSON).mcpServers,
        photocraft: { command: 'pc.exe', args: ['mcp', '--automation-read-root', 'C:\\W', '--automation-write-root', 'C:\\W'] },
        vectorcraft: { command: 'vc.exe', args: ['mcp', '--automation-read-root', 'C:\\W', '--automation-write-root', 'C:\\W'] },
      },
    });
    const s = setup({ claudeJson: async () => craftJson });
    const id = await toConceptReview(s, { ...JOB, engine: 'craft' });
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const run = s.creatorRuns[0];
    expect(run.job.engine).toBe('craft');
    const mcp = await readJson(run.files.mcp);
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['photocraft', 'vectorcraft']);
    expect(mcp.mcpServers.vectorcraft.args).toEqual(['mcp', '--automation-read-root', run.paths.production, '--automation-write-root', run.paths.production]);
    const guard = await readJson(path.join(run.paths.control, 'guard.json'));
    expect(guard.connectors).toEqual(['mcp__photocraft__', 'mcp__vectorcraft__', 'mcp__design-assets__']);
    expect(guard.deniedCommands.length).toBeGreaterThan(0);
    expect(run.prompt).toContain('PhotoCraft and/or VectorCraft');
    const data = JSON.parse(await fs.readFile(path.join(run.paths.production, 'job.json'), 'utf8'));
    expect(data.drawingApps).toEqual({ Photoshop: 'PhotoCraft', Illustrator: 'VectorCraft' });
    // the verifier is told which app each asset was drawn in
    expect(s.verifierRuns[0].items.map((i) => i.app)).toEqual(expect.arrayContaining(['PhotoCraft', 'VectorCraft']));
  });

  it('asks a human instead of drawing when the job’s apps are not connected', async () => {
    const s = setup({ engineReady: (e) => (e === 'craft' ? 'PhotoCraft could not be started: its program is not where it was registered.' : null) });
    const id = await toConceptReview(s, { ...JOB, engine: 'craft' });
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.creatorRuns).toHaveLength(0);
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(s.orch.get(id)!.message).toMatch(/PhotoCraft could not be started/);
  });

  it('refuses production when a needed skill is missing', async () => {
    const s = setup({ missingSkills: async (names) => names.filter((n) => n === '2d-pfp') });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.creatorRuns).toHaveLength(0);
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(s.orch.get(id)!.orchestration!.blocker).toMatch(/2d-pfp/);
  });

  it('waits at ASSET_PLANNING while no runner is available', async () => {
    const s = setup({ canRun: () => false });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(state(s.orch, id)).toBe('ASSET_PLANNING');
    expect(s.creatorRuns).toHaveLength(0);
  });
});

describe('stages → verification → final review → export', () => {
  it('runs the happy path to FINAL_REVIEW with every stage passed or verified N/A and evidence paths', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('FINAL_REVIEW');
    const pass = ['PRODUCTION', 'STAGE_VERIFYING', 'PASS_REVIEW', 'PASS_APPROVED'];
    // B1: pick → the final concept is drawn and reviewed → approve
    expect(o.history.map((h) => h.to).slice(4)).toEqual(['CONCEPT_GENERATING', 'CONCEPT_QA', 'CONCEPT_REVIEW', 'CONCEPT_APPROVED', 'ASSET_PLANNING', ...pass, ...pass, ...pass, 'ASSEMBLY', 'FINAL_QA', 'FINAL_REVIEW']);
    expect(o.history.filter((h) => h.to === 'PASS_REVIEW').map((h) => h.reason)).toEqual([
      expect.stringMatching(/Gate 1: approve the look/), expect.stringMatching(/Gate 2: feedback on colour/), expect.stringMatching(/Gate 3: feedback on line art/),
    ]);
    expect(o.history.filter((h) => h.to === 'PASS_APPROVED').every((h) => h.actor === 'designer')).toBe(true);
    for (const a of o.registry) {
      expect(a.stages.comp.checkpoint?.file).toBe(`checkpoints/${a.id}/comp/1/${a.id}.${a.app === 'Photoshop' ? 'psd' : 'ai'}`);
      expect(a.stages.color.checkpoint?.file).toMatch(/\/color\/2\//);
      expect(a.stages.sketch.status).toBe('passed');
      expect(a.stages.sketch.checkpoint?.file).toBe(`checkpoints/${a.id}/sketch/3/${a.id}.${a.app === 'Photoshop' ? 'psd' : 'ai'}`);
      expect(a.stages.sketch.checkpoint?.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(a.stages.sketch.evidence).toEqual([`evidence/${a.id}/sketch/3/capture.png`]);
      expect(a.stages.line_art.status).toBe('passed');
    }
    expect(s.creatorRuns.map((r) => r.prompt.match(/pass \d of 3/)?.[0])).toEqual(['pass 1 of 3', 'pass 2 of 3', 'pass 3 of 3']);
    expect(s.verifierRuns.map((r) => r.items.map((i) => i.stage))).toEqual([['comp', 'comp'], ['color', 'color'], ['sketch', 'line_art', 'sketch', 'line_art']]);
    expect(o.passApprovals.map((a) => a.pass)).toEqual(['comp', 'color', 'lineart']);
    expect(o.finalCandidate?.version).toMatch(/^[0-9a-f]{64}$/);
    expect(s.orch.get(id)!.files).toEqual([]); // nothing downloadable before final approval
  });

  it('exports only the exact approved version, then delivers', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const version = s.orch.get(id)!.orchestration!.finalCandidate!.version;
    expect((await s.orch.approveFinal(id, 'deadbeef')).ok).toBe(false);
    const r = await s.orch.approveFinal(id, version);
    expect(r.ok).toBe(true);
    await s.orch.idle();
    const view = s.orch.get(id)!;
    expect(view.orchestration!.state).toBe('DELIVERED');
    // flow diagram step 12: the layered sources plus a flat PNG of the approved artwork
    expect(view.files.sort()).toEqual(['artwork.ai', 'artwork.png', 'artwork.psd']);
    const root = path.join(tmp, 'jobs', id);
    expect(existsSync(path.join(root, 'exports', 'artwork.psd'))).toBe(true);
    expect(await fs.readFile(path.join(root, 'exports', 'artwork.png'))).toEqual(await fs.readFile(path.join(root, 'production', 'output', 'preview.png')));
    expect(s.orch.exportFile(id, 'artwork.png')).toBe(path.join(root, 'exports', 'artwork.png'));
    const report = await readJson(path.join(root, 'final_report.json'));
    expect(report).toMatchObject({ approvedVersion: version, concept: { version: 2 }, aiDisclosure: expect.stringMatching(/AI-assisted/) });
    expect(s.orch.exportFile(id, 'artwork.psd')).toBe(path.join(root, 'exports', 'artwork.psd'));
  });

  it('refuses export when the files changed after approval', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const version = s.orch.get(id)!.orchestration!.finalCandidate!.version;
    await fs.appendFile(path.join(tmp, 'jobs', id, 'production', 'output', 'artwork.psd'), 'changed later');
    await s.orch.approveFinal(id, version);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(s.orch.get(id)!.orchestration!.blocker).toMatch(/changed after/);
    expect(existsSync(path.join(tmp, 'jobs', id, 'exports', 'artwork.psd'))).toBe(false);
  });

  it('the run budget is per pass: runs spent on earlier passes do not starve the line-art pass', async () => {
    let first = true;
    const s = setup({
      maxRuns: 2,
      runVerifier: async (run) => {
        const verdicts: Verdict[] = run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: true, defects: [] }));
        if (first && verdicts.some((x) => x.stage === 'line_art')) {
          first = false;
          const v = verdicts.find((x) => x.asset === 'fox' && x.stage === 'line_art')!;
          v.pass = false;
          v.defects = ['Gap in the ear contour at the top'];
        }
        return { ok: true, verdicts };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id); // pass 1 and pass 2 use runs 1 and 2; pass 3 needs runs 3 and 4
    expect(s.creatorRuns).toHaveLength(4);
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
  });

  it('a failed verdict triggers a targeted correction run that receives the defect', async () => {
    let first = true;
    const s = setup({
      runVerifier: async (run) => {
        const verdicts: Verdict[] = run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: true, defects: [] }));
        if (first && verdicts.some((x) => x.stage === 'line_art')) {
          first = false;
          const v = verdicts.find((x) => x.asset === 'fox' && x.stage === 'line_art')!;
          v.pass = false;
          v.defects = ['Gap in the ear contour at the top'];
        }
        return { ok: true, verdicts };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.creatorRuns).toHaveLength(4);
    const second = await readJson(path.join(s.creatorRuns[3].paths.production, 'job.json'));
    expect(second.corrections.join(' ')).toContain('Gap in the ear contour');
    expect(second.pass).toBe('lineart'); // the same pass is corrected before its gate
    const fox = second.registry.find((a: { id: string }) => a.id === 'fox');
    expect(fox.stages.sketch.status).toBe('passed'); // approved work is protected
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
    expect(s.orch.get(id)!.orchestration!.history.map((h) => h.to)).toContain('STAGE_CORRECTING');
  });

  it('the final art reviewer sees the finished preview, the brief, the concept and the asset list; the server scores it', async () => {
    reviewRuns.length = 0;
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.reviewRuns).toHaveLength(1);
    const r = s.reviewRuns[0];
    expect(r.preview).toBe(path.join(r.paths.production, 'output', 'preview.png'));
    expect(r.brief).toBe(JOB.brief);
    expect(r.concept).toMatch(/concept-v2\.png$/); // the approved final concept (B1), not the picked thumbnail
    expect(r.assets.map((a) => a.id)).toEqual(['background', 'fox']);
    expect(r.references).toEqual([]);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('FINAL_REVIEW');
    expect(o.history.at(-1)!.reason).toMatch(/score 100/i);
    const log = (await fs.readFile(path.join(r.paths.logs, 'final_review.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(log[0]).toMatchObject({ run: 3, pass: true, score: 100 });
  });

  it('a final review below the bar is never shown for approval: the responsible stage is corrected, then reviewed again', async () => {
    reviewRuns.length = 0;
    let first = true;
    const s = setup({
      reviewFinal: async (run) => {
        reviewRuns.push(run);
        const ok = await mockReviewFinal(run);
        if (!first || !ok.ok) return ok;
        first = false;
        const review: FinalReviewReply = {
          ...ok.review, scores: { ...ok.review.scores, anatomy: 3, line_shape: 4 },
          defects: ['[major] fox head: built from three stacked ellipses. Expected: custom Bezier head shape. Fix: redraw the head contour'],
          targets: [{ asset: 'fox', stage: 'line_art', defect: '[major] fox head: built from three stacked ellipses. Expected: custom Bezier head shape. Fix: redraw the head contour' }],
        };
        return { ok: true, review };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.creatorRuns).toHaveLength(4);
    const second = await readJson(path.join(s.creatorRuns[3].paths.production, 'job.json'));
    expect(second.corrections.join(' ')).toContain('three stacked ellipses');
    expect(second.pass).toBe('done');
    const fox = second.registry.find((a: { id: string }) => a.id === 'fox');
    expect(fox.stages.sketch.status).toBe('passed'); // earlier approved work is protected
    expect(fox.stages.line_art.status).toBe('executing'); // reopened and redone in this run
    expect(fox.stages.line_art.defects.join(' ')).toContain('three stacked ellipses');
    expect(fox.stages.color.status).toBe('passed'); // colour comes before line art in the flow, so it stays
    expect(second.registry.find((a: { id: string }) => a.id === 'background').stages.line_art.status).toBe('passed');
    const o = s.orch.get(id)!.orchestration!;
    expect(o.history.map((h) => h.to)).toContain('STAGE_CORRECTING');
    expect(o.history.find((h) => h.to === 'STAGE_CORRECTING')!.reason).toMatch(/final art review/i);
    expect(o.state).toBe('FINAL_REVIEW');
    expect(s.reviewRuns).toHaveLength(2);
  });

  it('a failed review with no traceable stage still goes back to correction with the reasons', async () => {
    reviewRuns.length = 0;
    let first = true;
    const s = setup({
      reviewFinal: async (run) => {
        const ok = await mockReviewFinal(run);
        if (!first || !ok.ok) return ok;
        first = false;
        return { ok: true, review: { ...ok.review, gates: { ...ok.review.gates, exact_text: false } } };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const second = await readJson(path.join(s.creatorRuns[3].paths.production, 'job.json'));
    expect(second.corrections.join(' ')).toMatch(/exact_text/);
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
  });

  it('when the final reviewer cannot run, a human is asked — the artwork is never passed unreviewed', async () => {
    const s = setup({ reviewFinal: async () => ({ ok: false, error: 'The final reviewer did not answer.' }) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toMatch(/final reviewer did not answer/i);
    expect(o.finalCandidate).toBeNull();
  });

  it('gives the reviewer the studio’s professional references for the style and artwork type when they exist', async () => {
    const refs = path.join(tmp, 'references');
    await fs.mkdir(path.join(refs, 'anime-cel'), { recursive: true });
    await fs.mkdir(path.join(refs, 'pfp'), { recursive: true });
    await fs.writeFile(path.join(refs, 'anime-cel', 'pro-1.png'), mockPng(64, 64));
    await fs.writeFile(path.join(refs, 'pfp', 'pro-2.jpg'), 'jpg');
    await fs.writeFile(path.join(refs, 'anime-cel', 'notes.txt'), 'not an image');
    const s = setup({ referencesDir: refs });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.reviewRuns.at(-1)!.references.sort()).toEqual([path.join(refs, 'anime-cel', 'pro-1.png'), path.join(refs, 'pfp', 'pro-2.jpg')].sort());
  });

  // Full real run 2026-12-04, finding 2: a run that stopped at its turn cap after one part left the other parts with
  // no report; they were marked blocked and the designer had to resume just to have them drawn at all.
  it('a part the run never reached stays not started; the next automatic run draws it, with no designer and no correction spent', async () => {
    let n = 0;
    const corrections: string[][] = [];
    const s = setup({
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        corrections.push((await readJson(path.join(run.paths.production, 'job.json'))).corrections);
        return mockCreate(run, n++ === 1 ? { skip: { asset: 'fox', stage: 'color' } } : {});
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id); // Gate 1 approved; run 2 skips the fox's colour stage; run 3 continues with it
    const o = s.orch.get(id)!.orchestration!;
    expect(o.history.some((h) => h.to === 'HUMAN_INTERVENTION_REQUIRED')).toBe(false);
    expect(o.passApprovals.map((a) => a.pass)).toEqual(['comp', 'color', 'lineart']);
    expect(o.registry.find((a) => a.id === 'fox')!.stages.color).toMatchObject({ status: 'passed', attempt: 0 });
    // run 3 was told to continue with the part it had not reached
    expect(s.creatorRuns[2].run).toBe(3);
    expect(corrections[2].join('\n')).toMatch(/fox \/ Color: not started/i);
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
  });

  it('a run stopped at the turn cap says so in the history and logs/runs.jsonl; the job’s cap goes to the drawing agent', async () => {
    let n = 0;
    const s = setup({
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        const first = n++ === 0;
        const r = await mockCreate(run, first ? { skip: { asset: 'fox', stage: 'comp' } } : {});
        return first ? { ...r, turnCap: 600 } : r;
      },
    });
    const id = await toConceptReview(s);
    expect((await s.orch.setSettings(id, { maxTurns: 600 })).ok).toBe(true);
    expect((await s.orch.setSettings(id, { maxTurns: 20 })).ok).toBe(false);
    expect((await s.orch.setSettings(id, { maxTurns: 600 })).ok).toBe(true);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(s.creatorRuns[0].maxTurns).toBe(600);
    expect(state(s.orch, id)).toBe('PASS_REVIEW'); // run 2 drew the fox; nobody had to step in
    const o = s.orch.get(id)!.orchestration!;
    expect(o.history.map((h) => h.reason).join('\n')).toMatch(/Run 1 stopped at the turn cap \(600 turns\); 1 part\(s\) not started continue in the next run/);
    const log = (await fs.readFile(path.join(tmp, 'jobs', id, 'logs', 'runs.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(log[0]).toMatchObject({ run: 1, turnCap: 600, notStarted: ['fox'] });
  });

  it('a run that drew no part at all still asks a person (it would only repeat itself)', async () => {
    const s = setup({ runCreator: async () => ({ exitCode: 1, account: null }) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toMatch(/before it drew any part/);
    expect(o.registry.every((a) => a.stages.comp.status === 'pending')).toBe(true);
  });

  // S6 first real run (2026-12-04): a stage blocked after its corrections was resumed by the designer with a note,
  // but its attempt count stayed over the limit, so the very next failed verdict blocked it again at once
  // ("Still failing after 2 corrections") — a designer resume bought exactly one try instead of a fresh budget.
  it('a designer resume of a blocked stage gives it a fresh correction budget', async () => {
    let fails = 0;
    const s = setup({
      maxStageCorrections: 1,
      runVerifier: async (run) => {
        const verdicts: Verdict[] = run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: true, defects: [] }));
        const fox = verdicts.find((x) => x.asset === 'fox' && x.stage === 'comp');
        if (fox && fails < 3) {
          fails++;
          fox.pass = false;
          fox.defects = [`[major] fox claw ${fails}: not finished. Expected: a full claw. Fix: redraw claw ${fails}`];
        }
        return { ok: true, verdicts };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    // fail 1 → correction; fail 2 → over the limit of 1 → blocked, the designer is asked
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(s.orch.get(id)!.orchestration!.registry.find((a) => a.id === 'fox')!.stages.comp.status).toBe('blocked');
    expect((await s.orch.resume(id, 'Finish the claws')).ok).toBe(true);
    await s.orch.idle();
    // fail 3 is the first failure of the new budget: corrected again, not blocked; then it passes and reaches Gate 1
    expect(fails).toBe(3);
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
    expect(s.orch.get(id)!.orchestration!.passCandidate?.pass).toBe('comp');
  });

  // Full real run 2026-12-04, finding 1: the designer's resume note (a change of scope) never reached the verifier.
  it('the verifier gets the designer’s resume and gate notes, with the part a gate note is for', async () => {
    let fails = 0;
    const s = setup({
      maxStageCorrections: 0,
      runVerifier: async (run) => {
        s.verifierRuns.push(run);
        const verdicts: Verdict[] = run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: true, defects: [] }));
        const fox = verdicts.find((x) => x.asset === 'fox' && x.stage === 'comp');
        if (fox && fails < 1) {
          fails++;
          fox.pass = false;
          fox.defects = ['[critical] fox: brief not met, the shards are missing. Expected: shards. Fix: draw shards'];
        }
        return { ok: true, verdicts };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect((await s.orch.resume(id, 'Client agreed to drop the shards')).ok).toBe(true);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
    const after = s.verifierRuns.at(-1)!;
    expect(after.decisions).toEqual([expect.objectContaining({ source: 'resume', asset: null, note: 'Client agreed to drop the shards' })]);
    // a gate note for one part is kept with that part
    expect((await s.orch.rejectPass(id, 'Keep the fox smaller, accepted by the client', undefined, { asset: 'fox' })).ok).toBe(true);
    await s.orch.idle();
    expect(s.verifierRuns.at(-1)!.decisions).toContainEqual(expect.objectContaining({ source: 'gate', asset: 'fox', note: 'Keep the fox smaller, accepted by the client' }));
    expect(s.orch.get(id)!.orchestration!.designerDecisions).toHaveLength(2);
  });

  // Full real run 2026-12-04, finding 5: with a part blocked there was no way to approve the pass over the verifier,
  // so the designer's fallback approval could not be carried out. The designer has the final say.
  describe('the designer approves a pass over the verifier', () => {
    const blockedFox = () => setup({
      maxStageCorrections: 0,
      runVerifier: async (run) => {
        s0.verifierRuns.push(run);
        return { ok: true, verdicts: run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: i.asset !== 'fox', defects: i.asset === 'fox' ? ['[critical] fox mouth: reads as lips. Expected: gum band. Fix: redraw'] : [] })) };
      },
    });
    let s0: ReturnType<typeof setup>;

    it('records who and why, passes the open stages and moves on to the gate even with a part blocked', async () => {
      const s = s0 = blockedFox();
      const id = await toConceptReview(s);
      await pickAndApprove(s, id);
      await s.orch.idle();
      expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
      expect(s.orch.get(id)!.orchestration!.registry.find((a) => a.id === 'fox')!.stages.comp.status).toBe('blocked');
      // a short reason is required
      expect(await s.orch.approveOverVerifier(id, '')).toMatchObject({ ok: false, status: 400 });
      expect(await s.orch.approveOverVerifier(id, 'ok')).toMatchObject({ ok: false, status: 400 });
      const r = await s.orch.approveOverVerifier(id, 'Client accepted the roar mouth as it is');
      expect(r.ok).toBe(true);
      const o = s.orch.get(id)!.orchestration!;
      expect(o.state).toBe('PASS_REVIEW');
      expect(o.passCandidate?.pass).toBe('comp');
      expect(o.registry.find((a) => a.id === 'fox')!.stages.comp).toMatchObject({ status: 'passed', reason: expect.stringMatching(/designer over the verifier: Client accepted the roar mouth/) });
      expect(o.overrides).toEqual([expect.objectContaining({ by: 'designer', note: 'Client accepted the roar mouth as it is', pass: 'comp', stages: ['fox / Colour comp'] })]);
      expect(o.history.at(-1)).toMatchObject({ from: 'HUMAN_INTERVENTION_REQUIRED', to: 'PASS_REVIEW', actor: 'designer', reason: expect.stringMatching(/over the verifier/) });
      expect(o.designerDecisions).toContainEqual(expect.objectContaining({ source: 'override', note: 'Client accepted the roar mouth as it is' }));
      const saved = await readJson(path.join(tmp, 'jobs', id, 'approvals', 'override-1.json'));
      expect(saved).toMatchObject({ by: 'designer', note: 'Client accepted the roar mouth as it is', pass: 'comp' });
      // it only works where the job waits for the designer
      expect(await s.orch.approveOverVerifier(id, 'Again please')).toMatchObject({ ok: false, status: 409 });
      // the gate itself is still the designer's normal approval
      expect((await s.orch.approvePass(id, o.passCandidate!.sha256)).ok).toBe(true);
      await s.orch.idle();
      expect(s.orch.get(id)!.orchestration!.passApprovals.map((a) => a.pass)).toEqual(['comp']);
    });

    it('is refused while the job is paused only by the usage limit or waits on an agent question', async () => {
      const s = setup({ runCreator: async () => ({ exitCode: 1, account: null, limit: { kind: 'session', retryAt: null, message: 'limit' } }) });
      const id = await toConceptReview(s);
      await pickAndApprove(s, id);
      await s.orch.idle();
      expect(s.orch.get(id)!.orchestration!.limitPaused).toBe(true);
      expect(await s.orch.approveOverVerifier(id, 'Approve it anyway')).toMatchObject({ ok: false, status: 409 });
    });
  });

  it('a tool failure the agent reports is recorded as blocked with the exact reason', async () => {
    const s = setup({ creator: { fail: { asset: 'background', stage: 'sketch', reason: 'Photoshop connector has no brush tool' } } });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toMatch(/no brush tool/);
  });

  it('a byte copy of the concept in production fails final QA (provenance) — never delivered', async () => {
    const s = setup({
      creator: {
        after: async (run) => {
          const jobRoot = path.dirname(run.paths.production);
          await fs.copyFile(path.join(jobRoot, 'concepts', 'reference_only', 'concept-v1.png'), path.join(run.paths.production, 'output', 'bg.png'));
        },
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toMatch(/concept.*production/i);
    expect(o.finalCandidate).toBeNull();
  });

  it('the client breakdown (sketch → line art → colour) is part of the approved version and is exported with it', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const root = path.join(tmp, 'jobs', id);
    const cand = s.orch.get(id)!.orchestration!.finalCandidate!;
    expect(cand.files.map((f) => f.name)).toEqual(expect.arrayContaining(['breakdown-1-sketch.png', 'breakdown-2-line-art.png', 'breakdown-3-color.png']));
    expect(s.orch.breakdownFile(id, 1)).toBe(path.join(root, 'production', 'output', 'breakdown-1-sketch.png'));
    expect(s.orch.breakdownFile(id, 4)).toBeNull();
    expect((await s.orch.approveFinal(id, cand.version)).ok).toBe(true);
    await s.orch.idle();
    expect(s.orch.breakdownFile(id, 3)).toBe(path.join(root, 'exports', 'breakdown-3-color.png'));
    expect(existsSync(path.join(root, 'exports', 'breakdown-2-line-art.png'))).toBe(true);
  });

  it('final QA sends the work back when the client breakdown is missing', async () => {
    let n = 0;
    const s = setup({ runCreator: async (run) => mockCreate(run, { noBreakdown: n++ === 2 }) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(n).toBe(4);
    expect(s.orch.get(id)!.orchestration!.history.some((h) => /breakdown/i.test(h.reason))).toBe(true);
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
  });

  it('a pass without its preview never reaches the gate: it goes back for correction first', async () => {
    let n = 0;
    const s = setup({ runCreator: async (run) => mockCreate(run, { noPreview: n++ === 0 }) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
    expect(n).toBe(2);
    expect(s.orch.get(id)!.orchestration!.history.some((h) => /preview\.png is missing/.test(h.reason) || h.to === 'STAGE_CORRECTING')).toBe(true);
    await gates(s, id);
    expect(n).toBe(4);
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
  });

  it('a final rejection starts a correction run with the designer note, then a new review', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect((await s.orch.rejectFinal(id, 'Move the title up 40 px')).ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns).toHaveLength(4);
    expect((await readJson(path.join(s.creatorRuns[3].paths.production, 'job.json'))).corrections).toContain('Designer: Move the title up 40 px');
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
  });
});

describe('the designer gates between passes (flow diagram)', () => {
  it('Gate 1 shows the colour comp; nothing more is drawn until the designer answers', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('PASS_REVIEW');
    expect(o.passCandidate?.pass).toBe('comp');
    expect(s.creatorRuns).toHaveLength(1);
    expect(s.orch.get(id)!.status).toBe('review');
    expect(s.orch.get(id)!.message).toMatch(/Gate 1: approve the look/);
    expect(s.orch.previewFile(id)).toBe(path.join(tmp, 'jobs', id, 'production', 'output', 'preview.png'));
    const job = await readJson(path.join(tmp, 'jobs', id, 'production', 'job.json'));
    expect(job).toMatchObject({ pass: 'comp', passStages: ['comp'] });
    expect(s.creatorRuns[0].prompt).toMatch(/blank native document/);
  });

  it('a gate is approved only for the exact preview the designer saw; the approval is saved', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect((await s.orch.approvePass(id, 'not-the-hash')).ok).toBe(false);
    const sha = s.orch.get(id)!.orchestration!.passCandidate!.sha256;
    await fs.appendFile(path.join(tmp, 'jobs', id, 'production', 'output', 'preview.png'), 'changed');
    expect((await s.orch.approvePass(id, sha)).ok).toBe(false);
    expect(s.creatorRuns).toHaveLength(1);
  });

  it('a crashed redo asks a human; on resume the corrections name only the stages of the current pass', async () => {
    let crash = false;
    const s = setup({
      runCreator: async (run) => {
        if (crash) {
          crash = false;
          return { exitCode: 3221226505, account: null }; // the agent process died before drawing anything
        }
        return mockCreate(run);
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect((await s.orch.approvePass(id, s.orch.get(id)!.orchestration!.passCandidate!.sha256)).ok).toBe(true);
    await s.orch.idle();
    crash = true;
    expect((await s.orch.rejectPass(id, 'Round off the cloud bottoms')).ok).toBe(true);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
    const resumed = await s.orch.resume(id, 'Retry after the crash');
    expect(resumed.ok).toBe(true);
    const corrections = s.orch.get(id)!.orchestration!.corrections;
    expect(corrections.join(' ')).toMatch(/Round off the cloud bottoms/);
    expect(corrections.filter((c) => /Sketch|Line Art/.test(c))).toEqual([]);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
    expect(s.orch.get(id)!.orchestration!.passCandidate?.pass).toBe('color');
  });

  it('Gate 2 "changes" redoes the colour pass with the note, on the same file, then asks again', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    const sha = s.orch.get(id)!.orchestration!.passCandidate!.sha256;
    expect((await s.orch.approvePass(id, sha)).ok).toBe(true);
    await s.orch.idle();
    expect(existsSync(path.join(tmp, 'jobs', id, 'approvals', 'pass-comp.json'))).toBe(true);
    expect(s.orch.get(id)!.orchestration!.passCandidate?.pass).toBe('color');
    expect((await s.orch.rejectPass(id, 'x')).ok).toBe(false);
    expect((await s.orch.rejectPass(id, 'Warmer light on the fox, less saturated sky')).ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns).toHaveLength(3);
    const redo = await readJson(path.join(s.creatorRuns[2].paths.production, 'job.json'));
    expect(redo).toMatchObject({ pass: 'color', passStages: ['color'] });
    expect(redo.corrections).toContain('Designer: Warmer light on the fox, less saturated sky');
    expect(redo.registry.find((a: { id: string }) => a.id === 'fox').stages.comp.status).toBe('passed'); // Gate 1 stays approved
    expect(s.creatorRuns[2].prompt).toMatch(/never start a blank document/);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('PASS_REVIEW');
    expect(o.passCandidate?.pass).toBe('color');
    expect(o.history.some((h) => h.to === 'STAGE_CORRECTING' && h.actor === 'designer' && /Gate 2/.test(h.reason))).toBe(true);
  });

  it('after a restart, an approved gate picks up with the next pass', async () => {
    const s = setup({ canRun: () => false });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('ASSET_PLANNING');
    let allow = true;
    const s2 = setup({ canRun: () => allow });
    await s2.orch.ready;
    await s2.orch.idle();
    expect(state(s2.orch, id)).toBe('PASS_REVIEW');
    const sha = s2.orch.get(id)!.orchestration!.passCandidate!.sha256;
    allow = false; // the app stops before the next pass starts
    expect((await s2.orch.approvePass(id, sha)).ok).toBe(true);
    await s2.orch.idle();
    expect(state(s2.orch, id)).toBe('PASS_APPROVED');
    const s3 = setup();
    await s3.orch.ready;
    await s3.orch.idle();
    expect(s3.orch.get(id)!.orchestration!.passCandidate?.pass).toBe('color');
  });
});

describe('cancel and restart', () => {
  it('cancel stops the run: the abort signal fires and nothing more is written', async () => {
    let release!: () => void;
    const s = setup({
      runCreator: (run) => new Promise((resolve) => {
        release = () => resolve({ exitCode: null, account: null });
        run.signal.addEventListener('abort', () => release());
      }),
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await vi.waitFor(() => expect(state(s.orch, id)).toBe('PRODUCTION'), { timeout: 15000 });
    expect((await s.orch.cancel(id)).ok).toBe(true);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('CANCELLED');
    expect((await s.orch.approveFinal(id, 'x')).ok).toBe(false);
    expect((await s.orch.resume(id, 'x')).ok).toBe(false);
  });

  it('after a restart, a job that was mid-run asks a human and keeps its history', async () => {
    const s = setup({ runCreator: () => new Promise(() => undefined) });
    const id = await toConceptReview(s);
    void pickAndApprove(s, id);
    await vi.waitFor(() => expect(state(s.orch, id)).toBe('PRODUCTION'), { timeout: 15000 });
    // a new server process loads the same folder
    const again = setup();
    await again.orch.ready;
    const o = again.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toMatch(/restarted/);
    expect(o.history.length).toBeGreaterThan(5);
  });
});

describe('limit-aware pause (subscription only: the job waits, it never switches account)', () => {
  const HIT = { kind: 'session' as const, message: "You've hit your session limit · resets 3pm", retryAt: null };

  function limited(over: Partial<OrchestratorDeps> = {}) {
    let paused = false;
    const hits: unknown[] = [];
    const s = setup({ paused: () => paused, onLimit: (h) => { hits.push(h); paused = true; }, ...over });
    return { s, hits, setPaused: (p: boolean) => { paused = p; } };
  }

  it('a drawing run that hits the limit pauses the job (not failed), reports the limit, and runs nothing else', async () => {
    let first = true;
    const { s, hits } = limited({
      runCreator: async (run) => {
        if (first) { first = false; return { exitCode: 1, account: 'login', limit: HIT }; }
        return mockCreate(run);
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    const v = s.orch.get(id)!;
    expect(hits).toEqual([HIT]);
    expect(v.orchestration!.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(v.orchestration!.limitPaused).toBe(true);
    expect(v.status).toBe('queued');
    expect(v.message).toMatch(/^Paused: session limit/);
    expect(s.verifierRuns).toHaveLength(0);
  });

  it('resumeAfterLimit picks the paused job up again and it reaches the gate; the move is logged as the server’s', async () => {
    let first = true;
    const { s, setPaused } = limited({
      runCreator: async (run) => {
        if (first) { first = false; return { exitCode: 1, account: 'login', limit: HIT }; }
        return mockCreate(run);
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    setPaused(false);
    expect(s.orch.resumeAfterLimit()).toEqual([id]);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('PASS_REVIEW');
    expect(o.limitPaused).toBeFalsy();
    expect(o.history.find((h) => h.from === 'HUMAN_INTERVENTION_REQUIRED')).toMatchObject({ actor: 'server', reason: expect.stringMatching(/limit/i) });
  });

  it('no drawing run starts while the queue is paused; kick() after the pause lifts starts it', async () => {
    const { s, setPaused } = limited();
    const id = await toConceptReview(s);
    expect((await s.orch.pickConcept(id, 1)).ok).toBe(true);
    await s.orch.idle();
    setPaused(true);
    expect((await s.orch.approveConcept(id, 2)).ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns).toHaveLength(0);
    expect(state(s.orch, id)).toBe('ASSET_PLANNING');
    setPaused(false);
    s.orch.kick();
    await s.orch.idle();
    expect(s.creatorRuns).toHaveLength(1);
  });

  it('a verifier run that hits the limit pauses too, and resuming checks the stages again', async () => {
    let first = true;
    const { s, setPaused, hits } = limited({
      runVerifier: async (run) => {
        if (first) { first = false; return { ok: false, error: 'limit', limit: HIT }; }
        return mockVerify(run);
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(hits).toHaveLength(1);
    expect(s.orch.get(id)!.orchestration!.limitPaused).toBe(true);
    setPaused(false);
    s.orch.resumeAfterLimit();
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
  });

  it('a concept run that hits the limit pauses; resuming makes the thumbnails', async () => {
    let first = true;
    const { s, setPaused } = limited({
      generateConcept: async (r) => {
        if (first) { first = false; return { ok: false, error: 'limit', limit: HIT }; }
        return mockConcept(r);
      },
    });
    await s.orch.ready;
    const { id } = await s.orch.create(JOB);
    await s.orch.idle();
    expect(s.orch.get(id)!.orchestration!).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', limitPaused: true, resumeTo: 'CONCEPT_GENERATING' });
    setPaused(false);
    s.orch.resumeAfterLimit();
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('CONCEPT_REVIEW');
  });

  it('a job blocked for another reason is never resumed by the server', async () => {
    const s = setup({ missingSkills: async (names) => names.filter((n) => n === '2d-pfp') });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(s.orch.resumeAfterLimit()).toEqual([]);
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
  });
});

describe('designer feedback from the gates, and approved lessons in the drawing prompt', () => {
  it('a gate rejection note is also saved as feedback for the job’s style skill, with the stage', async () => {
    const notes: unknown[] = [];
    const s = setup({ onFeedback: (f) => { notes.push(f); } });
    const id = await toConceptReview(s);
    expect((await s.orch.rejectConcept(id, 'The fox looks too young')).ok).toBe(true);
    await s.orch.idle();
    await pickAndApprove(s, id, s.orch.get(id)!.orchestration!.concept.versions.at(-1)!.version);
    await s.orch.idle();
    expect((await s.orch.rejectPass(id, 'Colours too muddy in the fur')).ok).toBe(true);
    await s.orch.idle();
    expect(notes).toEqual([
      { skill: '2d-pfp', artworkType: 'pfp', stage: 'concept', note: 'The fox looks too young', jobId: id, source: 'gate' },
      { skill: '2d-pfp', artworkType: 'pfp', stage: 'comp', note: 'Colours too muddy in the fur', jobId: id, source: 'gate' },
    ]);
  });

  it('the job’s approved lessons go first in the drawing agent’s prompt', async () => {
    const asked: string[][] = [];
    const s = setup({ lessons: async (names) => { asked.push(names); return 'Designer lessons for "2d-pfp": - four fingers'; } });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(asked[0]).toEqual(['universal-artwork-production-agent', '2d-pfp']);
    // slice C: the designer's goal card comes first; the approved lessons come before the drawing instructions
    const prompt = s.creatorRuns[0].prompt;
    expect(prompt.startsWith("DESIGNER'S GOAL")).toBe(true);
    expect(prompt.indexOf('Designer lessons for "2d-pfp": - four fingers')).toBeGreaterThan(0);
    expect(prompt.indexOf('Designer lessons for "2d-pfp"')).toBeLessThan(prompt.indexOf('pass 1 of 3'));
  });
});

describe('request change: on a job in progress or already delivered (plan slice 6)', () => {
  async function delivered(s: ReturnType<typeof setup>) {
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    await s.orch.approveFinal(id, s.orch.get(id)!.orchestration!.finalCandidate!.version);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('DELIVERED');
    return id;
  }

  it('reopens a delivered job with the note (and the stage), runs again and comes back for final review; saved as a suggestion when asked', async () => {
    const notes: unknown[] = [];
    const s = setup({ onFeedback: (f) => { notes.push(f); } });
    const id = await delivered(s);
    const runsBefore = s.creatorRuns.length;
    const r = await s.orch.requestChange(id, { note: 'Make the eyes a little bigger', stage: 'line_art', save: true });
    expect(r.ok).toBe(true);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.history.some((h) => h.from === 'DELIVERED' && h.to === 'STAGE_CORRECTING' && h.actor === 'designer')).toBe(true);
    expect(s.creatorRuns.length).toBeGreaterThan(runsBefore);
    // corrections reach the drawing agent as data in production/job.json
    expect((await readJson(path.join(tmp, 'jobs', id, 'production', 'job.json'))).corrections).toContain('Designer change request: Make the eyes a little bigger (Line art)');
    expect(o.state).toBe('FINAL_REVIEW');
    expect(o.finalApproval).toBeNull();
    expect(notes).toEqual([{ skill: '2d-pfp', artworkType: 'pfp', stage: 'line_art', note: 'Make the eyes a little bigger', jobId: id, source: 'change' }]);
  });

  it('at a gate it is the same as sending the pass back; not saved as a suggestion unless asked', async () => {
    const notes: unknown[] = [];
    const s = setup({ onFeedback: (f) => { notes.push(f); } });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
    const runsBefore = s.creatorRuns.length;
    expect((await s.orch.requestChange(id, { note: 'Warmer light on the face', stage: null, save: false })).ok).toBe(true);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
    expect(s.creatorRuns.length).toBeGreaterThan(runsBefore);
    expect((await readJson(path.join(tmp, 'jobs', id, 'production', 'job.json'))).corrections).toContain('Designer: Warmer light on the face');
    expect(notes).toEqual([]);
  });

  it('while a run is drawing, the note waits and goes into the next drawing run', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const prompts: string[] = [];
    const s = setup({ runCreator: async (run) => { prompts.push(run.prompt); if (prompts.length === 1) await hold; return mockCreate(run); } });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    for (let i = 0; i < 50 && prompts.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(state(s.orch, id)).toBe('PRODUCTION');
    const r = await s.orch.requestChange(id, { note: 'Add a small scar on the left ear', stage: 'line_art', save: false });
    expect(r.ok).toBe(true);
    expect(s.orch.get(id)!.orchestration!.pendingChanges).toEqual(['Add a small scar on the left ear (Line art)']);
    release();
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
    await s.orch.approvePass(id, s.orch.get(id)!.orchestration!.passCandidate!.sha256);
    await s.orch.idle();
    expect(prompts).toHaveLength(2);
    expect((await readJson(path.join(tmp, 'jobs', id, 'production', 'job.json'))).corrections).toContain('Designer change request: Add a small scar on the left ear (Line art)');
    expect(s.orch.get(id)!.orchestration!.pendingChanges ?? []).toEqual([]);
  });

  it('refuses a missing note, an unknown stage, an unknown or cancelled job', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    expect(await s.orch.requestChange(id, { note: 'x', stage: null, save: false })).toMatchObject({ ok: false, status: 400 });
    expect(await s.orch.requestChange(id, { note: 'Bigger eyes please', stage: 'ears', save: false })).toMatchObject({ ok: false, status: 400 });
    expect(await s.orch.requestChange('zzzzzzzzzzzz', { note: 'Bigger eyes please', stage: null, save: false })).toMatchObject({ ok: false, status: 404 });
    await s.orch.cancel(id);
    expect(await s.orch.requestChange(id, { note: 'Bigger eyes please', stage: null, save: false })).toMatchObject({ ok: false, status: 409 });
  });
});

// Bug audit of c5a87c3: findings 3, 4, 5, 6 and 9.
describe('bug audit: cancel, stale preview, approval race, unreadable jobs', () => {
  it('3: Stop during a concept/thumbnail run aborts that run (the generator gets a signal)', async () => {
    let seen: AbortSignal | undefined;
    let release!: () => void;
    const s = setup({
      generateConcept: (r) => new Promise((resolve) => {
        seen = r.signal;
        release = () => resolve(mockConcept(r));
        r.signal?.addEventListener('abort', () => resolve({ ok: false, error: 'stopped' }));
      }),
    });
    await s.orch.ready;
    const { id } = await s.orch.create(JOB);
    for (let i = 0; i < 50 && !seen; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seen).toBeInstanceOf(AbortSignal);
    await s.orch.cancel(id);
    expect(seen!.aborted).toBe(true);
    release();
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('CANCELLED');
  });

  it('4: Stop while a run is being set up never starts the drawing agent or the verifier', async () => {
    let cancelNow: (() => Promise<unknown>) | null = null;
    const s = setup({ lessons: async () => { await cancelNow?.(); return ''; } });
    const id = await toConceptReview(s);
    cancelNow = () => s.orch.cancel(id);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('CANCELLED');
    expect(s.creatorRuns).toHaveLength(0);
  });

  it('4: Stop after the drawing run but before the verifier never starts the verifier', async () => {
    let id = '';
    const s = setup();
    s.deps.runCreator = async (run) => { s.creatorRuns.push(run); const r = await mockCreate(run); return r; };
    const orig = s.deps.runCreator;
    id = await toConceptReview(s);
    s.deps.runCreator = async (run) => { const r = await orig(run); void s.orch.cancel(id); return r; };
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('CANCELLED');
    expect(s.verifierRuns).toHaveLength(0);
  });

  it('5: a preview.png left from an earlier run cannot pass the next gate', async () => {
    let runs = 0;
    const s = setup({ runCreator: async (run) => { runs++; return mockCreate(run, runs >= 2 ? { noPreview: true } : {}); } });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('PASS_REVIEW'); // Gate 1 with run 1's preview
    const c = s.orch.get(id)!.orchestration!.passCandidate!;
    expect((await s.orch.approvePass(id, c.sha256)).ok).toBe(true);
    await s.orch.idle();
    // run 2 exported no preview: the old one must not be shown at Gate 2
    const o = s.orch.get(id)!.orchestration!;
    expect(o.passCandidate?.pass === 'color' && o.state === 'PASS_REVIEW').toBe(false);
    expect(o.history.some((h) => /preview\.png is missing/.test(h.reason))).toBe(true);
  });

  it('6: a Cancel that lands while the approval is checking the file wins', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    const c = s.orch.get(id)!.orchestration!.passCandidate!;
    const approving = s.orch.approvePass(id, c.sha256);
    await s.orch.cancel(id);
    const r = await approving;
    expect(r.ok).toBe(false);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('CANCELLED');
  });

  it('9: a job whose status.json is corrupt is reported, not silently dropped', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await fs.writeFile(path.join(tmp, 'jobs', id, 'status.json'), '{ not json');
    const again = setup();
    await again.orch.ready;
    expect(again.orch.get(id)).toBeUndefined();
    expect(again.orch.unreadable()).toEqual([{ id, error: expect.stringMatching(/could not be read/) }]);
  });
});

// Slice C: live studio — goal card, ask when unsure, live guidance, pause/resume, rewind and redo one part.
describe('live studio (slice C)', () => {
  const REFINED = '## Must have\n- Orange fur [client]\n\n## Must avoid\n- Gold trim [client]';
  const init = (run: CreatorRun, session: string) => run.live?.onLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: session }));
  const waitFor = async (f: () => boolean) => {
    for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(f()).toBe(true);
  };

  it('the goal card comes from the refined brief, starts every drawing prompt, and an edit applies from the next run', async () => {
    const s = setup();
    const id = await toConceptReview(s, { ...JOB, refinedBrief: REFINED });
    expect(s.orch.get(id)!.orchestration!.goal).toEqual({ mustHave: ['Orange fur'], mustAvoid: ['Gold trim'], answers: [], locks: [] });
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(s.creatorRuns[0].prompt.startsWith("DESIGNER'S GOAL")).toBe(true);
    expect(s.creatorRuns[0].prompt).toContain('- Gold trim');
    expect((await s.orch.setGoal(id, { mustHave: ['Orange fur', 'Green eyes'], mustAvoid: [], answers: [], locks: ['Background'] })).ok).toBe(true);
    expect((await s.orch.setGoal(id, { mustHave: 'x' })).ok).toBe(false);
    await gates(s, id);
    expect(s.creatorRuns[1].prompt).toContain('- Green eyes');
    expect(s.creatorRuns[1].prompt).toMatch(/Locked \(do not change\):\n- Background/);
  });

  it('ask when unsure: a question pauses the job, the answer resumes the same session and is never asked again', async () => {
    let asked = 0;
    const s = setup({
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        init(run, 'sess-1');
        if (asked === 0) {
          asked++;
          await fs.writeFile(path.join(run.paths.production, 'question.json'), JSON.stringify({ question: 'Helmet on or off?', why: 'The references conflict', options: ['On', 'Off'], asset: 'fox' }));
          return { exitCode: 0, account: null };
        }
        return mockCreate(run);
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    let o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.question).toMatchObject({ question: 'Helmet on or off?', options: ['On', 'Off'], asset: 'fox' });
    expect(o.questionsThisPass).toBe(1);
    expect(s.verifierRuns).toHaveLength(0);
    expect(existsSync(path.join(tmp, 'jobs', id, 'production', 'question.json'))).toBe(false); // moved to control/
    expect((await s.orch.answer(id, { answer: '' })).ok).toBe(false);
    expect((await s.orch.answer(id, { answer: 'Off', saveForSkill: true })).ok).toBe(true);
    await s.orch.idle();
    o = s.orch.get(id)!.orchestration!;
    expect(o.question).toBeNull();
    expect(o.goal?.answers).toEqual([{ question: 'Helmet on or off?', answer: 'Off' }]);
    const resumed = s.creatorRuns[1];
    expect(resumed.resumeSession).toBe('sess-1');
    expect(resumed.prompt).toMatch(/Helmet on or off\?[\s\S]*Off/);
    expect(o.state).toBe('PASS_REVIEW');
  });

  it('questions are capped per pass; past the cap the agent is told to decide, and a question file is ignored', async () => {
    const s = setup({
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        await fs.writeFile(path.join(run.paths.production, 'question.json'), JSON.stringify({ question: `Q${s.creatorRuns.length}?`, why: '', options: ['a', 'b'], asset: null }));
        return s.creatorRuns.length > 3 ? mockCreate(run) : { exitCode: 0, account: null };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    for (let i = 0; i < 3; i++) {
      expect(s.orch.get(id)!.orchestration!.question).not.toBeNull();
      await s.orch.answer(id, { answer: 'a' });
      await s.orch.idle();
    }
    expect(s.creatorRuns[3].prompt).toMatch(/no questions left/i);
    expect(s.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
  });

  it('guidance during a run goes into the running session; it is marked read and answered from the agent output', async () => {
    let release!: () => void;
    let live: CreatorRun['live'];
    const s = setup({
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        live = run.live;
        init(run, 'sess-g');
        await new Promise<void>((r) => (release = r));
        return mockCreate(run);
      },
    });
    const sent: string[] = [];
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await waitFor(() => !!live);
    live!.attach((t) => {
      sent.push(t);
      return true;
    });
    const r = await s.orch.guide(id, 'Make the eyes bigger');
    expect(r.ok).toBe(true);
    expect(sent[0]).toMatch(/^\[Designer guidance g1\] Make the eyes bigger/);
    expect(s.orch.live(id)!.guidance[0]).toMatchObject({ id: 'g1', status: 'sent', mode: 'live' });
    live!.onLine(JSON.stringify({ type: 'user', isReplay: true, message: { content: [{ type: 'text', text: sent[0] }] } }));
    live!.onLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Enlarging the eyes now.' }] } }));
    expect(s.orch.live(id)!.guidance[0]).toMatchObject({ status: 'answered', reply: 'Enlarging the eyes now.' });
    expect(s.orch.live(id)!.session).toBe('sess-g');
    release();
    await s.orch.idle();
  });

  it('guidance with no run going waits for the next run', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect((await s.orch.guide(id, 'Warmer shadows')).ok).toBe(true);
    expect(s.orch.live(id)!.guidance[0]).toMatchObject({ status: 'queued', mode: 'next-run' });
    await s.orch.approvePass(id, s.orch.get(id)!.orchestration!.passCandidate!.sha256);
    await s.orch.idle();
    const job = await readJson(path.join(s.creatorRuns[1].paths.production, 'job.json'));
    expect((job.corrections as string[]).join(' ')).toMatch(/Warmer shadows/);
  });

  it('Pause stops the run; Resume continues the same session', async () => {
    let signal: AbortSignal | undefined;
    const s = setup({
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        init(run, 'sess-p');
        if (s.creatorRuns.length === 1) {
          signal = run.signal;
          await new Promise<void>((r) => run.signal.addEventListener('abort', () => r()));
          return { exitCode: null, account: null };
        }
        return mockCreate(run);
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await waitFor(() => !!signal);
    expect((await s.orch.pause(id)).ok).toBe(true);
    await s.orch.idle();
    expect(signal!.aborted).toBe(true);
    expect(s.orch.get(id)!.orchestration!).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', blocker: expect.stringMatching(/paused/i) });
    expect((await s.orch.resume(id, '')).ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns[1].resumeSession).toBe('sess-p');
    expect(s.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
    expect((await s.orch.pause(id)).ok).toBe(false); // nothing is drawing now
  });

  // Found in the real slice C run: the verifier rejected the cream inner ears the designer had asked for,
  // because it only saw the preview. The designer's goal and answers must reach the reviewers too.
  it('the verifier and the final reviewer see the designer’s goal and answers', async () => {
    const s = setup();
    const id = await toConceptReview(s, { ...JOB, refinedBrief: REFINED });
    await s.orch.setGoal(id, { mustHave: ['Orange fur'], mustAvoid: ['Gold trim'], answers: [{ question: 'Inner ears?', answer: 'Cream white' }], locks: [] });
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.verifierRuns[0].brief).toMatch(/Inner ears\? → Cream white/);
    expect(s.verifierRuns[0].brief).toMatch(/outranks the preview/i);
    expect(s.reviewRuns.at(-1)!.brief).toMatch(/Inner ears\? → Cream white/);
  });

  // Found in the real slice C run: the agent wrote its question, then the designer pressed Pause.
  it('a question written before a Pause is still shown, and the session is kept', async () => {
    let signal: AbortSignal | undefined;
    const s = setup({
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        init(run, 'sess-q');
        await fs.writeFile(path.join(run.paths.production, 'question.json'), JSON.stringify({ question: 'Ears white or brown?', why: '', options: ['White', 'Brown'], asset: 'fox' }));
        signal = run.signal;
        await new Promise<void>((r) => run.signal.addEventListener('abort', () => r()));
        return { exitCode: null, account: null };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await waitFor(() => !!signal);
    await s.orch.pause(id);
    await s.orch.idle();
    expect(s.orch.get(id)!.orchestration!).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', question: { question: 'Ears white or brown?' }, resumeSession: 'sess-q' });
  });

  it('rewind: the timeline lists the saved checkpoints; restoring one redoes only that asset from the next stage', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
    const timeline = await s.orch.checkpoints(id);
    expect(timeline.map((c) => `${c.asset}/${c.stage}/${c.run}`)).toEqual(expect.arrayContaining(['fox/comp/1', 'fox/color/2', 'fox/sketch/3', 'background/line_art/3']));
    expect((await s.orch.rewind(id, { asset: 'fox', stage: 'color', run: 2, file: '../../etc/passwd' }, '')).ok).toBe(false);
    const before = s.creatorRuns.length;
    const r = await s.orch.rewind(id, timeline.find((c) => c.asset === 'fox' && c.stage === 'color')!, 'The line art lost the cape');
    expect(r.ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns.length).toBe(before + 1);
    const job = await readJson(path.join(s.creatorRuns[before].paths.production, 'job.json'));
    expect((job.corrections as string[]).join(' ')).toMatch(/checkpoints\/fox\/color\/2\/fox\.ai[\s\S]*only/);
    expect(job.passStages).toEqual(['sketch', 'line_art']);
    expect(s.verifierRuns.at(-1)!.items.every((i) => i.asset === 'fox')).toBe(true);
    expect(state(s.orch, id)).toBe('PASS_REVIEW');
  });

  it('redo one part: one asset and stage with the note, the rest kept', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const r = await s.orch.redoPart(id, { asset: 'fox', stage: 'line_art', note: 'Redo the line art of the hands only' });
    expect(r.ok).toBe(true);
    await s.orch.idle();
    const items = s.verifierRuns.at(-1)!.items;
    expect(items.map((i) => `${i.asset}/${i.stage}`)).toEqual(['fox/line_art']);
    expect(items[0].defectsBefore.join(' ')).toMatch(/hands only/);
  });
});

// Slice A: an Adobe app that closes mid-job pauses the job; the stage is not failed and no files are lost.
describe('an Adobe app closes mid-job (slice A)', () => {
  const waitFor = async (f: () => boolean) => {
    for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(f()).toBe(true);
  };
  const hang = (s: ReturnType<typeof setup>, signals: AbortSignal[]) => async (run: CreatorRun) => {
    s.creatorRuns.push(run);
    run.live?.onLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-a' }));
    if (s.creatorRuns.length === 1) {
      signals.push(run.signal);
      await new Promise<void>((r) => run.signal.addEventListener('abort', () => r()));
      return { exitCode: null, account: null };
    }
    return mockCreate(run);
  };

  it('appClosed pauses the Adobe job that is drawing with "reopen and press Resume"; Resume continues the same session', async () => {
    const signals: AbortSignal[] = [];
    let s!: ReturnType<typeof setup>;
    s = setup({ runCreator: (run) => hang(s, signals)(run) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await waitFor(() => signals.length === 1);
    expect(s.orch.appClosed('Photoshop 2023')).toEqual([id]);
    await s.orch.idle();
    expect(signals[0].aborted).toBe(true);
    expect(s.orch.get(id)!.orchestration!).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', blocker: expect.stringMatching(/Photoshop 2023 closed: reopen it and press Resume/) });
    expect(s.verifierRuns).toHaveLength(0); // the stage was not judged, so it is not failed
    expect((await s.orch.resume(id, '')).ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns[1].resumeSession).toBe('sess-a');
    expect(s.orch.get(id)!.orchestration!.state).toBe('PASS_REVIEW');
  });

  it('a run that ended while an app was closed is paused, not judged', async () => {
    let closed: string | null = null;
    let s!: ReturnType<typeof setup>;
    s = setup({
      adobeClosed: () => closed,
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        run.live?.onLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-b' }));
        if (s.creatorRuns.length === 1) {
          closed = 'Illustrator 2022';
          return { exitCode: 1, account: null };
        }
        return mockCreate(run);
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(s.orch.get(id)!.orchestration!).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', blocker: expect.stringMatching(/Illustrator 2022 closed/) });
    expect(s.verifierRuns).toHaveLength(0);
    closed = null;
    await s.orch.resume(id, '');
    await s.orch.idle();
    expect(s.creatorRuns[1].resumeSession).toBe('sess-b');
  });

  it('a job drawn in PhotoCraft / VectorCraft is not paused when an Adobe app closes', async () => {
    const signals: AbortSignal[] = [];
    let s!: ReturnType<typeof setup>;
    s = setup({ runCreator: (run) => hang(s, signals)(run) });
    const id = await toConceptReview(s, { ...JOB, engine: 'craft' });
    await pickAndApprove(s, id);
    await waitFor(() => signals.length === 1);
    expect(s.orch.appClosed('Photoshop 2023')).toEqual([]);
    expect(s.orch.handsOff('Photoshop')).toEqual([]);
    expect(signals[0].aborted).toBe(false);
    await s.orch.cancel(id);
    await s.orch.idle();
  });

  it('handsOff: the designer worked in Illustrator while it drew, so the job pauses (not judged); Resume continues the same session', async () => {
    const signals: AbortSignal[] = [];
    let s!: ReturnType<typeof setup>;
    s = setup({ runCreator: (run) => hang(s, signals)(run) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await waitFor(() => signals.length === 1);
    expect(s.orch.handsOff('Illustrator')).toEqual([id]);
    await s.orch.idle();
    expect(signals[0].aborted).toBe(true);
    expect(s.orch.get(id)!.orchestration!).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', blocker: expect.stringMatching(/^Paused: you worked in Illustrator.*Resume/) });
    expect(s.verifierRuns).toHaveLength(0);
    expect((await s.orch.resume(id, 'Fixed the ear')).ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns[1].resumeSession).toBe('sess-a');
  });
});

// Slice B: designer controls per job — settings, a per-job redo cap, per-asset feedback pinned to the preview.
describe('designer controls per job (slice B)', () => {
  it('job settings are checked, saved, and reach the next drawing prompt after the goal card', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    expect((await s.orch.setSettings(id, { dpi: 5 })).ok).toBe(false);
    expect((await s.orch.setSettings(id, { palette: ['#ff6a1a', '#111111'], exactText: 'FOX', dpi: 300 })).ok).toBe(true);
    expect(s.orch.get(id)!.orchestration!.settings).toMatchObject({ palette: ['#FF6A1A', '#111111'], dpi: 300 });
    await pickAndApprove(s, id);
    await s.orch.idle();
    const p = s.creatorRuns[0].prompt;
    expect(p).toContain('Locked palette (use only these colours): #FF6A1A, #111111');
    expect(p.indexOf('JOB SETTINGS')).toBeGreaterThan(p.indexOf("DESIGNER'S GOAL"));
  });

  // Full real run 2026-12-04, finding 4: settings said 1120 × 1120, but the style contract said "2000 x 2000 px"
  // (the job form's Square canvas), so artwork.psd came out at 2000.
  it.each([
    ['set when the job is made (intake confirm)', 'create'],
    ['set later on the job', 'later'],
  ] as const)('the canvas setting wins everywhere: contract, drawing prompt, job.json, blueprint, reviewers (%s)', async (_label, when) => {
    const s = setup();
    await s.orch.ready;
    const settings = cleanSettings({ canvas: { width: 1120, height: 1120 } });
    if (!settings.ok) throw new Error(settings.error);
    const id = (await s.orch.create(JOB, when === 'create' ? settings.value : undefined)).id;
    await s.orch.idle();
    if (when === 'later') expect((await s.orch.setSettings(id, { canvas: { width: 1120, height: 1120 } })).ok).toBe(true);
    const root = path.join(tmp, 'jobs', id);
    expect((await readJson(path.join(root, 'plans', 'style_contract.json'))).size).toBe('1120 x 1120 px');
    expect(s.orch.get(id)!.orchestration!.styleContract!.size).toBe('1120 x 1120 px');
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const job = await readJson(path.join(root, 'production', 'job.json'));
    expect(job.size).toEqual({ width: 1120, height: 1120 });
    expect(job.styleContract.size).toBe('1120 x 1120 px');
    expect(job.blueprint.scale).toBe(1120 / 1024);
    const prompt = s.creatorRuns[0].prompt;
    expect(prompt).toContain('1120 × 1120 px');
    expect(prompt).not.toMatch(/2000\s*[x×]\s*2000/);
    expect(s.creatorRuns[0].job.canvas).toEqual({ width: 1120, height: 1120 });
    expect(s.verifierRuns[0].contract!.size).toBe('1120 x 1120 px');
    expect(reviewRuns.at(-1)!.size).toBe('1120 × 1120 px');
    expect(reviewRuns.at(-1)!.contract!.size).toBe('1120 x 1120 px');
  });

  it('a skill override must be installed; once set, the next run draws with it', async () => {
    const s = setup({ missingSkills: async (names) => names.filter((n) => n === 'not-here') });
    const id = await toConceptReview(s);
    expect(await s.orch.setSettings(id, { skill: 'not-here' })).toMatchObject({ ok: false, status: 409 });
    expect((await s.orch.setSettings(id, { skill: 'vtuber-master' })).ok).toBe(true);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(s.creatorRuns[0].job.skills.map((k) => k.name)).toContain('vtuber-master');
    expect(s.creatorRuns[0].job.skills.map((k) => k.name)).not.toContain('2d-pfp');
  });

  it('the per-job redo cap replaces the studio default', async () => {
    let n = 0;
    const s = setup({
      maxRuns: 8,
      runVerifier: async (run) => {
        n++;
        return { ok: true, verdicts: run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: false, defects: [`Still wrong, try ${n}`] })) };
      },
    });
    const id = await toConceptReview(s);
    await s.orch.setSettings(id, { maxRedos: 2 });
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(s.creatorRuns).toHaveLength(2);
    expect(s.orch.get(id)!.orchestration!).toMatchObject({ state: 'HUMAN_INTERVENTION_REQUIRED', blocker: expect.stringMatching(/after 2 production runs/) });
  });

  it('a gate note for one asset, pinned to a spot, reopens only that asset and tells the agent where', async () => {
    const s = setup();
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect((await s.orch.rejectPass(id, 'Ear tip is too sharp', { source: 'gate' }, { asset: 'nope' })).ok).toBe(false);
    expect((await s.orch.rejectPass(id, 'Ear tip is too sharp', { source: 'gate' }, { asset: 'fox', pin: { x: 0.3, y: 0.2 } })).ok).toBe(true);
    await s.orch.idle();
    const redo = await readJson(path.join(s.creatorRuns[1].paths.production, 'job.json'));
    const stageStatus = (asset: string) => redo.registry.find((a: { id: string }) => a.id === asset).stages.comp.status;
    expect(stageStatus('fox')).not.toBe('passed');
    expect(stageStatus('background')).toBe('passed');
    expect(redo.corrections.join(' ')).toMatch(/fox.*Ear tip is too sharp.*at 30% from the left and 20% from the top of the preview/);
  });
});

describe('anatomy packs per asset', () => {
  const GODZILLA: ProductionJob = {
    ...JOB, brief: 'A chibi Godzilla emote',
    plan: { ...JOB.plan!, parts: [{ name: 'Steam puffs', app: 'Photoshop', detail: '' }, { name: 'Mouth, teeth and tongue', app: 'Illustrator', detail: '' }] },
  };
  const MOUTH = 'mouth-teeth-and-tongue';

  it('freezes the picked packs per asset at job creation, and gives them to the preview, the drawing agent and both reviewers', async () => {
    const s = setup({ anatomy: () => FIXTURE });
    const id = await toConceptReview(s, GODZILLA);
    const root = path.join(tmp, 'jobs', id);
    const job = await readJson(path.join(root, 'brief', 'job.json'));
    expect(job.anatomy).toEqual({ [MOUTH]: ['mouth-teeth-tongue', 'kaiju-godzilla', 'stylisation-ladder'] });
    expect(await fs.readFile(path.join(root, 'brief', 'anatomy', `${MOUTH}.md`), 'utf8')).toContain('Teeth follow one row');
    expect(existsSync(path.join(root, 'brief', 'anatomy', 'steam-puffs.md'))).toBe(false);
    // the preview gets the Card (draw), never the Defects
    expect(s.conceptCalls[0].prompt).toContain('Teeth follow one row');
    expect(s.conceptCalls[0].prompt).not.toContain('Teeth differ in size');
    expect((await pickAndApprove(s, id)).ok).toBe(true);
    await s.orch.idle();
    await gates(s, id);
    expect(s.creatorRuns[0].prompt).toContain('Teeth follow one row');
    expect(s.creatorRuns[0].prompt).toMatch(/studio reference data/i);
    const mouthItems = s.verifierRuns[0].items.filter((i) => i.asset === MOUTH);
    expect(mouthItems.length).toBeGreaterThan(0);
    for (const i of mouthItems) expect(i.anatomy?.map((p) => p.name)).toEqual(['mouth-teeth-tongue', 'kaiju-godzilla', 'stylisation-ladder']);
    for (const i of s.verifierRuns[0].items.filter((x) => x.asset === 'steam-puffs')) expect(i.anatomy ?? []).toEqual([]);
    expect(reviewRuns[0].anatomy?.map((a) => a.id)).toEqual([MOUTH]);
  });

  it('a frozen pack survives a re-sync: a running job keeps the rules it started with', async () => {
    let lib: AnatomyLibrary = FIXTURE;
    const s = setup({ anatomy: () => lib });
    const id = await toConceptReview(s, GODZILLA);
    // the studio re-syncs: the mouth card changes and the ladder goes away
    lib = { ...FIXTURE, ladder: null, packs: { ...FIXTURE.packs, 'mouth-teeth-tongue': { ...FIXTURE.packs['mouth-teeth-tongue'], card: '- NEW CARD', defects: '- NEW DEFECT (yes = defect)', sourceSha: 'b'.repeat(64) } } };
    expect((await pickAndApprove(s, id)).ok).toBe(true);
    await s.orch.idle();
    expect(s.creatorRuns[0].prompt).toContain('Teeth follow one row');
    expect(s.creatorRuns[0].prompt).not.toContain('NEW CARD');
    const item = s.verifierRuns[0].items.find((i) => i.asset === MOUTH)!;
    expect(item.anatomy?.find((p) => p.name === 'mouth-teeth-tongue')?.defects).toContain('Teeth differ in size');
    expect(item.anatomy?.map((p) => p.name)).toContain('stylisation-ladder');
    // a new job picks up the new packs
    const id2 = await toConceptReview(s, GODZILLA);
    expect((await readJson(path.join(tmp, 'jobs', id2, 'brief', 'job.json'))).anatomy[MOUTH]).toEqual(['mouth-teeth-tongue', 'kaiju-godzilla']);
  });

  it('a 5-asset Godzilla plan: every picked pack reaches the prompt that draws that asset, and a cut is logged', async () => {
    const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'))!;
    const s = setup({ anatomy: () => lib });
    const job: ProductionJob = {
      ...JOB, brief: 'A roaring chibi Godzilla emote', styleName: 'Chibi',
      plan: { ...JOB.plan!, parts: ['Head', 'Body', 'Mouth', 'Eyes', 'Tail'].map((name) => ({ name, app: 'Illustrator' as const, detail: '' })) },
    };
    const id = await toConceptReview(s, job);
    const root = path.join(tmp, 'jobs', id);
    const frozen = (await readJson(path.join(root, 'brief', 'job.json'))).anatomy as Record<string, string[]>;
    expect(frozen.mouth).toContain('mouth-teeth-tongue');
    const all = [...new Set(Object.values(frozen).flat())];
    for (const n of all) expect(s.conceptCalls[0].prompt).toContain(lib.packs[n].card.split('\n')[0]);
    const status = await readJson(path.join(root, 'status.json'));
    expect((status.orchestration.anatomyNotes ?? []).join(' ')).toMatch(/cut/i);
    expect((await pickAndApprove(s, id)).ok).toBe(true);
    await s.orch.idle();
    for (const n of all) expect(s.creatorRuns[0].prompt).toContain(lib.packs[n].card);
  });

  it('G3: the drawing run anatomy block is capped at 40,000 chars, cutting whole packs, and verifier cuts are logged', async () => {
    const big = (n: string, defects?: string) => pack(n, Array.from({ length: 20 }, (_, i) => `- ${n} rule ${i} ${'x'.repeat(90)}`).join('\n'), defects);
    const longDefects = Array.from({ length: 30 }, (_, i) => `- check ${i} ${'x'.repeat(60)}`).join('\n');
    const parts = Array.from({ length: 20 }, (_, i) => `part${i}`);
    const lib: AnatomyLibrary = {
      packs: Object.fromEntries([...parts.map((n) => [n, big(n)] as const), ['mouth-teeth-tongue', big('mouth-teeth-tongue', longDefects)] as const, ['stylisation-ladder', big('stylisation-ladder')] as const]),
      parts: { ...Object.fromEntries(parts.map((n) => [n, [n]])), mouth: ['mouth-teeth-tongue'] },
      species: {},
      ladder: 'stylisation-ladder',
    };
    const s = setup({ anatomy: () => lib });
    const job: ProductionJob = { ...JOB, brief: 'A sticker sheet', plan: { ...JOB.plan!, parts: [...parts, 'mouth'].map((name) => ({ name, app: 'Illustrator' as const, detail: '' })) } };
    const id = await toConceptReview(s, job);
    expect((await pickAndApprove(s, id)).ok).toBe(true);
    await s.orch.idle();
    const prompt = s.creatorRuns[0].prompt;
    const block = prompt.slice(prompt.indexOf('Anatomy packs per asset:'));
    expect(block.length).toBeLessThanOrEqual(40000);
    expect(block).not.toContain('[stylisation-ladder]');
    const notes = ((await readJson(path.join(tmp, 'jobs', id, 'status.json'))).orchestration.anatomyNotes ?? []).join('\n');
    expect(notes).toMatch(/Drawing run 1: .*stylisation-ladder/);
    expect(notes).toMatch(/Verifier.*mouth-teeth-tongue/);
  });

  it('a job without an anatomy library, or with no matching asset, works as before', async () => {
    const s = setup();
    const id = await toConceptReview(s, GODZILLA);
    expect((await readJson(path.join(tmp, 'jobs', id, 'brief', 'job.json'))).anatomy ?? {}).toEqual({});
    expect(s.conceptCalls[0].prompt).not.toMatch(/studio reference data/i);
  });
});

// see-everything (E1, D3): every checker sees every client picture; cuts are named; a hands-off pause keeps its evidence.
describe('see everything (E1, D3)', () => {
  const png = Buffer.from('iVBORw0KGgo=', 'base64').toString('base64');
  const THREE = {
    ...JOB, reference: { mime: 'image/png', ext: 'png', base64: png, role: 'Style reference' as const },
    moreReferences: [{ mime: 'image/png', ext: 'png', base64: png, role: 'Character reference' as const }, { mime: 'image/png', ext: 'png', base64: png, role: 'Background reference' as const }],
  };

  it('the stage verifier and the final reviewer get all three client pictures, and the review must say it compared them', async () => {
    const s = setup();
    const id = await toConceptReview(s, THREE);
    const brief = path.join(tmp, 'jobs', id, 'brief');
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const want = [
      { file: path.join(brief, 'reference.png'), role: 'Style reference' },
      { file: path.join(brief, 'reference-more-1.png'), role: 'Character reference' },
      { file: path.join(brief, 'reference-more-2.png'), role: 'Background reference' },
    ];
    expect(s.verifierRuns[0].clientReferences).toEqual(want);
    expect(reviewRuns[0].clientReferences).toEqual(want);
    expect(s.orch.get(id)!.orchestration!.history.at(-1)!.reason).toMatch(/client references/);
  });

  it('a final review that ignored the client pictures is not passed', async () => {
    const s = setup({ reviewFinal: async (run) => { reviewRuns.push(run); const r = await mockReviewFinal(run); return r.ok ? { ok: true, review: { ...r.review, comparedWith: ['brief', 'concept'] } } : r; } });
    const id = await toConceptReview(s, THREE);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    const log = (await fs.readFile(path.join(tmp, 'jobs', id, 'logs', 'final_review.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(log[0].pass).toBe(false);
    expect(log[0].reasons.join(' ')).toMatch(/3 client reference pictures/);
  });

  it('a concept brief over the limit is named in the job warnings instead of being cut silently', async () => {
    const s = setup();
    const id = await toConceptReview(s, { ...JOB, brief: 'A fox knight PFP', refinedBrief: 'r'.repeat(13_000) });
    expect(s.orch.get(id)!.orchestration!.cutWarnings?.join(' ')).toMatch(/Concept brief: .* characters were dropped/);
  });

  it('a long designer note is kept in full when the designer approves over the verifier', async () => {
    const s = setup({ maxStageCorrections: 0, runVerifier: async (run) => ({ ok: true, verdicts: run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: i.asset !== 'fox', defects: i.asset === 'fox' ? ['[critical] fox mouth: reads as lips. Expected: gum band. Fix: redraw'] : [] })) }) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
    const long = `Accepted: ${'k'.repeat(900)}`;
    expect((await s.orch.approveOverVerifier(id, long)).ok).toBe(true);
    expect(JSON.stringify(s.orch.get(id)!.orchestration!)).toContain(long);
  });

  it('a hands-off pause stores what was seen and when, in the blocker and in logs/hands-off.jsonl', async () => {
    const signals: AbortSignal[] = [];
    let s!: ReturnType<typeof setup>;
    const waitFor = async (f: () => boolean) => {
      for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(f()).toBe(true);
    };
    s = setup({
      runCreator: async (run) => {
        s.creatorRuns.push(run);
        run.live?.onLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-a' }));
        signals.push(run.signal);
        await new Promise<void>((r) => run.signal.addEventListener('abort', () => r()));
        return { exitCode: null, account: null };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await waitFor(() => signals.length === 1);
    const at = Date.UTC(2026, 11, 5, 14, 3, 22);
    const ev = { app: 'Illustrator' as const, at, why: 'typed' as const, fg: 'Illustrator', under: 'Illustrator', prevFg: 'chrome', idleMs: 200, keys: true, mouse: false };
    expect(s.orch.handsOff('Illustrator', ev)).toEqual([id]);
    await s.orch.idle();
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(o.blocker).toContain(new Date(at).toISOString());
    const log = (await fs.readFile(path.join(tmp, 'jobs', id, 'logs', 'hands-off.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(log[0]).toMatchObject({ app: 'Illustrator', at, why: 'typed', fg: 'Illustrator', prevFg: 'chrome' });
    // never resumed by itself
    await s.orch.idle();
    expect(s.orch.get(id)!.orchestration!.state).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(s.creatorRuns).toHaveLength(1);
  });
});

describe('the 20-minute job: time-boxed runs, one correction per pass, then the gate (owner, 2026-12-07)', () => {
  const failLineArt = (always: boolean) => {
    let first = true;
    return async (run: VerifierRun) => {
      const verdicts: Verdict[] = run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: true, defects: [] }));
      const v = verdicts.find((x) => x.asset === 'fox' && x.stage === 'line_art');
      if (v && (always || first)) {
        first = false;
        v.pass = false;
        v.defects = ['Gap in the ear contour at the top'];
      }
      return { ok: true as const, verdicts };
    };
  };

  it('every drawing run gets its time box: in the prompt and as the hard stop', async () => {
    const s = setup({ speed: speedPlan({}) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(state(s.orch, id)).toBe('FINAL_REVIEW');
    expect(s.creatorRuns.map((r) => r.timeoutMs)).toEqual([3 * 60_000, 4 * 60_000, 5 * 60_000]);
    expect(s.creatorRuns[0].prompt).toMatch(/^## Time box: 3 minutes \(hard stop\)/);
  });

  it('a pass that still has findings after its one correction goes to the gate with them named, not to more runs', async () => {
    const s = setup({ speed: speedPlan({}), runVerifier: failLineArt(true) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.creatorRuns).toHaveLength(4); // comp, colour, line art + one line-art correction
    expect(s.creatorRuns[3].timeoutMs).toBe(2.5 * 60_000); // a correction gets half the pass
    const o = s.orch.get(id)!.orchestration!;
    const gate3 = o.history.filter((h) => h.to === 'PASS_REVIEW').at(-1)!;
    expect(gate3.reason).toMatch(/time budget reached with \d+ open findings? .*Gap in the ear contour/i);
    const fox = o.registry.find((a) => a.id === 'fox')!;
    expect(fox.stages.line_art.reason).toMatch(/Time budget reached/);
    expect(o.state).toBe('FINAL_REVIEW'); // the designer approved Gate 3 in gates()
  });

  it('without the time budget the old loop still applies (no gate with open findings)', async () => {
    const s = setup({ maxRuns: 2, runVerifier: failLineArt(true) });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(state(s.orch, id)).toBe('HUMAN_INTERVENTION_REQUIRED');
    expect(s.creatorRuns.every((r) => !r.timeoutMs)).toBe(true);
  });

  it('a final review below the bar gets one correction run, then Gate 4 shows the score honestly', async () => {
    const s = setup({
      speed: speedPlan({}),
      reviewFinal: async (run) => {
        reviewRuns.push(run);
        const ok = await mockReviewFinal(run);
        if (!ok.ok) return ok;
        return { ok: true, review: { ...ok.review, scores: { ...ok.review.scores, anatomy: 2, line_shape: 3 }, defects: ['[major] waving arm reads as a second tail'], targets: [] } };
      },
    });
    const id = await toConceptReview(s);
    await pickAndApprove(s, id);
    await s.orch.idle();
    await gates(s, id);
    expect(s.creatorRuns).toHaveLength(4); // three passes + one final correction
    expect(s.creatorRuns[3].timeoutMs).toBe(2 * 60_000);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('FINAL_REVIEW');
    expect(o.history.at(-1)!.reason).toMatch(/Time budget reached: the final art review did not pass \(score \d+\/100\)/);
    expect(o.finalCandidate).not.toBeNull();
  });
});
