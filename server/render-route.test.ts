// @vitest-environment node
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodePng, encodePng } from './raster';
import { isLinePixel, partMasks, sampleLineArt } from './render-masks';
import { mockEngine } from './render-mock';
import { createRenderRoute, type RenderEngine } from './render-route';
import { CLIENT_LINE } from '../src/state/render-route';

describe('part masks (plain code, no AI)', () => {
  it('finds one mask per closed shape and leaves the background and the lines out', () => {
    const art = sampleLineArt(256);
    const parts = partMasks(art);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    for (const p of parts) {
      for (let i = 0; i < p.mask.length; i++) if (p.mask[i]) expect(isLinePixel(art, i)).toBe(false);
      expect(p.mask[0]).toBe(0); // the top-left corner is background
    }
  });
});

describe('mock render', () => {
  it('returns 3–4 versions that keep every line pixel exactly, plus a mock licence list', async () => {
    const art = sampleLineArt(200);
    const parts = partMasks(art);
    const out = await mockEngine.render({ lineArt: art, parts: parts.map((p, i) => ({ name: p.name, mask: p.mask, colour: i % 2 ? '#c0504d' : '#4f81bd' })), style: 'clean-anime-cel', count: 4 });
    expect(out.renders).toHaveLength(4);
    expect(out.licences).toMatchObject({ engine: 'mock', mock: true });
    for (const r of out.renders) {
      for (let i = 0; i < art.width * art.height; i++) {
        if (!isLinePixel(art, i)) continue;
        expect([r.data[i * 4], r.data[i * 4 + 1], r.data[i * 4 + 2]]).toEqual([art.data[i * 4], art.data[i * 4 + 1], art.data[i * 4 + 2]]);
      }
    }
    // the versions differ (different light)
    expect(Buffer.from(out.renders[0].data).equals(Buffer.from(out.renders[1].data))).toBe(false);
  });
});

/* ---------- HTTP flow ---------- */

let dir: string;
let server: http.Server | undefined;
let base: string;

async function start(engine: RenderEngine) {
  const route = createRenderRoute({ dir, engine });
  server = http.createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0];
    void route.handle(req, res, url.replace(/^\/api\/production\/route-b\//, '')).then((handled) => {
      if (!handled) { res.statusCode = 404; res.end('{}'); }
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/production/route-b`;
}

const post = (p: string, body?: unknown) => fetch(`${base}/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
const upload = (p: string, buf: Buffer) => fetch(`${base}/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buf });
const order = (over: Record<string, unknown> = {}) => ({
  order: 'F-7100', brief: 'An original fox knight, full body.', style: 'clean-anime-cel', existingCharacter: false, originalConfirmed: { confirmed: true, by: 'Designer A' },
  disclosure: { clientTold: true, toldAt: '2026-12-01', wording: CLIENT_LINE, clientChoice: 'ai-assist', reference: 'portal message 4411' }, ...over,
});
const LOG = { designer: 'Designer A', minutes: 30, areas: { face: 'painted', 'left-hand': 'painted', 'right-hand': 'painted', 'hair-edges': 'painted' }, layers: ['PO face'], notes: 'Repainted the face, both hands and the hair edges.' };

/** A designer-style paint-over: `share` of all pixels repainted (never a line pixel), lines kept. */
function repaint(png: Buffer, lineArt: Buffer, share = 0.1, dropLines = false): Buffer {
  const img = decodePng(png);
  const art = decodePng(lineArt);
  let left = Math.round(img.width * img.height * share);
  for (let i = 0; i < img.width * img.height; i++) {
    const line = isLinePixel(art, i);
    if (line && dropLines) { img.data.set([250, 250, 250, 255], i * 4); continue; }
    if (left > 0 && !line) { img.data.set([255, 0, 255, 255], i * 4); left--; }
  }
  return encodePng(img);
}

/** A designer-style rough: the drawing in soft grey pencil with stray marks. */
function roughOf(art: { width: number; height: number; data: Uint8Array }): Buffer {
  const img = { width: art.width, height: art.height, data: new Uint8Array(art.data) };
  for (let i = 0; i < img.width * img.height; i++) {
    if (isLinePixel(art, i)) img.data.set([90, 90, 95, 255], i * 4);
    else if (i % 97 === 0) img.data.set([200, 200, 205, 255], i * 4);
  }
  return encodePng(img);
}

/** The designer's fixes: new dark line pixels worth `share` of the existing lines, in the empty top-left corner. */
function addLines(png: Buffer, share: number): Buffer {
  const img = decodePng(png);
  let lines = 0;
  for (let i = 0; i < img.width * img.height; i++) if (isLinePixel(img, i)) lines++;
  let left = Math.max(1, Math.ceil(lines * share));
  for (let y = 2; y < img.height && left > 0; y++) {
    for (let x = 2; x < 30 && left > 0; x++) {
      const i = y * img.width + x;
      if (!isLinePixel(img, i)) { img.data.set([0, 0, 0, 255], i * 4); left--; }
    }
  }
  return encodePng(img);
}

/** A stand-in AI concept: a soft colour gradient. */
function gradient(size: number) {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set([(i % size) % 256, 120, Math.floor(i / size) % 256, 255], i * 4);
  return { width: size, height: size, data };
}

/** A greyscale copy (a desaturated AI render). */
function grey(png: Buffer): Buffer {
  const img = decodePng(png);
  for (let i = 0; i < img.width * img.height; i++) {
    const o = i * 4;
    const l = Math.round(0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2]);
    img.data.set([l, l, l, 255], o);
  }
  return encodePng(img);
}

/** A pretend real engine (the mock's pictures with a full licence list) for the delivery happy path. */
const fakeReal: RenderEngine = {
  name: 'test-engine', mock: false,
  cleanup: mockEngine.cleanup,
  render: async (input) => ({ ...(await mockEngine.render(input)), licences: { engine: 'test-engine', mock: false, models: [{ name: 'SDXL base 1.0', licence: 'CreativeML Open RAIL++-M', url: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0', checked: '2026-12-08', commercialUse: true, file: 'sd_xl_base_1.0.safetensors' }] } }),
};

async function walkToApproved(): Promise<string> {
  const made = await (await post('jobs', order())).json();
  const id = made.job.id as string;
  const art = encodePng(sampleLineArt(160));
  const up = await (await upload(`jobs/${id}/line-art?source=L1`, art)).json();
  await post(`jobs/${id}/line-art/approve`, { sha256: up.job.lineArt.sha256, by: 'Designer A' });
  expect((await post(`jobs/${id}/render`)).status).toBe(200);
  await post(`jobs/${id}/pick`, { index: 0, by: 'Designer A' });
  const job = (await (await fetch(`${base}/jobs/${id}`)).json()).job;
  const picked = Buffer.from(await (await fetch(`${base}/jobs/${id}/files/${job.rounds[0].renders[0].file}`)).arrayBuffer());
  await upload(`jobs/${id}/paint-over`, repaint(picked, art));
  const log = await post(`jobs/${id}/paint-over/log`, LOG);
  expect(log.status).toBe(200);
  expect((await post(`jobs/${id}/approve`, { by: 'Designer A' })).status).toBe(200);
  return id;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'route-b-'));
});
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  await fs.rm(dir, { recursive: true, force: true });
});

describe('route-b HTTP', () => {
  it('refuses a fan-art order and an order whose client was not told', async () => {
    await start(mockEngine);
    const fan = await post('jobs', order({ existingCharacter: true }));
    expect(fan.status).toBe(422);
    expect(await fan.json()).toMatchObject({ code: 'fan-art' });
    const notTold = await post('jobs', order({ disclosure: { clientTold: false, toldAt: '2026-12-01', wording: CLIENT_LINE, clientChoice: 'ai-assist', reference: 'portal message 4411' } }));
    expect(notTold.status).toBe(422);
    expect(await notTold.json()).toMatchObject({ code: 'not-told' });
    const unconfirmed = await post('jobs', order({ originalConfirmed: undefined }));
    expect(await unconfirmed.json()).toMatchObject({ code: 'not-confirmed' });
    const pfp = await post('jobs', order({ brief: 'Naruto PFP' }));
    expect(await pfp.json()).toMatchObject({ code: 'fan-art' });
    expect(await fs.readdir(path.join(dir, 'route-b')).catch(() => [])).toEqual([]); // nothing stored
  });

  it('mock run: lock → 4 renders + licence list → pick → logged paint-over → final; delivery is blocked as a mock', async () => {
    await start(mockEngine);
    const made = await (await post('jobs', order())).json();
    const id = made.job.id as string;
    expect((await post(`jobs/${id}/render`)).status).toBe(409); // nothing before the lock
    const sample = await (await post(`jobs/${id}/line-art/sample`)).json();
    const sha = sample.job.lineArt.sha256 as string;
    expect((await post(`jobs/${id}/render`)).status).toBe(409);
    const locked = await (await post(`jobs/${id}/line-art/approve`, { sha256: sha, by: 'Designer A' })).json();
    expect(locked.job.stage).toBe('render');
    expect(locked.parts.length).toBeGreaterThan(0);
    const rendered = await (await post(`jobs/${id}/render`)).json();
    expect(rendered.job.rounds[0].renders).toHaveLength(4);
    const png = await fetch(`${base}/jobs/${id}/files/${rendered.job.rounds[0].renders[2].file}`);
    await png.arrayBuffer();
    expect(png.headers.get('content-type')).toBe('image/png');
    const lic = await (await fetch(`${base}/jobs/${id}/files/licences-r1.json`)).json();
    expect(lic).toMatchObject({ engine: 'mock', mock: true });
    expect((await post(`jobs/${id}/pick`, { index: 3, by: 'Designer A' })).status).toBe(200);
    // the log needs the paint-over picture first
    expect((await post(`jobs/${id}/paint-over/log`, LOG)).status).toBe(409);
    const picked = Buffer.from(await (await fetch(`${base}/jobs/${id}/files/${rendered.job.rounds[0].renders[3].file}`)).arrayBuffer());
    const lineArt = Buffer.from(await (await fetch(`${base}/jobs/${id}/files/line-art.png`)).arrayBuffer());
    expect((await upload(`jobs/${id}/paint-over`, Buffer.from('not a png'))).status).toBe(400);
    // a one-pixel touch-up is not a paint-over
    const token = decodePng(picked);
    token.data[4] = 7;
    await upload(`jobs/${id}/paint-over`, encodePng(token));
    const refused = await post(`jobs/${id}/paint-over/log`, LOG);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatch(/Too little was repainted/);
    // a repaint that paints out the locked lines is refused
    await upload(`jobs/${id}/paint-over`, repaint(picked, lineArt, 0.1, true));
    expect((await (await post(`jobs/${id}/paint-over/log`, LOG)).json()).error).toMatch(/line art is missing/);
    // the unchanged render itself is refused
    await upload(`jobs/${id}/paint-over`, picked);
    expect((await post(`jobs/${id}/paint-over/log`, LOG)).status).toBe(409);
    expect((await upload(`jobs/${id}/paint-over`, repaint(picked, lineArt))).status).toBe(200);
    const logged = await (await post(`jobs/${id}/paint-over/log`, { ...LOG, minutes: 25, layers: ['PO face', 'PO hair'] })).json();
    expect(logged.job.contribution.minutes).toBe(25);
    expect(logged.job.contribution.changedShare).toBeGreaterThanOrEqual(0.09);
    expect(logged.job.contribution.lineSurvival).toBe(1);
    const log = await (await fetch(`${base}/jobs/${id}/files/human-contribution.json`)).json();
    expect(log).toMatchObject({ designer: 'Designer A', layers: ['PO face', 'PO hair'], notes: LOG.notes });
    await post(`jobs/${id}/approve`, { by: 'Designer A' });
    const deliver = await post(`jobs/${id}/deliver`);
    expect(deliver.status).toBe(409);
    expect(await deliver.json()).toMatchObject({ code: 'mock-render' });
  });

  it('refuses to render when the locked line-art file was changed on disk', async () => {
    await start(mockEngine);
    const id = (await (await post('jobs', order())).json()).job.id as string;
    const sample = await (await post(`jobs/${id}/line-art/sample`)).json();
    await post(`jobs/${id}/line-art/approve`, { sha256: sample.job.lineArt.sha256, by: 'Designer A' });
    await fs.writeFile(path.join(dir, 'route-b', id, 'line-art.png'), encodePng(sampleLineArt(100)));
    const r = await post(`jobs/${id}/render`);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/changed/);
  });

  it('delivers a fully gated real-engine job with the AI-assist note, licence list and contribution log', async () => {
    await start(fakeReal);
    const id = await walkToApproved();
    const r = await post(`jobs/${id}/deliver`);
    expect(r.status).toBe(200);
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'route-b', id, 'delivery', 'manifest.json'), 'utf8'));
    expect(manifest.note).toMatch(/AI-assisted/);
    expect(manifest.files).toEqual(expect.arrayContaining(['paint-over.png', 'human-contribution.json', 'licences-r1.json', 'line-art.png']));
  });

  it('blocks delivery when the order-time disclosure record is gone from the job file', async () => {
    await start(fakeReal);
    const id = await walkToApproved();
    const file = path.join(dir, 'route-b', id, 'job.json');
    const job = JSON.parse(await fs.readFile(file, 'utf8'));
    delete job.disclosure.reference;
    await fs.writeFile(file, JSON.stringify(job));
    const r = await post(`jobs/${id}/deliver`);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'not-told' });
  });

  it('blocks delivery when the brief turns out to be fan art', async () => {
    await start(fakeReal);
    const id = await walkToApproved();
    const file = path.join(dir, 'route-b', id, 'job.json');
    const job = JSON.parse(await fs.readFile(file, 'utf8'));
    delete job.originalCheck;
    await fs.writeFile(file, JSON.stringify(job));
    const r = await post(`jobs/${id}/deliver`);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'fan-art' });
  });

  it('L4: designer rough → mock AI cleanup → designer-fixed final line (measured) → approve; three fingerprints logged', async () => {
    await start(mockEngine);
    const id = (await (await post('jobs', order())).json()).job.id as string;
    expect((await post(`jobs/${id}/rough/cleanup`)).status).toBe(409); // no rough yet
    const rough = await (await upload(`jobs/${id}/rough`, roughOf(sampleLineArt(160)))).json();
    expect(rough.job.rough.sha256).toMatch(/^[0-9a-f]{64}$/);
    const cleaned = await (await post(`jobs/${id}/rough/cleanup`)).json();
    expect(cleaned.job.cleanup).toMatchObject({ engine: 'mock', mock: true });
    const cleanup = Buffer.from(await (await fetch(`${base}/jobs/${id}/files/cleanup.png`)).arrayBuffer());
    // the AI cleanup itself, or a few touched pixels, is not the designer's line
    const same = await upload(`jobs/${id}/line-art?source=L4`, cleanup);
    expect(same.status).toBe(409);
    expect((await upload(`jobs/${id}/line-art?source=L4`, addLines(cleanup, 0.002))).status).toBe(409);
    const fixed = await (await upload(`jobs/${id}/line-art?source=L4`, addLines(cleanup, 0.15))).json();
    expect(fixed.job.lineArt.source).toBe('L4');
    expect(fixed.job.lineArt.fixShare).toBeGreaterThanOrEqual(0.1);
    const locked = await (await post(`jobs/${id}/line-art/approve`, { sha256: fixed.job.lineArt.sha256, by: 'Designer A' })).json();
    expect(locked.job.stage).toBe('render');
    const log = await (await fetch(`${base}/jobs/${id}/files/line-art-log.json`)).json();
    expect(log).toMatchObject({
      source: 'L4', approvedBy: 'Designer A',
      rough: { file: 'rough.png', sha256: rough.job.rough.sha256 }, cleanup: { file: 'cleanup.png', sha256: cleaned.job.cleanup.sha256, mock: true },
      final: { file: 'line-art.png', sha256: fixed.job.lineArt.sha256 },
    });
    expect(log.fixShare).toBe(fixed.job.lineArt.fixShare);
    expect((await post(`jobs/${id}/render`)).status).toBe(200);
  });

  it('L4: a rough that matches a stored AI render or concept file blocks the route', async () => {
    await start(mockEngine);
    const first = (await (await post('jobs', order())).json()).job.id as string;
    const sample = await (await post(`jobs/${first}/line-art/sample`)).json();
    await post(`jobs/${first}/line-art/approve`, { sha256: sample.job.lineArt.sha256, by: 'Designer A' });
    const rendered = await (await post(`jobs/${first}/render`)).json();
    const render = Buffer.from(await (await fetch(`${base}/jobs/${first}/files/${rendered.job.rounds[0].renders[1].file}`)).arrayBuffer());
    const id = (await (await post('jobs', order({ order: 'F-7101' }))).json()).job.id as string;
    for (const copy of [render, grey(render)]) {
      const r = await upload(`jobs/${id}/rough`, copy);
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ code: 'rough-is-ai' });
    }
    // an AI concept from the main production flow (<jobs>/<id>/concepts/reference_only/)
    const concept = encodePng(gradient(200));
    await fs.mkdir(path.join(dir, 'abc123def456', 'concepts', 'reference_only'), { recursive: true });
    await fs.writeFile(path.join(dir, 'abc123def456', 'concepts', 'reference_only', 'concept-v1.png'), concept);
    expect(await (await upload(`jobs/${id}/rough`, concept)).json()).toMatchObject({ code: 'rough-is-ai' });
    const job = (await (await fetch(`${base}/jobs/${id}`)).json()).job;
    expect(job.rough).toBeUndefined();
    expect(job.history.filter((h: { event: string }) => /Rough refused/.test(h.event))).toHaveLength(3);
    // the designer's own rough still goes through
    expect((await upload(`jobs/${id}/rough`, roughOf(sampleLineArt(160)))).status).toBe(200);
  });

  it('the sample drawing is only for the mock engine; files outside the job are never served', async () => {
    await start(fakeReal);
    const id = (await (await post('jobs', order())).json()).job.id as string;
    expect((await post(`jobs/${id}/line-art/sample`)).status).toBe(409);
    expect((await fetch(`${base}/jobs/${id}/files/..%2F..%2Fsecret.txt`)).status).toBe(404);
    expect((await fetch(`${base}/jobs/${id}/files/job.json`)).status).toBe(404);
  });
});
