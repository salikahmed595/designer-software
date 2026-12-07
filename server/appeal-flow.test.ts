/** Wave 3 addition `appeal`: in the job, the appeal check is advisory and only on a character job's final concept. */
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProductionJob } from '../src/state/production';
import { mockConcept, mockConceptPart, mockCreate, mockReviewFinal, mockVerify } from './mock-runner';
import { createOrchestrator, type ConceptRequest, type OrchestratorDeps } from './orchestrator';
import { FIXTURE, pack } from './anatomy.fixture';
import { APPEAL_PACK, APPEAL_PROMPT_BLOCK } from './appeal';
import { previewPrompt } from './preview';
import type { AnatomyLibrary } from './anatomy';

let tmp: string;
let now: number;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-appeal-'));
  now = 1_700_000_000_000;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const KAIJU = readFileSync(path.join(__dirname, '__fixtures__', 'appeal', 'kaiju-concept-2026-12-05.svg'), 'utf8');
const LIB: AnatomyLibrary = { ...FIXTURE, packs: { ...FIXTURE.packs, [APPEAL_PACK]: pack(APPEAL_PACK, '- Draw the line of action first', '- Limbs mirror each other (yes = defect)') } };

const job = (parts: string[]): ProductionJob => ({
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A chibi Godzilla emote', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: '', reference: null,
  plan: {
    understood: 'kaiju', concept: 'chibi kaiju', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#FF6A1A' }], typography: 'none',
    parts: parts.map((name) => ({ name, app: 'Illustrator' as const, detail: '' })), assets: [], assumptions: [], styleNote: null,
  },
});

function setup(lib: AnatomyLibrary) {
  const requests: ConceptRequest[] = [];
  const deps: OrchestratorDeps = {
    jobsDir: path.join(tmp, 'jobs'), now: () => (now += 1000), canRun: () => true, runnerKind: () => 'mock',
    claudeJson: async () => JSON.stringify({ mcpServers: {} }), nodeBin: process.execPath, thumbnails: 1, anatomy: () => lib,
    // every part of the concept is the real stiff kaiju drawing (jobs/kaiju-redraw-2026-12-05/concept.svg)
    generateConcept: async (r) => {
      requests.push(r);
      const c = await mockConcept(r);
      return c.vector ? { ...c, vector: { ...c.vector, assets: c.vector.assets.map((a) => ({ ...a, svg: KAIJU })) } } : c;
    },
    generateConceptPart: (r) => mockConceptPart(r),
    runCreator: (r) => mockCreate(r), runVerifier: (r) => mockVerify(r), reviewFinal: (r) => mockReviewFinal(r),
  };
  return { orch: createOrchestrator(deps), requests };
}

async function toFinal(s: ReturnType<typeof setup>, parts: string[]) {
  await s.orch.ready;
  const { id } = await s.orch.create(job(parts));
  await s.orch.idle();
  expect((await s.orch.pickConcept(id, 1)).ok).toBe(true);
  await s.orch.idle();
  return id;
}

describe('appeal in the job (advisory)', () => {
  it('a character job freezes the appeal pack, asks for the gesture first, and the stiff kaiju final concept scores badly but can still be approved', async () => {
    const s = setup(LIB);
    const id = await toFinal(s, ['Main subject', 'Steam puffs']);
    const stored = JSON.parse(await fs.readFile(path.join(tmp, 'jobs', id, 'brief', 'job.json'), 'utf8'));
    expect(stored.anatomy['main-subject']).toContain(APPEAL_PACK);
    expect(stored.anatomy['steam-puffs']).toBeUndefined();
    // the thumbnail and the final concept prompt both carry the pack, so the preview prompt adds the appeal block
    expect(s.requests).toHaveLength(2);
    for (const r of s.requests) expect(previewPrompt({ direction: r.prompt, size: r.canvas, parts: r.parts, references: [] })).toContain(APPEAL_PROMPT_BLOCK);
    const o = s.orch.get(id)!.orchestration!;
    const final = o.concept.versions.at(-1)!;
    expect(final.kind).toBe('final');
    expect(o.concept.versions[0].appeal).toBeUndefined(); // thumbnails are not scored
    expect(final.appeal).toMatchObject({ advisory: true, checked: 8 });
    expect(final.appeal!.passed).toBeLessThanOrEqual(3);
    expect(final.appeal!.items.find((i) => i.id === 'mirror')!.status).toBe('fail');
    // advisory: no redraw, no extra attempt, Approve still works
    expect(o.state).toBe('CONCEPT_REVIEW');
    expect(o.concept.attempts).toBe(1);
    expect((await s.orch.approveConcept(id, final.version)).ok).toBe(true);
  });

  it('"Redo this part" measures the appeal again on the new version (it is never left without an appeal check)', async () => {
    const s = setup(LIB);
    const id = await toFinal(s, ['Main subject', 'Steam puffs']);
    const final = s.orch.get(id)!.orchestration!.concept.versions.at(-1)!;
    expect((await s.orch.reviseConceptPart(id, { version: final.version, asset: 'steam-puffs', note: 'Smaller puffs' })).ok).toBe(true);
    await s.orch.idle();
    const next = s.orch.get(id)!.orchestration!.concept.versions.at(-1)!;
    expect(next.version).toBe(final.version + 1);
    expect(next.appeal).toMatchObject({ advisory: true });
    expect(next.appeal!.checked).toBeGreaterThan(0);
    expect(next.appeal!.at).toBeGreaterThan(final.appeal!.at);
    expect((await s.orch.approveConcept(id, next.version)).ok).toBe(true);
  });

  it('a job with no character (no appeal pack) gets no appeal result and no appeal block', async () => {
    const s = setup(LIB);
    const id = await toFinal(s, ['Steam puffs', 'Background']);
    const final = s.orch.get(id)!.orchestration!.concept.versions.at(-1)!;
    expect(final.appeal).toBeUndefined();
    for (const r of s.requests) expect(previewPrompt({ direction: r.prompt, size: r.canvas, parts: r.parts, references: [] })).not.toContain(APPEAL_PROMPT_BLOCK);
  });
});
