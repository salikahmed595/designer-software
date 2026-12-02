/**
 * Designer feedback (production/feedback/feedback.jsonl): suggestions from jobs and the Skills screen, and the
 * notes a designer gives when sending a pass back at a gate. Feedback is untrusted data: it is only ever quoted to
 * the drafter as JSON, and it can change a skill only through a proposal the owner approves.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { FEEDBACK_SOURCES, FEEDBACK_STAGES, type FeedbackSource } from '../src/state/feedback';

export { FEEDBACK_SOURCES, FEEDBACK_STAGES, type FeedbackSource };

export interface NewFeedback {
  skill: string; artworkType: string | null; stage: string | null; note: string; jobId: string | null; source: FeedbackSource;
}
export interface FeedbackEntry extends NewFeedback { id: string; at: number; resolvedBy: string | null }

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const JOB_ID = /^[a-z0-9]{12}$/;
const SHORT_ID = /^[a-z0-9-]{1,40}$/;
export const MAX_NOTE = 1000;

export const cleanText = (s: unknown, max: number): string =>
  typeof s === 'string' ? s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';

export function cleanFeedback(raw: unknown): { ok: true; entry: NewFeedback } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Send the suggestion as an object.' };
  const r = raw as Record<string, unknown>;
  if (typeof r.skill !== 'string' || !SKILL_NAME.test(r.skill)) return { ok: false, error: 'Pick which skill the suggestion is for.' };
  const note = cleanText(r.note, MAX_NOTE);
  if (note.length < 5) return { ok: false, error: 'Write what should be better (a few words at least).' };
  const stage = r.stage === undefined || r.stage === null || r.stage === '' ? null : r.stage;
  if (stage !== null && !(FEEDBACK_STAGES as readonly unknown[]).includes(stage)) return { ok: false, error: 'Unknown stage.' };
  const source = r.source === undefined ? 'suggestion' : r.source;
  if (!(FEEDBACK_SOURCES as readonly unknown[]).includes(source)) return { ok: false, error: 'Unknown source.' };
  return {
    ok: true,
    entry: {
      skill: r.skill, artworkType: typeof r.artworkType === 'string' && SHORT_ID.test(r.artworkType) ? r.artworkType : null,
      stage: stage as string | null, note, jobId: typeof r.jobId === 'string' && JOB_ID.test(r.jobId) ? r.jobId : null, source: source as FeedbackSource,
    },
  };
}

export async function readFeedback(file: string): Promise<FeedbackEntry[]> {
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  const out: FeedbackEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as FeedbackEntry;
      if (typeof e.id === 'string' && typeof e.note === 'string' && typeof e.skill === 'string') out.push({ ...e, resolvedBy: e.resolvedBy ?? null });
    } catch {
      /* a broken line is skipped */
    }
  }
  return out;
}

/** Changes to the store run one at a time (append and the resolve rewrite never overlap). */
let lock: Promise<unknown> = Promise.resolve();
function locked<T>(work: () => Promise<T>): Promise<T> {
  const run = lock.then(work, work);
  lock = run.catch(() => undefined);
  return run;
}

export function appendFeedback(file: string, entry: NewFeedback, at = Date.now()): Promise<FeedbackEntry> {
  return locked(async () => {
    const full: FeedbackEntry = { id: randomBytes(6).toString('hex'), at, ...entry, resolvedBy: null };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.appendFile(file, `${JSON.stringify(full)}\n`);
    return full;
  });
}

/** Feedback answered by an approved proposal is marked resolved (kept for the record). */
export function markResolved(file: string, ids: string[], proposalId: string): Promise<void> {
  return locked(async () => {
    if (ids.length === 0) return;
    const want = new Set(ids);
    const all = (await readFeedback(file)).map((e) => (want.has(e.id) && !e.resolvedBy ? { ...e, resolvedBy: proposalId } : e));
    const tmp = `${file}.tmp`;
    await fs.writeFile(tmp, all.map((e) => JSON.stringify(e)).join('\n') + (all.length ? '\n' : ''));
    await fs.rename(tmp, file);
  });
}
