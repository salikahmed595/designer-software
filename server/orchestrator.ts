/**
 * The orchestrator (dev server only, this computer only): runs every AI-assisted job through the master
 * orchestration (skill universal-artwork-production-agent). It — not the drawing agent — makes every state
 * transition, persists it with its evidence, and decides from files on disk and the independent verifier's verdicts.
 *
 * Job folder (spec §12):
 *   status.json                    the job view + its orchestration record (state, history, concept, registry, approvals)
 *   brief/job.json, brief/reference.*            the brief as data (read-only reference)
 *   concepts/reference_only/concept-vN.png|json  AI concepts: shown to the designer, never reachable from production
 *   approvals/concept.json, approvals/final.json who approved what, when, which exact version/hash
 *   plans/style_contract.json, plans/asset_registry.json
 *   production/                    the drawing agent's ONLY folder: job.json, stages/, checkpoints/, evidence/, output/
 *   control/                       per-run connector config, guard config, settings, prompts, agent logs
 *   logs/transitions.jsonl, logs/verification.jsonl
 *   exports/, final_report.json    written only after the designer approved one exact version
 */
import { cleanSettings, pinText, renderSettings, type JobSettings } from '../src/state/job-settings';
import { createHash, randomBytes } from 'node:crypto';
import { briefForAI } from '../src/state/brief-refine';
import { checkFrom, ledgerFor, type ReqLedger } from '../src/state/requirements';
import { scoreThumbnail, type ScoreThumbnail } from './requirements-check';
import { describeTouch, keepNote, type ClientReference, type TouchEvidence } from '../src/state/see-everything';
import { clientReferencesOf, conceptCuts, recordHandsOff, withCutWarnings } from './see-everything';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import {
  MAX_CONCEPT_ATTEMPTS, STAGES, THUMBNAILS, THUMBNAIL_HINT, THUMBNAIL_OPTIONS, activeStages, applyStageReports, applyVerdicts, approveConcept as approveConceptRule, approveFinal as approveFinalRule,
  approvePass as approvePassRule, passInfo, passStages, type Pass,
  buildRegistry, conceptPrompt, conceptQa, markExecuting, newOrchestration, conceptSize, openDefects, pngSize, registrySummary,
  reopenStages, styleContractFor, transition, unblock, viewStatus,
  addDecision, notStarted, stageDone, STAGE_LABEL as STAGE_NAME,
  type Actor, type CheckedReport, type ConceptVersion, type DesignerDecision, type JobState, type Orchestration, type Stage, type StyleContract, type Verdict,
} from '../src/state/orchestration';
import {
  BREAKDOWN_FILES, DELIVERY_PNG, SOURCE_FILES, buildOrchestratedPrompt, judgeResult, withOrchestration, type Blueprint,
  type DownloadFile, type JobView, type ProductionJob, type RunnerKind,
} from '../src/state/production';
import { ART_STYLES } from '../src/state/styles';
import { appFor, engineOf, type EngineId } from '../src/state/engines';
import { psdLayerCountOfFile } from './files';
import { findConceptCopies, guardConfig, jobPaths, productionMcpConfig, productionSettings, sha256File, type JobPaths } from './gate';
import { rulesBlock } from './rules';
import { conceptAnatomy, type ConceptCritic } from './concept-critique';
import { MAX_DRAW_RUN_ANATOMY_CHARS, anatomyBlockReport, anatomyForAssetsReport, freezeAnatomy, pickJobAnatomy, readFrozenAnatomy, type AnatomyLibrary, type AnatomyPack, type AssetAnatomy } from './anatomy';
import { conceptAppeal } from './appeal';
import type { LimitHit } from './limits';
import { FINAL_OPTION, backToThumbnails, finalConceptMessage, finalConceptRequest, pickThumbnail, type FinalConceptStart } from './concept-gate';
import { FEEDBACK_STAGES, STAGE_LABEL, type FeedbackStage } from '../src/state/feedback';
import {
  MAX_QUESTIONS_PER_PASS, addAnswer, alreadyAnswered, applyLive, cleanGoal, emptyLive, goalFromBrief, guidanceText, parseQuestion, readLiveLine,
  redoPartRule, renderGoal, rewindRule, type CheckpointRef, type LiveState,
} from '../src/state/studio-live';
import type { LiveChannel } from './process';
import { runMapEvent, setBreakpoints as setRunBreakpoints, startRunMap, stepPlanBlock } from './run-map';
import { lockedParts, lockPart as lockPartAction } from './lock';
import './mouth-first';
import './part-checks';

/** How a designer note is also saved as skill feedback: as a gate note, as a change request, or not at all. */
type Record_ = { source: 'gate' | 'change'; stage?: string | null } | null;
/** The production stage a change request reopens on a delivered job (shading is part of the colour pass; text is line art). */
const CHANGE_STAGE: Record<FeedbackStage, Stage | null> = { comp: 'comp', color: 'color', shading: 'color', sketch: 'sketch', line_art: 'line_art', text: 'line_art', concept: 'comp', final: null };
/** A concept preview image, or why it could not be made. */
type ConceptImage = { ok: true; png: Buffer; model: string } | { ok: false; error: string };
import { judgeFinalReview, structureProblems, type FinalReviewReply, type StructureReport } from '../src/state/quality';
import { runSellableCheck } from './sellable';
import { partRedoMessage, runPartRedo, startPartRedo, stopPartRedo, type ConceptPartRunner } from './concept-part';
import { runPaletteCheck } from './palette';
import { creatorMinutes, speedBlock, type SpeedPlan } from './speed';
import { paletteNote } from '../src/state/traits';

export type StoredJobData = Omit<ProductionJob, 'reference' | 'moreReferences'> & {
  reference: { file: string; ext: string; role: string } | null;
  /** extra references saved as brief/reference-more-N.ext */
  moreReferences?: Array<{ file: string; ext: string; role: string }>;
  /** the studio rules (rules.md) as they were when the job was made; copied to brief/rules.md */
  studioRules?: string | null;
  /** anatomy pack names per asset id, frozen when the job was made; the packs themselves are in brief/anatomy/<assetId>.md */
  anatomy?: Record<string, string[]>;
};

export interface CreatorRun {
  jobId: string; job: StoredJobData; paths: JobPaths; prompt: string; files: { mcp: string; settings: string }; run: number; logFile: string; signal: AbortSignal;
  /** slice C: the live channel (stream-json in and out) and the session to continue (prompt is then the message) */
  live?: LiveChannel;
  resumeSession?: string | null;
  /** this job's turn cap for the drawing agent (job settings); null = the creator role's cap in models.json */
  maxTurns?: number | null;
  /** the run's time box (job time budget); null = the creator's default timeout */
  timeoutMs?: number | null;
}
export interface VerifierItem {
  asset: string; name: string; app: string; stage: Stage; claimed: 'passed' | 'not_applicable'; reason: string | null; evidence: string[]; checkpoint: string | null; defectsBefore: string[];
  /** the anatomy packs frozen for this asset (the verifier gets only their Defects) */
  anatomy?: AnatomyPack[];
}
export interface VerifierRun {
  jobId: string; paths: JobPaths; items: VerifierItem[]; contract: StyleContract | null; brief: string; run: number; signal: AbortSignal;
  /** the locked concept (absolute path): the verifier may Read it to judge fidelity; it never reaches production */
  concept: string | null;
  /** the studio rules (rules.md) for this job, or null when there are none */
  rules?: string | null;
  /** the designer's decisions for the job and its parts (authoritative over the verifier) */
  decisions?: DesignerDecision[];
  /** see-everything E1: every client reference picture (absolute paths), main first */
  clientReferences?: ClientReference[];
  /** E2: the brief requirements and which part serves which ids */
  requirements?: ReqLedger;
}

/** The final art review of the assembled artwork (spec §13). Paths are absolute. */
export interface FinalReviewRun {
  jobId: string; paths: JobPaths; run: number; signal: AbortSignal;
  /** the flattened finished artwork */
  preview: string;
  /** the last capture of each asset (its latest stage), for detail */
  details: string[];
  size: string; text: string; brief: string; contract: StyleContract | null;
  assets: Array<{ id: string; name: string; app: string; detail: string }>;
  concept: string | null;
  /** designer-approved professional reference artwork for this style / artwork type (may be empty) */
  references: string[];
  /** the studio rules (rules.md) for this job, or null when there are none */
  rules?: string | null;
  /** the anatomy packs frozen per asset (only assets that have some); the reviewer gets only their Defects */
  anatomy?: AssetAnatomy[];
  /** the designer's decisions for the job and its parts (authoritative over the reviewer) */
  decisions?: DesignerDecision[];
  /** see-everything E1: every client reference picture (absolute paths), main first */
  clientReferences?: ClientReference[];
  /** E2: the brief requirements (the reviewer answers every id) */
  requirements?: ReqLedger;
}

/** What the concept maker is asked for: the art direction, the canvas, the planned assets and the client references. */
/** a planned asset id (a slug), safe as a file name */
const ASSET_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;

export interface ConceptRequest {
  prompt: string; size: string; attempt: number; jobId: string;
  /** the preview canvas (the concept PNG's size) */
  canvas: { width: number; height: number };
  /** the planned assets, back to front, with the ids production will use */
  parts: Array<{ id: string; name: string; detail: string }>;
  /** the client's reference images (absolute paths in brief/) with their roles */
  references: Array<{ file: string; role: string }>;
  /** a folder of its own for the run's prompt and log (under the job's control folder; never production) */
  workDir: string;
  /** aborted when the designer presses Stop */
  signal?: AbortSignal;
  /** B1 (server/concept-gate.ts): the final concept runs on the `concept` role and starts from the picked thumbnail */
  role?: 'preview' | 'concept'; startFrom?: FinalConceptStart | null;
}
/** A concept: the merged PNG, and for a vector preview every asset as its own SVG + PNG. */
export type ConceptResult =
  | (Extract<ConceptImage, { ok: true }> & {
    description?: string | null;
    vector?: { finalSvg: string; assets: Array<{ id: string; name: string; svg: string; png: Buffer }> };
  })
  /** retry: the reply was unusable (bad JSON, missing or refused assets), so another attempt may work */
  | (Extract<ConceptImage, { ok: false }> & { limit?: LimitHit | null; retry?: boolean });

export interface OrchestratorDeps {
  jobsDir: string;
  now?: () => number;
  /** false = approved jobs wait at ASSET_PLANNING */
  canRun: () => boolean;
  runnerKind: () => RunnerKind;
  claudeJson: () => Promise<string>;
  nodeBin: string;
  generateConcept: (r: ConceptRequest) => Promise<ConceptResult>;
  /** structure check of artwork.ai before Gate 4 (Illustrator connector doc_structure); without it the check is reported as not run */
  checkStructure?: (r: { file: string; jobId: string }) => Promise<{ ok: true; report: StructureReport } | { ok: false; error: string }>;
  /** thumbnails per concept round (flow diagram: 3); the designer picks one */
  thumbnails?: number;
  /** B2: the read-only anatomy critic of the final concept (server/concept-critique.ts); advisory, never fails an attempt */
  critiqueConcept?: ConceptCritic;
  /** B3: redraws only the noted part(s) of the final concept (server/concept-part.ts); absent = "Redo this part" is off */
  generateConceptPart?: ConceptPartRunner;
  /** E5: optional read-only scorer of a thumbnail against the brief requirements (advisory) */
  scoreThumbnail?: ScoreThumbnail;
  /** `turnCap`: the run stopped at its turn cap (--max-turns), with that cap; null or absent otherwise */
  runCreator: (run: CreatorRun) => Promise<{ exitCode: number | null; account: string | null; limit?: LimitHit | null; turnCap?: number | null }>;
  runVerifier: (run: VerifierRun) => Promise<{ ok: true; verdicts: Verdict[] } | { ok: false; error: string; limit?: LimitHit | null }>;
  /** the read-only final art reviewer; the server scores its reply. Required: nothing reaches final review unreviewed */
  reviewFinal: (run: FinalReviewRun) => Promise<{ ok: true; review: FinalReviewReply } | { ok: false; error: string; limit?: LimitHit | null }>;
  /** true while the queue is paused on the plan's usage limit: no new Claude run starts */
  paused?: () => boolean;
  /** a run stopped on the usage limit: pause the queue (./limits.ts). There is no fallback of any kind */
  onLimit?: (hit: LimitHit) => void;
  /** a designer's gate-rejection note, saved as skill feedback (production/feedback); never learned from without the owner */
  onFeedback?: (f: { skill: string; artworkType: string | null; stage: string | null; note: string; jobId: string; source: 'gate' | 'change' }) => void | Promise<void>;
  /** the owner-approved LESSONS.md block for these skills ('' when none); it goes first in the drawing prompt */
  lessons?: (skills: string[]) => Promise<string>;
  /** folder of designer-approved professional references: <dir>/<style id>/ and <dir>/<artwork type id>/ (images) */
  referencesDir?: string;
  /** corrections per stage before a human is asked (default 6) */
  maxStageCorrections?: number;
  /** skill names that are not installed (production is refused while any is missing) */
  missingSkills?: (names: string[]) => Promise<string[]>;
  /** null when the job's drawing apps are connected, else why not (production then waits for a human) */
  engineReady?: (engine: EngineId) => string | null;
  /** slice A: the label of an Adobe app that closed during the run (e.g. "Photoshop 2023"), else null */
  adobeClosed?: () => string | null;
  /** creator runs per job before a human must step in */
  maxRuns?: number;
  /** the job time budget (server/speed.ts): time-boxed drawing runs, one correction per pass, then the gate; null = off */
  speed?: SpeedPlan | null;
  /** the studio rules file (rules.md), read when a job is made; null when there is none */
  studioRules?: () => Promise<string | null>;
  /** the anatomy packs (anatomy/, from npm run anatomy:sync), read when a job is made; null or absent = none */
  anatomy?: () => AnatomyLibrary | null;
}

export type ActionResult = { ok: true; job: JobView } | { ok: false; status: number; error: string };

interface Rec {
  id: string;
  paths: JobPaths;
  job: StoredJobData;
  o: Orchestration;
  createdAt: number;
  briefExcerpt: string;
  runner: RunnerKind;
  account: string | null;
  layers: number | null;
  hasPreview: boolean;
  files: DownloadFile[];
  /** history entries already in logs/transitions.jsonl */
  logged: number;
  abort: AbortController | null;
  /** slice C, in memory: what the agent is doing, the guidance sent, and the writer into the running session */
  live: LiveState;
  send: ((text: string) => boolean) | null;
  /** why the run is being paused (the designer's Pause, or an Adobe app that closed), else null */
  pausing: string | null;
  guideSeq: number;
}

const JOB_ID = /^[a-z0-9]{12}$/;
const DESIGNER_PAUSE = 'Paused by the designer. Resume continues the same drawing session; you can also rewind or redo a part first.';
const handsOffNote = (label: string, seen?: TouchEvidence) => `Paused: you worked in ${label} while the agent was drawing, so it stopped to keep out of your way. Fix what you need, save, then press Resume. The drawing session and the files so far are kept.${seen ? ` ${describeTouch(seen)}` : ''}`;
const appClosedNote = (label: string) => `Paused: ${label} closed: reopen it and press Resume. The drawing session and the files so far are kept.`;
const CANDIDATE_FILES = ['artwork.psd', 'artwork.ai', 'artwork.eps', 'preview.png', ...BREAKDOWN_FILES] as const;
const CONCEPT_PHASE = new Set<JobState>(['CONCEPT_GENERATING', 'CONCEPT_QA']);
const RUN_PHASE = new Set<JobState>(['PRODUCTION', 'STAGE_VERIFYING', 'ASSEMBLY', 'FINAL_QA']);

const exists = (p: string) => fs.stat(p).then((s) => s.isFile() && s.size > 0, () => false);
const writeJson = async (file: string, data: unknown) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
};
/** A path from an agent report: relative, inside the production folder, or null. */
function insideProduction(prod: string, rel: unknown): string | null {
  if (typeof rel !== 'string' || rel.trim() === '' || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) return null;
  const full = path.resolve(prod, rel);
  const r = path.relative(prod, full);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? full : null;
}

export function createOrchestrator(deps: OrchestratorDeps) {
  const now = deps.now ?? Date.now;
  const maxRuns = deps.maxRuns ?? 8;
  const jobsDir = path.resolve(deps.jobsDir);
  const recs = new Map<string, Rec>();
  const queue: string[] = [];
  const pending = new Set<Promise<unknown>>();
  let busy = false;

  /* ---------- persistence ---------- */

  const saves = new Map<string, Promise<void>>();
  function save(rec: Rec): Promise<void> {
    const run = async () => {
      await writeJson(path.join(rec.paths.root, 'status.json'), view(rec));
      const fresh = rec.o.history.slice(rec.logged);
      if (fresh.length > 0) {
        await fs.mkdir(rec.paths.logs, { recursive: true });
        await fs.appendFile(path.join(rec.paths.logs, 'transitions.jsonl'), fresh.map((t) => JSON.stringify(t)).join('\n') + '\n');
        rec.logged += fresh.length;
      }
    };
    const next = (saves.get(rec.id) ?? Promise.resolve()).then(run, run);
    saves.set(rec.id, next.catch(() => undefined));
    return next;
  }

  function move(rec: Rec, to: JobState, actor: Actor, reason: string, evidence?: string[]): void {
    const r = transition(rec.o, to, { actor, reason, at: now(), evidence });
    if (!r.ok) throw new Error(r.error);
    rec.o = r.orchestration;
  }

  async function escalate(rec: Rec, reason: string, resumeTo: Orchestration['resumeTo']): Promise<void> {
    move(rec, 'HUMAN_INTERVENTION_REQUIRED', 'server', reason);
    rec.o = { ...rec.o, blocker: reason.slice(0, 2000), resumeTo };
    await save(rec);
  }

  /**
   * The plan's usage limit stopped a run: pause the queue and park the job. It is not failed: when the pause lifts
   * (the reset time, or the owner's Resume) the server resumes it where it stopped. No other account, no paid path.
   */
  async function pauseForLimit(rec: Rec, hit: LimitHit | null, resumeTo: NonNullable<Orchestration['resumeTo']>): Promise<void> {
    if (hit) deps.onLimit?.(hit);
    const label = hit ? `${hit.kind === 'rate_limit' ? 'rate' : hit.kind} limit` : 'usage limit';
    const when = hit?.retryAt ? ` It resumes by itself at ${new Date(hit.retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, or press Resume.` : ' Press Resume once the limit has reset.';
    await escalate(rec, `Paused: ${label}. Claude’s usage limit on this PC’s login was reached, so the job waits.${when}`, resumeTo);
    rec.o = { ...rec.o, limitPaused: true };
    await save(rec);
  }

  /** Background work: errors never vanish — the job asks a human with the reason. */
  function track(work: () => Promise<void>, rec?: Rec): void {
    const p = work().catch(async (e) => {
      const msg = `Bridge error: ${e instanceof Error ? e.message : 'unknown'}`;
      if (rec && rec.o.state !== 'CANCELLED' && rec.o.state !== 'DELIVERED' && rec.o.state !== 'HUMAN_INTERVENTION_REQUIRED') {
        try {
          await escalate(rec, msg, CONCEPT_PHASE.has(rec.o.state) ? 'CONCEPT_GENERATING' : 'STAGE_CORRECTING');
        } catch {
          /* the state does not allow escalation; it is saved as it is */
        }
      }
    });
    pending.add(p);
    void p.finally(() => pending.delete(p));
  }

  const cancelled = (rec: Rec) => rec.o.state === 'CANCELLED';

  /** Gate notes are feedback for the job's style skill (the first skill that is not the master orchestration). */
  async function gateFeedback(rec: Rec, stage: string | null, note: string, record: Record_ = { source: 'gate' }): Promise<void> {
    const skill = rec.job.skills.find((s) => s.name !== 'universal-artwork-production-agent')?.name;
    if (!record || !skill || !deps.onFeedback) return;
    try {
      await deps.onFeedback({ skill, artworkType: typeof rec.job.templateId === 'string' ? rec.job.templateId : null, stage: record.stage !== undefined ? record.stage : stage, note, jobId: rec.id, source: record.source });
    } catch {
      /* feedback is a side record: it never blocks the job */
    }
  }

  /* ---------- the view the browser gets ---------- */

  function message(rec: Rec): string | null {
    const o = rec.o;
    const finalMessage = partRedoMessage(o) ?? finalConceptMessage(o, o.concept.attempts, MAX_CONCEPT_ATTEMPTS); if (finalMessage) return finalMessage;
    switch (o.state) {
      case 'BRIEF_PENDING': case 'ART_DIRECTION_READY': return 'Preparing the art direction…';
      case 'CONCEPT_GENERATING': return o.concept.option && thumbnailCount() > 1
        ? `Making thumbnail ${o.concept.option} of ${thumbnailCount()} (attempt ${o.concept.attempts} of ${MAX_CONCEPT_ATTEMPTS})…`
        : `Making the concept (attempt ${o.concept.attempts} of ${MAX_CONCEPT_ATTEMPTS})…`;
      case 'CONCEPT_QA': return 'Checking the concept…';
      case 'CONCEPT_REVIEW': return thumbnailCount() > 1
        ? 'The thumbnails are ready. Pick one, or say what to change for a new round. Nothing is drawn until you pick.'
        : 'The concept is ready. Approve it, or say what to change. Nothing is drawn until you approve.';
      case 'CONCEPT_APPROVED': case 'ASSET_PLANNING': return deps.canRun() ? 'Concept approved. Planning the assets…' : 'Concept approved. Waiting for the drawing agent to be available on this computer.';
      case 'PRODUCTION': {
        const e = engineOf(rec.job.engine);
        const what = o.pass && o.pass !== 'done' ? `${passInfo(o.pass).label} — ` : 'Corrections — ';
        return `${what}drawing in ${e.apps.Photoshop} / ${e.apps.Illustrator} (run ${o.productionRuns})…`;
      }
      case 'PASS_REVIEW': {
        const c = o.passCandidate;
        return c ? `${passInfo(c.pass).gate}. Look at the ${passInfo(c.pass).label.toLowerCase()} and approve it, or say what to change.` : 'Waiting for you.';
      }
      case 'PASS_APPROVED': return o.pass === 'done' ? 'Line art approved. Running the structure check and final checks…' : `Approved. Next: ${passInfo(o.pass).label}…`;
      case 'STAGE_VERIFYING': return 'The independent verifier is checking every stage…';
      case 'STAGE_CORRECTING': return `Correcting ${o.corrections.length} finding${o.corrections.length === 1 ? '' : 's'}…`;
      case 'HUMAN_INTERVENTION_REQUIRED': return o.blocker;
      case 'ASSEMBLY': case 'FINAL_QA': return 'Checking the finished artwork…';
      case 'FINAL_REVIEW': return 'Finished. Check the artwork and approve this exact version, or say what to change.';
      case 'EXPORTING': return 'Exporting the approved version…';
      case 'DELIVERED': return 'Delivered. The approved version is ready to download.';
      case 'CANCELLED': return 'Cancelled.';
    }
  }

  function view(rec: Rec): JobView {
    return {
      id: rec.id, createdAt: rec.createdAt, engine: engineOf(rec.job.engine).id, status: rec.o.limitPaused ? 'queued' : viewStatus(rec.o.state), styleName: rec.job.styleName, skills: rec.job.skills, ratio: rec.job.ratio,
      templateTitle: rec.job.templateTitle, briefExcerpt: rec.briefExcerpt, runner: rec.runner, message: message(rec), hasPreview: rec.hasPreview,
      files: rec.files, layers: rec.layers, account: rec.account, orchestration: rec.o,
    };
  }

  /* ---------- concept ---------- */

  const thumbnailCount = (): number => Math.max(1, Math.min(deps.thumbnails ?? THUMBNAILS, THUMBNAIL_OPTIONS.length));

  /**
   * The canvas the job is drawn at. The designer's job setting wins over the job form's canvas everywhere (the style
   * contract, the drawing prompt, job.json, the blueprint scale and the reviewers). Full real run 2026-12-04, finding 4:
   * settings said 1120 × 1120, the contract still said 2000 × 2000, and the PSD came out at 2000.
   */
  const canvasOf = (rec: Rec): { width: number; height: number } | null => rec.o.settings?.canvas ?? rec.job.canvas ?? null;
  /** The style contract with the job's real canvas. */
  const contractOf = (rec: Rec): StyleContract | null => {
    const c = rec.o.styleContract;
    const canvas = canvasOf(rec);
    return c ? { ...c, size: canvas ? `${canvas.width} x ${canvas.height} px` : 'the standard size for this artwork type' } : c;
  };
  /** The stored contract and plans/style_contract.json follow the settings too (they are what a person reads to check the job). */
  const writeContract = async (rec: Rec) => {
    const c = contractOf(rec);
    if (!c) return;
    rec.o = { ...rec.o, styleContract: c };
    await writeJson(path.join(rec.paths.plans, 'style_contract.json'), c);
  };

  /** the designer's job settings (canvas, palette, fonts, text) for the concept maker; empty when there are none */
  const conceptSettings = (rec: Rec): string => {
    const block = rec.o.settings ? renderSettings(rec.o.settings) : '';
    return block ? `\n\n${block}` : '';
  };

  /** The anatomy packs frozen for each of the job's planned assets (only assets that have some). */
  async function jobAnatomy(rec: Rec): Promise<AssetAnatomy[]> {
    if (!rec.job.anatomy || !Object.keys(rec.job.anatomy).length) return [];
    const dir = path.join(rec.paths.brief, 'anatomy');
    const out: AssetAnatomy[] = [];
    for (const a of buildRegistry(rec.job.plan, rec.job)) {
      if (!rec.job.anatomy[a.id]?.length) continue;
      const packs = await readFrozenAnatomy(dir, a.id);
      if (packs.length) out.push({ id: a.id, name: a.name, packs });
    }
    return out;
  }
  /**
   * The anatomy block for a prompt. `maxChars`: the shared block's limit (the concept preview: 6,000 for every asset);
   * the drawing run passes 40,000 with wholePacks (every kept Card in full; over the cap whole packs go, the lowest
   * priority first). Any pack that lost text is noted in the job status.
   */
  const anatomyText = (rec: Rec, assets: AssetAnatomy[], mode: 'draw' | 'verify', where: string, maxChars?: number, wholePacks = false): string => {
    const r = anatomyForAssetsReport(assets, mode, { ...(maxChars === undefined ? {} : { maxChars }), wholePacks });
    noteAnatomyCut(rec, where, r.cut);
    return r.text ? `\n\n${r.text}` : '';
  };
  /** Job status (status.json → orchestration.anatomyNotes): which anatomy packs were cut, and where. */
  function noteAnatomyCut(rec: Rec, where: string, cut: string[]): void {
    if (!cut.length) return;
    const note = `${where}: anatomy pack(s) cut to fit: ${cut.join(', ')}`;
    const notes = rec.o.anatomyNotes ?? [];
    if (!notes.includes(note)) rec.o = { ...rec.o, anatomyNotes: [...notes, note].slice(-20) };
  }

  /** Flow diagram steps 2–3: one round = up to three thumbnails (A, B, C), each retried until it passes its checks. */
  async function conceptRound(rec: Rec, feedback: string | null): Promise<void> {
    const final = finalConceptRequest(rec.o, rec.paths.root);
    const options = final ? [FINAL_OPTION] : THUMBNAIL_OPTIONS.slice(0, thumbnailCount());
    const round = (rec.o.concept.round ?? 0) + 1;
    rec.o = { ...rec.o, concept: { ...rec.o.concept, round } };
    let passed = 0;
    let lastProblems: string[] = [];
    const anatomyDraw = anatomyText(rec, await jobAnatomy(rec), 'draw', 'Concept preview');
    const size = conceptSize(rec.job.ratio);
    const [cw, ch] = size.split('x').map(Number);
    const request = (notes: string[], attempt: number, workDir: string, signal: AbortSignal) => ({
      prompt: `${conceptPrompt(contractOf(rec)!, jobOf(rec), notes)}${conceptSettings(rec)}\n\n${rulesBlock(rec.job.studioRules)}${anatomyDraw}`, size, attempt, jobId: rec.id,
      canvas: { width: cw, height: ch },
      parts: buildRegistry(rec.job.plan, rec.job).map((a) => ({ id: a.id, name: a.name, detail: a.detail })),
      references: [
        ...(rec.job.reference ? [{ file: path.join(rec.paths.brief, rec.job.reference.file), role: rec.job.reference.role }] : []),
        ...(rec.job.moreReferences ?? []).map((r) => ({ file: path.join(rec.paths.brief, r.file), role: r.role })),
      ],
      workDir, signal, ...final?.request,
    });
    // The job time budget: the first attempt of every thumbnail is drawn at the same time, not one after another.
    // Results are still recorded in order (A, B, C) below; only a retry waits for its turn.
    const firstTries = new Map<string, Promise<ConceptResult>>();
    const together = deps.speed && !final && options.length > 1 ? new AbortController() : null;
    if (together) {
      for (const option of options) {
        const notes = [THUMBNAIL_HINT[option], ...(feedback ? [feedback] : [])];
        firstTries.set(option, deps.generateConcept(request(notes, 1, path.join(rec.paths.control, `concept-round-${round}-${option}-attempt-1`), together.signal))
          .catch((e: unknown): ConceptResult => ({ ok: false, retry: true, error: e instanceof Error ? e.message : String(e) })));
      }
    }
    try {
    for (const option of options) {
      let lastError: string | null = null;
      const hint = final ? final.hint : options.length > 1 ? THUMBNAIL_HINT[option] : null;
      rec.o = { ...rec.o, concept: { ...rec.o.concept, attempts: 0, option } };
      for (;;) {
        if (cancelled(rec)) return;
        if (deps.paused?.()) return pauseForLimit(rec, null, 'CONCEPT_GENERATING');
        if (rec.o.state !== 'CONCEPT_GENERATING') move(rec, 'CONCEPT_GENERATING', 'server', options.length > 1 ? `Thumbnail ${option}, attempt ${rec.o.concept.attempts + 1} of ${MAX_CONCEPT_ATTEMPTS}` : `Concept attempt ${rec.o.concept.attempts + 1} of ${MAX_CONCEPT_ATTEMPTS}`);
        const attempt = rec.o.concept.attempts + 1;
        rec.o = { ...rec.o, concept: { ...rec.o.concept, attempts: attempt } };
        await save(rec);
          const last = rec.o.concept.versions[rec.o.concept.versions.length - 1];
          const notes: string[] = [...(hint ? [hint] : []), ...(feedback ? [feedback] : []), ...(attempt > 1 && lastError ? [`The previous attempt could not be used: ${lastError} Reply with every asset this time.`] : attempt > 1 && last && !last.qa.passed ? [`The previous attempt failed these checks; fix them: ${last.qa.problems.join(' ')}`] : [])];
          if (cancelled(rec)) return;
          rec.o = withCutWarnings(rec.o, conceptCuts(contractOf(rec)!, jobOf(rec), notes));
          const early = attempt === 1 ? firstTries.get(option) : undefined;
          rec.abort = early && together ? together : new AbortController();
          const img: ConceptResult = await (early
            ?? deps.generateConcept(request(notes, attempt, path.join(rec.paths.control, `concept-v${rec.o.concept.versions.length + 1}-attempt-${attempt}`), rec.abort.signal)))
            .finally(() => { rec.abort = null; });
          if (cancelled(rec)) return;
          if (!img.ok && img.limit) return pauseForLimit(rec, img.limit, 'CONCEPT_GENERATING');
          if (!img.ok && !img.retry) return escalate(rec, img.error, 'CONCEPT_GENERATING');
          if (!img.ok) {
            // An unusable reply counts as a failed attempt (README: up to 4 per thumbnail, then the option is left out).
            lastError = img.error;
            lastProblems = [img.error];
            await fs.appendFile(path.join(rec.paths.logs, 'concept-attempts.jsonl'), `${JSON.stringify({ at: now(), round, option, attempt, error: img.error })}
`);
            if (attempt >= MAX_CONCEPT_ATTEMPTS) break;
            continue;
          }
          lastError = null;

          const version = rec.o.concept.versions.length + 1;
          const rel = `concepts/reference_only/concept-v${version}.png`;
          const file = path.join(rec.paths.root, rel);
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, img.png, { flag: 'wx' });
          const sha256 = await sha256File(file);
          let vector: ConceptVersion['vector'] = null;
          if (img.vector) {
            const dir = `concepts/reference_only/concept-v${version}`;
            await fs.mkdir(path.join(rec.paths.root, dir, 'assets'), { recursive: true });
            await fs.writeFile(path.join(rec.paths.root, dir, 'final.svg'), img.vector.finalSvg);
            const assets: NonNullable<ConceptVersion['vector']>['assets'] = [];
            for (const a of img.vector.assets) {
              if (!ASSET_ID.test(a.id)) continue;
              const svg = `${dir}/assets/${a.id}.svg`;
              const png = `${dir}/assets/${a.id}.png`;
              await fs.writeFile(path.join(rec.paths.root, svg), a.svg);
              await fs.writeFile(path.join(rec.paths.root, png), a.png);
              assets.push({ id: a.id, name: a.name, svg, png });
            }
            vector = { final: `${dir}/final.svg`, assets };
          }
          const qa = conceptQa({ head: img.png.subarray(0, 33), bytes: img.png.length, ratio: rec.job.ratio });
          const description: string | null = img.description ?? null;
          const anatomy = final && qa.passed ? await conceptAnatomy(deps.critiqueConcept, { jobId: rec.id, root: rec.paths.root, workDir: path.join(rec.paths.control, `concept-v${version}-check`), concept: rel, vector, anatomy: await jobAnatomy(rec), at: now(), signal: (rec.abort = new AbortController()).signal }).finally(() => { rec.abort = null; }) : null;
          const appeal = final && qa.passed ? conceptAppeal(img.vector?.assets, await jobAnatomy(rec), now()) : null; // appeal (advisory)
          const reqs = !final && qa.passed ? await scoreThumbnail(deps.scoreThumbnail, { file, job: rec.job, jobId: rec.id, workDir: path.join(rec.paths.control, `concept-v${version}-requirements`), at: now() }) : null; // E5 (advisory)
          if (cancelled(rec)) return;
          const dims = pngSize(img.png.subarray(0, 33));
          rec.o = {
            ...rec.o,
            concept: {
              ...rec.o.concept,
              versions: [...rec.o.concept.versions, { version, file: rel, sha256, createdAt: now(), attempt, round, option, width: dims?.width ?? null, height: dims?.height ?? null, qa, feedback, model: img.model, description, vector, ...(final ? { kind: 'final' as const } : {}), ...(reqs ? { reqs } : {}), ...(anatomy ? { anatomy } : {}), ...(appeal ? { appeal } : {}) }],
            },
          };
          await writeJson(file.replace(/\.png$/, '.json'), { version, round, option, sha256, model: img.model, attempt, qa, feedback, referenceOnly: true });
        move(rec, 'CONCEPT_QA', 'server', `${options.length > 1 ? `Thumbnail ${option}: concept` : 'Concept'} v${version} made by ${img.model}`, [rel]);
        await save(rec);
        if (qa.passed) {
          passed++;
          break;
        }
        lastProblems = qa.problems;
        if (attempt >= MAX_CONCEPT_ATTEMPTS) break;
      }
    }
    } finally {
      // a round that stopped early (cancel, limit, a human needed) leaves no thumbnail drawing in the background
      together?.abort();
    }
    if (passed > 0) {
      move(rec, 'CONCEPT_REVIEW', 'server', options.length > 1 ? `${passed} of ${options.length} thumbnails passed the automatic checks — the designer picks one` : `Concept v${rec.o.concept.versions.length} passed the automatic checks`);
      rec.o = { ...rec.o, concept: { ...rec.o.concept, option: null } };
      return save(rec);
    }
    return escalate(rec, `${MAX_CONCEPT_ATTEMPTS} automatic concept attempts${options.length > 1 ? ' per thumbnail' : ''} failed the checks. Last problems: ${lastProblems.join(' ')} Look at the attempts and resume with a note.`, 'CONCEPT_GENERATING');
  }

  /* ---------- production ---------- */

  function enqueue(rec: Rec): void {
    if (!queue.includes(rec.id)) queue.push(rec.id);
    pump();
  }

  function pump(): void {
    if (busy || !deps.canRun() || deps.paused?.()) return;
    const id = queue.shift();
    const rec = id ? recs.get(id) : undefined;
    if (!rec) return;
    busy = true;
    track(async () => {
      try {
        await runProduction(rec);
      } finally {
        busy = false;
        pump();
      }
    }, rec);
  }

  async function readReports(rec: Rec): Promise<Record<string, Partial<Record<Stage, CheckedReport>>>> {
    const prod = rec.paths.production;
    const out: Record<string, Partial<Record<Stage, CheckedReport>>> = {};
    const fileOk = async (rel: unknown, ext: RegExp) => {
      const full = insideProduction(prod, rel);
      return full && ext.test(full) && (await exists(full)) ? full : null;
    };
    for (const asset of rec.o.registry) {
      for (const stage of STAGES) {
        let raw: Record<string, unknown>;
        try {
          raw = JSON.parse(await fs.readFile(path.join(prod, 'stages', asset.id, `${stage}.json`), 'utf8')) as Record<string, unknown>;
        } catch {
          continue;
        }
        const status = raw.status === 'passed' || raw.status === 'not_applicable' ? raw.status : 'failed';
        const cp = await fileOk(raw.checkpoint, /\.(psd|ai|psb|pdf|svg)$/i);
        const captures = await Promise.all((Array.isArray(raw.captures) ? raw.captures.slice(0, 6) : []).map(async (c) => ({ file: String(c), ok: Boolean(await fileOk(c, /\.png$/i)) })));
        (out[asset.id] ??= {})[stage] = {
          stage, status, reason: typeof raw.reason === 'string' ? raw.reason : status === 'failed' ? `unreadable report (status ${JSON.stringify(raw.status)})` : null,
          checkpoint: raw.checkpoint === undefined ? null : { file: String(raw.checkpoint), ok: Boolean(cp), sha256: cp ? await sha256File(cp) : null },
          captures,
        };
      }
    }
    return out;
  }

  async function runProduction(rec: Rec): Promise<void> {
    if (rec.o.state !== 'ASSET_PLANNING' && rec.o.state !== 'STAGE_CORRECTING' && rec.o.state !== 'PASS_APPROVED') return;
    const lock = rec.o.concept.locked;
    const lockedVersion = rec.o.concept.versions.find((v) => v.version === lock?.version);
    if (!lock || !lockedVersion) return escalate(rec, 'There is no approved concept, so production is refused.', 'CONCEPT_GENERATING');
    if ((await sha256File(path.join(rec.paths.root, lockedVersion.file)).catch(() => '')) !== lock.sha256) {
      return escalate(rec, 'The approved concept file changed after approval, so production is refused. Make and approve a new concept.', 'CONCEPT_GENERATING');
    }
    const missing = deps.missingSkills ? await deps.missingSkills(rec.job.skills.map((s) => s.name)) : [];
    if (missing.length > 0) {
      return escalate(rec, `The skill ${missing.map((m) => `“${m}”`).join(' and ')} is not installed on this computer, so this can’t be drawn. Install it, then resume.`, 'STAGE_CORRECTING');
    }
    const engine = engineOf(rec.job.engine);
    const notReady = deps.engineReady?.(engine.id) ?? null;
    if (notReady) return escalate(rec, `This job is drawn in ${engine.label}, which is not ready: ${notReady} Fix that, then resume.`, 'STAGE_CORRECTING');
    // Gate 3 approved: no more drawing; the structure check and final QA decide.
    if (rec.o.state === 'PASS_APPROVED' && rec.o.pass === 'done') return finalQa(rec, rec.o.productionRuns, 0, lockedVersion.file);

    const pass: Pass = rec.o.pass ?? 'comp';
    const active = activeStages(pass);
    const run = rec.o.productionRuns + 1;
    const p = rec.paths;
    // A run that continues a paused or answered session keeps that session's work; everything else starts clean.
    const resumeSession = rec.o.resumeSession ?? null;
    const resumeMessage = rec.o.resumeMessage ?? null;
    // Only this run's stage reports count: earlier ones are kept aside for the audit.
    if (!resumeSession && existsSync(path.join(p.production, 'stages'))) await fs.rename(path.join(p.production, 'stages'), path.join(p.control, `stages-run-${run - 1}`)).catch(() => undefined);
    // The preview and the client breakdown must come from this run, never from an earlier one: older copies are set aside.
    for (const f of resumeSession ? [] : ['preview.png', ...(pass === 'lineart' || pass === 'done' ? BREAKDOWN_FILES : [])]) {
      if (existsSync(path.join(p.output, f))) {
        await fs.mkdir(path.join(p.control, `stale-before-run-${run}`), { recursive: true });
        await fs.rename(path.join(p.output, f), path.join(p.control, `stale-before-run-${run}`, f));
      }
    }
    move(rec, 'PRODUCTION', 'server', `Production run ${run}: ${pass === 'done' ? 'corrections' : passInfo(pass).label}`);
    // change requests made while the last run was drawing go into this one
    const pending = rec.o.pendingChanges ?? [];
    rec.o = {
      ...rec.o, productionRuns: run, registry: markExecuting(rec.o.registry, active),
      ...(pending.length ? { corrections: [...rec.o.corrections, ...pending.map((n) => `Designer change request: ${n}`)], pendingChanges: [] } : {}),
    };
    // Saved at once: a restart while the run is being set up must still see that a run was under way.
    await save(rec);
    if (cancelled(rec)) return;

    let referenceFile: string | null = null;
    if (rec.job.reference) {
      referenceFile = `client-reference.${rec.job.reference.ext}`;
      await fs.copyFile(path.join(p.brief, rec.job.reference.file), path.join(p.production, referenceFile));
    }
    // The approved vector preview goes to production as SVG geometry only (never a PNG), to be rebuilt natively.
    let blueprint: Blueprint | null = null;
    if (lockedVersion.vector) {
      const bpDir = path.join(p.production, 'blueprint');
      await fs.mkdir(bpDir, { recursive: true });
      await fs.copyFile(path.join(p.root, lockedVersion.vector.final), path.join(bpDir, 'final.svg'));
      const assets: Blueprint['assets'] = [];
      for (const a of lockedVersion.vector.assets) {
        await fs.copyFile(path.join(p.root, a.svg), path.join(bpDir, `${a.id}.svg`));
        assets.push({ id: a.id, name: a.name, file: `blueprint/${a.id}.svg` });
      }
      const real = canvasOf(rec)?.width ?? lockedVersion.width ?? 1;
      blueprint = { scale: real / (lockedVersion.width ?? real), final: 'blueprint/final.svg', assets };
    }
    const moreReferenceFiles: Array<{ file: string; role: string }> = [];
    for (const ref of rec.job.moreReferences ?? []) {
      const file = `client-${ref.file}`;
      await fs.copyFile(path.join(p.brief, ref.file), path.join(p.production, file));
      moreReferenceFiles.push({ file, role: ref.role });
    }
    const style = ART_STYLES.find((s) => s.id === rec.job.styleId);
    await writeJson(path.join(p.production, 'job.json'), {
      artwork: rec.job.templateTitle, artStyle: { name: rec.job.styleName, description: style?.description ?? '' }, madeIn: rec.job.madeIn,
      drawingApps: engine.apps,
      size: canvasOf(rec), text: rec.job.text, clientBrief: rec.job.brief, refinedBrief: rec.job.refinedBrief ?? null, plan: rec.job.plan, styleContract: contractOf(rec),
      conceptDescription: lockedVersion.description ?? null, registry: rec.o.registry, corrections: rec.o.corrections, run,
      pass, passStages: passStages(pass),
      clientReference: referenceFile ? { file: referenceFile, role: rec.job.reference?.role ?? null } : null,
      clientReferences: moreReferenceFiles,
      blueprint,
      studioRules: rec.job.studioRules ?? null,
    });
    const files = { mcp: path.join(p.control, `mcp-run-${run}.json`), settings: path.join(p.control, `settings-run-${run}.json`) };
    const guardFile = path.join(p.control, 'guard.json');
    await writeJson(files.mcp, productionMcpConfig(await deps.claudeJson(), p, engine.id));
    await writeJson(guardFile, guardConfig(p, jobsDir, engine.id));
    await writeJson(files.settings, productionSettings(p, { node: deps.nodeBin, configFile: guardFile }, engine.id));
    const lessons = deps.lessons ? await deps.lessons(rec.job.skills.map((s) => s.name)).catch(() => '') : '';
    const goal = rec.o.goal ?? goalFromBrief(rec.job);
    const questionsLeft = Math.max(0, MAX_QUESTIONS_PER_PASS - (rec.o.questionsThisPass ?? 0));
    const settingsBlock = rec.o.settings ? renderSettings(rec.o.settings) : '';
    const anatomy = await jobAnatomy(rec);
    // the job time budget: the first run of a pass gets the pass's minutes, a correction half of them
    const boxMinutes = deps.speed ? creatorMinutes(deps.speed, pass, run - (rec.o.runBase ?? 0) > 1) : null;
    const box = boxMinutes ? `${speedBlock(boxMinutes)}\n\n` : '';
    const prompt = `${box}${renderGoal(goal)}\n\n${settingsBlock ? `${settingsBlock}\n\n` : ''}${askBlock(questionsLeft)}\n\n${stepPlanBlock(rec.o, active)}\n\n${lessons ? `${lessons}\n\n` : ''}${buildOrchestratedPrompt({ ...jobOf(rec), reference: null, moreReferences: [] }, p.production, { run, referenceFile, moreReferenceFiles, blueprint, pass, anatomy: rec.job.anatomy, locked: lockedParts(rec.o.registry) })}

${rulesBlock(rec.job.studioRules)}${anatomyText(rec, anatomy, 'draw', `Drawing run ${run}`, MAX_DRAW_RUN_ANATOMY_CHARS, true)}`;
    await fs.writeFile(path.join(p.control, `prompt-run-${run}.txt`), prompt);
    await save(rec);
    if (cancelled(rec)) return;

    rec.abort = new AbortController();
    rec.o = { ...rec.o, resumeSession: null, resumeMessage: null };
    rec.live = { ...rec.live, actions: [], finished: false, guidance: rec.live.guidance.map((g) => (g.status === 'queued' ? { ...g, status: 'sent' as const } : g)) };
    startRunMap(rec, { resume: !!resumeSession, active });
    const live: LiveChannel = {
      onLine: (line) => {
        for (const e of readLiveLine(line)) { rec.live = applyLive(rec.live, e, now()); void runMapEvent(rec, e); }
      },
      attach: (w) => {
        rec.send = w;
      },
    };
    const message = resumeSession ? `${box}${resumeMessage ?? 'Continue the run from where you stopped.'}\n\n${renderGoal(goal)}${settingsBlock ? `\n\n${settingsBlock}` : ''}` : prompt;
    const result = await deps.runCreator({ jobId: rec.id, job: jobOf(rec), paths: p, prompt: message, files, run, logFile: path.join(p.control, `agent-run-${run}.log`), signal: rec.abort.signal, live, resumeSession, maxTurns: rec.o.settings?.maxTurns ?? null, timeoutMs: boxMinutes ? Math.round(boxMinutes * 60_000) : null });
    rec.abort = null;
    rec.send = null;
    if (cancelled(rec)) return;
    // Ask when unsure: the agent stopped with a question instead of guessing. A question wins over a Pause pressed after it.
    const asked = await takeQuestion(rec, run);
    // Slice A: an Adobe app that closed during the run pauses the job; the stage is not judged or failed.
    const closedApp = engineOf(rec.job.engine).id === 'adobe' ? deps.adobeClosed?.() ?? null : null;
    const paused = rec.pausing ?? (closedApp ? appClosedNote(closedApp) : null);
    rec.pausing = null;
    if (asked) return escalate(rec, `The drawing agent needs your answer: ${asked}`, 'STAGE_CORRECTING');
    if (paused) {
      rec.o = { ...rec.o, resumeSession: rec.live.session };
      return escalate(rec, paused, 'STAGE_CORRECTING');
    }
    rec.account = result.account;
    if (result.limit) return pauseForLimit(rec, result.limit, 'STAGE_CORRECTING');

    // Evidence in: the server checks the files, then the independent verifier judges.
    const before = rec.o.registry;
    const reports = await readReports(rec);
    let registry = applyStageReports(before, reports, active);
    // Parts the run never reached are not failures: they stay not started and the next run continues with them.
    const unreached = notStarted(registry, active);
    const reachedAny = before.some((a) => active.some((s) => a.stages[s].status === 'executing' && reports[a.id]?.[s]));
    const capNote = result.turnCap ? `Run ${run} stopped at the turn cap (${result.turnCap} turns)` : null;
    if (capNote || unreached.length) {
      await fs.appendFile(path.join(p.logs, 'runs.jsonl'), `${JSON.stringify({ run, at: now(), exitCode: result.exitCode, turnCap: result.turnCap ?? null, notStarted: unreached })}\n`).catch(() => undefined);
    }
    if (unreached.length && !reachedAny) {
      // nothing was drawn at all: running again on its own would only repeat that, so a person looks first
      rec.o = { ...rec.o, registry };
      return escalate(rec, `${capNote ?? `Run ${run} ended (exit ${result.exitCode ?? 'none'})`} before it drew any part, so nothing was checked. Look at the run log, then resume.`, 'STAGE_CORRECTING');
    }
    const ending = capNote ? `${capNote}; ${unreached.length} part(s) not started continue in the next run` : `Run ${run} finished (exit ${result.exitCode ?? 'none'})`;
    move(rec, 'STAGE_VERIFYING', 'server', `${ending}; checking stage evidence`, [`production/stages (run ${run})`]);
    rec.o = { ...rec.o, registry };
    await save(rec);
    const items: VerifierItem[] = registry.flatMap((a) => STAGES.filter((s) => a.stages[s].status === 'verifying').map((s) => ({
      asset: a.id, name: a.name, app: appFor(engine.id, a.app), stage: s, claimed: a.stages[s].checkpoint ? 'passed' as const : 'not_applicable' as const,
      reason: a.stages[s].reason, evidence: a.stages[s].evidence, checkpoint: a.stages[s].checkpoint?.file ?? null, defectsBefore: a.stages[s].defects,
      anatomy: anatomy.find((x) => x.id === a.id)?.packs ?? [],
    })));
    // the verifier gets each item's Defects held to their own limit: log any pack that had to be cut
    for (const id of new Set(items.map((i) => i.asset))) {
      const packs = items.find((i) => i.asset === id)?.anatomy ?? [];
      if (packs.length) noteAnatomyCut(rec, `Verifier (run ${run}, asset ${id})`, anatomyBlockReport(packs, 'verify').cut);
    }
    if (cancelled(rec)) return;
    rec.abort = new AbortController();
    const verdict = items.length > 0
      ? await deps.runVerifier({ jobId: rec.id, paths: p, items, contract: contractOf(rec), brief: reviewBrief(rec), run, signal: rec.abort.signal, concept: path.join(p.root, lockedVersion.file), rules: rec.job.studioRules ?? null, decisions: rec.o.designerDecisions ?? [], clientReferences: clientReferencesOf(rec.job, p.brief), requirements: ledgerFor(rec.job) })
      : { ok: true as const, verdicts: [] };
    rec.abort = null;
    if (cancelled(rec)) return;
    if (!verdict.ok && verdict.limit) return pauseForLimit(rec, verdict.limit, 'STAGE_CORRECTING');
    registry = applyVerdicts(registry, verdict.ok ? verdict.verdicts : [], { maxCorrections: deps.maxStageCorrections });
    rec.o = { ...rec.o, registry };
    await fs.appendFile(path.join(p.logs, 'verification.jsonl'), `${JSON.stringify({ run, at: now(), items: items.length, ok: verdict.ok, error: verdict.ok ? null : verdict.error, verdicts: verdict.ok ? verdict.verdicts : [] })}\n`);
    await writeJson(path.join(p.plans, 'asset_registry.json'), registry);

    const summary = registrySummary(registry, active);
    const defects = openDefects(registry, active);
    // with the time budget, a stage the automation cannot fix goes to the designer's gate instead of stopping the job
    if (summary === 'blocked' && deps.speed && verdict.ok && pass !== 'done') return gateOnTime(rec, pass, run, defects);
    if (summary === 'blocked') {
      const why = verdict.ok ? '' : ` The verifier could not run: ${verdict.error}`;
      return escalate(rec, `Production is blocked and needs you: ${defects.slice(0, 4).join(' · ')}${defects.length > 4 ? ` (+${defects.length - 4} more)` : ''}.${why}`, 'STAGE_CORRECTING');
    }
    if (summary === 'needs_correction') return correct(rec, defects, run);
    if (pass !== 'done') return passReview(rec, pass, run);
    return finalQa(rec, run, result.exitCode, lockedVersion.file);
  }

  /** What the reviewers judge against: the brief plus the designer's goal card (answers and edits outrank the preview). */
  function reviewBrief(rec: Rec): string {
    const goal = rec.o.goal;
    const has = goal && (goal.mustHave.length || goal.mustAvoid.length || goal.answers.length || goal.locks.length);
    return has
      ? `${briefForAI(rec.job)}

${renderGoal(goal)}
Where the designer's goal or answers differ from the approved preview, the goal outranks the preview: do not report that difference as a defect.`
      : briefForAI(rec.job);
  }

  /** The end of a pass: every asset passed its stages; the designer looks at the exact preview (Gates 1–3). */
  async function passReview(rec: Rec, pass: Exclude<Pass, 'done'>, run: number, open: string[] = []): Promise<void> {
    const p = rec.paths;
    const preview = path.join(p.output, 'preview.png');
    if (!(await exists(preview))) return correct(rec, [`Pass check: ${passInfo(pass).label} is verified but production/output/preview.png is missing. Export the preview of the whole canvas.`], run);
    const copies = await findConceptCopies(p.production, new Set(rec.o.concept.versions.map((v) => v.sha256)));
    if (copies.length > 0) {
      return escalate(rec, `Critical: a copy of the AI concept was found in the production folder (${copies.join(', ')}). Generated pixels must never enter production, so this was not passed.`, 'STAGE_CORRECTING');
    }
    const sha256 = await sha256File(preview);
    rec.hasPreview = true;
    rec.o = { ...rec.o, passCandidate: { pass, sha256, createdAt: now() }, corrections: [] };
    if (pass === 'color') rec.o = { ...rec.o, paletteCheck: await runPaletteCheck({ refinedBrief: rec.job.refinedBrief, settingsPalette: rec.o.settings?.palette ?? [], out: p.output, logs: p.logs, run, check: deps.checkStructure && engineOf(rec.job.engine).id === 'adobe' ? (file) => deps.checkStructure!({ file, jobId: rec.id }) : null }) }; // E4
    move(rec, 'PASS_REVIEW', 'server', `${passInfo(pass).label}: ${open.length ? `time budget reached with ${open.length} open finding${open.length === 1 ? '' : 's'} (${open.slice(0, 3).join(' · ')}${open.length > 3 ? ' …' : ''}); you decide` : 'every asset verified'} — ${passInfo(pass).gate}${pass === 'color' ? paletteNote(rec.o.paletteCheck) : ''}`, ['production/output/preview.png']);
    await save(rec);
  }

  /** After Gate 3 (or a correction run after it): the structure check, master files, breakdown and final art review → Gate 4. */
  async function finalQa(rec: Rec, run: number, exitCode: number | null, conceptFile: string): Promise<void> {
    const p = rec.paths;
    const result = { exitCode };
    // (already in ASSEMBLY when the designer approved over the verifier)
    if (rec.o.state !== 'ASSEMBLY') move(rec, 'ASSEMBLY', 'server', 'Every asset passed every stage (or was verified not applicable)');
    move(rec, 'FINAL_QA', 'server', 'Checking the master files, preview and provenance');
    const out = p.output;
    const has = async (f: string) => exists(path.join(out, f));
    const hasPsd = await has('artwork.psd');
    let reportedOk: boolean | null = null;
    let notes: string | null = null;
    try {
      const r = JSON.parse(await fs.readFile(path.join(out, 'result.json'), 'utf8')) as Record<string, unknown>;
      reportedOk = r.ok === true;
      notes = String(r.notes ?? r.reason ?? '').slice(0, 600) || null;
    } catch {
      /* no result file */
    }
    const judged = judgeResult({
      hasPreview: await has('preview.png'), hasPsd, hasAi: await has('artwork.ai'), psdLayers: hasPsd ? await psdLayerCountOfFile(path.join(out, 'artwork.psd')) : null,
      reportedOk, notes, exitCode: result.exitCode,
    });
    const copies = await findConceptCopies(p.production, new Set(rec.o.concept.versions.map((v) => v.sha256)));
    if (copies.length > 0) {
      return escalate(rec, `Critical: a copy of the AI concept was found in the production folder (${copies.join(', ')}). Generated pixels must never enter production, so this was not passed.`, 'STAGE_CORRECTING');
    }
    if (judged.status === 'failed') return correct(rec, [`Final QA: ${judged.message ?? 'the master files are incomplete'}`], run);
    const noBreakdown: string[] = [];
    for (const f of BREAKDOWN_FILES) if (!(await has(f))) noBreakdown.push(f);
    if (noBreakdown.length) return correct(rec, [`Final QA: the client breakdown (sketch, line art, colour) is missing: ${noBreakdown.join(', ')}`], run, `Final QA: the client breakdown is missing (${noBreakdown.length} of ${BREAKDOWN_FILES.length} images)`);

    // Flow diagram step 10: the structure check of the file the client edits (groups, no compound paths, no clipping masks).
    if (deps.checkStructure && engineOf(rec.job.engine).id === 'adobe' && (await has('artwork.ai'))) {
      const st = await deps.checkStructure({ file: path.join(out, 'artwork.ai'), jobId: rec.id });
      if (cancelled(rec)) return;
      if (!st.ok) return escalate(rec, `The structure check could not run, so the artwork was not passed: ${st.error}`, 'STAGE_CORRECTING');
      const problems = structureProblems(st.report, rec.o.registry.map((a) => a.name));
      await writeJson(path.join(p.logs, `structure-run-${run}.json`), { ...st.report, problems });
      rec.o = { ...rec.o, structure: { run, report: st.report, problems } };
      if (problems.length) return correct(rec, problems, run, `Structure check: ${problems.length} problem${problems.length === 1 ? '' : 's'} in artwork.ai`);
    }
    // E7 sellable-file check (advisory, never blocks): emote sizes on light/dark chat, line weights, stray points, names, file sizes
    await runSellableCheck({ out, logs: p.logs, run, structure: rec.o.structure?.run === run ? rec.o.structure.report : null, templateId: rec.job.templateId });

    const candidate: Array<{ name: string; sha256: string }> = [];
    for (const f of CANDIDATE_FILES) if (await has(f)) candidate.push({ name: f, sha256: await sha256File(path.join(out, f)) });
    const version = createHash('sha256').update(candidate.map((c) => `${c.name}:${c.sha256}`).join('\n')).digest('hex');

    // The final art review: a separate read-only reviewer judges the finished artwork; the server scores it.
    // A file that exists or rendered is never enough to reach the designer.
    const review = await reviewFinalArt(rec, run, conceptFile);
    if (cancelled(rec)) return;
    if (!review.ok && review.limit) return pauseForLimit(rec, review.limit, 'STAGE_CORRECTING');
    if (!review.ok) return escalate(rec, `The final art review could not run, so the artwork was not passed: ${review.error}`, 'STAGE_CORRECTING');
    const verdictFinal = judgeFinalReview(review.review, undefined, clientReferencesOf(rec.job, p.brief).length, ledgerFor(rec.job).items);
    rec.o = { ...rec.o, reqCheck: ledgerFor(rec.job).items.length ? checkFrom(ledgerFor(rec.job).items, review.review.requirements ?? [], 'final', now()) : null }; // E2
    await fs.appendFile(path.join(p.logs, 'final_review.jsonl'), `${JSON.stringify({ run, at: now(), version, pass: verdictFinal.pass, score: verdictFinal.score, reasons: verdictFinal.reasons, ...review.review })}\n`);
    const scoreText = verdictFinal.score === null ? 'no score' : `score ${verdictFinal.score}/100`;
    // after Gate 3 the time budget allows one correction run for the final review, then Gate 4 decides
    const finalOverBudget = !verdictFinal.pass && !!deps.speed && run - (rec.o.runBase ?? 0) >= deps.speed.runsPerPass - 1;
    if (!verdictFinal.pass && !finalOverBudget) {
      const reopened = reopenStages(rec.o.registry, review.review.targets);
      const traced = new Set(review.review.targets.map((t) => t.defect));
      rec.o = { ...rec.o, registry: reopened };
      await writeJson(path.join(p.plans, 'asset_registry.json'), reopened);
      const corrections = [
        `Final art review (${scoreText}) failed: ${verdictFinal.reasons.join(' ')}`,
        ...openDefects(reopened),
        ...review.review.defects.filter((d) => !traced.has(d)).map((d) => `Whole artwork: ${d}`),
      ];
      return correct(rec, corrections, run, `Final art review failed (${scoreText}): ${verdictFinal.reasons.slice(0, 2).join(' ')}`);
    }

    rec.layers = judged.layers;
    rec.hasPreview = true;
    rec.o = { ...rec.o, finalCandidate: { version, files: candidate, createdAt: now() }, corrections: [] };
    move(rec, 'FINAL_REVIEW', 'server', finalOverBudget
      ? `Time budget reached: the final art review did not pass (${scoreText}): ${verdictFinal.reasons.slice(0, 2).join(' ')} You decide at Gate 4: approve, or request changes.`
      : `Final QA and final art review passed (${scoreText}, compared with ${review.review.comparedWith.join(', ')}): version ${version.slice(0, 12)}`, [...candidate.map((c) => `production/output/${c.name}`), 'logs/final_review.jsonl']);
    await save(rec);
  }

  /** Images in <referencesDir>/<style id>/ and <referencesDir>/<artwork type id>/ (designer-approved examples). */
  async function referenceFiles(job: StoredJobData): Promise<string[]> {
    if (!deps.referencesDir) return [];
    const out: string[] = [];
    for (const id of [job.styleId, job.templateId]) {
      if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id)) continue;
      const dir = path.join(deps.referencesDir, id);
      const names = await fs.readdir(dir).catch(() => [] as string[]);
      for (const n of names.sort()) if (/\.(png|jpe?g|webp)$/i.test(n)) out.push(path.join(dir, n));
    }
    return out.slice(0, 8);
  }

  async function reviewFinalArt(rec: Rec, run: number, conceptFile: string) {
    const p = rec.paths;
    const engine = engineOf(rec.job.engine);
    const abs = (rel: string) => path.join(p.production, rel);
    const details = rec.o.registry.flatMap((a) => {
      const last = [...STAGES].reverse().find((s) => a.stages[s].evidence.length > 0);
      return last ? a.stages[last].evidence.map(abs) : [];
    }).slice(0, 12);
    const canvas = canvasOf(rec);
    const size = canvas ? `${canvas.width} × ${canvas.height} px` : 'the standard size for this artwork type';
    const finalAnatomy = await jobAnatomy(rec);
    // the final reviewer gets the shared (6,000-character) Defects block: note any pack it cuts
    noteAnatomyCut(rec, `Final review (run ${run})`, anatomyForAssetsReport(finalAnatomy, 'verify').cut);
    rec.abort = new AbortController();
    const result = await deps.reviewFinal({
      jobId: rec.id, paths: p, run, signal: rec.abort.signal, preview: path.join(p.output, 'preview.png'), details, size,
      text: rec.job.text, brief: reviewBrief(rec), contract: contractOf(rec),
      assets: rec.o.registry.map((a) => ({ id: a.id, name: a.name, app: appFor(engine.id, a.app), detail: a.detail })),
      concept: path.join(p.root, conceptFile), references: await referenceFiles(rec.job), rules: rec.job.studioRules ?? null,
      anatomy: finalAnatomy, decisions: rec.o.designerDecisions ?? [], clientReferences: clientReferencesOf(rec.job, p.brief), requirements: ledgerFor(rec.job),
    });
    rec.abort = null;
    return result;
  }

  /**
   * The job time budget is spent for this pass: instead of another automatic run, the designer's gate decides, with
   * the open findings named in the gate's reason and on the stages. Without a preview there is nothing to show, so a
   * person is asked as before.
   */
  async function gateOnTime(rec: Rec, pass: Exclude<Pass, 'done'>, run: number, open: string[]): Promise<void> {
    if (!(await exists(path.join(rec.paths.output, 'preview.png')))) {
      return escalate(rec, `Time budget reached and there is no preview to show: ${open.slice(0, 3).join(' · ')}`, 'STAGE_CORRECTING');
    }
    const active = activeStages(pass);
    const reason = `Time budget reached: sent to ${passInfo(pass).gate} with open findings`;
    const registry = rec.o.registry.map((a) => ({
      ...a,
      stages: Object.fromEntries(STAGES.map((s) => [s, active.includes(s) && !stageDone(a.stages[s].status) ? { ...a.stages[s], status: 'passed' as const, reason } : a.stages[s]])) as typeof a.stages,
    }));
    rec.o = { ...rec.o, registry };
    await writeJson(path.join(rec.paths.plans, 'asset_registry.json'), registry);
    return passReview(rec, pass, run, open);
  }

  async function correct(rec: Rec, corrections: string[], run: number, reason?: string): Promise<void> {
    // The budget is per pass and per designer/human restart: runs spent on earlier passes never starve this one.
    const used = run - (rec.o.runBase ?? 0);
    const cap = rec.o.settings?.maxRedos ?? (deps.speed ? deps.speed.runsPerPass : maxRuns);
    if (used >= cap && deps.speed && rec.o.state === 'STAGE_VERIFYING' && rec.o.pass && rec.o.pass !== 'done') return gateOnTime(rec, rec.o.pass, run, corrections);
    if (used >= cap) return escalate(rec, `Still not passing after ${used} production run${used === 1 ? '' : 's'} of this pass (run ${run} of the job): ${corrections.slice(0, 3).join(' · ')}`, 'STAGE_CORRECTING');
    move(rec, 'STAGE_CORRECTING', 'server', reason ?? `${corrections.length} finding(s) to correct`);
    rec.o = { ...rec.o, corrections };
    await save(rec);
    enqueue(rec);
  }

  async function exportApproved(rec: Rec): Promise<void> {
    const cand = rec.o.finalCandidate;
    const approval = rec.o.finalApproval;
    if (!cand || !approval || approval.version !== cand.version) return escalate(rec, 'There is no approved version to export.', 'STAGE_CORRECTING');
    for (const f of cand.files) {
      if ((await sha256File(path.join(rec.paths.output, f.name)).catch(() => '')) !== f.sha256) {
        return escalate(rec, `${f.name} changed after you approved it, so nothing was exported. Resume to make and review a new version.`, 'STAGE_CORRECTING');
      }
    }
    await fs.mkdir(rec.paths.exports, { recursive: true });
    for (const f of cand.files) await fs.copyFile(path.join(rec.paths.output, f.name), path.join(rec.paths.exports, f.name));
    // the approved, hash-checked preview is the flat PNG the client gets
    const png = cand.files.some((f) => f.name === 'preview.png');
    if (png) await fs.copyFile(path.join(rec.paths.output, 'preview.png'), path.join(rec.paths.exports, DELIVERY_PNG));
    const lock = rec.o.concept.locked;
    const apps = engineOf(rec.job.engine).apps;
    const lockedVector = !!lock && !!rec.o.concept.versions.find((v) => v.version === lock.version)?.vector;
    await writeJson(path.join(rec.paths.root, 'final_report.json'), {
      jobId: rec.id, approvedVersion: cand.version, approvedBy: approval.by, approvedAt: new Date(approval.at).toISOString(), files: cand.files,
      concept: lock ? { version: lock.version, sha256: lock.sha256, approvedBy: lock.by, approvedAt: new Date(lock.at).toISOString(), storage: 'concepts/reference_only (never reachable from production)' } : null,
      productionRuns: rec.o.productionRuns, assets: rec.o.registry.map((a) => ({ id: a.id, stages: Object.fromEntries(STAGES.map((s) => [s, a.stages[s].status])) })),
      skills: rec.job.skills, history: rec.o.history, gates: rec.o.passApprovals,
      structure: rec.o.structure ?? 'not run (no structure checker connected)',
      drawingApps: apps,
      aiDisclosure: `AI-assisted native-tool production: ${lockedVector ? 'the static preview was drawn as SVG by Claude (read-only) and its locked vector geometry was the blueprint' : 'the concept preview was a reference image only'}; the artwork was built in ${apps.Photoshop}/${apps.Illustrator} by a Claude agent with native operations, checked by an independent verifier and approved by the designer. Not exclusively human-made.`,
    });
    rec.files = [...SOURCE_FILES.filter((f) => cand.files.some((c) => c.name === f)), ...(png ? [DELIVERY_PNG] : [])];
    move(rec, 'DELIVERED', 'server', `Exported version ${cand.version.slice(0, 12)}`, cand.files.map((f) => `exports/${f.name}`));
    await save(rec);
  }

  /* ---------- loading after a restart ---------- */

  const unreadable: Array<{ id: string; error: string }> = [];
  const ready = (async () => {
    await fs.mkdir(jobsDir, { recursive: true });
    for (const id of await fs.readdir(jobsDir).catch(() => [] as string[])) {
      if (!JOB_ID.test(id)) continue;
      const paths = jobPaths(path.join(jobsDir, id));
      let saved: JobView;
      let job: StoredJobData;
      try {
        const raw = await fs.readFile(path.join(paths.root, 'status.json'), 'utf8').catch(() => null);
        if (raw === null) continue; // not an orchestrated job (older jobs are handled by the bridge)
        saved = JSON.parse(raw) as JobView;
        if (!saved.orchestration) continue;
        job = JSON.parse(await fs.readFile(path.join(paths.brief, 'job.json'), 'utf8')) as StoredJobData;
      } catch (e) {
        unreadable.push({ id, error: `Job ${id} could not be read (${e instanceof Error ? e.message : String(e)}). Its folder is kept in production/jobs/${id}.` });
        continue;
      }
      try {
        const rec: Rec = {
          id, paths, job, o: { ...saved.orchestration, pass: saved.orchestration.pass ?? 'comp', passCandidate: saved.orchestration.passCandidate ?? null, passApprovals: saved.orchestration.passApprovals ?? [] }, createdAt: saved.createdAt, briefExcerpt: saved.briefExcerpt, runner: saved.runner, account: saved.account ?? null,
          layers: saved.layers ?? null, hasPreview: saved.hasPreview, files: saved.files ?? [], logged: saved.orchestration.history.length, abort: null,
          live: emptyLive(), send: null, pausing: null, guideSeq: 0,
        };
        recs.set(id, rec);
        const s = rec.o.state;
        const partRedoBack = CONCEPT_PHASE.has(s) ? stopPartRedo(rec.o, 'the app was restarted', now()) : null; // a part redo goes back to its gate
        if (partRedoBack) { rec.o = partRedoBack; await save(rec); }
        else if (CONCEPT_PHASE.has(s)) await escalate(rec, `Interrupted: the app was restarted while the concept was being made (${s}). Resume to continue.`, 'CONCEPT_GENERATING');
        else if (RUN_PHASE.has(s)) await escalate(rec, `Interrupted: the app was restarted during production (${s}). Resume to continue from the last checked stage.`, 'STAGE_CORRECTING');
        else if (s === 'BRIEF_PENDING' || s === 'ART_DIRECTION_READY') track(() => conceptRound(rec, null), rec);
        else if (s === 'ASSET_PLANNING' || s === 'STAGE_CORRECTING' || s === 'PASS_APPROVED') enqueue(rec);
        else if (s === 'EXPORTING') track(() => exportApproved(rec), rec);
      } catch (e) {
        // the job is loaded; only its restart step failed: say so on the job instead of hiding it
        const rec = recs.get(id);
        if (rec) await escalate(rec, `Lumora could not restart this job: ${e instanceof Error ? e.message : String(e)}`, 'STAGE_CORRECTING').catch(() => undefined);
        else unreadable.push({ id, error: `Job ${id} could not be loaded: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
  })();

  /* ---------- actions ---------- */

  const fail = (status: number, error: string): ActionResult => ({ ok: false, status, error });
  const okView = (rec: Rec): ActionResult => ({ ok: true, job: view(rec) });
  const find = (id: string) => (JOB_ID.test(id) ? recs.get(id) : undefined);
  const cleanNote = (s: unknown) => keepNote(s);

  /**
   * `settings`: the designer's settings known before the job starts (intake confirm), so the first thumbnail round sees them.
   * `note`: a designer decision to keep on the job's record (e.g. "designer: client owns the character").
   */
  async function create(job: ProductionJob, settings?: JobSettings, note?: string): Promise<JobView> {
    await ready;
    const id = randomBytes(6).toString('hex');
    const paths = jobPaths(path.join(jobsDir, id));
    for (const d of [paths.brief, paths.concepts, paths.approvals, paths.plans, paths.output, paths.control, paths.logs]) await fs.mkdir(d, { recursive: true });
    const { reference, moreReferences = [], ...rest } = job;
    if (reference) await fs.writeFile(path.join(paths.brief, `reference.${reference.ext}`), Buffer.from(reference.base64, 'base64'));
    const moreStored: NonNullable<StoredJobData['moreReferences']> = [];
    for (const [i, ref] of moreReferences.entries()) {
      const file = `reference-more-${i + 1}.${ref.ext}`;
      await fs.writeFile(path.join(paths.brief, file), Buffer.from(ref.base64, 'base64'));
      moreStored.push({ file, ext: ref.ext, role: ref.role });
    }
    const studioRules = deps.studioRules ? await deps.studioRules().catch(() => null) : null;
    if (studioRules) await fs.writeFile(path.join(paths.brief, 'rules.md'), studioRules);
    // Anatomy packs per planned asset, frozen now (brief/anatomy/<assetId>.md): a later sync never changes this job.
    const library = deps.anatomy ? (() => { try { return deps.anatomy!(); } catch { return null; } })() : null;
    const anatomy: Record<string, string[]> = {};
    for (const a of library ? buildRegistry(job.plan, job) : []) {
      const frozen = await freezeAnatomy(path.join(paths.brief, 'anatomy'), a, pickJobAnatomy({ name: a.name, detail: a.detail }, { brief: job.brief, styleName: job.styleName }, library));
      if (frozen.length) anatomy[a.id] = frozen;
    }
    const data: StoredJobData = { ...rest, skills: withOrchestration(job.skills), reference: reference ? { file: `reference.${reference.ext}`, ext: reference.ext, role: reference.role } : null, moreReferences: moreStored, studioRules, anatomy };
    await writeJson(path.join(paths.brief, 'job.json'), data);
    const contract = styleContractFor(job, job.plan, ART_STYLES.find((s) => s.id === job.styleId)?.description ?? '');
    await writeJson(path.join(paths.plans, 'style_contract.json'), contract);
    const createdAt = now();
    const rec: Rec = {
      id, paths, job: data, o: { ...newOrchestration(createdAt), goal: goalFromBrief(data) }, createdAt, briefExcerpt: job.brief.length > 140 ? `${job.brief.slice(0, 140)}…` : job.brief,
      runner: deps.runnerKind(), account: null, layers: null, hasPreview: false, files: [], logged: 0, abort: null,
      live: emptyLive(), send: null, pausing: null, guideSeq: 0,
    };
    recs.set(id, rec);
    if (settings) rec.o = { ...rec.o, settings };
    move(rec, 'ART_DIRECTION_READY', 'server', `Brief checked; style contract written from the approved plan${note ? `. ${note}` : ''}`, ['brief/job.json', 'plans/style_contract.json']);
    rec.o = { ...rec.o, styleContract: contract };
    if (settings?.canvas) await writeContract(rec);
    await save(rec);
    track(() => conceptRound(rec, null), rec);
    return view(rec);
  }

  async function approveConcept(id: string, version: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    if (rec.o.state !== 'CONCEPT_REVIEW') return fail(409, 'There is no concept waiting for approval.');
    const v = rec.o.concept.versions.find((x) => x.version === version);
    const sha = v ? await sha256File(path.join(rec.paths.root, v.file)).catch(() => '') : '';
    const r = approveConceptRule(rec.o, typeof version === 'number' ? version : -1, sha, 'designer', now());
    if (!r.ok) return fail(409, r.error);
    rec.o = r.orchestration;
    await writeJson(path.join(rec.paths.approvals, 'concept.json'), rec.o.concept.locked);
    move(rec, 'ASSET_PLANNING', 'server', 'Concept locked; asset registry built from the approved plan', ['approvals/concept.json', 'plans/asset_registry.json']);
    rec.o = { ...rec.o, registry: buildRegistry(rec.job.plan, rec.job), pass: 'comp', passCandidate: null, passApprovals: [] };
    await writeJson(path.join(rec.paths.plans, 'asset_registry.json'), rec.o.registry);
    await save(rec);
    enqueue(rec);
    return okView(rec);
  }

  /** B1: the designer picks a thumbnail; one final concept is drawn from it. Production is NOT enqueued here. */
  async function pickConcept(id: string, version: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const v = rec.o.concept.versions.find((x) => x.version === version);
    const sha = v ? await sha256File(path.join(rec.paths.root, v.file)).catch(() => '') : '';
    const r = pickThumbnail(rec.o, typeof version === 'number' ? version : -1, sha, 'designer', now());
    if (!r.ok) return fail(409, r.error);
    rec.o = r.orchestration;
    await save(rec);
    track(() => conceptRound(rec, null), rec);
    return okView(rec);
  }

  async function rejectConcept(id: string, feedback: unknown, record: Record_ = { source: 'gate' }, opts: { thumbnails?: unknown } = {}): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const note = cleanNote(feedback);
    if (note.length < 3) return fail(400, 'Say what should change in the concept.');
    if (rec.o.state !== 'CONCEPT_REVIEW') return fail(409, 'There is no concept waiting for review.');
    move(rec, 'CONCEPT_GENERATING', 'designer', `Concept rejected: ${note}`);
    if (opts.thumbnails === true) rec.o = backToThumbnails(rec.o);
    await gateFeedback(rec, 'concept', note, record);
    rec.o = addDecision(rec.o, { at: now(), source: 'concept', asset: null, pass: null, note }); // D2
    rec.o = { ...rec.o, concept: { ...rec.o.concept, attempts: 0 } };
    await save(rec);
    track(() => conceptRound(rec, note), rec);
    return okView(rec);
  }

  /** B3 (server/concept-part.ts): redraw only the noted part(s) of the final concept; every other part stays byte-identical. */
  async function reviseConceptPart(id: string, raw: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const generate = deps.generateConceptPart;
    if (!generate) return fail(409, 'Redrawing one part is not set up here. Use "Redraw the final concept".');
    const r = startPartRedo(rec.o, raw, now());
    if (!r.ok) return fail(r.status ?? 409, r.error);
    rec.o = r.orchestration;
    await save(rec);
    const [width, height] = conceptSize(rec.job.ratio).split('x').map(Number);
    track(async () => runPartRedo({
      get: () => rec.o, set: (o) => { rec.o = o; }, save: () => save(rec), cancelled: () => cancelled(rec), setAbort: (a) => { rec.abort = a; },
      onLimit: (hit) => pauseForLimit(rec, hit, 'CONCEPT_GENERATING'), noteLimit: (hit) => deps.onLimit?.(hit), generate, now, jobId: rec.id, root: rec.paths.root, control: rec.paths.control,
      canvas: { width, height }, ratio: rec.job.ratio, parts: buildRegistry(rec.job.plan, rec.job).map((a) => ({ id: a.id, name: a.name, detail: a.detail })),
      direction: `${conceptPrompt(contractOf(rec)!, jobOf(rec), [])}${conceptSettings(rec)}\n\n${rulesBlock(rec.job.studioRules)}${anatomyText(rec, await jobAnatomy(rec), 'draw', 'Concept part redo')}`,
      references: [...(rec.job.reference ? [rec.job.reference] : []), ...(rec.job.moreReferences ?? [])].map((x) => ({ file: path.join(rec.paths.brief, x.file), role: x.role })),
    }), rec);
    return okView(rec);
  }

  /** Gates 1–3: approve the exact preview of this pass; production goes on with the next pass. */
  async function approvePass(id: string, sha256: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const c = rec.o.passCandidate;
    const first = approvePassRule(rec.o, typeof sha256 === 'string' ? sha256 : '', 'designer', now());
    if (!first.ok || !c) return fail(409, first.ok ? 'There is no pass waiting for your approval.' : first.error);
    if ((await sha256File(path.join(rec.paths.output, 'preview.png')).catch(() => '')) !== c.sha256) {
      return fail(409, 'The preview file changed after it was checked, so it cannot be approved. Send it back for a new pass.');
    }
    // the job may have been stopped or changed while the file was being checked: decide again on what is true now
    const r = rec.o.passCandidate === c ? approvePassRule(rec.o, c.sha256, 'designer', now()) : { ok: false as const, error: 'The job changed while this was being approved. Look again.' };
    if (!r.ok) return fail(409, r.error);
    rec.o = { ...r.orchestration, runBase: rec.o.productionRuns, questionsThisPass: 0 };
    await writeJson(path.join(rec.paths.approvals, `pass-${c.pass}.json`), { pass: c.pass, gate: passInfo(c.pass).gate, sha256: c.sha256, by: 'designer', at: now() });
    await save(rec);
    enqueue(rec);
    return okView(rec);
  }

  /** Gates 1–3: "changes" — the same pass runs again with the designer's notes, then comes back to the gate. */
  async function rejectPass(id: string, feedback: unknown, record: Record_ = { source: 'gate' }, scope: { asset?: unknown; pin?: unknown } = {}): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const note = cleanNote(feedback);
    if (note.length < 3) return fail(400, 'Say what should change.');
    const c = rec.o.passCandidate;
    if (rec.o.state !== 'PASS_REVIEW' || !c) return fail(409, 'There is no pass waiting for your review.');
    // Slice B: a note can be for one asset and pinned to a spot on the preview; then only that asset is redone.
    const named = scope.asset != null && scope.asset !== '';
    const one = named ? rec.o.registry.find((a) => a.id === scope.asset) ?? null : null;
    if (named && !one) return fail(400, 'That asset is not in this job.');
    const where = pinText(scope.pin);
    const said = `${one ? `on asset "${one.name}" (${one.id}): ` : ''}${note}${where ? ` — ${where}` : ''}`;
    const defect = `Designer (${passInfo(c.pass).gate}) ${said}`;
    const registry = reopenStages(rec.o.registry, rec.o.registry.filter((a) => !one || a.id === one.id).flatMap((a) => passStages(c.pass).map((stage) => ({ asset: a.id, stage, defect }))));
    move(rec, 'STAGE_CORRECTING', 'designer', `${passInfo(c.pass).gate} — changes requested: ${note}`);
    await gateFeedback(rec, c.pass === 'lineart' ? 'line_art' : c.pass, note, record);
    rec.o = addDecision(rec.o, { at: now(), source: 'gate', asset: one?.id ?? null, pass: c.pass, note: `${note}${where ? ` — ${where}` : ''}` });
    rec.o = { ...rec.o, registry, passCandidate: null, corrections: [`Designer: ${said}`], runBase: rec.o.productionRuns };
    rec.hasPreview = false;
    await save(rec);
    enqueue(rec);
    return okView(rec);
  }

  async function approveFinal(id: string, version: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const r = approveFinalRule(rec.o, typeof version === 'string' ? version : '', 'designer', now());
    if (!r.ok) return fail(409, r.error);
    rec.o = r.orchestration;
    await writeJson(path.join(rec.paths.approvals, 'final.json'), rec.o.finalApproval);
    await save(rec);
    track(() => exportApproved(rec), rec);
    return okView(rec);
  }

  async function rejectFinal(id: string, feedback: unknown, record: Record_ = { source: 'gate' }): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const note = cleanNote(feedback);
    if (note.length < 3) return fail(400, 'Say what should change.');
    if (rec.o.state !== 'FINAL_REVIEW') return fail(409, 'There is no final artwork waiting for review.');
    move(rec, 'STAGE_CORRECTING', 'designer', `Final artwork rejected: ${note}`);
    await gateFeedback(rec, 'final', note, record);
    rec.o = addDecision(rec.o, { at: now(), source: 'final', asset: null, pass: rec.o.pass ?? null, note });
    rec.o = { ...rec.o, corrections: [`Designer: ${note}`], finalCandidate: null, runBase: rec.o.productionRuns };
    rec.hasPreview = false;
    await save(rec);
    enqueue(rec);
    return okView(rec);
  }

  async function resume(id: string, feedback: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    if (rec.o.state !== 'HUMAN_INTERVENTION_REQUIRED') return fail(409, 'This job is not waiting for you.');
    await continueJob(rec, cleanNote(feedback), 'designer');
    return okView(rec);
  }

  /**
   * "Approve this pass anyway (designer decision)": the designer and the AI own every gate together and the designer
   * has the final say over the verifier (owner decision, full real run 2026-12-04, finding 5). Only for a job that
   * waits for the designer in production; a short note saying why is required. Every open stage of the pass is passed
   * as the designer's decision (its findings are kept), the decision is recorded (status, history, approvals/), and the
   * job goes on: to the gate of this pass, or after Gate 3 to the final checks. It is a designer action only: the HTTP
   * route from the dashboard (local-only and origin checks) is its one caller; no agent can reach it.
   */
  async function approveOverVerifier(id: string, raw: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const note = cleanNote(raw);
    if (note.length < 3) return fail(400, 'Say in a few words why you approve this pass over the verifier.');
    const o = rec.o;
    if (o.state !== 'HUMAN_INTERVENTION_REQUIRED' || o.resumeTo !== 'STAGE_CORRECTING') return fail(409, 'Only a job that waits for you during drawing can be approved over the verifier.');
    if (o.limitPaused) return fail(409, 'This job is paused on the usage limit, not on the verifier. It goes on by itself when the limit resets.');
    if (o.question) return fail(409, 'The drawing agent asked you a question. Answer it first.');
    const lockedVersion = o.concept.versions.find((v) => v.version === o.concept.locked?.version);
    if (!o.concept.locked || !lockedVersion) return fail(409, 'There is no approved concept, so there is no pass to approve.');
    const pass: Pass = o.pass ?? 'comp';
    const preview = path.join(rec.paths.output, 'preview.png');
    const hasPreview = await exists(preview);
    // generated pixels in production break a hard rule that nobody approves over
    const copies = await findConceptCopies(rec.paths.production, new Set(o.concept.versions.map((v) => v.sha256)));
    if (copies.length > 0) return fail(409, `A copy of the AI concept is in the production folder (${copies.join(', ')}). That can't be approved; it must be removed first.`);
    if (rec.o !== o) return fail(409, 'The job changed while this was being approved. Look again.');

    const active = activeStages(pass);
    const at = now();
    const open = rec.o.registry.flatMap((a) => STAGES.filter((s) => active.includes(s) && !stageDone(a.stages[s].status)).map((s) => ({ asset: a.id, stage: s })));
    const reason = `Approved by the designer over the verifier: ${note}`;
    const registry = rec.o.registry.map((a) => ({
      ...a,
      stages: Object.fromEntries(STAGES.map((s) => [s, open.some((x) => x.asset === a.id && x.stage === s) ? { ...a.stages[s], status: 'passed' as const, reason } : a.stages[s]])) as typeof a.stages,
    }));
    const stages = open.map((x) => `${x.asset} / ${STAGE_NAME[x.stage]}`);
    const record = { by: 'designer' as const, at, note, pass, stages };
    const n = (rec.o.overrides?.length ?? 0) + 1;
    await writeJson(path.join(rec.paths.approvals, `override-${n}.json`), { ...record, gate: pass === 'done' ? 'Final checks' : passInfo(pass).gate });
    rec.o = addDecision({ ...rec.o, registry, overrides: [...(rec.o.overrides ?? []), record], blocker: null, resumeTo: null, corrections: [] }, { at, source: 'override', asset: null, pass, note });
    await writeJson(path.join(rec.paths.plans, 'asset_registry.json'), registry);
    const why = `Approved over the verifier by the designer${stages.length ? ` (${stages.length} open stage${stages.length === 1 ? '' : 's'}: ${stages.slice(0, 6).join(', ')})` : ''}: ${note}`;
    if (pass === 'done') {
      move(rec, 'ASSEMBLY', 'designer', why);
      await save(rec);
      track(() => finalQa(rec, rec.o.productionRuns, 0, lockedVersion.file), rec);
      return okView(rec);
    }
    if (!hasPreview) {
      // nothing to look at yet: one run exports the preview of this pass (the approved stages stay passed)
      move(rec, 'STAGE_CORRECTING', 'designer', why);
      rec.o = { ...rec.o, corrections: ['The designer approved this pass over the verifier. Export production/output/preview.png of the whole canvas; change nothing else.'], runBase: rec.o.productionRuns };
      await save(rec);
      enqueue(rec);
      return okView(rec);
    }
    rec.hasPreview = true;
    rec.o = { ...rec.o, passCandidate: { pass, sha256: await sha256File(preview), createdAt: now() } };
    move(rec, 'PASS_REVIEW', 'designer', `${why} — ${passInfo(pass).gate}`, ['production/output/preview.png', `approvals/override-${n}.json`]);
    await save(rec);
    return okView(rec);
  }

  /** Leaves HUMAN_INTERVENTION_REQUIRED for where the job stopped. The server does this only for a limit pause. */
  async function continueJob(rec: Rec, note: string, actor: 'designer' | 'server'): Promise<void> {
    const to = rec.o.resumeTo ?? 'STAGE_CORRECTING';
    move(rec, to, actor, actor === 'server' ? 'Resumed after the usage limit reset' : note ? `Resumed: ${note}` : 'Resumed');
    rec.o = { ...rec.o, limitPaused: false };
    if (actor === 'designer' && note && to === 'STAGE_CORRECTING') rec.o = addDecision(rec.o, { at: now(), source: 'resume', asset: null, pass: rec.o.pass ?? null, note });
    if (to === 'CONCEPT_GENERATING') {
      // A new concept invalidates everything that depended on the old one.
      rec.o = { ...rec.o, blocker: null, resumeTo: null, concept: { ...rec.o.concept, attempts: 0, locked: null }, registry: [], finalCandidate: null, finalApproval: null, corrections: [], pass: 'comp', passCandidate: null, passApprovals: [] };
      rec.hasPreview = false;
      await save(rec);
      track(() => conceptRound(rec, note || null), rec);
    } else {
      // The designer chose to go on: a blocked stage gets a fresh correction budget (attempts and the not-improving
      // history start again), or its next failed verdict would block it again at once (S6 first real run, 2026-12-04).
      // Its open defects stay, so the next run still fixes exactly them; the same defect twice still blocks.
      const registry = unblock(rec.o.registry.map((a) => ({
        ...a,
        stages: Object.fromEntries(Object.entries(a.stages).map(([k, r]) => [k, r.status === 'blocked' ? { ...r, attempt: 0, serious: [] } : r])) as typeof a.stages,
      })));
      if (rec.o.resumeSession && note) rec.o = { ...rec.o, resumeMessage: `${rec.o.resumeMessage ?? 'Continue the run from where you stopped.'}\nThe designer adds: ${note}` };
      rec.o = { ...rec.o, blocker: null, resumeTo: null, registry, runBase: rec.o.productionRuns, corrections: [...openDefects(registry, activeStages(rec.o.pass ?? 'comp')), ...(note ? [`Designer: ${note}`] : [])] };
      await save(rec);
      enqueue(rec);
    }
  }

  /**
   * "Request change" (plan slice 6), on a job in progress or delivered. It reuses the gate flow: at a gate it is the
   * same as sending the work back; on a blocked job it resumes with the note; while a run is drawing the note waits
   * for the next drawing run; a delivered job goes back to corrections and returns to final review.
   */
  async function requestChange(id: string, raw: { note?: unknown; stage?: unknown; save?: unknown }): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const note = cleanNote(raw.note);
    if (note.length < 3) return fail(400, 'Say what should change.');
    const stage = raw.stage === undefined || raw.stage === null || raw.stage === '' ? null : raw.stage;
    if (stage !== null && !(FEEDBACK_STAGES as readonly unknown[]).includes(stage)) return fail(400, 'Unknown stage.');
    const st = stage as FeedbackStage | null;
    const record: Record_ = raw.save === true ? { source: 'change', stage: st } : null;
    const text = st ? `${note} (${STAGE_LABEL[st]})` : note;
    switch (rec.o.state) {
      case 'CANCELLED': return fail(409, 'This job was cancelled.');
      case 'CONCEPT_REVIEW': return rejectConcept(id, text, record);
      case 'PASS_REVIEW': return rejectPass(id, text, record);
      case 'FINAL_REVIEW': return rejectFinal(id, text, record);
      case 'HUMAN_INTERVENTION_REQUIRED': {
        await gateFeedback(rec, st, note, record);
        return resume(id, text);
      }
      case 'DELIVERED': {
        const target = st ? CHANGE_STAGE[st] : null;
        const defect = `Designer change request: ${text}`;
        const registry = target ? reopenStages(rec.o.registry, rec.o.registry.map((a) => ({ asset: a.id, stage: target, defect }))) : rec.o.registry;
        move(rec, 'STAGE_CORRECTING', 'designer', `Change requested after delivery: ${text}`);
        await gateFeedback(rec, st, note, record);
        rec.o = { ...rec.o, registry, pass: 'done', finalCandidate: null, finalApproval: null, passCandidate: null, corrections: [defect], runBase: rec.o.productionRuns };
        rec.hasPreview = false;
        await save(rec);
        enqueue(rec);
        return okView(rec);
      }
      default: {
        rec.o = { ...rec.o, pendingChanges: [...(rec.o.pendingChanges ?? []), text].slice(-10) };
        await gateFeedback(rec, st, note, record);
        await save(rec);
        return okView(rec);
      }
    }
  }

  /** The limit pause lifted (reset time or the owner's Resume): every job parked by it goes on. Returns their ids. */
  function resumeAfterLimit(): string[] {
    const ids: string[] = [];
    for (const rec of recs.values()) {
      if (rec.o.state !== 'HUMAN_INTERVENTION_REQUIRED' || !rec.o.limitPaused) continue;
      ids.push(rec.id);
      track(() => continueJob(rec, '', 'server'), rec);
    }
    pump();
    return ids;
  }

  /* ---------- slice C: the live studio ---------- */

  /** The ask-when-unsure instructions, with the questions left in this pass. */
  function askBlock(left: number): string {
    return left > 0
      ? `ASK WHEN UNSURE: if you are unsure what the designer wants (an ambiguous detail, references that conflict, a choice that changes the look) and the designer's goal above does not answer it, do not guess. Write production/question.json as {"question": "...", "why": "...", "options": ["2 to 4 short options"], "asset": "<asset id or null>"} and end your run there; the designer answers and you continue in this same session. Questions left in this pass: ${left} of ${MAX_QUESTIONS_PER_PASS}. Never ask what the goal card already answers.`
      : 'ASK WHEN UNSURE: there are no questions left in this pass. Decide from the designer\'s goal and the brief, and say what you decided in the stage report.';
  }

  /** production/question.json from this run: moved to control/, checked, and kept as the open question (or ignored). */
  async function takeQuestion(rec: Rec, run: number): Promise<string | null> {
    const file = path.join(rec.paths.production, 'question.json');
    if (!existsSync(file)) return null;
    const kept = path.join(rec.paths.control, `question-run-${run}.json`);
    await fs.rename(file, kept).catch(() => fs.rm(file, { force: true }));
    const raw = await fs.readFile(kept, 'utf8').then((t) => JSON.parse(t) as unknown, () => null);
    const q = parseQuestion(raw, rec.o.registry.map((a) => a.id));
    const used = rec.o.questionsThisPass ?? 0;
    const known = q.ok ? alreadyAnswered(rec.o.goal ?? goalFromBrief(rec.job), q.value.question) : null;
    if (!q.ok || used >= MAX_QUESTIONS_PER_PASS || known !== null) {
      const why = !q.ok ? q.error : used >= MAX_QUESTIONS_PER_PASS ? 'no questions left in this pass' : `already answered: ${known}`;
      await fs.appendFile(path.join(rec.paths.logs, 'questions.jsonl'), `${JSON.stringify({ run, at: now(), ignored: why, raw })}\n`).catch(() => undefined);
      return null;
    }
    rec.o = { ...rec.o, question: { ...q.value, run, at: now() }, questionsThisPass: used + 1, resumeSession: rec.live.session };
    await fs.appendFile(path.join(rec.paths.logs, 'questions.jsonl'), `${JSON.stringify({ run, at: now(), question: q.value })}\n`).catch(() => undefined);
    return q.value.question;
  }

  /** The job as the agent draws it: the designer's skill override (slice B) replaces the art-style skill. */
  function jobOf(rec: Rec): Rec["job"] {
    const skill = rec.o.settings?.skill;
    // the designer's canvas setting is the size the agent opens its documents at
    const job = { ...rec.job, canvas: canvasOf(rec) };
    if (!skill) return job;
    const hasStyle = job.skills.some((k) => k.role === 'style');
    const skills = hasStyle ? job.skills.map((k) => (k.role === 'style' ? { ...k, name: skill } : k)) : [...job.skills, { name: skill, role: 'style' as const }];
    return { ...job, skills };
  }

  /** Pause: stop the drawing run now; Resume continues the same session. */
  async function pause(id: string): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    if (rec.o.state !== 'PRODUCTION' || !rec.abort) return fail(409, 'Nothing is drawing right now.');
    rec.pausing = DESIGNER_PAUSE;
    rec.abort.abort();
    return okView(rec);
  }

  /** Every Adobe job that is drawing pauses with this note (the run is stopped, not judged). Returns their ids. */
  function pauseAdobeJobs(note: string): string[] {
    const ids: string[] = [];
    for (const rec of recs.values()) {
      if (rec.o.state !== 'PRODUCTION' || !rec.abort || engineOf(rec.job.engine).id !== 'adobe') continue;
      rec.pausing = note;
      rec.abort.abort();
      ids.push(rec.id);
    }
    return ids;
  }

  /** Slice A: an Adobe app closed. */
  const appClosed = (label: string): string[] => pauseAdobeJobs(appClosedNote(label));

  /** Agent screen: the designer typed or clicked in Photoshop / Illustrator while the agent drew (server/hands-off.ts). */
  const handsOff = (label: string, seen?: TouchEvidence): string[] => recordHandsOff(pauseAdobeJobs(handsOffNote(label, seen)), seen, (id) => find(id)?.paths.logs);

  /** "Tell the agent": into the running session when one is drawing, otherwise into the next run. */
  async function guide(id: string, text: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const note = cleanNote(text);
    if (note.length < 3) return fail(400, 'Say what the agent should do.');
    if (rec.o.state === 'CANCELLED' || rec.o.state === 'DELIVERED') return fail(409, 'This job is finished.');
    const gid = `g${++rec.guideSeq}`;
    const live = rec.send ? rec.send(guidanceText(gid, note)) : false;
    rec.live = { ...rec.live, guidance: [...rec.live.guidance, { id: gid, text: note, at: now(), status: live ? 'sent' as const : 'queued' as const, reply: null, mode: live ? 'live' as const : 'next-run' as const }].slice(-20) };
    if (!live) rec.o = { ...rec.o, pendingChanges: [...(rec.o.pendingChanges ?? []), `Designer guidance: ${note}`].slice(-10) };
    rec.o = addDecision(rec.o, { at: now(), source: 'live', asset: null, pass: rec.o.pass ?? null, note }); // D2
    await fs.appendFile(path.join(rec.paths.logs, 'guidance.jsonl'), `${JSON.stringify({ id: gid, at: now(), live, text: note })}\n`).catch(() => undefined);
    await save(rec);
    return okView(rec);
  }

  /** The designer answers the agent's question: saved on the goal card, then the same session continues. */
  async function answer(id: string, raw: { answer?: unknown; saveForSkill?: unknown }): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const q = rec.o.question;
    if (rec.o.state !== 'HUMAN_INTERVENTION_REQUIRED' || !q) return fail(409, 'There is no question waiting for you.');
    const a = cleanNote(raw.answer);
    if (!a) return fail(400, 'Give an answer.');
    rec.o = {
      ...rec.o, question: null, goal: addAnswer(rec.o.goal ?? goalFromBrief(rec.job), q.question, a),
      resumeMessage: `The designer answered your question "${q.question}": ${a}\nContinue the run from where you stopped, using this answer.`,
    };
    if (raw.saveForSkill === true) await gateFeedback(rec, null, `When unsure about "${q.question}", the designer chose: ${a}`, { source: 'change' });
    await continueJob(rec, '', 'designer');
    return okView(rec);
  }

  /** Slice B: the designer's settings for this job; they apply from the next run. */
  async function setSettings(id: string, raw: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    if (rec.o.state === 'CANCELLED' || rec.o.state === 'DELIVERED') return fail(409, 'This job is finished.');
    const c = cleanSettings(raw);
    if (!c.ok) return fail(400, c.error);
    if (c.value.skill && ((await deps.missingSkills?.([c.value.skill])) ?? []).length > 0) {
      return fail(409, `The skill "${c.value.skill}" is not installed on this computer. Pick one from the list.`);
    }
    rec.o = { ...rec.o, settings: c.value };
    await writeContract(rec);
    await save(rec);
    return okView(rec);
  }

  /** The designer edits the goal card; it applies from the next run. */
  async function setGoal(id: string, raw: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const g = cleanGoal(raw);
    if (!g.ok) return fail(400, g.error);
    rec.o = { ...rec.o, goal: g.value };
    await save(rec);
    return okView(rec);
  }

  /** The saved stage checkpoints on disk (production/checkpoints/<asset>/<stage>/<run>/<file>), oldest first. */
  async function checkpoints(id: string): Promise<CheckpointRef[]> {
    const rec = find(id);
    if (!rec) return [];
    const base = path.join(rec.paths.production, 'checkpoints');
    const out: CheckpointRef[] = [];
    const dirs = async (d: string) => (await fs.readdir(d, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);
    for (const asset of rec.o.registry.map((a) => a.id)) {
      for (const stage of await dirs(path.join(base, asset))) {
        if (!(STAGES as readonly string[]).includes(stage)) continue;
        for (const r of await dirs(path.join(base, asset, stage))) {
          if (!/^[1-9][0-9]{0,4}$/.test(r)) continue;
          for (const e of await fs.readdir(path.join(base, asset, stage, r), { withFileTypes: true }).catch(() => [])) {
            if (e.isFile() && /\.(ai|psd|pcraft|vcraft|svg)$/i.test(e.name)) out.push({ asset, stage: stage as Stage, run: Number(r), file: `checkpoints/${asset}/${stage}/${r}/${e.name}` });
          }
        }
      }
    }
    return out.sort((a, b) => a.run - b.run || STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || a.asset.localeCompare(b.asset));
  }

  /** Restore one asset to a saved checkpoint and redo it from the next stage (only a checkpoint from the list). */
  async function rewind(id: string, cp: unknown, note: unknown): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    const c = (cp && typeof cp === 'object' ? cp : {}) as Partial<CheckpointRef>;
    const known = (await checkpoints(id)).find((x) => x.asset === c.asset && x.stage === c.stage && x.run === c.run && x.file === c.file);
    if (!known) return fail(400, 'That checkpoint is not in this job’s timeline.');
    return reopenWith(rec, rewindRule(rec.o, known, cleanNote(note), now()), { asset: known.asset, note: cleanNote(note) });
  }

  /** Redo one stage of one asset with the designer's note; every other asset stays locked. */
  async function redoPart(id: string, raw: { asset?: unknown; stage?: unknown; note?: unknown }): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    if (!(STAGES as readonly unknown[]).includes(raw.stage) || typeof raw.asset !== 'string') return fail(400, 'Pick an asset and a stage.');
    return reopenWith(rec, redoPartRule(rec.o, { asset: raw.asset, stage: raw.stage as Stage, note: cleanNote(raw.note) }, now()), { asset: raw.asset, note: cleanNote(raw.note) });
  }

  async function reopenWith(rec: Rec, r: ReturnType<typeof rewindRule>, said?: { asset: string; note: string }): Promise<ActionResult> {
    if (!r.ok) return fail(409, r.error);
    rec.o = { ...r.orchestration, question: null, questionsThisPass: 0, resumeSession: null, resumeMessage: null };
    if (said && said.note.length >= 3) rec.o = addDecision(rec.o, { at: now(), source: 'live', asset: said.asset, pass: rec.o.pass ?? null, note: said.note }); // D2
    rec.hasPreview = false;
    await save(rec);
    enqueue(rec);
    return okView(rec);
  }

  async function cancel(id: string): Promise<ActionResult> {
    const rec = find(id);
    if (!rec) return fail(404, 'That job is not there.');
    if (rec.o.state === 'DELIVERED' || rec.o.state === 'CANCELLED') return fail(409, 'This job is already finished.');
    move(rec, 'CANCELLED', 'designer', 'Cancelled by the designer');
    rec.abort?.abort();
    const i = queue.indexOf(id);
    if (i >= 0) queue.splice(i, 1);
    await save(rec);
    return okView(rec);
  }

  return {
    ready,
    create,
    approveConcept, pickConcept, rejectConcept, reviseConceptPart, approvePass, rejectPass, approveFinal, rejectFinal, resume, cancel, resumeAfterLimit, requestChange, approveOverVerifier,
    get: (id: string): JobView | undefined => {
      const rec = find(id);
      return rec ? view(rec) : undefined;
    },
    list: (): JobView[] => [...recs.values()].map(view),
    pause, appClosed, handsOff, guide, answer, setGoal, setSettings, checkpoints, rewind, redoPart,
    setBreakpoints: (id: string, raw: unknown) => setRunBreakpoints(find(id), raw, { save, okView, fail }),
    lockPart: (id: string, raw: { asset?: unknown; locked?: unknown }) => lockPartAction(find(id), raw, { save, okView, fail, now }),
    /** what the agent of this job is doing now (in memory), or undefined */
    live: (id: string): LiveState | undefined => find(id)?.live,
    /** jobs found on disk whose files could not be read (shown to the designer, never silently dropped) */
    unreadable: () => [...unreadable],
    has: (id: string) => recs.has(id),
    /** Start waiting production work (call when the drawing agent becomes available). */
    kick: () => pump(),
    conceptFile(id: string, version: number): string | null {
      const rec = find(id);
      const v = rec?.o.concept.versions.find((x) => x.version === version);
      return rec && v ? path.join(rec.paths.root, v.file) : null;
    },
    /** one asset's PNG from a vector preview, or null */
    conceptAssetFile(id: string, version: number, assetId: string): string | null {
      const rec = find(id);
      const a = rec?.o.concept.versions.find((x) => x.version === version)?.vector?.assets.find((x) => x.id === assetId);
      return rec && a ? path.join(rec.paths.root, a.png) : null;
    },
    /** the client breakdown image n (1 sketch, 2 line art, 3 colour) of the version under review or delivered */
    breakdownFile(id: string, n: number): string | null {
      const rec = find(id);
      const name = BREAKDOWN_FILES[n - 1];
      if (!rec || !name || !rec.o.finalCandidate?.files.some((f) => f.name === name)) return null;
      if (rec.o.state === 'DELIVERED') return path.join(rec.paths.exports, name);
      return rec.o.state === 'FINAL_REVIEW' ? path.join(rec.paths.output, name) : null;
    },
    previewFile(id: string): string | null {
      const rec = find(id);
      if (!rec || !rec.hasPreview) return null;
      return path.join(rec.o.state === 'DELIVERED' ? rec.paths.exports : rec.paths.output, 'preview.png');
    },
    exportFile(id: string, name: string): string | null {
      const rec = find(id);
      return rec && rec.o.state === 'DELIVERED' && (rec.files as string[]).includes(name) ? path.join(rec.paths.exports, name) : null;
    },
    /** Resolves when no background work is left (tests, shutdown). */
    async idle(): Promise<void> {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}

export type Orchestrator = ReturnType<typeof createOrchestrator>;
