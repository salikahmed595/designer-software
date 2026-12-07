/**
 * The job time budget (owner, 2026-12-07): a whole job, from the brief to the export, gets about 20 minutes of machine
 * time, not hours. Each drawing run is time-boxed (the agent is told the box and stopped at its end), a pass gets one
 * correction run at most, and then the designer's gate decides with the open findings shown, instead of the server
 * looping on its own. LUMORA_JOB_MINUTES changes the total (10–240); "off" brings back the old unbounded behaviour.
 */
export type SpeedPass = 'comp' | 'color' | 'lineart' | 'done';

export interface SpeedPlan {
  totalMinutes: number;
  /** the three thumbnails, made at the same time */
  thumbnails: number;
  /** minutes for the first drawing run of each pass ('done' = a correction after Gate 3) */
  pass: Record<SpeedPass, number>;
  /** verifiers, final review, structure check and export together */
  overhead: number;
  /** drawing runs per pass (the first run plus one correction); then the gate */
  runsPerPass: number;
}

const DEFAULT_MINUTES = 20;
// shares of the 20-minute job: 2 thumbnails + 3 comp + 4 colour + 5 line art + 4 checks/export = 18, 2 minutes spare
const SHARE = { thumbnails: 2, comp: 3, color: 4, lineart: 5, done: 2, overhead: 4 } as const;

export function speedPlan(env: Record<string, string | undefined>): SpeedPlan | null {
  const raw = env.LUMORA_JOB_MINUTES?.trim().toLowerCase();
  if (raw === 'off') return null;
  const n = raw ? Number(raw) : NaN;
  const total = Number.isFinite(n) && n >= 10 && n <= 240 ? n : DEFAULT_MINUTES;
  const k = total / DEFAULT_MINUTES;
  return {
    totalMinutes: total,
    thumbnails: SHARE.thumbnails * k,
    pass: { comp: SHARE.comp * k, color: SHARE.color * k, lineart: SHARE.lineart * k, done: SHARE.done * k },
    overhead: SHARE.overhead * k,
    runsPerPass: 2,
  };
}

/** The time box of one drawing run: a correction inside a pass gets half the pass (never under 1.5 minutes). */
export function creatorMinutes(s: SpeedPlan, pass: SpeedPass, correction: boolean): number {
  const full = s.pass[pass];
  return correction && pass !== 'done' ? Math.max(1.5, full / 2) : full;
}

/** What the drawing agent is told about its time box. */
export function speedBlock(minutes: number): string {
  const m = Math.round(minutes * 10) / 10;
  const saveBy = Math.max(1, Math.floor(m - 1));
  return [
    `## Time box: ${m} minutes (hard stop)`,
    `This run is stopped after ${m} minutes of wall-clock time; the whole job has about 20 minutes. Speed is a requirement.`,
    '- Work in few, large steps: draw each asset straight from its blueprint SVG geometry, one path_svg call per shape, then set styles in batches. Do not inspect or re-export after every shape.',
    '- Do this pass only. No polishing beyond what the pass asks for; the designer gives notes at the gate.',
    '- Write each stage report as soon as its asset is done, so a stop at the time box keeps the finished work.',
    `- Save the master files and export production/output/preview.png by minute ${saveBy} at the latest, even if a detail is unfinished; list what is unfinished in the stage report.`,
  ].join('\n');
}
