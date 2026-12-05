/**
 * S3 "Server intake": the three intake routes of the production bridge (contract: src/state/intake-api.ts).
 *
 *   GET  /api/production/intake                  every packet folder, valid or not
 *   GET  /api/production/intake/<order>          one packet: mapping, proposal, checked pictures as data URLs
 *   POST /api/production/intake/<order>/confirm  the designer's choice -> a job, through the normal job path
 *
 * Packets live in <intakeDir>/<order>/intake.json + refs/ (written by a portal reader; Lumora only reads them).
 * Safety: the order must match ORDER_ID and picture names REF_FILE, every path is checked to stay inside the
 * intake folder (also after resolving links), and pictures are trusted only from their real bytes and size.
 * The job itself is made by the bridge's own job path (validateJobRequest, skills, engine checks); this module
 * never decides skills, canvas limits or file names.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { IntakeDetailReply, IntakeErrorReply, IntakeListItem, IntakeListReply } from '../src/state/intake-api';
import { MAX_JOB_REFS, ORDER_ID, REF_FILE, SOURCE_KINDS, attachReferenceImages, composeBrief, mapIntakePacket, validateIntakePacket, type IntakePacket, type SourceKind } from '../src/state/intake';
import { proposeIntake } from '../src/state/intake-pick';
import { MORE_REF_ROLES, RATIOS, REF_ROLES, type Ratio, type RefRole } from '../src/state/flow';
import { cleanSettings, type JobSettings } from '../src/state/job-settings';
import { MAX_MORE_REF_BYTES, MAX_REFERENCE_BYTES } from '../src/state/production';
import { MAX_REFINED } from '../src/state/brief-refine';

/** intake.json holds at most 7 brief fields of 20,000 characters plus a little: anything far bigger is not a packet */
const MAX_PACKET_BYTES = 1024 * 1024;
const MB = 1024 * 1024;

export type IntakeReply<T> = { status: number; body: T | IntakeErrorReply };

/** What the bridge's normal POST jobs path answered (201 with the job, or an error). */
export interface JobSubmitResult { status: number; body: { job?: { id: string }; error?: string } }

export interface IntakeDeps {
  /** production/intake */
  dir: string;
  /** the bridge's own job path (the same checks the job form goes through), with the cleaned settings the job
   *  must have before its first round */
  submitJob(request: unknown, settings: JobSettings): Promise<JobSubmitResult>;
}

export type IntakeRoute = { kind: 'list' } | { kind: 'detail'; order: string } | { kind: 'confirm'; order: string };

/** Which intake route a request is (the order itself is checked later). null = not an intake route. */
export function intakeRoute(method: string | undefined, route: string): IntakeRoute | null {
  if (method === 'GET' && route === 'intake') return { kind: 'list' };
  const detail = /^intake\/([^/]*)$/.exec(route);
  if (method === 'GET' && detail) return { kind: 'detail', order: detail[1] };
  const confirm = /^intake\/([^/]*)\/confirm$/.exec(route);
  if (method === 'POST' && confirm) return { kind: 'confirm', order: confirm[1] };
  return null;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The picture type from its first bytes: PNG, JPEG or WebP only. */
export function sniffImage(b: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(PNG_MAGIC)) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const fail = (status: number, error: string): { status: number; body: IntakeErrorReply } => ({ status, body: { error } });
const BAD_ORDER = 'That is not an order number. It must look like "UP-502" or "F-7018" (capital letters, a dash, then digits).';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const shown = (file: string) => file.replace(/^refs\//, '');
const safeRefName = (file: string) => REF_FILE.test(file) && !file.includes('..') && !file.includes('\\');

/** true when `child` is strictly inside `parent` (both absolute) */
function inside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

type Loaded = { ok: true; packet: IntakePacket } | { ok: false; status: number; error: string };
type Picture = { ok: true; dataUrl: string } | { ok: false; error: string };

export function createIntake(deps: IntakeDeps) {
  const root = path.resolve(deps.dir);

  /** The packet folder for an order; null when the order is not an order number. */
  function packetDir(order: string): string | null {
    if (!ORDER_ID.test(order)) return null;
    const dir = path.join(root, order);
    return inside(root, dir) ? dir : null;
  }

  async function readPacket(order: string, dir: string): Promise<Loaded> {
    const file = path.join(dir, 'intake.json');
    const st = await fs.stat(file).catch(() => null);
    if (!st) {
      const folder = await fs.stat(dir).catch(() => null);
      return folder?.isDirectory()
        ? { ok: false, status: 422, error: `The folder for order ${order} has no intake.json. Read the order again.` }
        : { ok: false, status: 404, error: `There is no intake packet for order ${order}.` };
    }
    if (!st.isFile() || st.size > MAX_PACKET_BYTES) return { ok: false, status: 422, error: `The intake.json for order ${order} is not a valid packet file.` };
    const real = await fs.realpath(file).catch(() => null);
    const realRoot = await fs.realpath(root).catch(() => root);
    if (!real || !inside(realRoot, real)) return { ok: false, status: 422, error: `The intake.json for order ${order} is not inside the intake folder.` };
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(real, 'utf8'));
    } catch {
      return { ok: false, status: 422, error: `The intake.json for order ${order} could not be read: it is not valid JSON. Read the order again.` };
    }
    const checked = validateIntakePacket(raw);
    if (!checked.ok) return { ok: false, status: 422, error: `The packet for order ${order} is not valid. ${checked.errors.join(' ')}` };
    if (checked.packet.order !== order) {
      return { ok: false, status: 422, error: `The packet in folder ${order} is for order ${checked.packet.order}. Each order must be in its own folder.` };
    }
    return { ok: true, packet: checked.packet };
  }

  /** One packet picture as a data URL, after the name, place (links resolved), size and real-bytes checks. */
  async function readPicture(dir: string, file: string, maxBytes: number): Promise<Picture> {
    if (!safeRefName(file)) return { ok: false, error: `“${shown(file)}” is not a picture name this packet can use.` };
    const missing: Picture = { ok: false, error: `The picture “${shown(file)}” is missing from the packet’s refs folder.` };
    const real = await fs.realpath(path.join(dir, file)).catch(() => null);
    const realRefs = await fs.realpath(path.join(dir, 'refs')).catch(() => null);
    const realRoot = await fs.realpath(root).catch(() => root);
    // the picture must sit in the packet's refs folder, and that folder must itself be inside the intake folder
    if (!real || !realRefs || !inside(realRefs, real) || !inside(realRoot, realRefs)) return missing;
    const st = await fs.stat(real).catch(() => null);
    if (!st?.isFile()) return missing;
    const tooBig: Picture = { ok: false, error: `The picture “${shown(file)}” is larger than ${Math.round(maxBytes / MB)} MB.` };
    if (st.size > maxBytes) return tooBig;
    const bytes = await fs.readFile(real).catch(() => null);
    if (!bytes) return missing;
    if (bytes.length > maxBytes) return tooBig;
    const mime = sniffImage(bytes);
    if (!mime) return { ok: false, error: `The file “${shown(file)}” is not a real PNG, JPG or WebP picture.` };
    return { ok: true, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
  }

  /** Best-effort display fields from a packet that failed its checks (shown only, never used for anything else). */
  async function rawFields(dir: string): Promise<Record<string, unknown> | null> {
    try {
      const file = path.join(dir, 'intake.json');
      if ((await fs.stat(file)).size > MAX_PACKET_BYTES) return null;
      const raw: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
      return isObj(raw) ? raw : null;
    } catch {
      return null;
    }
  }

  async function list(): Promise<{ status: number; body: IntakeListReply }> {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    const packets: IntakeListItem[] = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = packetDir(e.name);
      if (!dir) {
        packets.push(invalidItem(e.name, null, 'This folder name is not an order number (like "UP-502"), so it cannot be read as a packet.'));
        continue;
      }
      const loaded = await readPacket(e.name, dir);
      if (loaded.ok) {
        const p = loaded.packet;
        packets.push({ order: p.order, clientAlias: p.clientAlias, item: { ...p.item }, readAt: p.source.readAt, by: p.source.by, valid: true });
      } else {
        packets.push(invalidItem(e.name, await rawFields(dir), loaded.error));
      }
    }
    packets.sort((a, b) => b.readAt.localeCompare(a.readAt) || a.order.localeCompare(b.order));
    return { status: 200, body: { packets } };
  }

  async function detail(order: string): Promise<IntakeReply<IntakeDetailReply>> {
    const dir = packetDir(order);
    if (!dir) return fail(400, BAD_ORDER);
    const loaded = await readPacket(order, dir);
    if (!loaded.ok) return fail(loaded.status, loaded.error);
    const packet = loaded.packet;
    const mapping = mapIntakePacket(packet);
    const composed = composeBrief(packet.brief);
    const proposal = proposeIntake({ brief: composed.refinedBrief ?? composed.brief, platform: packet.brief.platform, item: packet.item.portalName });
    // same limits as the job form: the main picture up to 10 MB, every other one up to 4 MB
    const main = mapping.references[0]?.file ?? null;
    const files = new Set([...packet.references.map((r) => r.file), ...(packet.brandKit.logoFile ? [packet.brandKit.logoFile] : [])]);
    const images: Record<string, string> = {};
    for (const file of files) {
      const pic = await readPicture(dir, file, file === main ? MAX_REFERENCE_BYTES : MAX_MORE_REF_BYTES);
      if (pic.ok) images[file] = pic.dataUrl;
    }
    return { status: 200, body: { packet, mapping, proposal, images } };
  }

  async function confirm(order: string, raw: unknown): Promise<IntakeReply<{ jobId: string }>> {
    const dir = packetDir(order);
    if (!dir) return fail(400, BAD_ORDER);
    const body = checkBody(raw);
    if (!body.ok) return fail(400, body.error);
    const loaded = await readPacket(order, dir);
    if (!loaded.ok) return fail(loaded.status, loaded.error);
    const packet = loaded.packet;
    const { styleId, ratio, engine, canvas, references, settings: overrides, subset, existingCharacter } = body.value;

    const listed = new Set([...packet.references.map((r) => r.file), ...(packet.brandKit.logoFile ? [packet.brandKit.logoFile] : [])]);
    const notListed = references.find((r) => !listed.has(r.file));
    if (notListed) return fail(400, `The picture “${shown(notListed.file)}” is not part of this packet.`);

    // Settings: the packet's brand kit, then the designer's overrides and canvas, all through cleanSettings.
    // The skill is never taken from here: the server picks it from the art style and the artwork type.
    const mapping = mapIntakePacket(packet, { styleId, ratio });
    const { skill: _ignored, ...rest } = overrides;
    const settings = cleanSettings({ ...mapping.settings, ...rest, canvas, skill: null });
    if (!settings.ok) return fail(400, settings.error);

    const dataUrls: Record<string, string> = {};
    for (const [i, r] of references.entries()) {
      const pic = await readPicture(dir, r.file, i === 0 ? MAX_REFERENCE_BYTES : MAX_MORE_REF_BYTES);
      if (!pic.ok) return fail(400, pic.error);
      dataUrls[r.file] = pic.dataUrl;
    }
    // the engine goes to the job checks exactly as sent, so a wrong value is refused there instead of guessed
    // the designer's existing-character tick goes to the job checks; when not sent, the job path reads the brief (and the chosen part)
    const request = { ...attachReferenceImages(mapping.request, references, dataUrls), engine, ...(existingCharacter === null ? {} : { existingCharacter }) };
    if (subset) {
      // A multi-item order, one part made in this job (full real run 2026-12-04, finding 6b): the designer's scope leads
      // the brief the AI reads first; the client's words stay below it as context only.
      const scoped = scopeBrief(subset, request.refinedBrief ?? request.brief);
      if (scoped.length > MAX_REFINED) return fail(400, `The brief with the chosen part is too long: ${scoped.length} characters, and Lumora keeps at most ${MAX_REFINED}.`);
      request.refinedBrief = scoped;
    }
    const made = await deps.submitJob(request, settings.value);
    const jobId = made.body.job?.id;
    if (made.status >= 300 || !jobId) return fail(made.status >= 400 ? made.status : 500, made.body.error ?? 'The job could not be made.');
    return { status: 201, body: { jobId } };
  }

  return { list, detail, confirm };
}

function invalidItem(order: string, raw: Record<string, unknown> | null, error: string): IntakeListItem {
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const item = isObj(raw?.item) ? raw.item : {};
  const source = isObj(raw?.source) ? raw.source : {};
  const by: SourceKind = SOURCE_KINDS.find((s) => s === source.by) ?? 'portal-browser';
  const quantity = typeof item.quantity === 'number' && Number.isFinite(item.quantity) ? item.quantity : 0;
  return {
    order, clientAlias: ORDER_ID.test(order) ? `client-${order.replace('-', '')}` : '', item: { portalName: text(item.portalName, 80), quantity },
    readAt: text(source.readAt, 40), by, valid: false, error,
  };
}

interface Body {
  styleId: string | null;
  ratio: Ratio;
  engine: unknown;
  canvas: unknown;
  references: Array<{ file: string; role: RefRole }>;
  settings: Record<string, unknown>;
  subset: string | null;
  /** the designer's tick: an existing film / TV / game / anime character; null = not sent */
  existingCharacter: boolean | null;
}

const SCOPE_HEADING = "## Scope for this job (the designer's choice; make only this)";
/** The designer's chosen part of a multi-item order, put before the client's words. */
function scopeBrief(subset: string, brief: string): string {
  return `${SCOPE_HEADING}
${subset}
The rest of the order is context only: do not draw the other items.

${brief}`;
}

/** The confirm body's shape. The values are checked again by cleanSettings and validateJobRequest. */
function checkBody(raw: unknown): { ok: true; value: Body } | { ok: false; error: string } {
  if (!isObj(raw)) return { ok: false, error: 'The confirm request is not valid.' };
  if (raw.styleId !== null && raw.styleId !== undefined && typeof raw.styleId !== 'string') return { ok: false, error: 'Unknown art style.' };
  const ratio = RATIOS.find((r) => r === raw.ratio);
  if (!ratio) return { ok: false, error: 'Unknown ratio.' };
  if (!Array.isArray(raw.references)) return { ok: false, error: 'The reference pictures must be a list.' };
  if (raw.references.length > MAX_JOB_REFS) return { ok: false, error: `A job takes at most ${MAX_JOB_REFS} pictures: one main picture and ${MAX_JOB_REFS - 1} more.` };
  const references: Body['references'] = [];
  for (const [i, r] of raw.references.entries()) {
    if (!isObj(r) || typeof r.file !== 'string') return { ok: false, error: `Picture ${i + 1} is not valid.` };
    if (!safeRefName(r.file)) return { ok: false, error: `Picture ${i + 1} is not a picture name this packet can use.` };
    // the main picture takes any job-form role except the hand-made original; extra pictures the extra roles
    const allowed: readonly string[] = i === 0 ? REF_ROLES.filter((x) => x !== 'Original to redraw') : MORE_REF_ROLES;
    const role = REF_ROLES.find((x) => x === r.role && allowed.includes(x));
    if (!role) return { ok: false, error: `Say how picture ${i + 1} should be used.` };
    if (references.some((x) => x.file === r.file)) return { ok: false, error: `The picture “${shown(r.file)}” is chosen twice.` };
    references.push({ file: r.file, role });
  }
  if (raw.settings !== undefined && raw.settings !== null && !isObj(raw.settings)) return { ok: false, error: 'The settings are not valid.' };
  let subset: string | null = null;
  if (raw.subset !== undefined && raw.subset !== null) {
    const text = typeof raw.subset === 'string' ? raw.subset.trim() : '';
    if (text.length < 3 || text.length > 500) return { ok: false, error: 'Say which part of the order this job makes in 3 to 500 characters, or leave it empty.' };
    subset = text;
  }
  const existing = raw.existingCharacter;
  if (existing !== undefined && existing !== null && typeof existing !== 'boolean') return { ok: false, error: 'The existing character box must be ticked or unticked.' };
  return {
    ok: true,
    value: { styleId: (raw.styleId as string | null | undefined) ?? null, ratio, engine: raw.engine, canvas: raw.canvas ?? null, references, settings: isObj(raw.settings) ? raw.settings : {}, subset, existingCharacter: typeof existing === 'boolean' ? existing : null },
  };
}
