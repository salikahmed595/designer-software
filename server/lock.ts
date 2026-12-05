/**
 * D1 lock a part: the designer marks a part "approved, don't touch" at any gate or while drawing, and can unlock it.
 *
 * A locked part (`AssetRecord.locked`) is skipped by every registry rule in src/state/orchestration.ts: runs do not
 * mark it executing, its stage reports and verdicts are ignored, corrections and final-review targets never reopen it,
 * it gets no verifier item, and it does not hold a pass back. The creator prompt lists it as off-limits
 * (`lockedParts`, passed to buildOrchestratedPrompt). The designer must unlock it before a redo or rewind.
 *
 * This module only edits the registry and saves: it never starts, resumes or moves a job.
 */
import type { AssetRecord, JobState, Orchestration, StageStatus } from '../src/state/orchestration';
import { STAGES, stageDone } from '../src/state/orchestration';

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
export interface LockRec { o: Orchestration }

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
  rec.o = { ...rec.o, registry: r.registry };
  await io.save(rec);
  return io.okView(rec);
}
