/**
 * E6 run map (server side): the step-plan prompt block, the live step list's start of each run, the part-done hook
 * `onPartStageDone(job, asset, stage)` (shared contract: later features add their own hook with addPartStageHook)
 * and the designer's "stop after this part" breakpoints.
 *
 * A breakpoint parks the job exactly like the designer's Pause: the run is stopped, the drawing session is kept and the
 * job waits in HUMAN_INTERVENTION_REQUIRED. Nothing in this module ever resumes, queues or moves a job: only a person
 * does that (the designer's Resume route). See run-map.test.ts.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { STAGES, STAGE_LABEL, buildRegistry, type Orchestration, type Stage } from '../src/state/orchestration';
import type { JobView } from '../src/state/production';
import { startMap, stepKey, type LiveEvent, type LiveState } from '../src/state/studio-live';

/** The part of the orchestrator's job record the run map reads and writes. */
export interface RunRec {
  id: string;
  paths: { production: string; control: string };
  job: { plan: Parameters<typeof buildRegistry>[0]; text: string };
  o: Orchestration;
  live: LiveState;
  /** set while a drawing run is going; aborting it stops the run */
  abort: AbortController | null;
  /** why the run is being paused, read by the orchestrator when the run returns */
  pausing: string | null;
}
type ActionResult = { ok: true; job: JobView } | { ok: false; status: number; error: string };

/* ---------- the part-done hook (shared contract) ---------- */

/** Called when the agent finished one part's stage (its last step for that part and stage) during a drawing run. */
export type PartStageHook = (job: RunRec, asset: string, stage: Stage) => void | Promise<void>;
const hooks = new Map<string, PartStageHook>();

/** Adds a part-done hook under a name (the same name replaces it). Returns the function that removes it. */
export function addPartStageHook(name: string, fn: PartStageHook): () => void {
  hooks.set(name, fn);
  return () => {
    if (hooks.get(name) === fn) hooks.delete(name);
  };
}

/** One part's stage is done: the designer's breakpoint first, then every added hook. A failing hook is logged, never thrown. */
export async function onPartStageDone(job: RunRec, asset: string, stage: Stage): Promise<void> {
  for (const [name, fn] of [['breakpoint', breakpointHook] as const, ...hooks.entries()]) {
    try {
      await fn(job, asset, stage);
    } catch (e) {
      await fs.appendFile(path.join(job.paths.control, 'part-hooks.jsonl'), `${JSON.stringify({ at: Date.now(), hook: name, asset, stage, error: e instanceof Error ? e.message : String(e) })}\n`).catch(() => undefined);
    }
  }
}

/* ---------- the prompt block and the live list ---------- */

/** What the drawing agent must post so the designer can follow the run (in every drawing prompt). */
export function stepPlanBlock(o: Orchestration, active: readonly Stage[]): string {
  const stops = (o.breakpoints ?? []).filter((k) => active.some((s) => k.endsWith(`/${s}`)));
  return [
    'RUN MAP (the designer follows your run step by step; these lines are read by the studio, so write them exactly):',
    '- Before you draw anything in this pass, post your step plan in one message: one line per step, in order, as',
    '  [STEP PLAN n/N <asset id> <stage>] short name   (e.g. [STEP PLAN 3/9 fox-mouth line_art] Mouth line art)',
    '  One step = one part (asset) and one stage. Draw the riskiest part early. Keep steps small (one part each).',
    '- When you start a step, post [STEP n/N <asset id> <stage>]. When it is finished — its stage report and checkpoint saved — post [STEP n/N DONE] one-line summary.',
    '- Stay on your list. To change it, post the whole new list again as [STEP PLAN …] lines first; the studio shows "plan drifted" when you leave it.',
    '- The designer may change the steps you have not started ("Tell the agent"): follow the new list.',
    '- If you are unsure about something but it does not need a question, post [UNSURE <asset id or -> <low|med>] the worry (e.g. [UNSURE fox low] left hand may read as 6 fingers at 28 px) and keep going. It is a pin for the designer, not a stop.',
    `Parts: ${o.registry.map((a) => a.id).join(', ') || '(see job.json)'}. Stages in this pass: ${active.join(', ')}.`,
    stops.length ? `The designer asked to stop after: ${stops.join(', ')}. After [STEP n/N DONE] for one of these, end your turn and wait; the designer continues the run.` : 'The designer has set no stops in this pass.',
  ].join('\n');
}

/** At the start of a drawing run: a fresh list for this pass, or the same list when the run continues a paused session. */
export function startRunMap(rec: RunRec, how: { resume: boolean; active: readonly Stage[] }): void {
  const parts = rec.o.registry.map((a) => a.id);
  const map = rec.live.runMap;
  rec.live = { ...rec.live, runMap: how.resume && map ? { ...map, parts, stages: [...how.active] } : startMap(parts, [...how.active]) };
}

/** After each live event of a drawing run: a step that finished its part's last step calls the part-done hook. */
export function runMapEvent(rec: RunRec, ev: LiveEvent): Promise<void> | null {
  if (ev.kind !== 'step-done' || rec.o.state !== 'PRODUCTION') return null;
  const steps = rec.live.runMap?.steps ?? [];
  const step = steps.find((x) => x.n === ev.n);
  if (!step || !(STAGES as readonly string[]).includes(step.stage) || !rec.o.registry.some((a) => a.id === step.asset)) return null;
  if (steps.some((x) => x !== step && x.asset === step.asset && x.stage === step.stage && x.status !== 'done')) return null;
  return onPartStageDone(rec, step.asset, step.stage as Stage);
}

/* ---------- "stop after this part" ---------- */

const MAX_BREAKPOINTS = 40;

/** The designer's stops (untrusted): "asset/stage" keys of this job's parts and stages, without repeats. */
export function cleanBreakpoints(rec: Pick<RunRec, 'o' | 'job'>, raw: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) return { ok: false, error: 'Stops must be a list of parts.' };
  if (raw.length > MAX_BREAKPOINTS) return { ok: false, error: `At most ${MAX_BREAKPOINTS} stops.` };
  const ids = (rec.o.registry.length ? rec.o.registry : buildRegistry(rec.job.plan, rec.job)).map((a) => a.id);
  const out: string[] = [];
  for (const k of raw as string[]) {
    const [asset, stage, extra] = k.split('/');
    if (extra !== undefined || !ids.includes(asset)) return { ok: false, error: `"${k.slice(0, 60)}" is not a part of this job.` };
    if (!(STAGES as readonly string[]).includes(stage)) return { ok: false, error: `"${k.slice(0, 60)}": unknown stage.` };
    if (!out.includes(k)) out.push(k);
  }
  return { ok: true, value: out };
}

/** The designer sets the stops (they also apply to the run going on now). */
export async function setBreakpoints<R extends RunRec>(
  rec: R | undefined, raw: unknown,
  io: { save: (r: R) => Promise<void>; okView: (r: R) => ActionResult; fail: (status: number, error: string) => ActionResult },
): Promise<ActionResult> {
  if (!rec) return io.fail(404, 'That job is not there.');
  if (rec.o.state === 'CANCELLED' || rec.o.state === 'DELIVERED') return io.fail(409, 'This job is finished.');
  const c = cleanBreakpoints(rec, raw);
  if (!c.ok) return io.fail(400, c.error);
  rec.o = { ...rec.o, breakpoints: c.value };
  await io.save(rec);
  return io.okView(rec);
}

/**
 * The built-in hook: the part the designer wants to see is done, so the run is stopped like Pause (the session and
 * files are kept), the stop is used up, and a line is saved in control/breakpoints.jsonl with the part's checkpoint.
 * The job then waits for the designer; it is never resumed from here.
 */
async function breakpointHook(rec: RunRec, asset: string, stage: Stage): Promise<void> {
  const key = stepKey(asset, stage);
  if (!(rec.o.breakpoints ?? []).includes(key) || !rec.abort || rec.pausing) return;
  const name = rec.o.registry.find((a) => a.id === asset)?.name ?? asset;
  const step = [...(rec.live.runMap?.steps ?? [])].reverse().find((x) => x.asset === asset && x.stage === stage && x.status === 'done');
  // decided at once (so it fires once), then the line with the part's checkpoint is saved, then the run is stopped
  const abort = rec.abort;
  rec.pausing = `Stopped after ${name} · ${STAGE_LABEL[stage]}, as you asked. The agent saved this part's checkpoint (it is in Rewind). Look at it, then press Resume to continue, Resume with a note to steer it, or Redo this part. Nothing goes on until you do.`;
  rec.o = { ...rec.o, breakpoints: (rec.o.breakpoints ?? []).filter((k) => k !== key) };
  try {
    let checkpoint: string | null = null;
    try {
      const report = JSON.parse(await fs.readFile(path.join(rec.paths.production, 'stages', asset, `${stage}.json`), 'utf8')) as { checkpoint?: unknown };
      checkpoint = typeof report.checkpoint === 'string' ? report.checkpoint.slice(0, 300) : null;
    } catch {
      /* no stage report yet: the line says so */
    }
    await fs.mkdir(rec.paths.control, { recursive: true });
    await fs.appendFile(path.join(rec.paths.control, 'breakpoints.jsonl'), `${JSON.stringify({ run: rec.o.productionRuns, at: Date.now(), asset, stage, step: step?.n ?? null, summary: step?.summary ?? null, checkpoint })}\n`);
  } finally {
    abort.abort();
  }
}
