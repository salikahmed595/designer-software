/**
 * C4 mouth-first (server side): a quick look at the riskiest part before the rest of the run is spent.
 *
 * The drawing prompt already orders the riskiest part first (src/state/production.ts riskOrder). This module adds a
 * part-done hook (run-map's addPartStageHook): when the part the job settings name ("pause after", default the
 * riskiest part: mouth/teeth, then hands/paws, then eyes) finishes a stage, the run is stopped exactly like the
 * designer's Pause (the drawing session and the files are kept) and the part's capture is copied to
 * control/part-look.png for the designer to see. Each part is looked at once per pass.
 *
 * Nothing in this module ever resumes, queues or moves a job, and it never marks a job as limit-paused: the parked job
 * waits until the designer acts (Resume, Resume with a note, Redo this part). See mouth-first.test.ts.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pauseTarget, type PartLook } from '../src/state/job-settings';
import type { Orchestration, Stage } from '../src/state/orchestration';
import { STAGE_LABEL } from '../src/state/orchestration';
import { partRisk, riskiestPart } from '../src/state/production';
import { addPartStageHook, type RunRec } from './run-map';

type Rec = RunRec & { job: RunRec['job'] & { anatomy?: Record<string, string[]> } };

const LOOK_FILE = 'part-look.png';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_CAPTURE_BYTES = 25 * 1024 * 1024;
/** only a capture path the drawing prompt asks for: evidence/<asset>/<stage>/<run>/<name>.png */
const CAPTURE_PATH = /^evidence\/[a-z0-9][a-z0-9-]{0,63}\/[a-z_]{1,20}\/[0-9]{1,5}\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,80}\.png$/;

/** The part this job stops after for a look, or null when the look is off or no part is risky. */
export function lookTarget(rec: Pick<Rec, 'o' | 'job'>): string | null {
  const t = pauseTarget(rec.o.settings);
  if (t === 'off') return null;
  if (t !== 'auto') return rec.o.registry.some((a) => a.id === t) ? t : null;
  return riskiestPart(rec.o.registry, rec.job.anatomy ?? {})?.id ?? null;
}

/** The parked look's picture, only while the job waits on that look (null otherwise). */
export function partLookFile(jobsDir: string, id: string, o: Pick<Orchestration, 'state' | 'productionRuns' | 'mouthFirst'>): string | null {
  const look = o.mouthFirst?.look;
  if (!/^[a-z0-9]+$/.test(id) || o.state !== 'HUMAN_INTERVENTION_REQUIRED' || !look?.capture || look.run !== o.productionRuns) return null;
  return path.join(jobsDir, id, 'control', LOOK_FILE);
}

/** The stage report's first capture, copied to control/part-look.png when it is a real PNG inside the production folder. */
async function copyCapture(rec: Rec, asset: string, stage: Stage): Promise<boolean> {
  let captures: unknown;
  try {
    captures = (JSON.parse(await fs.readFile(path.join(rec.paths.production, 'stages', asset, `${stage}.json`), 'utf8')) as { captures?: unknown }).captures;
  } catch {
    return false;
  }
  if (!Array.isArray(captures)) return false;
  const rel = captures.find((c): c is string => typeof c === 'string' && CAPTURE_PATH.test(c) && !c.includes('..'));
  if (!rel) return false;
  const file = path.resolve(rec.paths.production, rel);
  if (!file.startsWith(path.resolve(rec.paths.production) + path.sep)) return false;
  const st = await fs.stat(file).catch(() => null);
  if (!st?.isFile() || st.size > MAX_CAPTURE_BYTES) return false;
  const bytes = await fs.readFile(file);
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  await fs.mkdir(rec.paths.control, { recursive: true });
  await fs.writeFile(path.join(rec.paths.control, LOOK_FILE), bytes);
  return true;
}

/**
 * The hook: the look part finished a stage while the run draws, so the run is stopped like Pause. Decided at once
 * (so it fires once), then the capture is copied and a line saved in control/part-looks.jsonl, then the run stops.
 */
async function mouthFirstHook(job: RunRec, asset: string, stage: Stage): Promise<void> {
  const rec = job as Rec;
  if (rec.o.state !== 'PRODUCTION' || !rec.abort || rec.pausing) return;
  if (lookTarget(rec) !== asset) return;
  const pass = rec.o.pass ?? 'comp';
  const key = `${pass}/${asset}`;
  const before = rec.o.mouthFirst ?? { seen: [], look: null };
  if (before.seen.includes(key)) return;
  const part = rec.o.registry.find((a) => a.id === asset);
  const name = part?.name ?? asset;
  const risk = part ? partRisk(part, rec.job.anatomy?.[asset] ?? []) : null;
  const abort = rec.abort;
  rec.pausing = `Paused for a quick look: ${name}${risk ? ` (${risk.label})` : ''} is done (${STAGE_LABEL[stage]}), before the rest of the run is spent. Its capture is shown here. Look at it, then press Resume to go on, Resume with a note to steer it, or Redo this part. Nothing goes on until you do. (Change or turn off this look under Job settings → Pause for a quick look after.)`;
  const look: PartLook = { asset, name, stage, pass, run: rec.o.productionRuns, at: Date.now(), capture: false, label: risk?.label ?? null };
  rec.o = { ...rec.o, mouthFirst: { seen: [...before.seen, key].slice(-40), look } };
  try {
    const capture = await copyCapture(rec, asset, stage).catch(() => false);
    if (capture && rec.o.mouthFirst?.look === look) rec.o = { ...rec.o, mouthFirst: { ...rec.o.mouthFirst, look: { ...look, capture } } };
    await fs.mkdir(rec.paths.control, { recursive: true });
    await fs.appendFile(path.join(rec.paths.control, 'part-looks.jsonl'), `${JSON.stringify({ run: look.run, at: look.at, pass, asset, stage, label: look.label, capture })}\n`);
  } finally {
    abort.abort();
  }
}

addPartStageHook('mouth-first', mouthFirstHook);
