/**
 * Server side of "see everything" (build plan E1 + D3): the client pictures for the planner and every checker,
 * the concept prompt's cut warnings, and the hands-off pause evidence on disk. Pure rules live in
 * src/state/see-everything.ts; this file only adds paths and files.
 */
import { appendFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { briefForAI } from '../src/state/brief-refine';
import { conceptPrompt, type StyleContract } from '../src/state/orchestration';
import { conceptCutWarnings, planReferences, type ClientReference, type TouchEvidence } from '../src/state/see-everything';
import type { ProductionJob } from '../src/state/production';

type StoredPictures = { reference: { file: string; role: string } | null; moreReferences?: Array<{ file: string; role: string }> };

/** Every client picture saved with a job (brief/reference.ext, brief/reference-more-N.ext), main first, as absolute paths. */
export function clientReferencesOf(job: StoredPictures, briefDir: string): ClientReference[] {
  return [...(job.reference ? [job.reference] : []), ...(job.moreReferences ?? [])].map((r) => ({ file: path.join(briefDir, r.file), role: r.role }));
}

/** The planner's folder gets every client picture, not only the main one. */
export async function writePlanReferences(job: Pick<ProductionJob, 'reference' | 'moreReferences'>, dir: string): Promise<void> {
  for (const r of planReferences(job)) await fs.writeFile(path.join(dir, r.file), Buffer.from(r.base64, 'base64'));
}

/** What the concept prompt for this job and these notes cuts (empty when nothing). */
export function conceptCuts(contract: StyleContract, job: Parameters<typeof conceptPrompt>[1], notes: string[]): string[] {
  return conceptCutWarnings(briefForAI(job).length, notes, conceptPrompt(contract, job, notes).length);
}

/** Adds warnings to a job's status (deduplicated, newest last, at most 20). */
export function withCutWarnings<T extends { cutWarnings?: string[] }>(o: T, warnings: string[]): T {
  const have = o.cutWarnings ?? [];
  const add = warnings.filter((w) => !have.includes(w));
  return add.length ? { ...o, cutWarnings: [...have, ...add].slice(-20) } : o;
}

/** Each paused job's logs/hands-off.jsonl gets what the watch saw and when. Returns the ids unchanged. */
export function recordHandsOff(ids: string[], evidence: TouchEvidence | undefined, logsOf: (id: string) => string | undefined): string[] {
  if (evidence) {
    for (const id of ids) {
      const dir = logsOf(id);
      if (!dir) continue;
      try {
        appendFileSync(path.join(dir, 'hands-off.jsonl'), `${JSON.stringify({ ...evidence, job: id })}\n`);
      } catch {
        /* the pause still happens; the job's blocker note carries the same evidence */
      }
    }
  }
  return ids;
}
