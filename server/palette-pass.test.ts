/**
 * E4 in the orchestrator: after the colour pass (Gate 2), the base fills of artwork.ai are checked against the job
 * palette; the result is kept on the job, logged, and named in the gate message. Advisory: it never blocks the gate.
 */
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProductionJob } from '../src/state/production';
import type { StructureReport } from '../src/state/quality';
import { mockConcept, mockCreate, mockReviewFinal, mockVerify } from './mock-runner';
import { createOrchestrator, type OrchestratorDeps } from './orchestrator';

const REFINED = '## Job palette\n- Fox fur: #FF6A1A (measured from picture 1) [reference] (R01)\n- Night: #111111 (measured from picture 1) [reference] (R02)';
const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A fox knight PFP', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: 'FOX', reference: null, refinedBrief: REFINED,
  plan: {
    understood: 'fox', concept: 'fox knight', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#FF6A1A' }], typography: 'none',
    parts: [{ name: 'Background', app: 'Photoshop', detail: '', reqs: ['R02'] }, { name: 'Fox', app: 'Illustrator', detail: '', reqs: ['R01'] }], assets: [], assumptions: [], styleNote: null,
  },
};
const CLAUDE_JSON = JSON.stringify({ mcpServers: { photoshop: { command: 'ps.exe', args: ['mcp', '--allowed-root', 'D:\\'] }, illustrator: { command: 'ai.exe', args: ['mcp', '--allowed-root', 'D:\\'] } } });
let tmp: string;
let now: number;

const BASE: StructureReport = { document: 'artwork.ai', compoundPaths: 0, clipping: 0, layers: ['Artwork'], groups: ['Background', 'Fox'], generic: [] };
const fillPath = (group: string, fill: string) => ({ layer: 'Artwork', group, points: 6, closed: true, filled: true, stroked: false, strokeWidth: 0, hidden: false, locked: false, area: 50, fill });

function setup(structure: (file: string) => StructureReport) {
  const checks: string[] = [];
  const deps: OrchestratorDeps = {
    jobsDir: path.join(tmp, 'jobs'), now: () => (now += 1000), canRun: () => true, runnerKind: () => 'mock', claudeJson: async () => CLAUDE_JSON, nodeBin: process.execPath,
    generateConcept: (r) => mockConcept(r), runCreator: (r) => mockCreate(r), thumbnails: 1, runVerifier: (r) => mockVerify(r), reviewFinal: (r) => mockReviewFinal(r),
    checkStructure: async (r) => {
      checks.push(r.file);
      return { ok: true, report: structure(r.file) };
    },
  };
  return { orch: createOrchestrator(deps), checks };
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-palette-pass-'));
  now = 1_700_000_000_000;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

async function toColourGate(s: ReturnType<typeof setup>) {
  await s.orch.ready;
  const { id } = await s.orch.create(JOB);
  await s.orch.idle();
  expect((await s.orch.pickConcept(id, 1)).ok).toBe(true);
  await s.orch.idle();
  const final = s.orch.get(id)!.orchestration!.concept.versions.at(-1)!;
  expect((await s.orch.approveConcept(id, final.version)).ok).toBe(true);
  await s.orch.idle();
  expect(s.orch.get(id)!.orchestration!.passCandidate?.pass).toBe('comp');
  expect(s.orch.get(id)!.orchestration!.paletteCheck ?? null).toBeNull(); // not after the colour comp
  expect((await s.orch.approvePass(id, s.orch.get(id)!.orchestration!.passCandidate!.sha256)).ok).toBe(true);
  await s.orch.idle();
  return id;
}

describe('palette check after the colour pass (E4)', () => {
  it('a base fill outside the job palette is reported at Gate 2; shading is not; the gate still opens', async () => {
    const s = setup(() => ({
      ...BASE,
      hygiene: { artboard: null, emptyGroups: [], emptyLayers: [], paths: [fillPath('Fox/03 Color', '#FF6A1A'), fillPath('Fox/03 Color/Shadow', '#7A2A00'), fillPath('Fox/03 Color', '#00C853')] },
    }));
    const id = await toColourGate(s);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.state).toBe('PASS_REVIEW');
    expect(o.passCandidate?.pass).toBe('color');
    expect(s.checks).toEqual([path.join(tmp, 'jobs', id, 'production', 'output', 'artwork.ai')]);
    expect(o.paletteCheck).toMatchObject({ status: 'checked', checkedFills: 2, outside: [{ where: 'Fox/03 Color', hex: '#00C853' }] });
    expect(o.history.at(-1)!.reason).toMatch(/Gate 2.*Palette check: 1 base fill outside the job palette: Fox\/03 Color #00C853/);
    const runs = (await fs.readdir(path.join(tmp, 'jobs', id, 'logs'))).filter((f) => /^palette-run-\d+\.json$/.test(f));
    expect(runs).toHaveLength(1);
  });

  it('no fill colours from the connector: "not checked", never "clean"', async () => {
    const s = setup(() => BASE);
    const id = await toColourGate(s);
    const o = s.orch.get(id)!.orchestration!;
    expect(o.paletteCheck).toMatchObject({ status: 'not_checked' });
    expect(o.history.at(-1)!.reason).toMatch(/Palette check: not checked/);
    expect(existsSync(path.join(tmp, 'jobs', id, 'logs'))).toBe(true);
  });
});
