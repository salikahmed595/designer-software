/**
 * B3 + D2 (build plan 2026-12-05, thread redo-part; research 04 proposal P4).
 *
 * B3: on the final concept every part tile has a note box, the concept picture takes a pin, and "Redo this part" runs a
 * small read-only preview that redraws ONLY the noted part(s), with the rest of the concept as context. The server
 * copies every other part's SVG and PNG byte for byte into the new version, merges the picture again and saves it as a
 * new final version in the same round. About a minute instead of a 5-7 minute full round. Several notes can go as one
 * batch (one run). It stays agent-drawn vector shapes: no generated pixels.
 *
 * D2: every note is recorded with addDecision (source "concept"), so the stage verifier and the final reviewer treat
 * it as the designer's accepted choice and do not flag it later.
 */
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  addDecision, conceptQa, pngSize, thumbnailChoices, transition,
  type ConceptVersion, type DesignerDecision, type Orchestration, type TransitionResult,
} from '../src/state/orchestration';
import { pinText } from '../src/state/job-settings';
import type { PartNote, PartRedo, Pin } from '../src/state/part-redo';
import type { ProductionJob } from '../src/state/production';
import { keepNote } from '../src/state/see-everything';
import { emptyPartsError } from './concept-gate';
import { mergePreview, partPrompt, readPreviewReply, type PreviewAsset, type PreviewPart, type PreviewSize } from './preview';
import type { LimitHit } from './limits';
import { APPEAL_PACK, conceptAppeal } from './appeal';

/** The most parts one batch redraws (more is a full redraw: use "Redraw the final concept"). */
export const MAX_PART_FIXES = 8;
/** Automatic tries of one redo before the designer is told it failed (the previous final concept stays). */
export const MAX_PART_ATTEMPTS = 2;

export type { PartNote, PartRedo, Pin };

export interface ConceptPartRequest {
  jobId: string;
  prompt: string;
  canvas: PreviewSize;
  /** the parts to redraw */
  fix: PreviewPart[];
  /** every part of the current final concept, plan order (the merge keeps all but `fix` exactly as they are) */
  assets: PreviewAsset[];
  workDir: string;
  attempt: number;
  role: 'concept';
  signal?: AbortSignal;
}
export type ConceptPartResult =
  | { ok: true; model: string; parts: Array<{ id: string; svg: string; png: Buffer }>; finalPng: Buffer }
  | { ok: false; error: string; limit?: LimitHit | null; retry?: boolean };
export type ConceptPartRunner = (r: ConceptPartRequest) => Promise<ConceptPartResult>;

const where = (n: PartNote): string | null => (n.pin ? pinText(n.pin) : null);
const noteText = (n: PartNote): string => `${n.note}${where(n) ? ` — ${where(n)}` : ''}`;

/** The final concept the designer is looking at now, or null (not at the final step, or nothing passed). */
export function currentFinal(o: Orchestration): ConceptVersion | null {
  if (o.state !== 'CONCEPT_REVIEW' || o.concept.step !== 'final') return null;
  const v = thumbnailChoices(o).at(-1);
  return v && v.kind === 'final' ? v : null;
}

/** The note(s) the designer sent: one `{asset, note, pin}` or a batch `{items: [...]}`, for this exact version. */
export function readPartNotes(o: Orchestration, raw: unknown):
  | { ok: true; version: ConceptVersion; notes: PartNote[] }
  | { ok: false; status: number; error: string } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const v = currentFinal(o);
  if (!v) return { ok: false, status: 409, error: 'There is no final concept waiting for review.' };
  if (!v.vector || v.vector.assets.length === 0) return { ok: false, status: 409, error: 'This concept has no separate parts, so one part cannot be redrawn. Use "Redraw the final concept".' };
  if (b.version !== v.version) return { ok: false, status: 409, error: 'The final concept changed since you wrote the note. Look at the new one first.' };
  const items = Array.isArray(b.items) ? b.items : [b];
  if (items.length === 0) return { ok: false, status: 400, error: 'Write a note on the part to redo.' };
  if (items.length > MAX_PART_FIXES) return { ok: false, status: 400, error: `At most ${MAX_PART_FIXES} parts at once. For more, use "Redraw the final concept".` };
  const notes: PartNote[] = [];
  for (const it of items) {
    const r = (it && typeof it === 'object' ? it : {}) as Record<string, unknown>;
    const part = v.vector.assets.find((a) => a.id === r.asset);
    if (!part) return { ok: false, status: 400, error: 'That part is not in this concept.' };
    if (notes.some((n) => n.asset === part.id)) return { ok: false, status: 400, error: `"${part.name}" is listed twice. Put both notes in one box.` };
    const note = keepNote(r.note);
    if (note.length < 3) return { ok: false, status: 400, error: `Say what should change in "${part.name}".` };
    const pin = pinText(r.pin) ? { x: (r.pin as Pin).x, y: (r.pin as Pin).y } : null;
    notes.push({ asset: part.id, note, pin });
  }
  return { ok: true, version: v, notes };
}

/** The designer's notes start a part redo: CONCEPT_GENERATING, the redo on record, every note a designer decision (D2). */
export function startPartRedo(o: Orchestration, raw: unknown, at: number): TransitionResult & { status?: number } {
  const r = readPartNotes(o, raw);
  if (!r.ok) return r;
  const names = r.notes.map((n) => r.version.vector!.assets.find((a) => a.id === n.asset)!.name);
  const moved = transition(o, 'CONCEPT_GENERATING', { actor: 'designer', at, evidence: [r.version.file], reason: `Redo ${names.length === 1 ? 'one part' : `${names.length} parts`} of final concept v${r.version.version}: ${names.join(', ')} (every other part stays as it is)` });
  if (!moved.ok) return { ...moved, status: 409 };
  let next = moved.orchestration;
  for (const n of r.notes) next = addDecision(next, { at, source: 'concept', asset: n.asset, pass: null, note: noteText(n) } satisfies DesignerDecision);
  const redo: PartRedo = { status: 'running', from: r.version.version, to: null, parts: r.notes.map((n) => n.asset), notes: r.notes, at, error: null };
  return { ok: true, orchestration: { ...next, concept: { ...next.concept, partRedo: redo } } };
}

/** The assets with the named parts swapped for their new SVG; plan order and every other part kept as they are. */
export function replaceParts(assets: PreviewAsset[], redrawn: Array<{ id: string; svg: string }>): PreviewAsset[] {
  return assets.map((a) => {
    const n = redrawn.find((x) => x.id === a.id);
    return n ? { ...a, svg: n.svg } : a;
  });
}

/**
 * The real runner: one read-only Claude run (`run` returns its CLI output), the reply checked like any preview
 * (safe SVG on this canvas, every asked part present), the new part(s) and the merged picture rendered. A part that
 * drew nothing is refused (C1).
 */
export function makeConceptPartRunner(o: {
  run: (r: ConceptPartRequest) => Promise<string>;
  render: (items: Array<{ svg: string; transparent?: boolean }>, size: PreviewSize) => Promise<Buffer[]>;
  limit?: (output: string) => LimitHit | null;
}): ConceptPartRunner {
  return async (req) => {
    const output = await o.run(req);
    const reply = readPreviewReply(output, req.fix, req.canvas);
    if (!reply.ok) {
      const limit = req.signal?.aborted ? null : o.limit?.(output) ?? null;
      if (limit) return { ok: false, error: reply.error, limit };
      return { ok: false, error: reply.error.replace('The preview could not be used', 'The redrawn part could not be used'), retry: !req.signal?.aborted };
    }
    const merged = mergePreview(replaceParts(req.assets, reply.assets), req.canvas);
    try {
      const [finalPng, ...pngs] = await o.render([{ svg: merged }, ...reply.assets.map((a) => ({ svg: a.svg, transparent: true }))], req.canvas);
      const parts = reply.assets.map((a, i) => ({ id: a.id, svg: a.svg, png: pngs[i] }));
      const empty = emptyPartsError(parts.map((p) => ({ ...p, name: req.fix.find((f) => f.id === p.id)?.name ?? p.id })));
      if (empty) return { ok: false, error: empty, retry: true };
      return { ok: true, model: 'Claude vector preview (one part)', parts, finalPng };
    } catch (e) {
      return { ok: false, error: `The part was drawn but could not be rendered to an image (is Chrome installed?): ${(e as Error).message.slice(0, 200)}` };
    }
  };
}

/** The job, as the orchestrator lends it to a part redo. */
export interface PartRedoCtx {
  get: () => Orchestration;
  set: (o: Orchestration) => void;
  save: () => Promise<void>;
  cancelled: () => boolean;
  /** pauses the job on the limit (only when the redo cannot go back to the gate) */
  onLimit: (hit: LimitHit) => Promise<void>;
  /** tells the server a usage limit was hit (the queue waits), without parking this job */
  noteLimit: (hit: LimitHit) => void;
  setAbort: (a: AbortController | null) => void;
  generate: ConceptPartRunner;
  now: () => number;
  jobId: string;
  /** the job folder and its control folder (work dirs) */
  root: string;
  control: string;
  canvas: PreviewSize;
  ratio: ProductionJob['ratio'];
  /** the plan parts (for each part's detail) */
  parts: PreviewPart[];
  direction: string;
  references: Array<{ file: string; role: string }>;
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** The plain line when a part redo stopped before it finished; the notes are repeated so the designer keeps them. */
export function partRedoStoppedText(why: string, notes: readonly PartNote[]): string {
  const said = notes.map((n) => `${n.asset}: "${noteText(n)}"`).join('; ');
  return `Part redo stopped (${why}); press Redo this part again.${said ? ` Your note${notes.length === 1 ? '' : 's'}: ${said}.` : ''}`;
}

/**
 * A part redo that stopped before it finished (usage limit, app restart, an error) goes back to the final concept
 * gate: the previous final stays the newest version and the notes stay on the redo record. It never becomes a full
 * concept round (a resume of that would replace the final the designer liked). Null when no part redo is running.
 */
export function stopPartRedo(o: Orchestration, why: string, at: number): Orchestration | null {
  const r = o.concept.partRedo;
  if (r?.status !== 'running' || (o.state !== 'CONCEPT_GENERATING' && o.state !== 'CONCEPT_QA') || !o.history.at(-1)?.reason.startsWith('Redo ')) return null;
  let next: Orchestration = { ...o, concept: { ...o.concept, partRedo: { ...r, status: 'failed', error: partRedoStoppedText(why, r.notes).slice(0, 1000) } } };
  for (const to of o.state === 'CONCEPT_GENERATING' ? (['CONCEPT_QA', 'CONCEPT_REVIEW'] as const) : (['CONCEPT_REVIEW'] as const)) {
    const t = transition(next, to, { actor: 'server', at, reason: `Part redo stopped (${why}); the previous final concept v${r.from} is kept` });
    if (!t.ok) return null;
    next = t.orchestration;
  }
  return next;
}

/** Runs the redo started by startPartRedo and leaves the job at CONCEPT_REVIEW with a new version, or the old one and why. */
export async function runPartRedo(ctx: PartRedoCtx): Promise<void> {
  try {
    await redoParts(ctx);
  } catch (e) {
    // a bridge error: back to the gate with the previous final kept (not a parked full concept round)
    const stopped = stopPartRedo(ctx.get(), `an error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300), ctx.now());
    if (!stopped) throw e;
    ctx.set(stopped);
    await ctx.save();
  }
}

async function redoParts(ctx: PartRedoCtx): Promise<void> {
  const redo = ctx.get().concept.partRedo;
  const from = ctx.get().concept.versions.find((x) => x.version === redo?.from);
  if (!redo || redo.status !== 'running' || !from?.vector) return;
  const abs = (rel: string) => path.join(ctx.root, rel);
  const assets: PreviewAsset[] = await Promise.all(from.vector.assets.map(async (a) => ({ id: a.id, name: a.name, svg: await fs.readFile(abs(a.svg), 'utf8') })));
  const detail = (id: string) => ctx.parts.find((p) => p.id === id)?.detail ?? '';
  const fix = redo.notes.map((n) => {
    const a = from.vector!.assets.find((x) => x.id === n.asset)!;
    return { id: a.id, name: a.name, detail: detail(a.id), note: n.note, where: where(n), svg: abs(a.svg), png: abs(a.png) };
  });
  const prompt = partPrompt({
    direction: ctx.direction, size: ctx.canvas, concept: { png: abs(from.file), svg: abs(from.vector.final) }, fix, references: ctx.references,
    others: from.vector.assets.filter((a) => !redo.parts.includes(a.id)).map((a) => ({ id: a.id, name: a.name, png: abs(a.png) })),
  });

  const finish = async (o: Orchestration, reason: string, evidence?: string[]) => {
    for (const to of ['CONCEPT_QA', 'CONCEPT_REVIEW'] as const) {
      const r = transition(o, to, { actor: 'server', at: ctx.now(), reason, evidence });
      if (!r.ok) throw new Error(r.error);
      o = r.orchestration;
    }
    ctx.set(o);
    await ctx.save();
  };
  const failed = (o: Orchestration, error: string): Orchestration => ({ ...o, concept: { ...o.concept, partRedo: { ...redo, status: 'failed', error: error.slice(0, 1000) } } });

  let result: ConceptPartResult = { ok: false, error: 'The part was not redrawn.' };
  for (let attempt = 1; attempt <= MAX_PART_ATTEMPTS; attempt++) {
    if (ctx.cancelled()) return;
    const abort = new AbortController();
    ctx.setAbort(abort);
    result = await ctx.generate({
      jobId: ctx.jobId, prompt, canvas: ctx.canvas, fix: fix.map(({ id, name, detail: d }) => ({ id, name, detail: d })), assets, role: 'concept', attempt,
      workDir: path.join(ctx.control, `concept-v${from.version}-part-redo-${redo.at}-attempt-${attempt}`), signal: abort.signal,
    }).finally(() => ctx.setAbort(null));
    if (ctx.cancelled()) return;
    if (result.ok || result.limit || !result.retry) break;
  }
  if (!result.ok && result.limit) {
    // back to the final concept gate (previous final and notes kept); the queue still waits for the limit
    const stopped = stopPartRedo(ctx.get(), 'usage limit', ctx.now());
    if (stopped) {
      ctx.set(stopped);
      await ctx.save();
      return ctx.noteLimit(result.limit);
    }
    ctx.set(failed(ctx.get(), 'Paused on the usage limit before the part was redrawn.'));
    return ctx.onLimit(result.limit);
  }
  if (!result.ok) return finish(failed(ctx.get(), result.error), `Part redo failed: ${result.error.slice(0, 300)} The previous final concept v${from.version} is kept.`);

  // a new version: the redrawn part(s) new, every other part copied byte for byte
  const o = ctx.get();
  const version = o.concept.versions.length + 1;
  const dir = `concepts/reference_only/concept-v${version}`;
  const rel = `concepts/reference_only/concept-v${version}.png`;
  await fs.mkdir(abs(path.join(dir, 'assets')), { recursive: true });
  const vector: NonNullable<ConceptVersion['vector']> = { final: `${dir}/final.svg`, assets: [] };
  const redrawn = new Map(result.parts.map((p) => [p.id, p]));
  for (const a of from.vector.assets) {
    const svg = `${dir}/assets/${a.id}.svg`;
    const png = `${dir}/assets/${a.id}.png`;
    const n = redrawn.get(a.id);
    if (n) {
      await fs.writeFile(abs(svg), n.svg);
      await fs.writeFile(abs(png), n.png);
    } else {
      await fs.copyFile(abs(a.svg), abs(svg));
      await fs.copyFile(abs(a.png), abs(png));
    }
    vector.assets.push({ id: a.id, name: a.name, svg, png });
  }
  await fs.writeFile(abs(vector.final), mergePreview(replaceParts(assets, result.parts), ctx.canvas));
  await fs.writeFile(abs(rel), result.finalPng, { flag: 'wx' });
  const qa = conceptQa({ head: result.finalPng.subarray(0, 33), bytes: result.finalPng.length, ratio: ctx.ratio });
  const dims = pngSize(result.finalPng.subarray(0, 33));
  // the anatomy checklist was made for the old parts: the redrawn ones are "not checked" until the designer looks
  const anatomy = from.anatomy
    ? { ...from.anatomy, parts: from.anatomy.parts.map((p) => (redrawn.has(p.asset) ? { ...p, status: 'not_checked' as const, issues: [], note: 'Redrawn after the check: look at it yourself.' } : p)) }
    : null;
  // the appeal check (advisory) was made for the old parts: measure it again on the new set (code only, no browser)
  const appeal = from.appeal
    ? conceptAppeal(replaceParts(assets, result.parts), [{ packs: [{ name: APPEAL_PACK }] }], ctx.now())
      ?? { advisory: true as const, at: ctx.now(), passed: 0, checked: 0, items: [], note: 'Appeal not checked: this part was redrawn after the check — look at it yourself.' }
    : null;
  const feedback = redo.notes.map((n) => `${n.asset}: ${noteText(n)}`).join(' ; ');
  const next: ConceptVersion = {
    version, file: rel, sha256: sha256(result.finalPng), createdAt: ctx.now(), attempt: 1, round: from.round, option: from.option,
    width: dims?.width ?? null, height: dims?.height ?? null, qa, feedback, model: result.model, description: from.description ?? null, vector, kind: 'final',
    ...(anatomy ? { anatomy } : {}),
    ...(appeal ? { appeal } : {}),
  };
  await fs.writeFile(abs(rel.replace(/\.png$/, '.json')), JSON.stringify({ version, round: from.round, option: from.option, sha256: next.sha256, model: result.model, qa, feedback, redoOf: from.version, parts: redo.parts, referenceOnly: true }, null, 2));
  const done: PartRedo = qa.passed ? { ...redo, status: 'done', to: version } : { ...redo, status: 'failed', to: version, error: `The new picture failed the automatic checks: ${qa.problems.join(' ')}` };
  const saved: Orchestration = { ...o, concept: { ...o.concept, versions: [...o.concept.versions, next], partRedo: done } };
  const names = redo.parts.map((id) => from.vector!.assets.find((a) => a.id === id)!.name).join(', ');
  return finish(saved, qa.passed ? `Final concept v${version}: ${names} redrawn from v${from.version}; every other part unchanged` : `Part redo v${version} failed the automatic checks; v${from.version} is kept`, [rel]);
}

/** The status line while a part is being redrawn (null = the usual one). */
export function partRedoMessage(o: Orchestration): string | null {
  const r = o.concept.partRedo;
  // only while this redo runs (a restart, a limit or an error sends it back to the final concept gate: stopPartRedo)
  if (o.state !== 'CONCEPT_GENERATING' || r?.status !== 'running' || !o.history.at(-1)?.reason.startsWith('Redo ')) return null;
  return `Redrawing ${r.parts.length === 1 ? `"${r.parts[0]}"` : `${r.parts.length} parts`} of the final concept (about a minute). Every other part stays exactly as it is.`;
}
