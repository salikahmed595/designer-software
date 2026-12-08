/**
 * The AI-render route ("Route B", owner decision 2026-12-08; plan docs/ai-render-route-plan-2026-12-08.md §(a), §(d4)).
 * A human owns the drawing; AI may only add colour and shading under the locked line art; a designer paints over it;
 * the client was told at order time; Lumora logs what the human did. Pure rules, no I/O: the server (server/render-route.ts)
 * stores the job and the files, the screen (src/glass/RenderRoute.tsx) shows it.
 *
 * Gates: 0 intake (fan art and "client not told" are blocked) → 2 line-art lock (sha256) → 3 render pick
 * (two retries, then hand colouring) → designer paint-over with the human contribution log → 4 final approval → delivery
 * (blocked again for fan art, a missing order-time disclosure, a missing log, a mock render or an unclean licence list).
 */
import { namesExistingCharacter } from './orchestration';

/** The order-time line the client is shown (owner answer f1 A). The fully hand-made option is offered with it. */
export const CLIENT_LINE = 'Hand-drawn lines, AI-assisted colour, finished by our designers.';
/** The note in the delivery pack. */
export const AI_ASSIST_NOTE = 'The line art was drawn by our designers. Colour and shading were AI-assisted under those lines, then painted over and finished by our designers. You were offered a fully hand-made version when you ordered.';
export const HAND_COLOUR_NOTE = 'The line art and the colour were drawn and painted by our designers. No AI picture is in this file.';

/** First render + two retries (plan §(a) step 5). */
export const MAX_RENDER_ROUNDS = 3;
export const MIN_RENDERS = 3;
export const MAX_RENDERS = 4;

export interface RouteStyle { id: string; label: string; wave: 1 | 2 | 3 }
/** Painted styles that may use the route (plan §(c)). Wave 1 pilots first. */
export const ROUTE_B_STYLES: readonly RouteStyle[] = [
  { id: 'clean-anime-cel', label: 'Clean anime cel', wave: 1 },
  { id: 'painterly-semi-real-anime', label: 'Painterly semi-real anime', wave: 1 },
  { id: 'soft-realistic-portrait', label: 'Soft realistic portrait', wave: 2 },
  { id: 'painted-background', label: 'Painted background', wave: 2 },
  { id: 'manga-page', label: 'Manga page (tones only)', wave: 3 },
  { id: 'realistic-oil', label: 'Realistic oil', wave: 3 },
];

export type LineArtSource = 'L1' | 'L2' | 'L3';
export const LINE_ART_SOURCES: Record<LineArtSource, string> = {
  L1: 'A designer drew it',
  L2: 'The agent redrew it, a designer fixed face, hands and feet',
  L3: 'An approved sketch, cleaned up by a designer',
};

export type RequiredArea = 'face' | 'left-hand' | 'right-hand' | 'hair-edges';
export const REQUIRED_AREAS: Record<RequiredArea, string> = { face: 'Face', 'left-hand': 'Left hand', 'right-hand': 'Right hand', 'hair-edges': 'Hair edges' };
export type AreaState = 'painted' | 'not-shown';

export type Stage = 'line-art' | 'render' | 'pick' | 'paint-over' | 'final' | 'approved' | 'delivered';

export interface Disclosure {
  clientTold: true;
  /** the order date the client was told (YYYY-MM-DD) */
  toldAt: string;
  wording: string;
  clientChoice: 'ai-assist';
  /** when Lumora recorded it (at intake) */
  recordedAt: string;
}

export interface LicenceModel { name: string; licence: string; url: string; checked: string; commercialUse: boolean; file?: string }
export interface LicenceList { engine: string; mock: boolean; models: LicenceModel[]; note?: string }

export interface RenderFile { file: string; sha256: string }
export interface RenderRound {
  n: number;
  engine: string;
  mock: boolean;
  at: string;
  renders: RenderFile[];
  licences: LicenceList;
  rejected?: { feedback: string; by: string; at: string };
}

export interface Contribution {
  designer: string;
  minutes: number;
  areas: Record<RequiredArea, AreaState>;
  layers: string[];
  /** the picked render (or the locked line art when hand-coloured) */
  beforeSha256: string;
  afterSha256: string;
  at: string;
}

export interface RouteJob {
  id: string;
  createdAt: string;
  order: string;
  brief: string;
  style: string;
  existingCharacter: boolean;
  disclosure: Disclosure;
  stage: Stage;
  lineArt?: { sha256: string; source: LineArtSource; width: number; height: number; at: string };
  lock?: { sha256: string; by: string; at: string };
  rounds: RenderRound[];
  pick?: { round: number; index: number; sha256: string; by: string; at: string };
  handColour?: { at: string; reason: string };
  /** the designer's painted-over picture (uploaded before the log) */
  paintOver?: { sha256: string; at: string };
  contribution?: Contribution;
  finalApproval?: { by: string; at: string };
  delivery?: { at: string; files: string[] };
  history: { at: string; event: string }[];
}

export interface IntakeInput {
  order: string;
  brief: string;
  style: string;
  existingCharacter: boolean;
  disclosure?: { clientTold: boolean; toldAt: string; wording: string; clientChoice: 'ai-assist' | 'hand-made' };
}

export type BlockCode = 'fan-art' | 'not-told' | 'client-chose-hand-made' | 'style-not-route-b' | 'bad-input';
export type DeliveryBlock = 'fan-art' | 'not-told' | 'not-approved' | 'no-contribution' | 'licences' | 'mock-render' | 'delivered';
export type Step = { ok: true; job: RouteJob } | { ok: false; error: string };

export const BLOCK_TEXT: Record<'fan-art' | 'not-told' | 'client-chose-hand-made' | 'style-not-route-b', string> = {
  'fan-art': 'This is fan art (an existing film, TV, game or anime character). It goes to the designer on the hand-made route, never the AI-colour route.',
  'not-told': `The client was not told at order time. Tell them “${CLIENT_LINE}” and offer fully hand-made first, then record it here.`,
  'client-chose-hand-made': 'The client chose fully hand-made, so this order goes to the hand-made route.',
  'style-not-route-b': 'This style stays on the usual route (flat vector, silhouette, chibi and emotes do not need AI colour).',
};

const SHA_RE = /^[0-9a-f]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const clean = (s: unknown, max: number): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const isFanArt = (existing: boolean, brief: string) => existing === true || namesExistingCharacter(brief);
const fail = (error: string): Step => ({ ok: false, error });
const step = (job: RouteJob, patch: Partial<RouteJob>, event: string, at: string): Step => ({ ok: true, job: { ...job, ...patch, history: [...job.history, { at, event }] } });

/** Gate 0. `now` is an ISO time. */
export function checkIntake(input: IntakeInput, now: string): { ok: true; value: Omit<RouteJob, 'id' | 'createdAt' | 'stage' | 'rounds' | 'history'> } | { ok: false; code: BlockCode; error: string } {
  const order = clean(input?.order, 40);
  const brief = typeof input?.brief === 'string' ? input.brief.trim().slice(0, 4000) : '';
  if (!order || !brief) return { ok: false, code: 'bad-input', error: 'Add the order number and the brief.' };
  if (isFanArt(input.existingCharacter === true, brief)) return { ok: false, code: 'fan-art', error: BLOCK_TEXT['fan-art'] };
  const d = input.disclosure;
  if (d?.clientChoice === 'hand-made') return { ok: false, code: 'client-chose-hand-made', error: BLOCK_TEXT['client-chose-hand-made'] };
  if (!d || d.clientTold !== true || d.wording !== CLIENT_LINE || d.clientChoice !== 'ai-assist' || !DATE_RE.test(d.toldAt) || d.toldAt > now.slice(0, 10)) {
    return { ok: false, code: 'not-told', error: BLOCK_TEXT['not-told'] };
  }
  if (!ROUTE_B_STYLES.some((s) => s.id === input.style)) return { ok: false, code: 'style-not-route-b', error: BLOCK_TEXT['style-not-route-b'] };
  return {
    ok: true,
    value: { order, brief, style: input.style, existingCharacter: false, disclosure: { clientTold: true, toldAt: d.toldAt, wording: CLIENT_LINE, clientChoice: 'ai-assist', recordedAt: now } },
  };
}

export function newRouteJob(id: string, value: Omit<RouteJob, 'id' | 'createdAt' | 'stage' | 'rounds' | 'history'>, now: string): RouteJob {
  return { id, createdAt: now, ...value, stage: 'line-art', rounds: [], history: [{ at: now, event: 'Order taken; client told at order time.' }] };
}

/** The designer (or agent for L2) uploads the line art. Replaceable until it is locked. */
export function recordLineArt(job: RouteJob, art: { sha256: string; source: LineArtSource; width: number; height: number }, now: string): Step {
  if (job.lock) return fail('The line art is locked. It can’t be replaced.');
  if (job.stage !== 'line-art') return fail('This job is past the line-art step.');
  if (!SHA_RE.test(art.sha256) || !(art.source in LINE_ART_SOURCES)) return fail('That line art could not be recorded.');
  return step(job, { lineArt: { ...art, at: now } }, `Line art uploaded (${art.source}).`, now);
}

/** Gate 2: the designer approves exactly this file; no render can start before. */
export function lockLineArt(job: RouteJob, a: { sha256: string; by: string }, now: string): Step {
  const by = clean(a.by, 60);
  if (!job.lineArt) return fail('Upload the line art first.');
  if (job.lock) return fail('The line art is already locked.');
  if (!by) return fail('Add the name of the designer who approves the line art.');
  if (a.sha256 !== job.lineArt.sha256) return fail('That is not the line art on file. Reload and approve again.');
  return step(job, { lock: { sha256: a.sha256, by, at: now }, stage: 'render' }, `Gate 2: line art approved and locked by ${by}.`, now);
}

/** Null when a render may start; otherwise the plain reason. `currentSha` is the fingerprint of the line-art file on disk now. */
export function renderRefusal(job: RouteJob, currentSha: string | null): string | null {
  if (job.handColour) return 'The renders were rejected three times, so a designer colours this one by hand.';
  if (!job.lock) return 'A designer must approve and lock the line art before any render.';
  if (job.stage !== 'render') return 'This job is not waiting for a render.';
  if (currentSha !== job.lock.sha256) return 'The line-art file changed after it was locked. Nothing was rendered.';
  if (job.rounds.length >= MAX_RENDER_ROUNDS) return 'No render rounds left.';
  return null;
}

export function recordRound(job: RouteJob, r: { engine: string; mock: boolean; renders: RenderFile[]; licences: LicenceList }, now: string): Step {
  if (!job.lock || job.stage !== 'render') return fail('This job is not waiting for a render.');
  if (r.renders.length < MIN_RENDERS || r.renders.length > MAX_RENDERS) return fail(`A render round needs ${MIN_RENDERS}–${MAX_RENDERS} pictures.`);
  if (!r.renders.every((f) => SHA_RE.test(f.sha256))) return fail('A render could not be fingerprinted.');
  const n = job.rounds.length + 1;
  return step(job, { rounds: [...job.rounds, { n, engine: r.engine, mock: r.mock, at: now, renders: r.renders, licences: r.licences }], stage: 'pick' }, `Render round ${n}: ${r.renders.length} versions (${r.mock ? 'mock' : r.engine}).`, now);
}

/** Gate 3: pick one render of the newest round. */
export function pickRender(job: RouteJob, p: { index: number; by: string }, now: string): Step {
  const by = clean(p.by, 60);
  const round = job.rounds.at(-1);
  if (job.stage !== 'pick' || !round) return fail('There is nothing to pick yet.');
  if (!by) return fail('Add the name of the designer who picks.');
  const chosen = Number.isInteger(p.index) ? round.renders[p.index] : undefined;
  if (!chosen) return fail('Pick one of the versions shown.');
  return step(job, { pick: { round: round.n, index: p.index, sha256: chosen.sha256, by, at: now }, stage: 'paint-over' }, `Gate 3: ${by} picked version ${p.index + 1} of round ${round.n}.`, now);
}

/** Gate 3: reject all. After the last round the designer colours by hand. */
export function rejectRound(job: RouteJob, r: { feedback: string; by: string }, now: string): Step {
  const by = clean(r.by, 60);
  const feedback = clean(r.feedback, 500);
  const round = job.rounds.at(-1);
  if (job.stage !== 'pick' || !round) return fail('There is nothing to reject yet.');
  if (!by || !feedback) return fail('Say who rejects and what is wrong.');
  const rounds = [...job.rounds.slice(0, -1), { ...round, rejected: { feedback, by, at: now } }];
  if (rounds.length >= MAX_RENDER_ROUNDS) {
    return step(job, { rounds, stage: 'paint-over', handColour: { at: now, reason: feedback } }, `Gate 3: all ${MAX_RENDER_ROUNDS} rounds rejected; a designer colours by hand.`, now);
  }
  return step(job, { rounds, stage: 'render' }, `Gate 3: round ${round.n} rejected by ${by}: ${feedback}`, now);
}

/** The human contribution log, recorded with the paint-over file. */
export function recordContribution(job: RouteJob, c: { designer: string; minutes: number; areas: Record<RequiredArea, AreaState>; layers: string[]; afterSha256: string }, now: string): Step {
  if (job.stage !== 'paint-over') return fail('This job is not waiting for a paint-over.');
  const before = job.handColour ? job.lock?.sha256 : job.pick?.sha256;
  if (!before) return fail('Pick a render first.');
  const designer = clean(c.designer, 60);
  if (!designer) return fail('Add the designer’s name.');
  if (!Number.isInteger(c.minutes) || c.minutes < 1 || c.minutes > 6000) return fail('Add the minutes spent painting (a whole number).');
  const areas = {} as Record<RequiredArea, AreaState>;
  for (const k of Object.keys(REQUIRED_AREAS) as RequiredArea[]) {
    const v = c.areas?.[k];
    if (v !== 'painted' && v !== 'not-shown') return fail(`Say whether the ${REQUIRED_AREAS[k].toLowerCase()} was repainted (or is not in the picture).`);
    areas[k] = v;
  }
  if (!Object.values(areas).includes('painted')) return fail('The paint-over must repaint at least one of face, hands or hair edges.');
  const layers = Array.isArray(c.layers) ? c.layers.map((l) => clean(l, 80)).filter(Boolean).slice(0, 50) : [];
  if (layers.length === 0) return fail('Name the layers the designer painted.');
  if (!SHA_RE.test(c.afterSha256)) return fail('Upload the paint-over picture first.');
  if (c.afterSha256 === before) return fail('The paint-over is the same picture as the render. Nothing was painted.');
  const contribution: Contribution = { designer, minutes: c.minutes, areas, layers, beforeSha256: before, afterSha256: c.afterSha256, at: now };
  return step(job, { contribution, stage: 'final' }, `Paint-over logged: ${designer}, ${c.minutes} min, ${layers.length} layer(s).`, now);
}

/** Gate 4. */
export function approveFinal(job: RouteJob, a: { by: string }, now: string): Step {
  const by = clean(a.by, 60);
  if (job.stage !== 'final' || !job.contribution) return fail('The paint-over is not logged yet.');
  if (!by) return fail('Add the name of the designer who approves.');
  return step(job, { finalApproval: { by, at: now }, stage: 'approved' }, `Gate 4: final approved by ${by}.`, now);
}

const BANNED = [/flux[\s._-]*(?:\.1[\s._-]*)?dev/i, /illustrious/i, /noob\s*ai/i, /insight\s*face/i, /instant\s*id/i, /\bmerge\b/i];

/** A licence list from the engine: every model with a link, a licence, a check date and commercial use; nothing banned (plan §(b)). */
export function checkLicenceList(l: unknown): { ok: true; mock: boolean } | { ok: false; error: string } {
  const list = l as LicenceList | null;
  if (!list || typeof list !== 'object' || typeof list.engine !== 'string' || !Array.isArray(list.models)) return { ok: false, error: 'The licence list is missing.' };
  if (list.mock === true) return { ok: true, mock: true };
  if (list.models.length === 0) return { ok: false, error: 'The licence list names no model.' };
  for (const m of list.models) {
    if (!m || typeof m.name !== 'string' || !m.name.trim()) return { ok: false, error: 'A model in the licence list has no name.' };
    if (BANNED.some((re) => re.test(m.name))) return { ok: false, error: `“${m.name}” is not allowed (banned model or add-on).` };
    if (!clean(m.licence, 200) || !/^https:\/\//.test(m.url ?? '') || !DATE_RE.test(m.checked ?? '')) return { ok: false, error: `“${m.name}” needs a licence name, an https link and a check date.` };
    if (m.commercialUse !== true) return { ok: false, error: `“${m.name}” is not cleared for commercial use.` };
  }
  return { ok: true, mock: false };
}

/** The last check before anything goes to the client. */
export function canDeliver(job: RouteJob): { ok: true } | { ok: false; code: DeliveryBlock; error: string } {
  if (job.delivery) return { ok: false, code: 'delivered', error: 'Already delivered.' };
  if (isFanArt(job.existingCharacter, job.brief)) return { ok: false, code: 'fan-art', error: BLOCK_TEXT['fan-art'] };
  const d = job.disclosure;
  const firstRender = job.rounds[0]?.at ?? null;
  const toldOk = !!d && d.clientTold === true && d.wording === CLIENT_LINE && d.clientChoice === 'ai-assist' && DATE_RE.test(d.toldAt ?? '')
    && typeof d.recordedAt === 'string' && d.recordedAt <= job.createdAt && (firstRender === null || d.recordedAt <= firstRender);
  if (!toldOk) return { ok: false, code: 'not-told', error: 'Delivery is blocked: there is no record that the client was told at order time.' };
  if (!job.contribution) return { ok: false, code: 'no-contribution', error: 'Delivery is blocked: the designer’s paint-over log is missing.' };
  if (!job.finalApproval || job.stage !== 'approved') return { ok: false, code: 'not-approved', error: 'Delivery is blocked: the final picture is not approved.' };
  if (!job.handColour) {
    const round = job.rounds.find((r) => r.n === job.pick?.round);
    if (!round) return { ok: false, code: 'not-approved', error: 'Delivery is blocked: no render was picked.' };
    const lic = checkLicenceList(round.licences);
    if (!lic.ok) return { ok: false, code: 'licences', error: `Delivery is blocked: ${lic.error}` };
    if (lic.mock || round.mock) return { ok: false, code: 'mock-render', error: 'Delivery is blocked: this is a mock (test) render. Mock pictures never go to a client.' };
  }
  return { ok: true };
}

/** The files and notes that make up the delivery pack. */
export function deliveryNote(job: RouteJob): string {
  return job.handColour ? HAND_COLOUR_NOTE : AI_ASSIST_NOTE;
}
