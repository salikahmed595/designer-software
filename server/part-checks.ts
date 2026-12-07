/**
 * C3 + C5 part checks (server side). Build plan 2026-12-05, thread part-checks; research 03.
 *
 * C3: a part-done hook (run-map's addPartStageHook). When a risky part (mouth/teeth, hands/paws, eyes, or any part the
 * plan gives body counts) finishes a stage, its stage report's optional "shapes" (the named shapes the connector
 * lists, e.g. "hand-L/finger-2" with bounds) are counted and measured by code at once (src/state/part-checks.ts):
 * fingers/toes per hand/foot against the plan, fingers not fused, teeth mirrored, eye sizes matched, legs counted.
 * The result is one line in the live run map (RunMap.checks) and a line in control/part-checks.jsonl. It reports
 * only: it never stops, pauses, resumes or moves a job.
 *
 * C5: partCropBlock gives the stage verifier a zoomed crop of each risky part on plain white (server/raster.ts
 * knockOutBackground + concept-critique's zoomCrop), numbered, with one yes/no question per check, the code's own
 * counts, and never the subject's name (VLMs count worse when told what the subject is).
 *
 * The hook is registered when this module is loaded (server/orchestrator.ts imports it, like mouth-first).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { STAGE_LABEL, type Stage } from '../src/state/orchestration';
import { CROP_QUESTIONS, MAX_CHECK_LINES, checkLineText, checkPartShapes, cropKind, parseShapes, type PartCheckLine, type ShapeCheck } from '../src/state/part-checks';
import type { PlanPartCounts } from '../src/state/plan-counts';
import { partRisk } from '../src/state/production';
import { zoomCrop } from './concept-critique';
import type { VerifierRun } from './orchestrator';
import { decodePng, encodePng, knockOutBackground } from './raster';
import { addPartStageHook, type RunRec } from './run-map';

type Rec = RunRec & { job: RunRec['job'] & { anatomy?: Record<string, string[]>; plan: (RunRec['job']['plan'] & { counts?: PlanPartCounts[] }) | null } };

const LOG = 'part-checks.jsonl';
const MAX_CROPS = 8;
const MAX_CAPTURE_BYTES = 25 * 1024 * 1024;
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').replace(/\s*>\s*/g, ' > ').trim();

/** The plan's stated counts for one part (by its name), or null. */
function planCounts(rec: Rec, name: string): PlanPartCounts | null {
  return rec.job.plan?.counts?.find((c) => norm(c.part) === norm(name)) ?? null;
}

/** Checks one part's stage now. Returns the result, or null when the part is not risky (nothing is recorded). */
export async function checkPartStage(job: RunRec, asset: string, stage: Stage, at = Date.now()): Promise<ShapeCheck | null> {
  const rec = job as Rec;
  const part = rec.o.registry.find((a) => a.id === asset);
  if (!part) return null;
  const counts = planCounts(rec, part.name);
  if (!partRisk(part, rec.job.anatomy?.[asset] ?? []) && !counts) return null;
  let report: Record<string, unknown> | null = null;
  try {
    report = JSON.parse(await fs.readFile(path.join(rec.paths.production, 'stages', asset, `${stage}.json`), 'utf8')) as Record<string, unknown>;
  } catch {
    /* no readable stage report: not checked */
  }
  if (report && report.status !== 'passed') return null;
  const shapes = report ? parseShapes(report.shapes) : null;
  const why = !report ? 'the stage report could not be read.' : !shapes ? 'the stage report has no shape list from the connector.' : undefined;
  const result: ShapeCheck = shapes ? checkPartShapes(shapes, counts) : { status: 'not_checked', problems: [], counted: [], compared: false };
  const line: PartCheckLine = { at, asset, stage, status: result.status, text: checkLineText(part.name, STAGE_LABEL[stage], result, why) };
  // the live view first (the designer sees it at once), then the record
  const map = rec.live.runMap;
  if (map) rec.live = { ...rec.live, runMap: { ...map, checks: [...(map.checks ?? []), line].slice(-MAX_CHECK_LINES) } };
  await fs.mkdir(rec.paths.control, { recursive: true });
  await fs.appendFile(path.join(rec.paths.control, LOG), `${JSON.stringify({ run: rec.o.productionRuns, at, pass: rec.o.pass ?? null, asset, stage, status: result.status, problems: result.problems, counted: result.counted, compared: result.compared === true })}\n`);
  return result;
}

addPartStageHook('part-checks', async (job, asset, stage) => {
  if (job.o.state !== 'PRODUCTION') return;
  await checkPartStage(job, asset, stage);
});

/* ---------- C5: the stage verifier's crops ---------- */

/** The latest code check of each asset/stage in this job (control/part-checks.jsonl). */
async function codeChecks(control: string): Promise<Map<string, { status: string; problems: string[]; compared: boolean }>> {
  const out = new Map<string, { status: string; problems: string[]; compared: boolean }>();
  const text = await fs.readFile(path.join(control, LOG), 'utf8').catch(() => '');
  for (const l of text.split('\n')) {
    try {
      const r = JSON.parse(l) as { asset?: unknown; stage?: unknown; status?: unknown; problems?: unknown; compared?: unknown };
      if (typeof r.asset === 'string' && typeof r.stage === 'string' && typeof r.status === 'string') {
        out.set(`${r.asset}/${r.stage}`, { status: r.status, problems: Array.isArray(r.problems) ? r.problems.filter((p): p is string => typeof p === 'string').slice(0, 6) : [], compared: r.compared === true });
      }
    } catch {
      /* a broken line is skipped */
    }
  }
  return out;
}

/** The capture to crop: the part alone if the agent gave one, else the detail capture, else the first capture. */
function pickCapture(evidence: readonly string[]): string | undefined {
  const pngs = evidence.filter((e) => /\.png$/i.test(e));
  return pngs.find((e) => /alone/i.test(path.basename(e))) ?? pngs.find((e) => /detail/i.test(path.basename(e))) ?? pngs[0];
}

/** Text without the part's name or id (the reviewer must not be told what the subject is). */
function unnamed(text: string, words: string[]): string {
  let out = text;
  for (const w of words.filter((x) => x.trim().length > 1)) out = out.split(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')).join('part');
  return out;
}

/**
 * The verifier prompt lines for the risky parts: one zoomed plain-background crop per item (written to dir/crops),
 * numbered questions (crop.question) that each take a yes or no, and the code's counts. [] when no item has a crop.
 */
export async function partCropBlock(run: VerifierRun, dir: string): Promise<string[]> {
  const prod = path.resolve(run.paths.production);
  const checks = await codeChecks(run.paths.control);
  const crops: string[] = [];
  for (const [n, item] of run.items.entries()) {
    if (crops.length >= MAX_CROPS) break;
    if (item.claimed !== 'passed') continue;
    const kind = cropKind({ name: item.name }, (item.anatomy ?? []).map((p) => p.name));
    const rel = kind ? pickCapture(item.evidence) : undefined;
    if (!kind || !rel) continue;
    const file = path.resolve(prod, rel);
    if (!file.startsWith(prod + path.sep)) continue;
    const st = await fs.stat(file).catch(() => null);
    if (!st?.isFile() || st.size > MAX_CAPTURE_BYTES) continue;
    let crop: Buffer | null = null;
    try {
      crop = zoomCrop(encodePng(knockOutBackground(decodePng(await fs.readFile(file)))));
    } catch {
      crop = null;
    }
    if (!crop) continue;
    const k = crops.length + 1;
    const out = path.join(dir, 'crops', `crop-${k}.png`);
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, crop);
    const q = CROP_QUESTIONS[kind];
    const code = checks.get(`${item.asset}/${item.stage}`);
    crops.push([
      `Crop ${k} (item ${n + 1}): ${q.noun}, alone on plain white. Read it: ${out}`,
      ...q.questions.map((text, i) => `   ${k}.${i + 1} ${text} (yes/no)`),
      ...(code?.status === 'fail' ? [`   Code counted from the agent's own shapes: ${unnamed(code.problems.join(' '), [item.asset, item.name])} If the crop agrees, it is a defect.`]
        // "match" only when code really compared a count with the plan (an older line without `compared` does not say so)
        : code?.status === 'ok' && code.compared ? ['   Code counted the agent\'s own shapes: the counts match the plan.'] : []),
    ].join('\n'));
  }
  if (!crops.length) return [];
  return [
    'PART CROPS: zoomed pictures of single risky parts, cut out by the studio from the captures above and put on plain white.',
    'For each crop, Read it, then answer its numbered questions one at a time, each with yes or no. Do not count anything yourself (code counts). A "yes" is a defect of the item in brackets: add it to that item\'s defects with region "crop <n>, question <n.m>" and where on the part.',
    ...crops,
    '',
  ];
}
