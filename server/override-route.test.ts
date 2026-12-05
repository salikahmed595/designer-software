// @vitest-environment node
/**
 * Full real run 2026-12-04, finding 5: "Approve this pass anyway (designer decision)" through the real production
 * bridge (the Vite plugin's middleware, demo runner) on a loopback HTTP server. The job is made blocked first by a
 * test orchestrator on the same jobs folder (a verifier that keeps failing one part), then the bridge loads it.
 */
import { request as httpRequest, createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { JobView, ProductionJob } from '../src/state/production';
import { mockConcept, mockCreate, mockReviewFinal } from './mock-runner';
import { createOrchestrator } from './orchestrator';
import { productionBridge } from './plugin';

const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
  brief: 'A fox knight PFP', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: 'FOX', reference: null,
  plan: {
    understood: 'fox', concept: 'fox knight', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }], typography: 'none',
    parts: [{ name: 'Background', app: 'Photoshop', detail: '' }, { name: 'Fox', app: 'Illustrator', detail: '' }], assets: [], assumptions: [], styleNote: null,
  },
};

let tmp: string;
let jobsDir: string;
let server: Server;
let port: number;
let jobId: string;
const savedEnv: Record<string, string | undefined> = {};

function call(method: string, route: string, opts: { body?: unknown; origin?: string | null } = {}): Promise<{ status: number; json: any }> {
  const data = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
  const headers: Record<string, string> = { Host: `127.0.0.1:${port}` };
  const origin = opts.origin === undefined ? (method === 'GET' ? null : `http://127.0.0.1:${port}`) : opts.origin;
  if (origin) headers.Origin = origin;
  if (data) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(data.length);
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path: `/api/production/${route}`, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try { json = JSON.parse(text); } catch { json = text; }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-override-'));
  jobsDir = path.join(tmp, 'jobs');
  // 1. a job blocked on one part, made by a test orchestrator in the same jobs folder
  const maker = createOrchestrator({
    jobsDir, canRun: () => true, runnerKind: () => 'mock', claudeJson: async () => JSON.stringify({ mcpServers: {} }), nodeBin: process.execPath, thumbnails: 1,
    maxStageCorrections: 0,
    generateConcept: (r) => mockConcept(r),
    runCreator: (run) => mockCreate(run),
    runVerifier: async (run) => ({ ok: true, verdicts: run.items.map((i) => ({ asset: i.asset, stage: i.stage, pass: i.asset !== 'fox', defects: i.asset === 'fox' ? ['[critical] fox: scope differs from the brief'] : [] })) }),
    reviewFinal: (run) => mockReviewFinal(run),
  });
  await maker.ready;
  jobId = (await maker.create(JOB)).id;
  await maker.idle();
  // B1: pick the thumbnail, then approve the final concept drawn from it
  await maker.pickConcept(jobId, 1);
  await maker.idle();
  await maker.approveConcept(jobId, 2);
  await maker.idle();
  if (maker.get(jobId)?.orchestration?.state !== 'HUMAN_INTERVENTION_REQUIRED') throw new Error('the job did not block');

  // 2. the real bridge loads it from disk
  await fs.copyFile(path.resolve('production/skills.json'), path.join(tmp, 'skills.json'));
  const env: Record<string, string> = {
    LUMORA_RUNNER: 'mock',
    LUMORA_INTAKE_DIR: path.join(tmp, 'intake'),
    LUMORA_JOBS_DIR: jobsDir,
    LUMORA_SKILLS_FILE: path.join(tmp, 'skills.json'),
    LUMORA_MODELS_FILE: path.join(tmp, 'models.json'),
    LUMORA_USAGE_FILE: path.join(tmp, 'usage.jsonl'),
    LUMORA_FEEDBACK_FILE: path.join(tmp, 'feedback', 'feedback.jsonl'),
    LUMORA_PROPOSALS_DIR: path.join(tmp, 'proposals'),
    LUMORA_SKILL_HISTORY_DIR: path.join(tmp, 'skill-history'),
    LUMORA_BRIEF_PRESETS_FILE: path.join(tmp, 'brief-presets.json'),
    LUMORA_SCREEN_FILE: path.join(tmp, 'agent-screen.json'),
    LUMORA_REFERENCES_DIR: path.join(tmp, 'references'),
    LUMORA_RULES_FILE: path.join(tmp, 'rules.md'),
  };
  for (const [k, v] of Object.entries(env)) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  const plugin = productionBridge();
  let mw: ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | null = null;
  (plugin.configureServer as (s: unknown) => void)({ middlewares: { use: (fn: typeof mw) => { mw = fn; } } });
  server = createServer((req, res) => mw!(req, res, () => { res.statusCode = 404; res.end('{"error":"next"}'); }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
}, 60_000);

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise((r) => setTimeout(r, 300));
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
});

const job = async (): Promise<JobView> => ((await call('GET', 'jobs')).json.jobs as JobView[]).find((j) => j.id === jobId)!;

describe('POST jobs/<id>/pass/override', () => {
  it('has the same local-only and origin checks as every other route', async () => {
    expect((await call('POST', `jobs/${jobId}/pass/override`, { body: { note: 'Client accepted it' }, origin: null })).status).toBe(403);
    expect((await call('POST', `jobs/${jobId}/pass/override`, { body: { note: 'Client accepted it' }, origin: 'http://evil.example' })).status).toBe(403);
    expect((await job()).orchestration!.state).toBe('HUMAN_INTERVENTION_REQUIRED');
  });

  it('needs a short note saying why', async () => {
    const r = await call('POST', `jobs/${jobId}/pass/override`, { body: {} });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/why/i);
    expect((await job()).orchestration!.state).toBe('HUMAN_INTERVENTION_REQUIRED');
  });

  it('records the designer and the note, and moves the blocked job on to Gate 1', async () => {
    const r = await call('POST', `jobs/${jobId}/pass/override`, { body: { note: 'Client accepted the new scope' } });
    expect(r.status).toBe(200);
    const o = (await job()).orchestration!;
    expect(o.state).toBe('PASS_REVIEW');
    expect(o.passCandidate?.pass).toBe('comp');
    expect(o.overrides).toEqual([expect.objectContaining({ by: 'designer', note: 'Client accepted the new scope', pass: 'comp' })]);
    const status = JSON.parse(await fs.readFile(path.join(jobsDir, jobId, 'status.json'), 'utf8'));
    expect(status.orchestration.overrides[0].note).toBe('Client accepted the new scope');
    // not twice: the job no longer waits for the designer
    expect((await call('POST', `jobs/${jobId}/pass/override`, { body: { note: 'again' } })).status).toBe(409);
  });
});
