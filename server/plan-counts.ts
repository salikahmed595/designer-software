/**
 * C2: the plan's body counts, checked by code before any drawing. For each planned part the anatomy packs it needs are
 * picked (the same way a job picks them: ./anatomy.ts pickAnatomy); every pack with counts adds its ranges for the
 * job's style. The plan must state each of those counts for that part, inside the range. A refused plan goes back to
 * the planner with the plain reason (planWithCounts), so the planner fixes it before a person ever sees it.
 *
 * Animals: when a part has a species pack (dragon, cat, Godzilla…), only that species pack's counts apply; human
 * ranges (5 fingers) are never forced on a claw or paw. Packs without counts and a missing library check nothing.
 */
import { pickAnatomy, type AnatomyLibrary } from './anatomy';
import type { DesignPlan } from '../src/state/plan';
import type { ProductionJob } from '../src/state/production';
import { COUNT_KEYS, COUNT_LABEL, WHOLE_COUNT, rangeText, rangesFor, type CountKey, type CountRanges, type PlanPartCounts } from '../src/state/plan-counts';

export interface CountProblem { part: string; key: CountKey; kind: 'missing' | 'wrong'; stated: number | null; range: { min: number; max: number } }
export type CountCheck = { ok: true; checked: number } | { ok: false; error: string; problems: CountProblem[] };
type Planned = { ok: true; plan: DesignPlan } | { ok: false; error: string };

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').replace(/\s*>\s*/g, ' > ').trim();

/** The ranges every planned part must state, by part name. Parts that need none are left out. */
export function requiredCounts(plan: DesignPlan, job: ProductionJob, lib: AnatomyLibrary | null): Array<{ part: string; ranges: CountRanges }> {
  if (!lib) return [];
  const speciesPacks = new Set(Object.values(lib.species).flat());
  const out: Array<{ part: string; ranges: CountRanges }> = [];
  for (const part of plan.parts) {
    const packs = pickAnatomy({ name: part.name, detail: part.detail }, { brief: job.brief, styleName: job.styleName }, lib);
    const animal = packs.some((p) => speciesPacks.has(p.name));
    const ranges: CountRanges = {};
    for (const p of packs) {
      if (!p.counts) continue;
      // an animal part: only its species pack's counts; a person's part: the part packs' counts (first pack wins)
      if (animal && !speciesPacks.has(p.name)) continue;
      for (const [k, r] of Object.entries(rangesFor(p.counts, job.styleId)) as Array<[CountKey, { min: number; max: number }]>) {
        if (!ranges[k]) ranges[k] = r;
      }
    }
    if (Object.keys(ranges).length) out.push({ part: part.name, ranges });
  }
  return out;
}

const plural = (key: CountKey, n: number): string => (key === 'tongueWidthPctOfMouth' ? `${n}${COUNT_LABEL[key]}` : `${n} ${COUNT_LABEL[key]}`);

/** Checks the plan's stated counts against the ranges for the job's style. */
export function checkPlanCounts(plan: DesignPlan, job: ProductionJob, lib: AnatomyLibrary | null): CountCheck {
  const need = requiredCounts(plan, job, lib);
  const stated = new Map<string, PlanPartCounts>();
  for (const c of plan.counts ?? []) if (!stated.has(norm(c.part))) stated.set(norm(c.part), c);
  const problems: CountProblem[] = [];
  let checked = 0;
  for (const { part, ranges } of need) {
    const s = stated.get(norm(part));
    for (const key of COUNT_KEYS) {
      const range = ranges[key];
      if (!range) continue;
      checked += 1;
      const v = s?.[key];
      if (typeof v !== 'number') problems.push({ part, key, kind: 'missing', stated: null, range });
      else if (v < range.min || v > range.max || (WHOLE_COUNT[key] && !Number.isInteger(v))) problems.push({ part, key, kind: 'wrong', stated: v, range });
    }
  }
  if (!problems.length) return { ok: true, checked };
  const style = job.styleName || 'this style';
  const lines = problems.map((p) => (p.kind === 'missing'
    ? `- "${p.part}": the plan does not say how many ${COUNT_LABEL[p.key]}. Add it to "counts" (${style}: ${rangeText(p.range)}).`
    : `- "${p.part}": ${plural(p.key, p.stated as number)} is wrong for ${style}. Use ${rangeText(p.range)}${WHOLE_COUNT[p.key] ? ' (a whole number)' : ''}.`));
  const error = [
    'The plan was refused before any drawing because its body counts are wrong or missing:',
    ...lines,
    'Fix the "counts" list (one entry per body part, named exactly as in "parts") and send the whole plan again.',
  ].join('\n');
  return { ok: false, error, problems };
}

/** Demo plans (made by code, no model): missing counts are filled with a value inside the style range; stated ones stay. */
export function fillMissingCounts(plan: DesignPlan, job: ProductionJob, lib: AnatomyLibrary | null): DesignPlan {
  const need = requiredCounts(plan, job, lib);
  if (!need.length) return plan;
  const counts: PlanPartCounts[] = (plan.counts ?? []).map((c) => ({ ...c }));
  for (const { part, ranges } of need) {
    let entry = counts.find((c) => norm(c.part) === norm(part));
    if (!entry) { entry = { part }; counts.push(entry); }
    for (const [k, r] of Object.entries(ranges) as Array<[CountKey, { min: number; max: number }]>) {
      if (typeof entry[k] !== 'number') entry[k] = r.max;
    }
  }
  return { ...plan, counts };
}

/**
 * Makes a plan and checks its counts. A refused plan is sent back to the planner (`make(note, previous)`) with the
 * plain reason first and the designer's own note after it, and the refused plan as the plan to revise, up to
 * `retries` times; then the reason is returned as the error. Planner failures pass through unchanged.
 */
export async function planWithCounts(
  make: (note: string | null, previous: DesignPlan | null) => Promise<Planned>,
  job: ProductionJob,
  note: string | null,
  previous: DesignPlan | null,
  lib: AnatomyLibrary | null,
  opts: { retries?: number; fillMissing?: boolean } = {},
): Promise<Planned> {
  const retries = opts.retries ?? 2;
  let made = await make(note, previous);
  for (let attempt = 0; ; attempt++) {
    if (!made.ok) return made;
    const plan = opts.fillMissing ? fillMissingCounts(made.plan, job, lib) : made.plan;
    const check = checkPlanCounts(plan, job, lib);
    if (check.ok) return { ok: true, plan };
    if (attempt >= retries) return { ok: false, error: check.error };
    made = await make(note ? `${check.error}\n\nThe designer's note (still follow it): ${note}` : check.error, plan);
  }
}
