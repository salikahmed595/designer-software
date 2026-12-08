/**
 * The AI-render route on the local bridge (plan docs/ai-render-route-plan-2026-12-08.md §(d4)). Mounted by plugin.ts under
 * /api/production/route-b/ (behind the same local-only gate as every /api call). The rules live in
 * src/state/render-route.ts; this file stores jobs and files and calls the render engine (the mock for now).
 *
 *   GET  jobs                                  the route's jobs + which engine runs
 *   POST jobs                     {order, brief, style, existingCharacter, disclosure}   Gate 0 (422 + code when blocked)
 *   GET  jobs/:id                              one job + its parts
 *   POST jobs/:id/line-art?source=L1|L2|L3|L4  PNG body (application/octet-stream): the human line art (L4: the designer-fixed cleanup)
 *   POST jobs/:id/rough                        L4: PNG body, the designer's rough (refused when it matches a stored AI render or concept)
 *   POST jobs/:id/rough/cleanup                L4: the AI cleanup of the rough (mock for now)
 *   POST jobs/:id/line-art/sample              mock engine only: a demo drawing in place of a designer's file
 *   POST jobs/:id/line-art/approve {sha256, by}  Gate 2: lock that exact file, make the part masks
 *   POST jobs/:id/render          {palette?}   the render step: 3–4 versions + a licence list (refused unless locked and unchanged)
 *   POST jobs/:id/pick            {index, by}  Gate 3
 *   POST jobs/:id/reject          {feedback, by}  Gate 3: reject all (two retries, then hand colouring)
 *   POST jobs/:id/paint-over                   PNG body: the designer's painted-over picture
 *   POST jobs/:id/paint-over/log  {designer, minutes, areas, layers}  the human contribution log
 *   POST jobs/:id/approve         {by}         Gate 4
 *   POST jobs/:id/deliver                      the delivery pack (409 + code when blocked)
 *   GET  jobs/:id/files/<name>                 a picture or JSON of the job (fixed names only)
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { streamFile, writeJsonAtomic } from './jobs-http';
import { decodePng, encodePng } from './raster';
import { isLinePixel, maskToRgba, partMasks, sampleLineArt } from './render-masks';
import type { RenderEngine } from './render-mock';
import {
  LINE_ART_SOURCES, MAX_RENDERS, approveFinal, canDeliver, checkIntake, deliveryNote, lockLineArt, newRouteJob, pickRender, recordCleanup, recordContribution,
  recordLineArt, recordRough, recordRound, rejectRound, renderRefusal, type IntakeInput, type LineArtSource, type RouteJob, type Step,
} from '../src/state/render-route';
import type { Rgba } from '../src/state/sellable';

export type { RenderEngine } from './render-mock';

export const MAX_PNG_BYTES = 20 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024;
const MIN_SIDE = 64;
const MAX_SIDE = 4096;
const ID_RE = /^rb-[a-z0-9]{6,24}$/;
const FILE_RE = /^(?:rough\.png|cleanup\.png|cleanup-licences\.json|line-art-log\.json|line-art\.png|paint-over\.png|human-contribution\.json|licences-r\d{1,2}\.json|masks\/part-\d{1,2}\.png|renders\/r\d{1,2}-\d\.png|delivery\/(?:manifest\.json|ai-assist-note\.txt))$/;
/** Flat colours per part when the designer gives none (one palette per style family). */
const DEFAULT_PALETTE = ['#f2c9a5', '#5b6fb3', '#c75a4a', '#e8d27a', '#6fae8f', '#8a6bb0', '#d98f4e', '#9fb7c9'];

/** Share of pixels that differ by more than 8 of 255 in any channel (sizes must match; a size mismatch counts as all changed). */
export function changedShare(a: Rgba, b: Rgba): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  const n = a.width * a.height;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (Math.abs(a.data[o] - b.data[o]) > 8 || Math.abs(a.data[o + 1] - b.data[o + 1]) > 8 || Math.abs(a.data[o + 2] - b.data[o + 2]) > 8 || Math.abs(a.data[o + 3] - b.data[o + 3]) > 8) changed++;
  }
  return changed / n;
}

/** Share of the line art's line pixels that are still line pixels in `img`. */
export function lineSurvival(lineArt: Rgba, img: Rgba): number {
  if (lineArt.width !== img.width || lineArt.height !== img.height) return 0;
  let lines = 0;
  let kept = 0;
  for (let i = 0; i < lineArt.width * lineArt.height; i++) {
    if (!isLinePixel(lineArt, i)) continue;
    lines++;
    if (isLinePixel(img, i)) kept++;
  }
  return lines === 0 ? 0 : kept / lines;
}

/**
 * L4: share of line pixels that differ between two line drawings (line in one and not the other), out of all pixels
 * that are line in either. A size mismatch counts as all changed.
 */
export function lineChangedShare(a: Rgba, b: Rgba): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let either = 0;
  let differ = 0;
  for (let i = 0; i < a.width * a.height; i++) {
    const la = isLinePixel(a, i);
    const lb = isLinePixel(b, i);
    if (la || lb) either++;
    if (la !== lb) differ++;
  }
  return either === 0 ? 0 : differ / either;
}

const PRINT = 32;
/** A 32 × 32 brightness thumbnail (on white paper): the same picture resized or turned grey keeps nearly the same print. */
export function picturePrint(img: Rgba): Float32Array {
  const out = new Float32Array(PRINT * PRINT);
  const count = new Float32Array(PRINT * PRINT);
  for (let y = 0; y < img.height; y++) {
    const py = Math.min(PRINT - 1, Math.floor((y * PRINT) / img.height));
    for (let x = 0; x < img.width; x++) {
      const o = (y * img.width + x) * 4;
      const a = img.data[o + 3] / 255;
      const l = (0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2]) * a + 255 * (1 - a);
      const k = py * PRINT + Math.min(PRINT - 1, Math.floor((x * PRINT) / img.width));
      out[k] += l;
      count[k]++;
    }
  }
  for (let k = 0; k < out.length; k++) out[k] = count[k] ? out[k] / count[k] : 255;
  return out;
}
/** Two prints this close (mean brightness gap of at most 6 of 255) are the same picture. */
export const SAME_PICTURE_GAP = 6;
export function samePicture(a: Float32Array, b: Float32Array): boolean {
  let sum = 0;
  for (let k = 0; k < a.length; k++) sum += Math.abs(a[k] - b[k]);
  return sum / a.length <= SAME_PICTURE_GAP;
}

export interface PartInfo { name: string; file: string; pixels: number; colour: string }

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

const sha256 = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex');
const nowIso = () => new Date().toISOString();

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new HttpError(413, 'That file is too big.');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  const raw = (await readBody(req, MAX_JSON_BYTES)).toString('utf8');
  try {
    const v = raw.trim() ? JSON.parse(raw) : {};
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch { /* fall through */ }
  throw new HttpError(400, 'That request could not be read.');
}

/** A PNG upload: octet-stream only (other websites can't send it without asking first), checked from its real bytes. */
async function readPng(req: IncomingMessage): Promise<{ buf: Buffer; img: Rgba }> {
  if (req.headers['content-type'] !== 'application/octet-stream') throw new HttpError(415, 'Send the PNG file itself.');
  const buf = await readBody(req, MAX_PNG_BYTES);
  let img: Rgba;
  try {
    img = decodePng(buf);
  } catch {
    throw new HttpError(400, 'That is not a PNG picture Lumora can read. Export a PNG and try again.');
  }
  if (img.width < MIN_SIDE || img.height < MIN_SIDE || img.width > MAX_SIDE || img.height > MAX_SIDE) {
    throw new HttpError(400, `The picture must be between ${MIN_SIDE} and ${MAX_SIDE} pixels on each side.`);
  }
  return { buf, img };
}

const unwrap = (s: Step): RouteJob => {
  if (!s.ok) throw new HttpError(409, s.error);
  return s.job;
};

export function createRenderRoute(opts: { dir: string; engine: RenderEngine; now?: () => string }) {
  const root = path.join(opts.dir, 'route-b');
  const engine = opts.engine;
  const now = opts.now ?? nowIso;
  const chains = new Map<string, Promise<unknown>>();

  /** One change at a time per job. */
  function serial<T>(id: string, work: () => Promise<T>): Promise<T> {
    const prev = chains.get(id) ?? Promise.resolve();
    const next = prev.then(work, work);
    chains.set(id, next.catch(() => undefined));
    return next;
  }

  const jobDir = (id: string) => path.join(root, id);
  async function load(id: string): Promise<RouteJob> {
    if (!ID_RE.test(id)) throw new HttpError(404, 'That job is not there.');
    try {
      return JSON.parse(await fs.readFile(path.join(jobDir(id), 'job.json'), 'utf8')) as RouteJob;
    } catch {
      throw new HttpError(404, 'That job is not there.');
    }
  }
  const save = (job: RouteJob) => writeJsonAtomic(path.join(jobDir(job.id), 'job.json'), job);
  async function parts(id: string): Promise<PartInfo[]> {
    try {
      return JSON.parse(await fs.readFile(path.join(jobDir(id), 'parts.json'), 'utf8')) as PartInfo[];
    } catch {
      return [];
    }
  }
  const fileSha = async (id: string, name: string) => fs.readFile(path.join(jobDir(id), name)).then(sha256, () => null);

  async function list(): Promise<RouteJob[]> {
    const names = await fs.readdir(root).catch(() => [] as string[]);
    const jobs = await Promise.all(names.filter((n) => ID_RE.test(n)).map((n) => load(n).catch(() => null)));
    return jobs.filter((j): j is RouteJob => j !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
  }

  /** Every stored AI picture: route-b renders and cleanups, and the main flow's concepts (<jobs>/<id>/concepts/reference_only/). */
  async function storedAiPictures(): Promise<Array<{ file: string; label: string }>> {
    const out: Array<{ file: string; label: string }> = [];
    const dirs = async (d: string) => (await fs.readdir(d, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);
    const pngs = async (d: string) => (await fs.readdir(d).catch(() => [] as string[])).filter((n) => n.endsWith('.png')).map((n) => path.join(d, n));
    for (const id of (await dirs(root)).filter((n) => ID_RE.test(n))) {
      for (const f of await pngs(path.join(root, id, 'renders'))) out.push({ file: f, label: `an AI colour render of route job ${id}` });
      out.push({ file: path.join(root, id, 'cleanup.png'), label: `the AI line cleanup of route job ${id}` });
    }
    for (const id of (await dirs(opts.dir)).filter((n) => n !== 'route-b')) {
      const c = path.join(opts.dir, id, 'concepts', 'reference_only');
      for (const f of await pngs(c)) out.push({ file: f, label: `an AI concept of job ${id}` });
      for (const sub of await dirs(c)) for (const f of await pngs(path.join(c, sub))) out.push({ file: f, label: `an AI concept part of job ${id}` });
    }
    return out.slice(0, 5000);
  }
  const prints = new Map<string, { key: string; sha: string; print: Float32Array }>();
  /** Null, or which stored AI picture the rough is (the same file, or the same picture resized or turned grey). */
  async function matchStored(buf: Buffer, img: Rgba): Promise<string | null> {
    const sha = sha256(buf);
    const mine = picturePrint(img);
    for (const { file, label } of await storedAiPictures()) {
      const st = await fs.stat(file).catch(() => null);
      if (!st) continue;
      const key = `${st.size}:${st.mtimeMs}`;
      let p = prints.get(file);
      if (!p || p.key !== key) {
        const bytes = await fs.readFile(file).catch(() => null);
        if (!bytes) continue;
        let print: Float32Array;
        try { print = picturePrint(decodePng(bytes)); } catch { continue; }
        p = { key, sha: sha256(bytes), print };
        prints.set(file, p);
      }
      if (p.sha === sha || samePicture(p.print, mine)) return label;
    }
    return null;
  }

  async function setRough(job: RouteJob, buf: Buffer, img: Rgba): Promise<RouteJob> {
    const match = await matchStored(buf, img);
    const step = recordRough(job, { sha256: sha256(buf), width: img.width, height: img.height, matchesStored: match }, now());
    if (!step.ok) {
      if (match) {
        await save({ ...job, history: [...job.history, { at: now(), event: `Rough refused: it matches ${match}.` }] });
        throw new HttpError(409, step.error, 'rough-is-ai');
      }
      throw new HttpError(409, step.error);
    }
    const dir = jobDir(job.id);
    await fs.writeFile(path.join(dir, 'rough.png'), buf);
    await fs.rm(path.join(dir, 'cleanup.png'), { force: true });
    await fs.rm(path.join(dir, 'cleanup-licences.json'), { force: true });
    if (job.lineArt?.source === 'L4') await fs.rm(path.join(dir, 'line-art.png'), { force: true });
    await save(step.job);
    return step.job;
  }

  async function cleanupRough(job: RouteJob): Promise<RouteJob> {
    if (!job.rough || (await fileSha(job.id, 'rough.png')) !== job.rough.sha256) throw new HttpError(409, 'Upload the designer’s rough first.');
    const dir = jobDir(job.id);
    let out;
    try {
      out = await engine.cleanup(decodePng(await fs.readFile(path.join(dir, 'rough.png'))));
    } catch (e) {
      throw new HttpError(503, e instanceof Error ? e.message : 'The line cleanup failed.');
    }
    const buf = encodePng(out.image);
    const next = unwrap(recordCleanup(job, { sha256: sha256(buf), engine: engine.name, mock: engine.mock, licences: out.licences }, now()));
    await fs.writeFile(path.join(dir, 'cleanup.png'), buf);
    await writeJsonAtomic(path.join(dir, 'cleanup-licences.json'), out.licences);
    if (job.lineArt?.source === 'L4') await fs.rm(path.join(dir, 'line-art.png'), { force: true });
    await save(next);
    return next;
  }

  async function setLineArt(job: RouteJob, buf: Buffer, img: Rgba, source: LineArtSource): Promise<RouteJob> {
    let fixShare: number | undefined;
    if (source === 'L4') {
      if (!job.cleanup || (await fileSha(job.id, 'cleanup.png')) !== job.cleanup.sha256) throw new HttpError(409, 'Make the AI cleanup of the rough first.');
      const cleanup = decodePng(await fs.readFile(path.join(jobDir(job.id), 'cleanup.png')));
      if (img.width !== cleanup.width || img.height !== cleanup.height) throw new HttpError(400, `The fixed line must be the same size as the cleanup (${cleanup.width} × ${cleanup.height}).`);
      fixShare = lineChangedShare(cleanup, img); // measured from the files, never taken from the request
    }
    const next = unwrap(recordLineArt(job, { sha256: sha256(buf), source, width: img.width, height: img.height, fixShare }, now()));
    await fs.mkdir(jobDir(job.id), { recursive: true });
    await fs.writeFile(path.join(jobDir(job.id), 'line-art.png'), buf);
    await save(next);
    return next;
  }

  async function lock(job: RouteJob, body: Record<string, unknown>): Promise<RouteJob> {
    const onDisk = await fileSha(job.id, 'line-art.png');
    if (onDisk !== job.lineArt?.sha256) throw new HttpError(409, 'The line-art file on this PC is not the one uploaded. Upload it again.');
    const next = unwrap(lockLineArt(job, { sha256: String(body.sha256 ?? ''), by: String(body.by ?? '') }, now()));
    const img = decodePng(await fs.readFile(path.join(jobDir(job.id), 'line-art.png')));
    const found = partMasks(img);
    if (found.length === 0) throw new HttpError(409, 'No closed shapes were found in the line art, so there is nothing to colour. Close the outlines and upload again.');
    await fs.mkdir(path.join(jobDir(job.id), 'masks'), { recursive: true });
    const info: PartInfo[] = [];
    for (const [k, p] of found.entries()) {
      const file = `masks/${p.name}.png`;
      await fs.writeFile(path.join(jobDir(job.id), file), encodePng(maskToRgba(p.mask, img.width, img.height)));
      info.push({ name: p.name, file, pixels: p.pixels, colour: DEFAULT_PALETTE[k % DEFAULT_PALETTE.length] });
    }
    await writeJsonAtomic(path.join(jobDir(job.id), 'parts.json'), info);
    if (next.lineArt?.source === 'L4') {
      const [roughSha, cleanupSha] = await Promise.all([fileSha(job.id, 'rough.png'), fileSha(job.id, 'cleanup.png')]);
      if (roughSha !== next.rough?.sha256 || cleanupSha !== next.cleanup?.sha256) throw new HttpError(409, 'The rough or the AI cleanup file changed. Upload them again.');
      await writeJsonAtomic(path.join(jobDir(job.id), 'line-art-log.json'), {
        order: job.order, source: 'L4', approvedBy: next.lock!.by, at: next.lock!.at,
        rough: { file: 'rough.png', sha256: next.rough!.sha256, at: next.rough!.at },
        cleanup: { file: 'cleanup.png', sha256: next.cleanup!.sha256, engine: next.cleanup!.engine, mock: next.cleanup!.mock, at: next.cleanup!.at },
        final: { file: 'line-art.png', sha256: next.lineArt.sha256, at: next.lineArt.at },
        fixShare: next.lineArt.fixShare,
      });
    }
    await save(next);
    return next;
  }

  async function render(job: RouteJob, body: Record<string, unknown>): Promise<RouteJob> {
    const refusal = renderRefusal(job, await fileSha(job.id, 'line-art.png'));
    if (refusal) throw new HttpError(409, refusal);
    const dir = jobDir(job.id);
    const lineArt = decodePng(await fs.readFile(path.join(dir, 'line-art.png')));
    const palette = (body.palette && typeof body.palette === 'object' ? body.palette : {}) as Record<string, unknown>;
    const info = (await parts(job.id)).map((p) => ({ ...p, colour: typeof palette[p.name] === 'string' && /^#[0-9a-f]{6}$/i.test(palette[p.name] as string) ? (palette[p.name] as string) : p.colour }));
    const masks = await Promise.all(info.map(async (p) => {
      const m = decodePng(await fs.readFile(path.join(dir, p.file)));
      const mask = new Uint8Array(m.width * m.height);
      for (let i = 0; i < mask.length; i++) mask[i] = m.data[i * 4 + 3] > 127 ? 1 : 0;
      return { name: p.name, mask, colour: p.colour };
    }));
    let out;
    try {
      out = await engine.render({ lineArt, parts: masks, style: job.style, count: MAX_RENDERS });
    } catch (e) {
      throw new HttpError(503, e instanceof Error ? e.message : 'The render engine failed.');
    }
    const n = job.rounds.length + 1;
    await fs.mkdir(path.join(dir, 'renders'), { recursive: true });
    const files = [];
    for (const [v, img] of out.renders.entries()) {
      const buf = encodePng(img);
      const file = `renders/r${n}-${v + 1}.png`;
      await fs.writeFile(path.join(dir, file), buf);
      files.push({ file, sha256: sha256(buf) });
    }
    await writeJsonAtomic(path.join(dir, `licences-r${n}.json`), out.licences);
    await writeJsonAtomic(path.join(dir, 'parts.json'), info);
    const next = unwrap(recordRound(job, { engine: engine.name, mock: engine.mock, renders: files, licences: out.licences }, now()));
    await save(next);
    return next;
  }

  async function paintOver(job: RouteJob, buf: Buffer, img: Rgba): Promise<RouteJob> {
    if (job.stage !== 'paint-over') throw new HttpError(409, 'This job is not waiting for a paint-over.');
    if (job.lineArt && (img.width !== job.lineArt.width || img.height !== job.lineArt.height)) {
      throw new HttpError(400, `The paint-over must be the same size as the line art (${job.lineArt.width} × ${job.lineArt.height}).`);
    }
    await fs.writeFile(path.join(jobDir(job.id), 'paint-over.png'), buf);
    const next: RouteJob = { ...job, paintOver: { sha256: sha256(buf), at: now() }, history: [...job.history, { at: now(), event: 'Paint-over picture uploaded.' }] };
    await save(next);
    return next;
  }

  async function logPaintOver(job: RouteJob, body: Record<string, unknown>): Promise<RouteJob> {
    const onDisk = await fileSha(job.id, 'paint-over.png');
    if (!job.paintOver || onDisk !== job.paintOver.sha256) throw new HttpError(409, 'Upload the paint-over picture first.');
    // measured from the real files, never taken from the request
    const dir = jobDir(job.id);
    const read = async (f: string) => decodePng(await fs.readFile(path.join(dir, ...f.split('/'))));
    const beforeFile = job.handColour ? 'line-art.png' : job.rounds.find((r) => r.n === job.pick?.round)?.renders[job.pick?.index ?? -1]?.file;
    if (!beforeFile) throw new HttpError(409, 'Pick a render first.');
    const [after, before, lineArt] = await Promise.all([read('paint-over.png'), read(beforeFile), read('line-art.png')]);
    let closest: number | null = null;
    for (const r of job.rounds) for (const f of r.renders) closest = Math.min(closest ?? 1, changedShare(await read(f.file), after));
    const next = unwrap(recordContribution(job, {
      designer: String(body.designer ?? ''),
      minutes: Number(body.minutes),
      areas: (body.areas ?? {}) as never,
      layers: Array.isArray(body.layers) ? body.layers.map(String) : [],
      notes: typeof body.notes === 'string' ? body.notes : '',
      afterSha256: job.paintOver.sha256,
      changedShare: changedShare(before, after),
      lineSurvival: lineSurvival(lineArt, after),
      closestRenderShare: closest,
    }, now()));
    const c = next.contribution!;
    await writeJsonAtomic(path.join(jobDir(job.id), 'human-contribution.json'), { order: job.order, ...c, beforeFile, afterFile: 'paint-over.png', lineArtSource: job.lineArt?.source, lineArtLockedBy: job.lock?.by });
    await save(next);
    return next;
  }

  async function deliver(job: RouteJob): Promise<RouteJob> {
    const ok = canDeliver(job);
    if (!ok.ok) throw new HttpError(409, ok.error, ok.code);
    const dir = jobDir(job.id);
    const out = path.join(dir, 'delivery');
    await fs.mkdir(out, { recursive: true });
    const files = ['line-art.png', 'paint-over.png', 'human-contribution.json'];
    if (!job.handColour && job.pick) files.push(`licences-r${job.pick.round}.json`);
    if (job.lineArt?.source === 'L4') files.push('rough.png', 'cleanup.png', 'cleanup-licences.json', 'line-art-log.json');
    for (const f of files) await fs.copyFile(path.join(dir, f), path.join(out, f));
    const note = deliveryNote(job);
    await fs.writeFile(path.join(out, 'ai-assist-note.txt'), `${note}\n`);
    const at = now();
    await writeJsonAtomic(path.join(out, 'manifest.json'), { order: job.order, at, note, aiColour: !job.handColour, files: [...files, 'ai-assist-note.txt'] });
    const next: RouteJob = { ...job, stage: 'delivered', delivery: { at, files }, history: [...job.history, { at, event: 'Delivery pack built.' }] };
    await save(next);
    return next;
  }

  async function act(req: IncomingMessage, res: ServerResponse, route: string): Promise<boolean> {
    if (req.method === 'GET' && route === 'jobs') {
      return send(res, 200, { jobs: await list(), engine: { name: engine.name, mock: engine.mock } }), true;
    }
    if (req.method === 'POST' && route === 'jobs') {
      const body = await readJsonBody(req);
      const checked = checkIntake(body as unknown as IntakeInput, now());
      if (!checked.ok) return send(res, checked.code === 'bad-input' ? 400 : 422, { error: checked.error, code: checked.code }), true;
      const job = newRouteJob(`rb-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`, checked.value, now());
      await save(job);
      return send(res, 201, { job }), true;
    }
    const file = /^jobs\/([^/]+)\/files\/(.+)$/.exec(route);
    if (req.method === 'GET' && file) {
      if (!ID_RE.test(file[1]) || !FILE_RE.test(file[2])) throw new HttpError(404, 'That file is not there.');
      const type = file[2].endsWith('.png') ? 'image/png' : file[2].endsWith('.json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
      streamFile(res, path.join(jobDir(file[1]), ...file[2].split('/')), { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return true;
    }
    const m = /^jobs\/([^/]+)(?:\/([a-z/-]+))?$/.exec(route);
    if (!m) return false;
    const [, id, action = ''] = m;
    if (req.method === 'GET' && action === '') {
      return send(res, 200, { job: await load(id), parts: await parts(id) }), true;
    }
    if (req.method !== 'POST') return false;
    const known = ['rough', 'rough/cleanup', 'line-art', 'line-art/sample', 'line-art/approve', 'render', 'pick', 'reject', 'paint-over', 'paint-over/log', 'approve', 'deliver'];
    if (!known.includes(action)) return false;
    // bodies are read before the job's turn in the queue, so a slow upload never holds the job
    const isUpload = action === 'line-art' || action === 'paint-over' || action === 'rough';
    const png = isUpload ? await readPng(req) : null;
    const body = isUpload ? {} : await readJsonBody(req);
    const source = new URL(req.url ?? '/', 'http://x').searchParams.get('source') ?? 'L1';
    const job = await serial(id, async () => {
      const job = await load(id);
      switch (action) {
        case 'line-art':
          if (!(source in LINE_ART_SOURCES)) throw new HttpError(400, 'Say where the line art came from (L1, L2, L3 or L4).');
          return setLineArt(job, png!.buf, png!.img, source as LineArtSource);
        case 'line-art/sample': {
          if (!engine.mock) throw new HttpError(409, 'The demo drawing is only for the mock engine. Upload the designer’s line art.');
          const img = sampleLineArt(768);
          return setLineArt(job, encodePng(img), img, 'L1');
        }
        case 'line-art/approve': return lock(job, body);
        case 'rough': return setRough(job, png!.buf, png!.img);
        case 'rough/cleanup': return cleanupRough(job);
        case 'render': return render(job, body);
        case 'pick': {
          const next = unwrap(pickRender(job, { index: Number(body.index), by: String(body.by ?? '') }, now()));
          await save(next);
          return next;
        }
        case 'reject': {
          const next = unwrap(rejectRound(job, { feedback: String(body.feedback ?? ''), by: String(body.by ?? '') }, now()));
          await save(next);
          return next;
        }
        case 'paint-over': return paintOver(job, png!.buf, png!.img);
        case 'paint-over/log': return logPaintOver(job, body);
        case 'approve': {
          const next = unwrap(approveFinal(job, { by: String(body.by ?? '') }, now()));
          await save(next);
          return next;
        }
        default: return deliver(job);
      }
    });
    send(res, 200, { job, parts: await parts(id) });
    return true;
  }

  return {
    engine,
    /** true when the route was handled (an answer was sent). */
    async handle(req: IncomingMessage, res: ServerResponse, route: string): Promise<boolean> {
      try {
        return await act(req, res, route);
      } catch (e) {
        if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...(e.code ? { code: e.code } : {}) }), true;
        console.error('[route-b]', e);
        return send(res, 500, { error: 'Something went wrong on this PC. Please try again.' }), true;
      }
    },
  };
}
