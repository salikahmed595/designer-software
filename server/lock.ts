/**
 * D1 lock a part: the designer marks a part "approved, don't touch" at any gate or while drawing, and can unlock it.
 *
 * A locked part (`AssetRecord.locked`) is skipped by every registry rule in src/state/orchestration.ts: runs do not
 * mark it executing, its stage reports and verdicts are ignored, corrections and final-review targets never reopen it,
 * it gets no verifier item, and it does not hold a pass back. The creator prompt lists it as off-limits
 * (`lockedParts`, passed to buildOrchestratedPrompt). The designer must unlock it before a redo or rewind.
 *
 * The lock also goes on the End goal card (`goal.locks`, one line per locked part), so it is in every run's prompt and
 * every resume message; and when a run is drawing right now, the running agent is told at once (`rec.send`).
 *
 * This module only edits the registry and the goal card, tells a running agent, and saves: it never starts, resumes or
 * moves a job.
 */
import type { AssetRecord, JobState, Orchestration, StageStatus } from '../src/state/orchestration';
import { STAGES, stageDone } from '../src/state/orchestration';
import { goalFromBrief, type GoalCard } from '../src/state/studio-live';

/** The parts the creator must leave alone, for the prompt line. */
export const lockedParts = (registry: AssetRecord[]): Array<{ id: string; name: string }> =>
  registry.filter((a) => a.locked).map((a) => ({ id: a.id, name: a.name }));

export type LockResult = { ok: true; registry: AssetRecord[] } | { ok: false; error: string };

/**
 * Lock or unlock one part. Locking needs at least one finished stage (there must be something to approve). A stage
 * the current run was drawing goes back to waiting, so it is not drawn further while locked.
 */
export function setPartLock(registry: AssetRecord[], asset: string, locked: boolean, by: string, at: number): LockResult {
  const part = registry.find((a) => a.id === asset);
  if (!part) return { ok: false, error: `There is no part "${asset}" in this job.` };
  if (!locked) return { ok: true, registry: registry.map((a) => (a.id === asset ? { ...a, locked: null } : a)) };
  if (!STAGES.some((s) => stageDone(part.stages[s].status))) {
    return { ok: false, error: `${part.name} has nothing finished yet, so there is nothing to lock. Lock it after a stage passes.` };
  }
  const back = (status: StageStatus, defects: string[]): StageStatus => (status === 'executing' ? (defects.length ? 'correcting' : 'pending') : status);
  return {
    ok: true,
    registry: registry.map((a) => (a.id !== asset ? a : {
      ...a,
      locked: { by, at },
      stages: Object.fromEntries(STAGES.map((s) => [s, { ...a.stages[s], status: back(a.stages[s].status, a.stages[s].defects) }])) as AssetRecord['stages'],
    })),
  };
}

/** The part of the orchestrator's job record this action reads and writes. */
export interface LockRec {
  o: Orchestration;
  /** the writer into the running drawing session, or null when no run is drawing */
  send?: ((text: string) => boolean) | null;
  /** the brief, for the goal card when the job has none saved yet */
  job?: { brief: string; refinedBrief?: string | null };
}

/** The goal-card line for a locked part (found again by its part id on unlock). */
export const lockGoalLine = (part: { id: string; name: string }): string => `${part.name} (part "${part.id}", locked by the designer)`;
const isLockLine = (line: string, id: string): boolean => line.endsWith(`(part "${id}", locked by the designer)`);

/** The message into a running drawing session when the designer locks a part while it draws. */
export const lockLiveText = (part: { id: string; name: string }): string =>
  `[Designer lock] The designer just locked the part ${part.name} ("${part.id}"): it is approved as it is. From now on do not touch, redraw, move or re-export its layers or files, even if your task list still names it. Carry on with the other parts. First reply in one short line saying you will leave it alone.`;

function goalWithLock(rec: LockRec, part: { id: string; name: string }, locked: boolean): GoalCard {
  const goal = rec.o.goal ?? (rec.job ? goalFromBrief(rec.job) : { mustHave: [], mustAvoid: [], answers: [], locks: [] });
  const rest = goal.locks.filter((l) => !isLockLine(l, part.id));
  return { ...goal, locks: locked ? [...rest, lockGoalLine(part)].slice(-30) : rest };
}

/** The checker is applying verdicts to its own copy of the registry: a lock now would be overwritten. */
const BUSY: readonly JobState[] = ['STAGE_VERIFYING'];
const FINISHED: readonly JobState[] = ['DELIVERED', 'CANCELLED'];

/** Route `jobs/<id>/lock` body `{asset, locked}`: lock or unlock one part. */
export async function lockPart<R extends LockRec, A>(
  rec: R | undefined, raw: { asset?: unknown; locked?: unknown },
  io: { save: (r: R) => Promise<void>; okView: (r: R) => A; fail: (status: number, error: string) => A; now: () => number },
): Promise<A> {
  if (!rec) return io.fail(404, 'That job is not there.');
  if (typeof raw.asset !== 'string' || typeof raw.locked !== 'boolean') return io.fail(400, 'Pick a part and say lock or unlock.');
  if (FINISHED.includes(rec.o.state)) return io.fail(409, 'This job is finished.');
  if (BUSY.includes(rec.o.state)) return io.fail(409, 'The checker is looking at the parts right now. Try again in a moment.');
  const r = setPartLock(rec.o.registry, raw.asset, raw.locked, 'designer', io.now());
  if (!r.ok) return io.fail(409, r.error);
  const part = r.registry.find((a) => a.id === raw.asset)!;
  rec.o = { ...rec.o, registry: r.registry, goal: goalWithLock(rec, part, raw.locked) };
  if (raw.locked && rec.send) rec.send(lockLiveText(part));
  await io.save(rec);
  return io.okView(rec);
}
