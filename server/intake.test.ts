// @vitest-environment node
/**
 * S3 "Server intake": integration tests through the real production bridge (the Vite plugin's middleware, demo
 * runner), served on a real loopback HTTP server. Packets are built in a temp folder; no client picture is used.
 */
import { request as httpRequest, createServer, type Server } from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { IntakeConfirmBody, IntakeDetailReply, IntakeListReply } from '../src/state/intake-api';
import type { JobView } from '../src/state/production';
import type { IntakePacket } from '../src/state/intake';
import { sniffImage } from './intake';
import { productionBridge } from './plugin';
import fixture from '../src/state/__fixtures__/intake-UP-502.json';

/** What the demo runner's concept maker is asked (the first thumbnail round), per job. */
const conceptCalls = vi.hoisted(() => [] as Array<{ jobId: string; prompt: string }>);
vi.mock('./mock-runner', async (importOriginal) => {
  const real = await importOriginal<typeof import('./mock-runner')>();
  return {
    ...real,
    mockConcept: (r: Parameters<typeof real.mockConcept>[0] & { jobId: string; prompt: string }) => {
      conceptCalls.push({ jobId: r.jobId, prompt: r.prompt });
      return real.mockConcept(r);
    },
  };
});
async function firstConceptPrompt(jobId: string): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const hit = conceptCalls.find((c) => c.jobId === jobId);
    if (hit) return hit.prompt;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`no concept run for job ${jobId}`);
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1), Buffer.from([0xff, 0xd9])]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(24, 2)]);
const MB = 1024 * 1024;

let tmp: string;
let intakeDir: string;
let jobsDir: string;
let server: Server;
let port: number;
const savedEnv: Record<string, string | undefined> = {};

interface Reply { status: number; json: any }
function call(method: string, route: string, opts: { body?: unknown; host?: string; origin?: string | null; type?: string } = {}): Promise<Reply> {
  const data = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
  const headers: Record<string, string> = { Host: opts.host ?? `127.0.0.1:${port}` };
  const origin = opts.origin === undefined ? (method === 'GET' ? null : `http://127.0.0.1:${port}`) : opts.origin;
  if (origin) headers.Origin = origin;
  if (data) {
    headers['Content-Type'] = opts.type ?? 'application/json';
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

async function writePacket(order: string, packet: unknown, refs: Record<string, Buffer> = {}): Promise<string> {
  const dir = path.join(intakeDir, order);
  await fs.mkdir(path.join(dir, 'refs'), { recursive: true });
  await fs.writeFile(path.join(dir, 'intake.json'), typeof packet === 'string' ? packet : JSON.stringify(packet, null, 2));
  for (const [name, bytes] of Object.entries(refs)) await fs.writeFile(path.join(dir, name), bytes);
  return dir;
}

/** UP-502 shape with small synthetic pictures (never the client's). */
function up502(over: Record<string, unknown> = {}): IntakePacket {
  return { ...structuredClone(fixture), ...over } as IntakePacket;
}
const up502Refs = (): Record<string, Buffer> => ({
  'refs/style-1.png': PNG,
  'refs/other-1.jpg': JPG,
  'refs/other-2.jpg': JPG,
  'refs/character-1.jpg': JPG,
  'refs/character-2.jpg': JPG,
  'refs/other-3.jpg': JPG,
  'refs/character-3.jpg': JPG,
  'refs/other-4.jpg': JPG,
});

const confirmBody = (over: Partial<IntakeConfirmBody> = {}): IntakeConfirmBody => ({
  styleId: 'chibi',
  ratio: 'Square',
  engine: 'adobe',
  canvas: { width: 1120, height: 1120 },
  references: [{ file: 'refs/character-1.jpg', role: 'Character reference' }, { file: 'refs/style-1.png', role: 'Style reference' }],
  settings: { palette: ['#ff6a1a', '#1A1A2E'] },
  // UP-502 names existing characters (fan art), which go to the designer; these AI-route tests untick it, as the
  // designer does when the client owns the characters
  existingCharacter: false,
  ...over,
});

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-intake-'));
  intakeDir = path.join(tmp, 'intake');
  jobsDir = path.join(tmp, 'jobs');
  await fs.mkdir(intakeDir, { recursive: true });
  await fs.copyFile(path.resolve('production/skills.json'), path.join(tmp, 'skills.json'));
  const env: Record<string, string> = {
    LUMORA_RUNNER: 'mock',
    LUMORA_INTAKE_DIR: intakeDir,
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
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  // the demo runner may still be writing a concept in the background
  await new Promise((r) => setTimeout(r, 300));
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
});

beforeEach(async () => {
  await fs.rm(intakeDir, { recursive: true, force: true });
  await fs.mkdir(intakeDir, { recursive: true });
});

describe('sniffImage', () => {
  it('knows PNG, JPEG and WebP from their real bytes, nothing else', () => {
    expect(sniffImage(PNG)).toBe('image/png');
    expect(sniffImage(JPG)).toBe('image/jpeg');
    expect(sniffImage(WEBP)).toBe('image/webp');
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImage(Buffer.from('GIF89a......'))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });
});

describe('GET intake (list)', () => {
  it('lists every folder, valid or not, each bad one with a plain reason', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    await writePacket('UP-777', '{ not json');
    await writePacket('UP-778', up502({ order: 'UP-999', clientAlias: 'client-UP999' }));
    await fs.mkdir(path.join(intakeDir, 'UP-779'));
    await fs.mkdir(path.join(intakeDir, 'notes'));
    await fs.writeFile(path.join(intakeDir, 'stray.txt'), 'x');

    const r = await call('GET', 'intake');
    expect(r.status).toBe(200);
    const list = (r.json as IntakeListReply).packets;
    const by = Object.fromEntries(list.map((p) => [p.order, p]));
    expect(Object.keys(by).sort()).toEqual(['UP-502', 'UP-777', 'UP-778', 'UP-779', 'notes']);
    expect(by['UP-502']).toEqual({
      order: 'UP-502', clientAlias: 'client-UP502', item: { portalName: 'Emote Static', quantity: 3 }, readAt: '2026-12-04T13:32:34Z', by: 'testset', valid: true,
    });
    for (const bad of ['UP-777', 'UP-778', 'UP-779', 'notes']) {
      expect(by[bad].valid).toBe(false);
      expect(typeof by[bad].error).toBe('string');
      expect(by[bad].error!.length).toBeGreaterThan(10);
    }
    expect(by['UP-777'].error).toMatch(/intake\.json/);
    expect(by['UP-778'].error).toMatch(/UP-999|folder/);
    expect(by['UP-779'].error).toMatch(/intake\.json/);
    expect(by.notes.error).toMatch(/order number/i);
  });

  it('an empty or missing intake folder is an empty list', async () => {
    await fs.rm(intakeDir, { recursive: true, force: true });
    const r = await call('GET', 'intake');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ packets: [] });
  });
});

describe('GET intake/<order> (detail)', () => {
  it('returns the packet, the mapping, the proposal and checked pictures as data URLs', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const r = await call('GET', 'intake/UP-502');
    expect(r.status).toBe(200);
    const d = r.json as IntakeDetailReply;
    expect(d.packet.order).toBe('UP-502');
    expect(d.mapping.item.templateId).toBe('static-emotes');
    expect(d.mapping.request.styleId).toBeNull();
    expect(d.mapping.references[0]).toEqual({ file: 'refs/style-1.png', role: 'Style reference' });
    expect(d.proposal.style).toBeDefined();
    expect(d.proposal.size).toBeDefined();
    // Emote Static on no platform: the size proposal is the item's standard (not from the brief)
    expect(d.proposal.size.source).not.toBe('from the brief');
    expect(Object.keys(d.images).sort()).toEqual(Object.keys(up502Refs()).sort());
    expect(d.images['refs/style-1.png']).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(d.images['refs/character-1.jpg'].startsWith('data:image/jpeg;base64,')).toBe(true);
  });

  it('the proposal reads the composed brief, platform and item', async () => {
    const p = up502();
    p.brief.idea = 'Chibi emotes please, 500x500 px';
    p.brief.platform = 'Twitch';
    await writePacket('UP-502', p, up502Refs());
    const d = (await call('GET', 'intake/UP-502')).json as IntakeDetailReply;
    expect(d.proposal.style.styleId).toBe('chibi');
    expect(d.proposal.size.source).toBe('from the brief');
    expect(d.proposal.size.width).toBe(500);
  });

  it('leaves out pictures whose bytes are not PNG/JPEG/WebP, missing ones, and ones over the size limit', async () => {
    const refs = up502Refs();
    refs['refs/other-1.jpg'] = Buffer.from('<html>not a picture</html>');
    refs['refs/other-2.jpg'] = Buffer.concat([JPG, Buffer.alloc(4 * MB + 1)]); // extra picture over 4 MB
    refs['refs/style-1.png'] = Buffer.concat([PNG, Buffer.alloc(6 * MB)]); // main picture: up to 10 MB is fine
    delete refs['refs/other-4.jpg'];
    await writePacket('UP-502', up502(), refs);
    const d = (await call('GET', 'intake/UP-502')).json as IntakeDetailReply;
    expect(d.images['refs/other-1.jpg']).toBeUndefined();
    expect(d.images['refs/other-2.jpg']).toBeUndefined();
    expect(d.images['refs/other-4.jpg']).toBeUndefined();
    expect(d.images['refs/style-1.png']).toMatch(/^data:image\/png;base64,/);
    expect(d.images['refs/character-1.jpg']).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('a WebP picture is served as image/webp whatever its file name says', async () => {
    const refs = up502Refs();
    refs['refs/style-1.png'] = WEBP;
    await writePacket('UP-502', up502(), refs);
    const d = (await call('GET', 'intake/UP-502')).json as IntakeDetailReply;
    expect(d.images['refs/style-1.png']).toMatch(/^data:image\/webp;base64,/);
  });

  it('a bad packet gives a friendly error, not a crash', async () => {
    const p = up502();
    (p as unknown as Record<string, unknown>).email = 'someone@example.com';
    await writePacket('UP-502', p);
    const r = await call('GET', 'intake/UP-502');
    expect(r.status).toBe(422);
    expect(r.json.error).toMatch(/personal detail/i);
    await writePacket('UP-503', '{ broken');
    const r2 = await call('GET', 'intake/UP-503');
    expect(r2.status).toBe(422);
    expect(r2.json.error).toMatch(/intake\.json/);
  });

  it('an order with no packet is a 404 with a plain sentence', async () => {
    const r = await call('GET', 'intake/UP-404');
    expect(r.status).toBe(404);
    expect(r.json.error).toMatch(/UP-404/);
  });
});

describe('path safety', () => {
  it('the order must match ORDER_ID, so the path can never leave the intake folder', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    for (const bad of ['..', '..%2F..%2Fjobs', '%2E%2E', 'up-502', 'UP-502%00', 'UP_502', 'UP-1234567', '.UP-502']) {
      const r = await call('GET', `intake/${bad}`);
      expect(r.status, bad).toBe(400);
      expect(r.json.error, bad).toMatch(/order number/i);
      const c = await call('POST', `intake/${bad}/confirm`, { body: confirmBody() });
      expect(c.status, bad).toBe(400);
    }
    // deeper paths are not intake routes at all
    expect((await call('GET', 'intake/UP-502/refs/style-1.png')).status).toBe(404);
    expect((await call('GET', 'intake/../jobs')).status).not.toBe(200);
  });

  it('picture names must match REF_FILE and be listed in the packet', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    await fs.writeFile(path.join(intakeDir, 'UP-502', 'refs', 'extra.png'), PNG);
    const files = ['refs/../intake.json', '../UP-503/refs/a.png', 'refs/sub/a.png', 'refs\\a.png', 'intake.json', 'refs/a.gif', 'refs/extra.png', 'C:/Windows/win.ini'];
    for (const file of files) {
      const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ references: [{ file, role: 'Character reference' }] }) });
      expect(r.status, file).toBe(400);
      expect(typeof r.json.error, file).toBe('string');
    }
  });
});

describe('links cannot lead out of the intake folder', () => {
  it('a packet folder or refs folder that is a link to somewhere else is not read', async () => {
    const outside = path.join(tmp, 'outside');
    await fs.rm(outside, { recursive: true, force: true });
    await fs.mkdir(path.join(outside, 'refs'), { recursive: true });
    await fs.writeFile(path.join(outside, 'intake.json'), JSON.stringify(up502({ order: 'UP-600', clientAlias: 'client-UP600' })));
    for (const [name, bytes] of Object.entries(up502Refs())) await fs.writeFile(path.join(outside, name), bytes);
    // junctions need no admin rights on Windows; on other systems the type is ignored
    await fs.symlink(outside, path.join(intakeDir, 'UP-600'), 'junction');
    const linked = await call('GET', 'intake/UP-600');
    expect(linked.status).toBe(422);
    expect(linked.json.error).toMatch(/not inside the intake folder/);

    await writePacket('UP-502', up502());
    await fs.rm(path.join(intakeDir, 'UP-502', 'refs'), { recursive: true, force: true });
    await fs.symlink(path.join(outside, 'refs'), path.join(intakeDir, 'UP-502', 'refs'), 'junction');
    const d = (await call('GET', 'intake/UP-502')).json as IntakeDetailReply;
    // the refs folder resolves outside the intake folder: none of its pictures is read
    expect(d.images).toEqual({});
    const c = await call('POST', 'intake/UP-502/confirm', { body: confirmBody() });
    expect(c.status).toBe(400);
    expect(c.json.error).toMatch(/missing/);
  });
});

describe('local-only rules apply to the intake routes', () => {
  it('refuses a foreign Host, a foreign Origin and a POST without Origin', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    expect((await call('GET', 'intake', { host: `evil.example:${port}` })).status).toBe(403);
    expect((await call('GET', 'intake/UP-502', { origin: 'http://evil.example' })).status).toBe(403);
    expect((await call('POST', 'intake/UP-502/confirm', { body: confirmBody(), origin: null })).status).toBe(403);
    expect((await call('POST', 'intake/UP-502/confirm', { body: confirmBody(), origin: 'http://evil.example' })).status).toBe(403);
  });

  it('confirm only takes JSON', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody(), type: 'text/plain' });
    expect(r.status).toBe(415);
  });

  it('GET on confirm and POST on detail are not routes', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    expect((await call('GET', 'intake/UP-502/confirm')).status).toBe(404);
    expect((await call('POST', 'intake/UP-502', { body: confirmBody() })).status).toBe(404);
  });
});

describe('POST intake/<order>/confirm', () => {
  async function jobById(id: string): Promise<JobView> {
    const r = await call('GET', 'jobs');
    const job = (r.json.jobs as JobView[]).find((j) => j.id === id);
    if (!job) throw new Error(`job ${id} not listed`);
    return job;
  }

  it('a packet on disk becomes a queued job with the right skill, canvas and palette', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody() });
    expect(r.status).toBe(201);
    expect(Object.keys(r.json)).toEqual(['jobId']);
    expect(r.json.jobId).toMatch(/^[a-z0-9]{12}$/);

    const job = await jobById(r.json.jobId);
    expect(job.status).not.toBe('failed');
    expect(job.skills.map((s) => s.name)).toContain('artstyle-chibi-sd');
    expect(job.templateTitle).toBeTruthy();
    expect(job.ratio).toBe('Square');
    expect(job.orchestration?.settings?.canvas).toEqual({ width: 1120, height: 1120 });
    expect(job.orchestration?.settings?.palette).toEqual(['#FF6A1A', '#1A1A2E']);

    const stored = JSON.parse(await fs.readFile(path.join(jobsDir, r.json.jobId, 'brief', 'job.json'), 'utf8'));
    expect(stored.templateId).toBe('static-emotes');
    expect(stored.brief).toMatch(/Rias Gremory/);
    expect(stored.reference).toMatchObject({ role: 'Character reference', ext: 'jpg' });
    expect(stored.moreReferences).toHaveLength(1);
    expect(stored.moreReferences[0]).toMatchObject({ role: 'Style reference', ext: 'png' });
    expect(await fs.readFile(path.join(jobsDir, r.json.jobId, 'brief', stored.reference.file))).toEqual(JPG);
  });

  it('keeps the packet brand kit when the designer sends no overrides; canvas null leaves it unset', async () => {
    const p = up502();
    p.brandKit = { palette: ['#00ff00'], fonts: ['Bangers'], exactText: 'HYPE', logoFile: null };
    await writePacket('UP-502', p, up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ canvas: null, settings: undefined }) });
    expect(r.status).toBe(201);
    const s = (await jobById(r.json.jobId)).orchestration?.settings;
    expect(s?.canvas).toBeNull();
    expect(s?.palette).toEqual(['#00FF00']);
    expect(s?.fonts).toEqual(['Bangers']);
    expect(s?.exactText).toBe('HYPE');
  });

  it('the designer can make only part of a multi-item order: the subset leads the brief, the rest is context', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ subset: 'Only the 3 hype emotes; not the sub badges' }) });
    expect(r.status).toBe(201);
    const stored = JSON.parse(await fs.readFile(path.join(jobsDir, r.json.jobId, 'brief', 'job.json'), 'utf8'));
    expect(stored.refinedBrief).toMatch(/^## Scope for this job \(the designer's choice; make only this\)\nOnly the 3 hype emotes; not the sub badges\n/);
    expect(stored.refinedBrief).toMatch(/do not draw the other items/i);
    expect(stored.refinedBrief).toMatch(/Rias Gremory/); // the client's words are kept, as context
    for (const subset of ['no', 42, 'x'.repeat(501)]) {
      const bad = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ subset: subset as string }) });
      expect(bad.status).toBe(400);
      expect(bad.json.error).toMatch(/part of the order/i);
    }
  });

  it('the server still decides the skill: a skill override is ignored', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ settings: { skill: 'some-other-skill' } }) });
    expect(r.status).toBe(201);
    const job = await jobById(r.json.jobId);
    expect(job.skills.map((s) => s.name)).toEqual(expect.arrayContaining(['artstyle-chibi-sd']));
    expect(job.orchestration?.settings?.skill ?? null).toBeNull();
  });

  it('uses the existing job checks: unknown style, bad ratio and bad engine are refused with plain errors', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const noStyle = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ styleId: null }) });
    expect(noStyle.status).toBe(400);
    expect(noStyle.json.error).toMatch(/art style/i);
    const badRatio = await call('POST', 'intake/UP-502/confirm', { body: { ...confirmBody(), ratio: '16:9' } });
    expect(badRatio.status).toBe(400);
    expect(badRatio.json.error).toMatch(/ratio/i);
    const badEngine = await call('POST', 'intake/UP-502/confirm', { body: { ...confirmBody(), engine: 'gimp' } });
    expect(badEngine.status).toBe(400);
  });

  it('canvas and settings go through cleanSettings', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const tiny = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ canvas: { width: 50, height: 50 } }) });
    expect(tiny.status).toBe(400);
    expect(tiny.json.error).toMatch(/canvas/i);
    const badPalette = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ settings: { palette: ['red'] } }) });
    expect(badPalette.status).toBe(400);
    expect(badPalette.json.error).toMatch(/hex/i);
  });

  it('refuses pictures that fail the byte or size checks, and too many pictures', async () => {
    const refs = up502Refs();
    refs['refs/other-1.jpg'] = Buffer.from('MZ fake exe');
    refs['refs/other-2.jpg'] = Buffer.concat([JPG, Buffer.alloc(4 * MB + 1)]);
    refs['refs/other-3.jpg'] = Buffer.concat([JPG, Buffer.alloc(10 * MB + 1)]);
    await writePacket('UP-502', up502(), refs);
    const fake = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ references: [{ file: 'refs/other-1.jpg', role: 'Other reference' }] }) });
    expect(fake.status).toBe(400);
    expect(fake.json.error).toMatch(/PNG, JPG or WebP/);
    // over 4 MB is fine as the main picture, not as an extra one
    const asMain = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ references: [{ file: 'refs/other-2.jpg', role: 'Other reference' }] }) });
    expect(asMain.status).toBe(201);
    const asExtra = await call('POST', 'intake/UP-502/confirm', {
      body: confirmBody({ references: [{ file: 'refs/character-1.jpg', role: 'Character reference' }, { file: 'refs/other-2.jpg', role: 'Other reference' }] }),
    });
    expect(asExtra.status).toBe(400);
    expect(asExtra.json.error).toMatch(/4 MB/);
    const huge = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ references: [{ file: 'refs/other-3.jpg', role: 'Other reference' }] }) });
    expect(huge.status).toBe(400);
    expect(huge.json.error).toMatch(/10 MB/);
    const many = await call('POST', 'intake/UP-502/confirm', {
      body: confirmBody({ references: ['style-1.png', 'character-1.jpg', 'character-2.jpg', 'character-3.jpg', 'other-4.jpg', 'other-1.jpg', 'other-2.jpg'].map((n) => ({ file: `refs/${n}`, role: 'Other reference' as const })) }),
    });
    expect(many.json.error).toMatch(/at most 6/);
    expect(many.status).toBe(400);
    const dup = await call('POST', 'intake/UP-502/confirm', {
      body: confirmBody({ references: [{ file: 'refs/character-1.jpg', role: 'Character reference' }, { file: 'refs/character-1.jpg', role: 'Other reference' }] }),
    });
    expect(dup.status).toBe(400);
  });

  it('refuses a bad body and a bad packet with friendly errors', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    expect((await call('POST', 'intake/UP-502/confirm', { body: [] })).status).toBe(400);
    expect((await call('POST', 'intake/UP-502/confirm', { body: { ...confirmBody(), references: 'refs/style-1.png' } })).status).toBe(400);
    const p = up502();
    p.item.quantity = 0;
    await writePacket('UP-503', { ...p, order: 'UP-503', clientAlias: 'client-UP503' }, up502Refs());
    const bad = await call('POST', 'intake/UP-503/confirm', { body: confirmBody() });
    expect(bad.status).toBe(422);
    expect(bad.json.error).toMatch(/quantity/i);
    expect((await call('POST', 'intake/UP-404/confirm', { body: confirmBody() })).status).toBe(404);
  });

  it('the first thumbnail round already sees the confirmed canvas and the brand palette', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody() });
    expect(r.status).toBe(201);
    const prompt = await firstConceptPrompt(r.json.jobId);
    expect(prompt).toMatch(/JOB SETTINGS/);
    expect(prompt).toContain('1120 × 1120 px');
    expect(prompt).toContain('#FF6A1A, #1A1A2E');
  });

  it('the normal job form path is unchanged: no settings block in its first round', async () => {
    const r = await call('POST', 'jobs', { body: { templateId: 'static-emotes', styleId: 'chibi', ratio: 'Square', brief: 'Three chibi emotes.', text: '', reference: null, moreReferences: [] } });
    expect(r.status).toBe(201);
    const prompt = await firstConceptPrompt(r.json.job.id);
    expect(prompt).not.toMatch(/JOB SETTINGS/);
    expect((await jobById(r.json.job.id)).orchestration?.settings).toBeUndefined();
  });

  it('a job with no pictures is fine', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ references: [] }) });
    expect(r.status).toBe(201);
  });
});

describe('existing film / TV / game / anime characters go to the designer (owner rule 2026-12-05)', () => {
  const FAN_ART = 'Fan art of Godzilla as a tiny angry chibi emote.';
  const HANDMADE_MESSAGE = 'Existing character (fan art): your designer draws this one; Lumora keeps the brief, references and checks.';
  const form = (over: Record<string, unknown> = {}) => ({ templateId: 'static-emotes', styleId: 'chibi', ratio: 'Square', brief: FAN_ART, text: '', reference: null, moreReferences: [], ...over });
  async function listed(id: string): Promise<JobView> {
    const job = ((await call('GET', 'jobs')).json.jobs as JobView[]).find((j) => j.id === id);
    if (!job) throw new Error(`job ${id} not listed`);
    return job;
  }
  const noConcept = async (id: string) => {
    await new Promise((r) => setTimeout(r, 150));
    expect(conceptCalls.some((c) => c.jobId === id)).toBe(false);
  };

  it('a brief that names an existing character becomes a hand-made job: no concept, no agent', async () => {
    const r = await call('POST', 'jobs', { body: form() });
    expect(r.status).toBe(201);
    expect(r.json.job).toMatchObject({ handmade: 'strict', status: 'done', message: HANDMADE_MESSAGE });
    expect(r.json.job.orchestration).toBeUndefined();
    expect(r.json.job.skills.map((s: { name: string }) => s.name)).toEqual(['hand-made']);
    await noConcept(r.json.job.id);
  });

  it('the ticked box sends an original-looking brief to the designer too', async () => {
    const r = await call('POST', 'jobs', { body: form({ brief: 'Three chibi emotes of a red-haired demon princess.', existingCharacter: true }) });
    expect(r.status).toBe(201);
    expect(r.json.job).toMatchObject({ handmade: 'strict', message: HANDMADE_MESSAGE });
    await noConcept(r.json.job.id);
  });

  it('unticked (the client owns the character): the AI route, and the status records the designer’s choice', async () => {
    const r = await call('POST', 'jobs', { body: form({ existingCharacter: false }) });
    expect(r.status).toBe(201);
    const job = await listed(r.json.job.id);
    expect(job.handmade ?? null).toBeNull();
    expect(job.orchestration?.history.map((h) => h.reason).join(' ')).toMatch(/designer: client owns the character/);
    await firstConceptPrompt(r.json.job.id);
  });

  it('an original brief with no flag stays on the AI route with no note', async () => {
    const r = await call('POST', 'jobs', { body: form({ brief: 'Our mascot, a fox knight, as three chibi emotes.' }) });
    expect(r.status).toBe(201);
    const job = await listed(r.json.job.id);
    expect(job.orchestration?.history.map((h) => h.reason).join(' ')).not.toMatch(/client owns/);
  });

  it('a flag that is not true or false is refused', async () => {
    const r = await call('POST', 'jobs', { body: form({ existingCharacter: 'yes' }) });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/existing character/i);
  });

  it('intake confirm: UP-502 (fan art) goes to the designer when the flag is not sent or is ticked', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    for (const existingCharacter of [undefined, true]) {
      const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ existingCharacter }) });
      expect(r.status).toBe(201);
      const job = await listed(r.json.jobId);
      expect(job).toMatchObject({ handmade: 'strict', message: HANDMADE_MESSAGE });
      await noConcept(r.json.jobId);
    }
  });

  it('intake confirm passes the unticked flag: the AI route with the note', async () => {
    await writePacket('UP-502', up502(), up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ existingCharacter: false }) });
    expect(r.status).toBe(201);
    const job = await listed(r.json.jobId);
    expect(job.orchestration?.history.map((h) => h.reason).join(' ')).toMatch(/designer: client owns the character/);
    const bad = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ existingCharacter: 'no' as unknown as boolean }) });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/existing character/i);
  });

  it('intake confirm: an original order with the box ticked goes to the designer', async () => {
    const p = up502();
    p.brief = { ...p.brief, idea: 'Three emotes of our own mascot, a fox.', characterAndPose: 'Our mascot Foxy: happy, sad, hype.' };
    await writePacket('UP-502', p, up502Refs());
    const r = await call('POST', 'intake/UP-502/confirm', { body: confirmBody({ existingCharacter: true }) });
    expect(r.status).toBe(201);
    expect(await listed(r.json.jobId)).toMatchObject({ handmade: 'strict', message: HANDMADE_MESSAGE });
  });
});
