/**
 * E5 (build plan 2026-12-05): each thumbnail is scored against the brief requirements before the designer picks,
 * e.g. "11/12 met · missing R07". Advisory only: a failed or missing score never blocks, retries or fails anything.
 */
import { checkFrom, ledgerFor, type ReqAnswer, type ReqCheck, type Requirement } from '../src/state/requirements';

export type ScoreThumbnail = (r: { file: string; requirements: Requirement[]; jobId: string; workDir: string; signal?: AbortSignal }) => Promise<ReqAnswer[] | null>;

export async function scoreThumbnail(
  score: ScoreThumbnail | undefined,
  r: { file: string; job: Parameters<typeof ledgerFor>[0]; jobId: string; workDir: string; at: number; signal?: AbortSignal },
): Promise<ReqCheck | null> {
  const items = ledgerFor(r.job).items;
  if (!score || !items.length) return null;
  try {
    const answers = await score({ file: r.file, requirements: items, jobId: r.jobId, workDir: r.workDir, signal: r.signal });
    return answers ? checkFrom(items, answers, 'thumbnail', r.at) : null;
  } catch {
    return null;
  }
}
