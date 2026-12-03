/**
 * Agent screen (docs/agent-screen-brief.md): the panel on the agent's monitor follows one job — the one drawing,
 * else the one that needs the designer, else a paused one — and says so with one badge.
 */
import type { JobState } from './orchestration';
import type { JobView } from './production';

export type Badge = 'drawing' | 'needs-you' | 'paused' | 'idle';
export interface Focus { badge: Badge; job: JobView | null; label: string }

export const DRAWING = new Set<JobState>(['PRODUCTION', 'STAGE_VERIFYING', 'STAGE_CORRECTING', 'ASSEMBLY', 'FINAL_QA', 'EXPORTING', 'CONCEPT_GENERATING', 'CONCEPT_QA', 'ASSET_PLANNING']);
const GATES = new Set<JobState>(['CONCEPT_REVIEW', 'PASS_REVIEW', 'FINAL_REVIEW']);
const LABEL: Record<Badge, string> = {
  drawing: 'Drawing — hands off',
  'needs-you': 'Needs you',
  paused: 'Paused — fix it, then Resume',
  idle: 'Idle — nothing is drawing',
};

const isPaused = (j: JobView) => j.orchestration?.state === 'HUMAN_INTERVENTION_REQUIRED' && /^Paused/i.test(j.orchestration.blocker ?? '');

function badgeOf(j: JobView): Badge | null {
  const o = j.orchestration;
  if (!o) return null;
  if (o.question) return 'needs-you';
  if (DRAWING.has(o.state)) return 'drawing';
  if (GATES.has(o.state)) return 'needs-you';
  if (o.state === 'HUMAN_INTERVENTION_REQUIRED') return isPaused(j) ? 'paused' : 'needs-you';
  return null;
}

/** Drawing first (a drawing job with an open question shows needs-you), then needs-you, then paused; newest first. */
export function focusJob(jobs: JobView[]): Focus {
  const newest = [...jobs].sort((a, b) => b.createdAt - a.createdAt);
  for (const want of ['drawing', 'needs-you', 'paused'] as const) {
    const hit = newest.find((j) => {
      const b = badgeOf(j);
      return want === 'drawing' ? b === 'drawing' || (b === 'needs-you' && DRAWING.has(j.orchestration!.state)) : b === want;
    });
    if (hit) {
      const badge = badgeOf(hit)!;
      return { badge, job: hit, label: LABEL[badge] };
    }
  }
  return { badge: 'idle', job: null, label: LABEL.idle };
}

const title = (j: JobView) => j.templateTitle ?? j.styleName;

/** A desktop notice when the followed job starts needing the designer; null when nothing new happened. */
export function noticeFor(prev: Focus | null, next: Focus): { title: string; body: string; tag: string } | null {
  if (next.badge !== 'needs-you' && next.badge !== 'paused') return null;
  const key = (f: Focus | null) => (f?.job ? `${f.job.id}:${f.badge}:${f.job.orchestration?.state}:${f.job.orchestration?.question?.question ?? ''}` : '');
  if (key(prev) === key(next)) return null;
  const j = next.job!;
  const o = j.orchestration!;
  const what = o.question ? `The agent asks: ${o.question.question}` : o.state === 'HUMAN_INTERVENTION_REQUIRED' ? (o.blocker ?? 'The job is waiting.') : 'A gate is waiting for your approval.';
  return { title: `Lumora needs you — ${title(j)}`, body: `${title(j)}: ${what}`.slice(0, 200), tag: `lumora-${j.id}` };
}

export function popupFeatures(r: { x: number; y: number; w: number; h: number }): string {
  return `popup,left=${r.x},top=${r.y},width=${r.w},height=${r.h}`;
}
