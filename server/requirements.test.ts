/**
 * E2 + E5 on the server: the plan carries requirement ids, every check answers per id, the final review shows
 * "n of n met", and each thumbnail is scored before the pick (advisory: it never blocks the pick).
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { finalReviewPrompt, realDeps, verifierPrompt } from './agents';
import { jobPaths } from './gate';
import { mockConcept, mockCreate, mockReviewFinal, mockVerify } from './mock-runner';
import { createOrchestrator, type FinalReviewRun, type OrchestratorDeps, type VerifierRun } from './orchestrator';
import { buildPlanPrompt, demoPlan, parsePlan } from '../src/state/plan';
import { normalizeSkillMap, validateJobRequest, type ProductionJob } from '../src/state/production';
import shipped from '../production/skills.json';
import { goalFromBrief } from '../src/state/studio-live';
import { judgeFinalReview, readFinalReviewReply, HARD_GATES, RUBRIC } from '../src/state/quality';
import { ledgerFor } from '../src/state/requirements';

const REFINED = '## Props\n- Gold controller [client] (R01)\n- Red cap [client] (R02)\n\n## Appearance\n- Green eyes [ASSUMED] (R03)\n\n## Must avoid\n- No blood [client] (R04)';

const PLAN = {
  understood: 'fox', concept: 'fox knight', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#FF6A1A' }], typography: 'none',
  parts: [{ name: 'Background', app: 'Photoshop' as const, detail: '', reqs: ['R04'] }, { name: 'Fox', app: 'Illustrator' as const, detail: '', reqs: ['R01', 'R02', 'R03'] }],
  assets: [], assumptions: [], styleNote: null,
};
const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A fox knight PFP', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: 'FOX', reference: null, refinedBrief: REFINED, plan: PLAN,
};

let tmp: string;
let now: number;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-reqs-'));
  now = 1_700_000_000_000;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe('E2: the plan serves every requirement id', () => {
  it('parsePlan keeps each part’s ids; the planner prompt lists every id and asks for "reqs"', () => {
    const r = parsePlan({ ...PLAN, parts: [{ name: 'Fox', app: 'Illustrator', detail: '', reqs: ['r01', 'R01', 'bogus', 7] }, { name: 'Bg', app: 'Photoshop', detail: '' }] });
    expect(r.ok && r.plan.parts).toEqual([{ name: 'Fox', app: 'Illustrator', detail: '', reqs: ['R01'] }, { name: 'Bg', app: 'Photoshop', detail: '' }]);
    const prompt = buildPlanPrompt({ ...JOB, plan: null }, 'C:/plan');
    expect(prompt).toMatch(/"reqs"/);
    expect(prompt).toContain('R04 [client] Must avoid: No blood');
    expect(prompt).toMatch(/refused/);
    expect(buildPlanPrompt({ ...JOB, refinedBrief: null }, 'C:/plan')).not.toMatch(/"reqs"/);
  });

  it('a job whose plan leaves an id uncovered is refused with a clear message; a covering plan is accepted', () => {
    const MAP = normalizeSkillMap(shipped)!;
    const body = { styleId: 'pastel-anime', ratio: 'Square', brief: 'A fox knight PFP', templateId: 'gaming-avatar', refinedBrief: REFINED };
    const bad = validateJobRequest(MAP, { ...body, plan: { ...PLAN, parts: [{ name: 'Fox', app: 'Illustrator', detail: '', reqs: ['R01'] }] } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(' ')).toMatch(/does not cover.*R02 \(Red cap\).*R03.*R04 \(No blood\)/);
    expect(validateJobRequest(MAP, { ...body, plan: PLAN }).ok).toBe(true);
    // a brief without numbered items has nothing to cover
    expect(validateJobRequest(MAP, { ...body, refinedBrief: 'Just prose.', plan: { ...PLAN, parts: [{ name: 'Fox', app: 'Illustrator', detail: '' }] } }).ok).toBe(true);
  });

  it('the demo plan covers every id, and the goal card keeps the ids', () => {
    expect(demoPlan(JOB).parts.flatMap((p) => p.reqs ?? [])).toEqual(['R01', 'R02', 'R03', 'R04']);
    expect(goalFromBrief({ brief: '', refinedBrief: REFINED }).mustAvoid).toEqual(['R04 No blood']);
  });
});

describe('E2: every check answers met / not met per id', () => {
  const ledger = ledgerFor(JOB);
  const vrun: VerifierRun = {
    jobId: 'abcdefabcdef', paths: jobPaths(path.join(os.tmpdir(), 'x')), run: 1, contract: null, concept: null, signal: new AbortController().signal, brief: 'b', requirements: ledger,
    items: [{ asset: 'fox', name: 'Fox', app: 'Illustrator', stage: 'sketch', claimed: 'passed', reason: null, evidence: ['e.png'], checkpoint: null, defectsBefore: [] }],
  };

  it('the stage verifier gets the ids of the part it checks; the final reviewer gets every id', () => {
    expect(verifierPrompt(vrun)).toMatch(/asset "fox" \(Fox\): R01, R02, R03/);
    expect(verifierPrompt({ ...vrun, requirements: undefined })).not.toMatch(/Brief requirements/);
    const f: FinalReviewRun = { jobId: 'abcdefabcdef', paths: vrun.paths, run: 1, signal: vrun.signal, preview: 'p.png', details: [], size: 's', text: '', brief: 'b', contract: null, assets: [], concept: null, references: [], requirements: ledger };
    const p = finalReviewPrompt(f);
    expect(p).toContain('R04 [client] Must avoid: No blood');
    expect(p).toMatch(/one answer for every id/);
  });

  it('the server judges the final review per id: a missed client item fails it; the reply is read per id', () => {
    const reply = (requirements: unknown) => JSON.stringify({ type: 'result', result: JSON.stringify({
      scores: Object.fromEntries(RUBRIC.map((r) => [r.id, r.weight])), gates: Object.fromEntries(HARD_GATES.map((g) => [g.id, true])), comparedWith: ['brief'], requirements,
    }) });
    const read = readFinalReviewReply(reply([{ id: 'R01', answer: 'met' }, { id: 'R02', met: false, where: 'bare head' }, { id: 'R03', answer: 'not_met' }, { id: 'R04', answer: 'met' }]));
    if (!read.ok) throw new Error(read.error);
    const j = judgeFinalReview(read.review, undefined, 0, ledger.items);
    expect(j.pass).toBe(false);
    expect(j.reasons.join(' ')).toMatch(/R02 not met: Red cap \(bare head\)/);
    expect(j.reasons.join(' ')).not.toMatch(/R03/); // assumed: advisory only
    expect(judgeFinalReview(read.review).pass).toBe(true); // no requirements given: unchanged behaviour
  });
});

function setup(over: Partial<OrchestratorDeps> = {}) {
  const deps: OrchestratorDeps = {
    jobsDir: path.join(tmp, 'jobs'), now: () => (now += 1000), canRun: () => true, runnerKind: () => 'mock', claudeJson: async () => JSON.stringify({ mcpServers: {} }), nodeBin: process.execPath,
    generateConcept: (r) => mockConcept(r), runCreator: (r) => mockCreate(r), runVerifier: (r) => mockVerify(r), reviewFinal: (r) => mockReviewFinal(r), thumbnails: 3,
    ...over,
  };
  return createOrchestrator(deps);
}

describe('E5: each thumbnail is scored against the list before the pick (advisory)', () => {
  it('stores "n/n met · missing" on every thumbnail before the pick, and a miss never blocks picking', async () => {
    const seen: Array<{ file: string; ids: string[] }> = [];
    const orch = setup({
      scoreThumbnail: async (r) => {
        seen.push({ file: r.file, ids: r.requirements.map((x) => x.id) });
        return r.requirements.map((x) => ({ id: x.id, answer: seen.length === 1 && x.id === 'R02' ? 'not_met' as const : 'met' as const, where: '' }));
      },
    });
    await orch.ready;
    const { id } = await orch.create(JOB);
    await orch.idle();
    const o = orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(seen).toHaveLength(3);
    expect(seen[0].ids).toEqual(['R01', 'R02', 'R03', 'R04']);
    expect(o.concept.versions.map((v) => v.reqs && `${v.reqs.met}/${v.reqs.total} missing ${v.reqs.missing.join(',')}`)).toEqual(['3/4 missing R02', '4/4 missing ', '4/4 missing ']);
    expect((await orch.pickConcept(id, 1)).ok).toBe(true);
    await orch.idle();
    // the final concept is not scored (E5 is about the thumbnails)
    expect(seen).toHaveLength(3);
    expect(orch.get(id)!.orchestration!.concept.versions.at(-1)!.reqs).toBeUndefined();
  });

  it('a scorer that fails leaves the thumbnail unscored and the round still reaches the pick', async () => {
    const orch = setup({ scoreThumbnail: async () => { throw new Error('boom'); } });
    await orch.ready;
    const { id } = await orch.create(JOB);
    await orch.idle();
    const o = orch.get(id)!.orchestration!;
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept.versions.every((v) => v.reqs === undefined)).toBe(true);
  });

  it('the final review records "n of n met" for the designer', async () => {
    let reviewed: FinalReviewRun | null = null;
    const orch = setup({ thumbnails: 1, reviewFinal: async (r) => { reviewed = r; return mockReviewFinal(r); } });
    await orch.ready;
    const { id } = await orch.create(JOB);
    await orch.idle();
    expect((await orch.pickConcept(id, 1)).ok).toBe(true);
    await orch.idle();
    const fin = orch.get(id)!.orchestration!.concept.versions.at(-1)!;
    expect((await orch.approveConcept(id, fin.version)).ok).toBe(true);
    await orch.idle();
    for (let i = 0; i < 12 && orch.get(id)!.orchestration!.state === 'PASS_REVIEW'; i++) {
      await orch.approvePass(id, orch.get(id)!.orchestration!.passCandidate!.sha256);
      await orch.idle();
    }
    const o = orch.get(id)!.orchestration!;
    expect(o.state).toBe('FINAL_REVIEW');
    expect(reviewed!.requirements?.items.map((r) => r.id)).toEqual(['R01', 'R02', 'R03', 'R04']);
    expect(o.reqCheck).toMatchObject({ kind: 'final', total: 4, met: 4, missing: [] });
  });
});

describe('E5: the real thumbnail scorer is a read-only Claude run', () => {
  it('sends one Read-only run with the ids and reads the answers', async () => {
    const dir = await fs.mkdtemp(path.join(tmp, 'fake-'));
    const seenFile = path.join(dir, 'seen.json');
    const answer = JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ requirements: [{ id: 'R01', answer: 'met' }, { id: 'R02', answer: 'unclear' }] }) });
    await fs.writeFile(path.join(dir, 'fake.mjs'), `import { writeFileSync } from 'node:fs';
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => { writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({ args: process.argv.slice(2), prompt: input })); process.stdout.write(${JSON.stringify(answer + '\n')}); });
`);
    const bin = process.platform === 'win32' ? path.join(dir, 'claude.cmd') : path.join(dir, 'claude');
    await fs.writeFile(bin, process.platform === 'win32' ? `@"${process.execPath}" "${path.join(dir, 'fake.mjs')}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, 'fake.mjs')}" "$@"\n`, { mode: 0o755 });
    const deps = realDeps({ env: {}, claudeBin: bin, appDir: tmp, skillDirs: () => [] });
    const items = ledgerFor(JOB).items;
    const out = await deps.scoreThumbnail!({ file: path.join(tmp, 'concept-v1.png'), requirements: items, jobId: 'abcdefabcdef', workDir: path.join(tmp, 'score') });
    expect(out).toEqual([{ id: 'R01', answer: 'met', where: '' }, { id: 'R02', answer: 'unclear', where: '' }]);
    const seen = JSON.parse(await fs.readFile(seenFile, 'utf8')) as { args: string[]; prompt: string };
    expect(seen.args.join(' ')).toMatch(/--tools Read --allowedTools Read/);
    expect(seen.prompt).toContain('R02 [client] Props: Red cap');
  }, 60_000);
});
