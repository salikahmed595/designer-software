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
  order: 'F-7100', brief: 'An original fox knight, full body.', style: 'clean-anime-cel', existingCharacter: false,
  disclosure: { clientTold: true, toldAt: '2026-12-01', wording: CLIENT_LINE, clientChoice: 'ai-assist' }, ...over,
});

/** A pretend real engine (the mock's pictures with a full licence list) for the delivery happy path. */
const fakeReal: RenderEngine = {
  name: 'test-engine', mock: false,
  render: async (input) => ({ ...(await mockEngine.render(input)), licences: { engine: 'test-engine', mock: false, models: [{ name: 'SDXL base 1.0', licence: 'CreativeML Open RAIL++-M', url: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0', checked: '2026-12-08', commercialUse: true }] } }),
};

async function walkToApproved(): Promise<string> {
  const made = await (await post('jobs', order())).json();
  const id = made.job.id as string;
  const art = encodePng(sampleLineArt(160));
  const up = await (await upload(`jobs/${id}/line-art?source=L1`, art)).json();
  await post(`jobs/${id}/line-art/approve`, { sha256: up.job.lineArt.sha256, by: 'Designer A' });
  expect((await post(`jobs/${id}/render`)).status).toBe(200);
  await post(`jobs/${id}/pick`, { index: 0, by: 'Designer A' });
  const painted = decodePng(art);
  painted.data[0] = 1; // the designer changed something
  await upload(`jobs/${id}/paint-over`, encodePng(painted));
  const log = await post(`jobs/${id}/paint-over/log`, { designer: 'Designer A', minutes: 30, areas: { face: 'painted', 'left-hand': 'painted', 'right-hand': 'painted', 'hair-edges': 'painted' }, layers: ['PO face'] });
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
    const notTold = await post('jobs', order({ disclosure: { clientTold: false, toldAt: '2026-12-01', wording: CLIENT_LINE, clientChoice: 'ai-assist' } }));
    expect(notTold.status).toBe(422);
    expect(await notTold.json()).toMatchObject({ code: 'not-told' });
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
    expect(png.headers.get('content-type')).toBe('image/png');
    const lic = await (await fetch(`${base}/jobs/${id}/files/licences-r1.json`)).json();
    expect(lic).toMatchObject({ engine: 'mock', mock: true });
    expect((await post(`jobs/${id}/pick`, { index: 3, by: 'Designer A' })).status).toBe(200);
    // the log needs the paint-over picture first
    expect((await post(`jobs/${id}/paint-over/log`, { designer: 'A', minutes: 5, areas: {}, layers: ['x'] })).status).toBe(409);
    const before = Buffer.from(await png.arrayBuffer());
    expect((await upload(`jobs/${id}/paint-over`, Buffer.from('not a png'))).status).toBe(400);
    const painted = decodePng(before);
    painted.data[4] = 7;
    expect((await upload(`jobs/${id}/paint-over`, encodePng(painted))).status).toBe(200);
    const logged = await (await post(`jobs/${id}/paint-over/log`, { designer: 'Designer A', minutes: 25, areas: { face: 'painted', 'left-hand': 'painted', 'right-hand': 'not-shown', 'hair-edges': 'painted' }, layers: ['PO face', 'PO hair'] })).json();
    expect(logged.job.contribution.minutes).toBe(25);
    const log = await (await fetch(`${base}/jobs/${id}/files/human-contribution.json`)).json();
    expect(log).toMatchObject({ designer: 'Designer A', layers: ['PO face', 'PO hair'] });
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
    delete job.disclosure;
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
    job.existingCharacter = true;
    await fs.writeFile(file, JSON.stringify(job));
    const r = await post(`jobs/${id}/deliver`);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'fan-art' });
  });

  it('the sample drawing is only for the mock engine; files outside the job are never served', async () => {
    await start(fakeReal);
    const id = (await (await post('jobs', order())).json()).job.id as string;
    expect((await post(`jobs/${id}/line-art/sample`)).status).toBe(409);
    expect((await fetch(`${base}/jobs/${id}/files/..%2F..%2Fsecret.txt`)).status).toBe(404);
    expect((await fetch(`${base}/jobs/${id}/files/job.json`)).status).toBe(404);
  });
});
