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
import { namesKnownCharacter } from './known-characters';

export { namesKnownCharacter } from './known-characters';

/** The order-time line the client is shown (owner answer f1 A). The fully hand-made option is offered with it. */
export const CLIENT_LINE = 'Hand-drawn lines, AI-assisted colour, finished by our designers.';
/** The note in the delivery pack. */
export const AI_ASSIST_NOTE = 'The line art was drawn by our designers. Colour and shading were AI-assisted under those lines, then painted over and finished by our designers. You were offered a fully hand-made version when you ordered.';
export const HAND_COLOUR_NOTE = 'The line art and the colour were drawn and painted by our designers. No AI picture is in this file.';
/** L4 (designer rough + AI cleanup, owner 2026-12-08): the notes say the lines were cleaned up with AI. */
export const AI_ASSIST_NOTE_L4 = 'The line art started as our designer’s rough sketch, was cleaned up with AI help, then fixed and approved by our designer. Colour and shading were AI-assisted under those lines, then painted over and finished by our designers. You were offered a fully hand-made version when you ordered.';
export const HAND_COLOUR_NOTE_L4 = 'The line art started as our designer’s rough sketch, was cleaned up with AI help, then fixed and approved by our designer. The colour was painted by our designers. No AI-coloured picture is in this file.';

/** First render + two retries (plan §(a) step 5). */
export const MAX_RENDER_ROUNDS = 3;
export const MIN_RENDERS = 3;
export const MAX_RENDERS = 4;

/**
 * Paint-over thresholds (Fable review 2026-12-08). Shares are of all pixels in the picture; a pixel counts as changed
 * when any colour channel moved by more than 8 of 255 (server/render-route.ts measures them from the real files).
 * - MIN_PAINTED_SHARE 3%: a real repaint of a face, both hands and the hair edges on a full figure touches roughly
 *   3–8% of the canvas; a token touch-up (a few strokes) stays well under 1%.
 * - MIN_LINE_SURVIVAL 95%: the locked line pixels must still be dark line pixels in the paint-over (lines are never
 *   replaced or painted out; 5% slack for a designer tidying a few line ends).
 * - HAND_COLOUR_MIN_DIFF_FROM_RENDER 25%: a hand-coloured job must differ from every rejected AI render by at least a
 *   quarter of the picture, so a rejected render with a few strokes can never ship as "hand coloured".
 */
export const MIN_PAINTED_SHARE = 0.03;
export const MIN_LINE_SURVIVAL = 0.95;
export const HAND_COLOUR_MIN_DIFF_FROM_RENDER = 0.25;
/** what the designer painted, in their own words */
export const MIN_NOTES = 15;
/**
 * L4: the designer's final line must differ from the AI cleanup by at least this share of line pixels
 * (pixels that are line in one file and not in the other, out of all pixels that are line in either file).
 * 5% is a real fix of a face, hand or contour, not a stray dot. Measured from the files by the server.
 */
export const MIN_CLEANUP_FIX_SHARE = 0.05;
/** Agent-redrawn line art (L2) only for clean cel styles (plan §(a) step 3). */
export const L2_STYLES: readonly string[] = ['clean-anime-cel'];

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

export type LineArtSource = 'L1' | 'L2' | 'L3' | 'L4';
export const LINE_ART_SOURCES: Record<LineArtSource, string> = {
  L1: 'A designer drew it',
  L2: 'The agent redrew it, a designer fixed face, hands and feet',
  L3: 'An approved sketch, cleaned up by a designer',
  L4: 'A designer’s rough, cleaned up by AI, then fixed by the designer',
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
  /** where the client was told: the order message or note id (e.g. "portal message 4411") */
  reference: string;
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
  notes: string;
  /** share of pixels the paint-over changed against `beforeSha256` */
  changedShare: number;
  /** share of the locked line pixels still present in the paint-over */
  lineSurvival: number;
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
  /** the designer's "no existing film / TV / game / anime character" confirmation, recorded at intake */
  originalCheck: { by: string; at: string };
  disclosure: Disclosure;
  stage: Stage;
  /** L4 only: the designer's rough sketch */
  rough?: { sha256: string; width: number; height: number; at: string };
  /** L4 only: the AI cleanup of that rough (mock for now) */
  cleanup?: { sha256: string; engine: string; mock: boolean; licences: LicenceList; at: string };
  /** `fixShare` (L4 only): share of line pixels the designer changed against the AI cleanup */
  lineArt?: { sha256: string; source: LineArtSource; width: number; height: number; at: string; fixShare?: number };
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
  /** a designer confirms the order shows no existing film / TV / game / anime character */
  originalConfirmed?: { confirmed: boolean; by: string };
  disclosure?: { clientTold: boolean; toldAt: string; wording: string; clientChoice: 'ai-assist' | 'hand-made'; reference: string };
}

export type BlockCode = 'fan-art' | 'not-confirmed' | 'not-told' | 'client-chose-hand-made' | 'style-not-route-b' | 'bad-input';
export type DeliveryBlock = 'fan-art' | 'not-told' | 'not-approved' | 'no-contribution' | 'line-art' | 'licences' | 'mock-render' | 'delivered';
export type Step = { ok: true; job: RouteJob } | { ok: false; error: string };

export const BLOCK_TEXT: Record<'fan-art' | 'not-confirmed' | 'not-told' | 'client-chose-hand-made' | 'style-not-route-b', string> = {
  'fan-art': 'This is fan art (an existing film, TV, game or anime character). It goes to the designer on the hand-made route, never the AI-colour route.',
  'not-confirmed': 'A designer must confirm this order shows no existing film, TV, game or anime character, with their name.',
  'not-told': `The client was not told at order time. Tell them “${CLIENT_LINE}” and offer fully hand-made first, then record it here with the order message or note id.`,
  'client-chose-hand-made': 'The client chose fully hand-made, so this order goes to the hand-made route.',
  'style-not-route-b': 'This style stays on the usual route (flat vector, silhouette, chibi and emotes do not need AI colour).',
};

const SHA_RE = /^[0-9a-f]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const clean = (s: unknown, max: number): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const isFanArt = (existing: boolean, brief: string) => existing === true || namesExistingCharacter(brief) || namesKnownCharacter(brief);
const fail = (error: string): Step => ({ ok: false, error });
const step = (job: RouteJob, patch: Partial<RouteJob>, event: string, at: string): Step => ({ ok: true, job: { ...job, ...patch, history: [...job.history, { at, event }] } });

/** Gate 0. `now` is an ISO time. */
export function checkIntake(input: IntakeInput, now: string): { ok: true; value: Omit<RouteJob, 'id' | 'createdAt' | 'stage' | 'rounds' | 'history'> } | { ok: false; code: BlockCode; error: string } {
  const order = clean(input?.order, 40);
  const brief = typeof input?.brief === 'string' ? input.brief.trim().slice(0, 4000) : '';
  if (!order || !brief) return { ok: false, code: 'bad-input', error: 'Add the order number and the brief.' };
  if (isFanArt(input.existingCharacter === true, brief)) return { ok: false, code: 'fan-art', error: BLOCK_TEXT['fan-art'] };
  const checkedBy = clean(input.originalConfirmed?.by, 60);
  if (input.originalConfirmed?.confirmed !== true || !checkedBy) return { ok: false, code: 'not-confirmed', error: BLOCK_TEXT['not-confirmed'] };
  const d = input.disclosure;
  const reference = clean(d?.reference, 120);
  if (d?.clientChoice === 'hand-made') return { ok: false, code: 'client-chose-hand-made', error: BLOCK_TEXT['client-chose-hand-made'] };
  if (!d || d.clientTold !== true || d.wording !== CLIENT_LINE || d.clientChoice !== 'ai-assist' || !DATE_RE.test(d.toldAt) || d.toldAt > now.slice(0, 10) || reference.length < 3) {
    return { ok: false, code: 'not-told', error: BLOCK_TEXT['not-told'] };
  }
  if (!ROUTE_B_STYLES.some((s) => s.id === input.style)) return { ok: false, code: 'style-not-route-b', error: BLOCK_TEXT['style-not-route-b'] };
  return {
    ok: true,
    value: { order, brief, style: input.style, existingCharacter: false, originalCheck: { by: checkedBy, at: now }, disclosure: { clientTold: true, toldAt: d.toldAt, wording: CLIENT_LINE, clientChoice: 'ai-assist', reference, recordedAt: now } },
  };
}

export function newRouteJob(id: string, value: Omit<RouteJob, 'id' | 'createdAt' | 'stage' | 'rounds' | 'history'>, now: string): RouteJob {
  return { id, createdAt: now, ...value, stage: 'line-art', rounds: [], history: [{ at: now, event: `Order taken; client told at order time (${value.disclosure.reference}); ${value.originalCheck.by} confirmed no existing character.` }] };
}

const lineArtOpen = (job: RouteJob): string | null => (job.lock ? 'The line art is locked. It can’t be replaced.' : job.stage !== 'line-art' ? 'This job is past the line-art step.' : null);

/**
 * L4 step 1: the designer's rough sketch. `matchesStored` names the stored AI render or concept it matches (the
 * server compares it with every one), or is null. A new rough clears the old cleanup and the old L4 final line.
 */
export function recordRough(job: RouteJob, r: { sha256: string; width: number; height: number; matchesStored: string | null }, now: string): Step {
  const closed = lineArtOpen(job);
  if (closed) return fail(closed);
  if (!SHA_RE.test(r.sha256)) return fail('That rough could not be recorded.');
  if (r.matchesStored) return fail(`This rough matches a stored AI picture (${r.matchesStored}). Only a designer’s own rough sketch can be cleaned up.`);
  const keepLine = job.lineArt && job.lineArt.source !== 'L4' ? job.lineArt : undefined;
  return step(job, { rough: { sha256: r.sha256, width: r.width, height: r.height, at: now }, cleanup: undefined, lineArt: keepLine }, 'Designer rough uploaded (L4).', now);
}

/** L4 step 2: the AI cleanup of the rough. */
export function recordCleanup(job: RouteJob, c: { sha256: string; engine: string; mock: boolean; licences: LicenceList }, now: string): Step {
  const closed = lineArtOpen(job);
  if (closed) return fail(closed);
  if (!job.rough) return fail('Upload the designer’s rough first.');
  if (!SHA_RE.test(c.sha256)) return fail('That cleanup could not be recorded.');
  const keepLine = job.lineArt && job.lineArt.source !== 'L4' ? job.lineArt : undefined;
  return step(job, { cleanup: { ...c, at: now }, lineArt: keepLine }, `AI cleanup of the rough made (${c.mock ? 'mock' : c.engine}).`, now);
}

/** The designer (or agent for L2) uploads the line art. Replaceable until it is locked. L4: the designer's fixed final line. */
export function recordLineArt(job: RouteJob, art: { sha256: string; source: LineArtSource; width: number; height: number; fixShare?: number }, now: string): Step {
  const closed = lineArtOpen(job);
  if (closed) return fail(closed);
  if (!SHA_RE.test(art.sha256) || !(art.source in LINE_ART_SOURCES)) return fail('That line art could not be recorded.');
  if (art.source === 'L2' && !L2_STYLES.includes(job.style)) return fail('Agent-redrawn line art (L2) is only for clean cel. A designer draws the lines for this style.');
  if (art.source !== 'L4') return step(job, { lineArt: { sha256: art.sha256, source: art.source, width: art.width, height: art.height, at: now } }, `Line art uploaded (${art.source}).`, now);
  if (!job.rough || !job.cleanup) return fail('Upload the designer’s rough and make the AI cleanup first.');
  if (art.sha256 === job.cleanup.sha256) return fail('That is the AI cleanup itself. Upload the line after the designer fixed it.');
  const fix = art.fixShare;
  if (typeof fix !== 'number' || !Number.isFinite(fix) || fix < 0 || fix > 1) return fail('The change from the AI cleanup could not be measured.');
  if (fix < MIN_CLEANUP_FIX_SHARE) {
    return fail(`Too little was fixed: ${(fix * 100).toFixed(1)}% of the lines differ from the AI cleanup; at least ${Math.round(MIN_CLEANUP_FIX_SHARE * 100)}% must be redrawn by the designer.`);
  }
  return step(job, { lineArt: { sha256: art.sha256, source: 'L4', width: art.width, height: art.height, at: now, fixShare: fix } }, `Designer-fixed line uploaded (L4, ${(fix * 100).toFixed(1)}% of lines changed from the AI cleanup).`, now);
}

/** L4: the rough, the cleanup and a measured designer fix are all on the job. */
function l4Recorded(job: RouteJob): boolean {
  const l = job.lineArt;
  return !!l && l.source === 'L4' && !!job.rough && SHA_RE.test(job.rough.sha256) && !!job.cleanup && SHA_RE.test(job.cleanup.sha256)
    && l.sha256 !== job.cleanup.sha256 && typeof l.fixShare === 'number' && l.fixShare >= MIN_CLEANUP_FIX_SHARE;
}

/** Gate 2: the designer approves exactly this file; no render can start before. */
export function lockLineArt(job: RouteJob, a: { sha256: string; by: string }, now: string): Step {
  const by = clean(a.by, 60);
  if (!job.lineArt) return fail('Upload the line art first.');
  if (job.lock) return fail('The line art is already locked.');
  if (!by) return fail('Add the name of the designer who approves the line art.');
  if (a.sha256 !== job.lineArt.sha256) return fail('That is not the line art on file. Reload and approve again.');
  if (job.lineArt.source === 'L4') {
    if (!l4Recorded(job)) return fail('The rough, the AI cleanup and the designer’s fixed line must all be on file.');
    const short = (s: string) => s.slice(0, 12);
    return step(job, { lock: { sha256: a.sha256, by, at: now }, stage: 'render' },
      `Gate 2: line art approved and locked by ${by} (L4: rough ${short(job.rough!.sha256)}, AI cleanup ${short(job.cleanup!.sha256)}, final ${short(a.sha256)}).`, now);
  }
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
export interface ContributionInput {
  designer: string;
  minutes: number;
  areas: Record<RequiredArea, AreaState>;
  layers: string[];
  notes: string;
  afterSha256: string;
  /** measured by the server from the files: share changed against the "before" picture */
  changedShare: number;
  /** measured: share of the locked line pixels still present */
  lineSurvival: number;
  /** measured: the smallest changed share against any stored AI render (null when there is none) */
  closestRenderShare: number | null;
}

const share = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null);

export function recordContribution(job: RouteJob, c: ContributionInput, now: string): Step {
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
  const notes = typeof c.notes === 'string' ? c.notes.trim().slice(0, 2000) : '';
  if (notes.length < MIN_NOTES) return fail('Add a short note on what the designer painted (a sentence or two).');
  if (!SHA_RE.test(c.afterSha256)) return fail('Upload the paint-over picture first.');
  if (c.afterSha256 === before || job.rounds.some((r) => r.renders.some((f) => f.sha256 === c.afterSha256))) {
    return fail('The paint-over is one of the AI renders, unchanged. Nothing was painted.');
  }
  const changed = share(c.changedShare);
  const lines = share(c.lineSurvival);
  if (changed === null || lines === null) return fail('The paint-over could not be measured. Upload it again.');
  if (changed < MIN_PAINTED_SHARE) return fail(`Too little was repainted (${(changed * 100).toFixed(1)}% of the picture; at least ${MIN_PAINTED_SHARE * 100}% is needed).`);
  if (lines < MIN_LINE_SURVIVAL) return fail(`The locked line art is missing from the paint-over (${(lines * 100).toFixed(0)}% of the lines left). Keep the line layer on top, untouched.`);
  if (job.handColour) {
    const closest = job.rounds.length === 0 ? 1 : share(c.closestRenderShare);
    if (closest === null || closest < HAND_COLOUR_MIN_DIFF_FROM_RENDER) return fail('This hand-coloured picture is too close to a rejected AI render. Hand colouring must be painted from the line art.');
  }
  const contribution: Contribution = { designer, minutes: c.minutes, areas, layers, notes, changedShare: changed, lineSurvival: lines, beforeSha256: before, afterSha256: c.afterSha256, at: now };
  return step(job, { contribution, stage: 'final' }, `Paint-over logged: ${designer}, ${c.minutes} min, ${layers.length} layer(s).`, now);
}

/** Gate 4. */
export function approveFinal(job: RouteJob, a: { by: string }, now: string): Step {
  const by = clean(a.by, 60);
  if (job.stage !== 'final' || !job.contribution) return fail('The paint-over is not logged yet.');
  if (!by) return fail('Add the name of the designer who approves.');
  return step(job, { finalApproval: { by, at: now }, stage: 'approved' }, `Gate 4: final approved by ${by}.`, now);
}

/**
 * ALLOW-list (Fable review 2026-12-08): only these models and add-ons, only from their official pages (plan §(b)).
 * The licence name comes from this list, never from what the engine reports. A model is matched by its page link
 * (exact repo, https); `sha256` pins the exact file once thread R4 records it in tools/ai-render/licences.md.
 * Everything not on the list fails. Licences to re-check every three months (plan §(g)).
 */
export interface AllowedModel { id: string; label: string; licence: string; pages: readonly string[]; sha256?: readonly string[] }
export const ALLOWED_MODELS: readonly AllowedModel[] = [
  { id: 'sdxl-base-1.0', label: 'SDXL base 1.0', licence: 'CreativeML Open RAIL++-M', pages: ['https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0'] },
  { id: 'flux1-schnell', label: 'FLUX.1 schnell', licence: 'Apache-2.0', pages: ['https://huggingface.co/black-forest-labs/FLUX.1-schnell'] },
  { id: 'qwen-image', label: 'Qwen-Image', licence: 'Apache-2.0', pages: ['https://huggingface.co/Qwen/Qwen-Image'] },
  // guide add-ons the plan allows: line-art / pose / depth ControlNet for SDXL, and IP-Adapter (never FaceID)
  { id: 'controlnet-union-sdxl', label: 'ControlNet Union SDXL 1.0 (line art, pose, depth)', licence: 'Apache-2.0', pages: ['https://huggingface.co/xinsir/controlnet-union-sdxl-1.0'] },
  { id: 'ip-adapter', label: 'IP-Adapter (not FaceID)', licence: 'Apache-2.0', pages: ['https://huggingface.co/h94/IP-Adapter'] },
];

/** Second layer: names never allowed, matched with spaces and punctuation removed (FLUX.1 [dev] → flux1dev). */
const DENIED = ['fluxdev', 'flux1dev', 'kontext', 'illustrious', 'noobai', 'pony', 'merge', 'faceid', 'insightface', 'instantid', 'animagine'];
const squash = (s: unknown) => (typeof s === 'string' ? s.toLowerCase().replace(/[^a-z0-9]+/g, '') : '');
const onPage = (url: string, page: string) => url === page || url.startsWith(`${page}/`);

/** A licence list from the engine: every model on the allow-list, at its official page, as a .safetensors file, checked on a date. */
export function checkLicenceList(l: unknown): { ok: true; mock: boolean } | { ok: false; error: string } {
  const list = l as LicenceList | null;
  if (!list || typeof list !== 'object' || typeof list.engine !== 'string' || !Array.isArray(list.models)) return { ok: false, error: 'The licence list is missing.' };
  if (list.mock === true) return { ok: true, mock: true };
  if (list.models.length === 0) return { ok: false, error: 'The licence list names no model.' };
  for (const m of list.models) {
    if (!m || typeof m.name !== 'string' || !m.name.trim()) return { ok: false, error: 'A model in the licence list has no name.' };
    const name = m.name.trim().slice(0, 120);
    const url = typeof m.url === 'string' ? m.url.trim() : '';
    const file = typeof m.file === 'string' ? m.file.trim() : '';
    if ([name, url, file].some((v) => DENIED.some((d) => squash(v).includes(d)))) return { ok: false, error: `“${name}” is not allowed (banned model or add-on).` };
    const allowed = ALLOWED_MODELS.find((a) => a.pages.some((p) => onPage(url, p)));
    if (!allowed) return { ok: false, error: `“${name}” is not on the allowed model list (or its link is not the official page).` };
    if (!/\.safetensors$/i.test(file)) return { ok: false, error: `“${name}” must be a .safetensors file.` };
    if (allowed.sha256 && !allowed.sha256.includes(String((m as { sha256?: unknown }).sha256 ?? ''))) return { ok: false, error: `“${name}” is not the exact file on the allowed list.` };
    if (!DATE_RE.test(m.checked ?? '')) return { ok: false, error: `“${name}” needs the date its licence was checked.` };
  }
  return { ok: true, mock: false };
}

/** The last check before anything goes to the client. */
export function canDeliver(job: RouteJob): { ok: true } | { ok: false; code: DeliveryBlock; error: string } {
  if (job.delivery) return { ok: false, code: 'delivered', error: 'Already delivered.' };
  if (isFanArt(job.existingCharacter, job.brief)) return { ok: false, code: 'fan-art', error: BLOCK_TEXT['fan-art'] };
  const firstRender = job.rounds[0]?.at ?? null;
  // the designer's "no existing character" confirmation, recorded before any colour was made
  const oc = job.originalCheck;
  const checkedOk = !!oc && typeof oc.by === 'string' && oc.by.trim() !== '' && typeof oc.at === 'string' && oc.at <= job.createdAt && (firstRender === null || oc.at <= firstRender);
  if (!checkedOk) return { ok: false, code: 'fan-art', error: 'Delivery is blocked: there is no designer confirmation that this order shows no existing character.' };
  const d = job.disclosure;
  const toldOk = !!d && d.clientTold === true && d.wording === CLIENT_LINE && d.clientChoice === 'ai-assist' && DATE_RE.test(d.toldAt ?? '')
    && typeof d.reference === 'string' && d.reference.trim().length >= 3
    && typeof d.recordedAt === 'string' && d.recordedAt <= job.createdAt && (firstRender === null || d.recordedAt <= firstRender);
  if (!toldOk) return { ok: false, code: 'not-told', error: 'Delivery is blocked: there is no record (with the order message or note id) that the client was told at order time.' };
  if (!job.contribution) return { ok: false, code: 'no-contribution', error: 'Delivery is blocked: the designer’s paint-over log is missing.' };
  if (!job.finalApproval || job.stage !== 'approved') return { ok: false, code: 'not-approved', error: 'Delivery is blocked: the final picture is not approved.' };
  if (!job.handColour && !job.rounds.find((r) => r.n === job.pick?.round)) return { ok: false, code: 'not-approved', error: 'Delivery is blocked: no render was picked.' };
  if (job.lineArt?.source === 'L4') {
    if (!l4Recorded(job)) return { ok: false, code: 'line-art', error: 'Delivery is blocked: the record of the rough, the AI cleanup and the designer’s fix is missing.' };
    const lic = checkLicenceList(job.cleanup!.licences);
    if (!lic.ok) return { ok: false, code: 'licences', error: `Delivery is blocked (line cleanup): ${lic.error}` };
    if (lic.mock || job.cleanup!.mock) return { ok: false, code: 'mock-render', error: 'Delivery is blocked: the line cleanup used the mock (test) engine. Mock pictures never go to a client.' };
  }
  // every round, picked or not, hand-coloured or not: licences checked and no mock engine
  for (const round of job.rounds) {
    const lic = checkLicenceList(round.licences);
    if (!lic.ok) return { ok: false, code: 'licences', error: `Delivery is blocked: ${lic.error}` };
    if (lic.mock || round.mock) return { ok: false, code: 'mock-render', error: 'Delivery is blocked: this job used the mock (test) render. Mock pictures never go to a client.' };
  }
  return { ok: true };
}

/** The files and notes that make up the delivery pack. */
export function deliveryNote(job: RouteJob): string {
  const l4 = job.lineArt?.source === 'L4';
  if (job.handColour) return l4 ? HAND_COLOUR_NOTE_L4 : HAND_COLOUR_NOTE;
  return l4 ? AI_ASSIST_NOTE_L4 : AI_ASSIST_NOTE;
}
