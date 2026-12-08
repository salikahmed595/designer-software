/**
 * Local production bridge (dev server only, this computer only).
 *
 *   POST /api/production/jobs          create a job → saved to <jobs>/<id>/, queued for the agent
 *   GET  /api/production/jobs          list jobs with status
 *   GET  /api/production/jobs/:id/preview   the exported preview.png
 *   GET  /api/production/jobs/:id/files/artwork.psd|artwork.ai|artwork.eps|artwork.png|handmade-job-sheet.md   a download
 *   POST /api/production/jobs/:id/hand-in/psd|ai   hand-made jobs: the designer uploads the artwork they drew
 *   POST /api/production/plan          Claude reads the brief and returns a design plan for the designer to check (draws nothing)
 *   GET  /api/production/health        which runner is active
 *   GET  /api/production/skills        whether each skill named in production/skills.json is installed
 *   GET  /api/production/intake                 the intake packets in production/intake/ (valid or not)
 *   GET  /api/production/intake/:order          one packet: mapping, style/size proposal, checked pictures
 *   POST /api/production/intake/:order/confirm  the designer's choice → a job through the POST jobs path
 *   /api/production/route-b/...                 the AI-render route (server/render-route.ts)
 *
 * Every AI-assisted job runs through the master orchestration (./orchestrator.ts, skill
 * universal-artwork-production-agent): Claude vector preview (reference only) -> designer approval -> native production in
 * three verified stages per asset (sketch, line art, colour) -> designer approval of one exact version -> export. Its actions:
 *   GET  /api/production/jobs/:id/concepts/:n          a preview image (for the designer; never reachable from production)
 *   GET  /api/production/jobs/:id/concepts/:n/assets/:a one asset of a vector preview, as PNG
 *   GET  /api/production/jobs/:id/breakdown/:n         the client breakdown: 1 sketch, 2 line art, 3 colour
 *   GET  /api/production/jobs/:id/part-look            C4: the capture of the part the job stopped after for a quick look
 *   POST /api/production/jobs/:id/concept/pick         {version}      pick a thumbnail: draw the final concept from it (no production)
 *   POST /api/production/jobs/:id/concept/approve      {version}      approve the final concept: lock it and start production
 *   POST /api/production/jobs/:id/concept/reject       {feedback}     make a new concept that answers the feedback
 *   POST /api/production/jobs/:id/concept/part         {version, asset, note, pin} or {version, items}  B3: redraw only those parts
 *   POST /api/production/jobs/:id/final/approve        {version}      export exactly that version
 *   POST /api/production/jobs/:id/final/reject         {feedback}     correct, then review again
 *   POST /api/production/jobs/:id/pass/approve         {sha256}       Gates 1–3: approve this pass, go on to the next
 *   POST /api/production/jobs/:id/pass/reject          {feedback}     Gates 1–3: redo this pass with the notes
 *   POST /api/production/jobs/:id/pass/override        {note}         the designer approves this pass over the verifier (who and why recorded)
 *   POST /api/production/jobs/:id/resume               {feedback?}    continue a job that needs a human
 *   POST /api/production/jobs/:id/cancel               {}             stop the job (and its agent)
 * Live studio (slice C):
 *   GET  /api/production/jobs/:id/live                 what the agent does now, the window capture state, the checkpoint timeline
 *   GET  /api/production/jobs/:id/live.jpg             the latest frame of the drawing app's window
 *   POST /api/production/jobs/:id/pause                {}             stop the run, keep its session to resume
 *   POST /api/production/jobs/:id/guide                {text}         tell the agent (live while it runs, else next run)
 *   POST /api/production/jobs/:id/answer               {answer, saveForSkill?}  answer the agent's question
 *   POST /api/production/jobs/:id/goal                 {goal}         edit the end-goal card (from the next stage)
 *   POST /api/production/jobs/:id/rewind               {checkpoint, note}  restore a checkpoint, redo from the next stage
 *   POST /api/production/jobs/:id/redo                 {asset, stage, note}  redo one part, the rest stays locked
 * Agent screen (docs/agent-screen-brief.md):
 *   GET  /api/production/screens                      the monitors, the saved agent monitor + layout, the planned rectangles
 *   POST /api/production/screens                      {screen, layout, place?}  save it; place: move Photoshop + Illustrator there
 *   GET  /api/production/apps/live                    live dock: each app's capture state and the job the agent draws in it
 *   GET  /api/production/apps/photoshop|illustrator/live.jpg   that app's latest frame
 *   POST /api/production/apps/photoshop|illustrator/focus      {}  bring that app's real window to the front
 *   GET  /api/production/models | POST {models}         per-role --model / --effort / --max-turns (production/models.json)
 *   GET  /api/production/usage                         the usage ledger summary (production/usage.jsonl)
 *   POST /api/production/limits/resume                 {}             the usage-limit pause: go on now (health shows the pause)
 *   GET  /api/production/brief-presets | POST {presets}  the brief checklists per artwork category (production/brief-presets.json)
 *   POST /api/production/brief/analyse   {job request}             the brief refiner: Claude asks clarifying questions (read-only run)
 *   POST /api/production/brief/write     {job request, refine}     the brief refiner: Claude writes the tagged brief from the answers
 *   POST /api/production/brief/traits    {job request}             E3/E4: the character card (read-only run) and the palette measured from the pictures
 * A brief that forbids AI (or aiPermission "forbidden") goes to the hand-made route: no concept, no agent.
 * So does an existing film / TV / game / anime character (existingCharacter, or detected in the brief when not sent).
 *
 * Runner (env LUMORA_RUNNER): "claude" starts a Claude Code agent that may use only the Photoshop and
 * Illustrator tools plus file tools; "mock" writes a placeholder (tests / demos); "off" only queues.
 * Default: "claude" when the CLI is found (LUMORA_CLAUDE_BIN or `claude` on PATH) and Photoshop 2023 +
 * Illustrator 2022 are installed and connected (see ./adobe.ts — no other Adobe version is used), otherwise "off".
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { listJobs, streamFile, writeJsonAtomic } from './jobs-http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { agentEnv, runOnLogin, subscriptionPreflight, unusedAccountVars } from './accounts';
import { readRegisteredServers } from './adobe';
import { APP_LABEL, createAppWatch, currentLights, probeRunningApps, reconnectAdobe, runningApps, type AdobeLight, type Reconnected } from './adobe-live';
import { ensureCraft, readCraftServers } from './craft';
import { productionAllowedTools } from './gate';
import { checkLocalRequest } from './local-only';
import { combineReadiness, engineRefusal, type EnginesReadiness } from './readiness';
import { engineOf } from '../src/state/engines';
import { runProcess } from './process';
import { createPauseGate, detectLimit } from './limits';
import { realDeps, runEnv } from './agents';
import { readModels, roleArgs, validateModels, writeModels } from './models';
import { appendUsage, parseRunUsage, readUsage, summarizeUsage } from './usage';
import { mockConcept, mockConceptPart, mockCreate, mockReviewFinal, mockScoreThumbnail, mockStructure, mockVerify } from './mock-runner';
import { maxStageCorrections } from '../src/state/quality';
import { createOrchestrator } from './orchestrator';
import { speedPlan } from './speed';
import { partLookFile } from './mouth-first';
import { createImprover } from './improver';
import { FEEDBACK_STAGES, appendFeedback, cleanFeedback } from './feedback';
import { illustratorCliFor, structureChecker } from './structure';
import { createRefiner } from './refiner';
import { createCapture } from './capture';
import { agentLayout, cleanScreenSetting, createScreens } from './screens';
import { createHandsOff } from './hands-off';
import { writePlanReferences } from './see-everything';
import { createIntake, intakeRoute } from './intake';
import { createRenderRoute } from './render-route';
import { renderEngineFromEnv } from './render-mock';
import type { JobSettings } from '../src/state/job-settings';

/** Live dock: the two apps shown on the right of every page, and the job states in which the agent is at work. */
const DOCK_APPS = ['Photoshop', 'Illustrator'] as const;
const DRAWING_STATES = new Set<string>(['PRODUCTION', 'STAGE_VERIFYING', 'STAGE_CORRECTING', 'ASSEMBLY', 'FINAL_QA', 'EXPORTING']);
import type { Role } from './models';
import { readStudioRules } from './rules';
import { loadAnatomyLibrary } from './anatomy';
import { planWithCounts } from './plan-counts';
import { CLIENT_OWNS_NOTE, EXISTING_CHARACTER_STATUS, forbidsAi, namesExistingCharacter } from '../src/state/orchestration';
import { ensureDesignAssets } from './assets';
import {
  ORCHESTRATION_SKILL, accountProblem, DOWNLOAD_FILES, HAND_IN, HAND_MADE_SKILL, JOB_SHEET, MAX_HAND_IN_BYTES, SOURCE_FILES, applySkillChange, buildAgentPrompt,
  handmadeJobSheet, judgeHandIn, judgeResult, parseSkillFile, skillStatus, validateJobRequest, validatePlanRequest,
  type BridgeHealth, type DownloadFile, type HandInKind, type JobStatus, type JobView, type ProductionJob, type RunnerKind, type SkillUse, type SkillsState,
} from '../src/state/production';
import { buildPlanPrompt, demoPlan, planBriefData, readPlanReply, type DesignPlan } from '../src/state/plan';
import { coveredPlan } from '../src/state/requirements';
import { cardGateError, withPaletteSource } from '../src/state/traits';
import {
  fakePsd, installSkill, listSkills, psdLayerCountOfFile, readSkillMap, readSkillText, saveCapped, skillDirs, skillInstallDir, writeSkillMap,
} from './files';

/** a 10 MB main reference plus up to five 4 MB extra references, base64-encoded */
const MAX_BODY_BYTES = 48 * 1024 * 1024;
const AGENT_TIMEOUT_MS = 45 * 60 * 1000;
const PLAN_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_PLANS_AT_ONCE = 2;
/**
 * The planner only reads the brief and replies with JSON. It runs lean: no MCP servers, no skills or slash
 * commands, and only project settings (so the user's plugins are not loaded) — about 6k tokens of context
 * instead of several hundred thousand.
 */
const PLAN_ARGS = ['-p', '--output-format', 'json', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', 'project'];
const ADOBE_CHECKING = 'Lumora is still checking that Photoshop and Illustrator answer (this can take up to two minutes after the studio starts). Try again in a moment.';
const JOB_ID = /^[a-z0-9]{12}$/;
const PLACEHOLDER_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

interface StoredJob extends JobView { dir: string }

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};


function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('too-large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('bad-json'));
      }
    });
    req.on('error', reject);
  });
}

const exists = (p: string) => fs.stat(p).then((s) => s.size > 0, () => false);

export function productionBridge(): Plugin {
  const jobsDir = path.resolve(process.env.LUMORA_JOBS_DIR ?? 'production/jobs');
  /** The AI-render route (docs in server/render-route.ts); LUMORA_RENDER_ENGINE=mock (default) until ComfyUI is installed. */
  const renderRoute = createRenderRoute({ dir: jobsDir, engine: renderEngineFromEnv(process.env.LUMORA_RENDER_ENGINE) });
  /** Which skill draws what — written by the Skills screen. */
  const skillsFile = path.resolve(process.env.LUMORA_SKILLS_FILE ?? 'production/skills.json');
  const claudeBin = process.env.LUMORA_CLAUDE_BIN?.trim() || 'claude';
  /** per-role model, effort and turn cap (edited on the Jobs screen) and the usage ledger */
  const modelsFile = path.resolve(process.env.LUMORA_MODELS_FILE ?? 'production/models.json');
  const usageFile = path.resolve(process.env.LUMORA_USAGE_FILE ?? 'production/usage.jsonl');
  const models = async () => (await readModels(modelsFile)).models;
  const recordUsage = async (role: Role, logFile: string, jobId: string | null) => {
    const u = parseRunUsage(await fs.readFile(logFile, 'utf8').catch(() => ''));
    if (u) await appendUsage(usageFile, { at: Date.now(), role, jobId, run: null, ...u }).catch(() => undefined);
  };
  /** Designer feedback, the owner's pending skill proposals and the snapshots behind every approved change. */
  const feedbackFile = path.resolve(process.env.LUMORA_FEEDBACK_FILE ?? 'production/feedback/feedback.jsonl');
  const improver = createImprover({
    feedbackFile,
    proposalsDir: path.resolve(process.env.LUMORA_PROPOSALS_DIR ?? 'production/proposals'),
    historyRoot: path.resolve(process.env.LUMORA_SKILL_HISTORY_DIR ?? 'production/skill-history'),
    skillDirs,
    // Read-only, lean drafter run (the skill text and the feedback are in the prompt): no MCP, no slash commands.
    draft: async (prompt, workDir) => {
      if (runner === 'mock') return JSON.stringify({ type: 'result', is_error: false, result: '{"kind":"lessons","lessons":["Mock lesson: keep outlines even."],"reason":"mock","feedbackIds":[]}' });
      if (runner === 'off') return JSON.stringify({ type: 'result', is_error: true, result: detail });
      if (limits.paused()) return JSON.stringify({ type: 'result', is_error: true, result: `Paused: ${limits.status()?.label ?? 'usage limit'}.` });
      const logFile = path.join(workDir, 'drafter.log');
      await runProcess(claudeBin, [...PLAN_ARGS, ...roleArgs((await models()).drafter)], workDir, prompt, PLAN_TIMEOUT_MS, logFile, runEnv(process.env));
      await recordUsage('drafter', logFile, null);
      const output = await fs.readFile(logFile, 'utf8').catch(() => '');
      const hit = detectLimit(output, Date.now());
      if (hit) limits.pause(hit);
      return output;
    },
  });
  /** The brief refiner: read-only runs (Read only, no MCP, capped turns), logged in the usage ledger as "refiner". */
  const refiner = createRefiner({
    presetsFile: path.resolve(process.env.LUMORA_BRIEF_PRESETS_FILE ?? 'production/brief-presets.json'),
    workRoot: path.join(jobsDir, '.refine'),
    run: async (prompt, dir) => {
      if (runner === 'mock') return mockRefineReply(prompt);
      if (runner === 'off') return JSON.stringify({ type: 'result', is_error: true, result: detail });
      if (limits.paused()) return JSON.stringify({ type: 'result', is_error: true, result: `Paused: ${limits.status()?.label ?? 'usage limit'}.` });
      const logFile = path.join(dir, 'refiner.log');
      await runProcess(claudeBin, [...PLAN_ARGS, ...roleArgs((await models()).refiner)], dir, prompt, PLAN_TIMEOUT_MS, logFile, runEnv(process.env));
      await recordUsage('refiner', logFile, null);
      const output = await fs.readFile(logFile, 'utf8').catch(() => '');
      const hit = detectLimit(output, Date.now());
      if (hit) limits.pause(hit);
      return output;
    },
  });
  const jobs = new Map<string, StoredJob>();
  const queue: string[] = [];
  let busy = false;
  let planning = 0;
  let runner: RunnerKind = 'off';
  let detail = 'Checking for the Claude Code agent…';
  /** each pair of drawing apps, checked on its own: a job drawn in a pair that is not ready is refused */
  let engines: EnginesReadiness = { adobe: { ok: false, detail: 'Not checked yet.' }, craft: { ok: false, detail: 'Not checked yet.' } };
  const mockRunner = process.env.LUMORA_RUNNER === 'mock';
  /** slice A: a light per Adobe app for the header, the PhotoCraft/VectorCraft result, and an app that closed mid-run */
  let adobeLights: AdobeLight[] = [];
  let adobeCheck: Reconnected | null = null;
  /** the lights against the apps running now (tasklist, read-only), at most once every 3 s */
  let lightsAt = 0;
  const freshLights = async (): Promise<AdobeLight[]> => {
    if (!adobeCheck || runner !== 'claude' || Date.now() - lightsAt < 3000) return adobeLights;
    lightsAt = Date.now();
    adobeLights = currentLights(adobeCheck, await runningApps());
    return adobeLights;
  };
  let craftReadiness: { ok: boolean; detail: string } = { ok: false, detail: 'Not checked yet.' };
  let closedApp: string | null = null;
  let reconnecting: Promise<void> | null = null;
  /** true once the startup check found Claude Code and the subscription preflight passed (Reconnect needs both) */
  let claudeFound = false;
  /** Limit-aware pause: a run stopped by the plan's usage limit pauses the queue; no fallback of any kind. */
  const limits = createPauseGate({
    onResume: () => {
      orch.resumeAfterLimit();
      void pump();
    },
  });

  /** Live view: a read-only grab of the drawing app's window, run only while someone looks (slice C). */
  const capture = createCapture({ outDir: path.join(os.tmpdir(), 'lumora-live') });
  process.once('exit', () => capture.stopAll());
  /** Agent screen: the monitors, and the Adobe windows put on the agent's monitor (only when the designer asks). */
  const screens = createScreens({ file: path.resolve(process.env.LUMORA_SCREEN_FILE ?? 'production/agent-screen.json') });

  /** AI-assisted jobs: the master orchestration decides every step, from files and verdicts. */
  const orch = createOrchestrator({
    jobsDir,
    referencesDir: path.resolve(process.env.LUMORA_REFERENCES_DIR ?? 'production/references'),
    studioRules: () => readStudioRules(path.resolve(process.env.LUMORA_RULES_FILE ?? 'production/rules.md')),
    // the anatomy packs committed in anatomy/ (npm run anatomy:sync); read per job, frozen into it
    anatomy: () => loadAnatomyLibrary(path.resolve(process.env.LUMORA_ANATOMY_DIR ?? 'anatomy')),
    maxStageCorrections: maxStageCorrections(process.env),
    // the 20-minute job (owner, 2026-12-07): time-boxed runs, one correction per pass, then the gate
    speed: speedPlan(process.env),
    canRun: () => runner !== 'off',
    paused: () => limits.paused(),
    onLimit: (hit) => limits.pause(hit),
    onFeedback: async (f) => {
      // a gate note or a saved change request becomes feedback for the job's style skill (checked like any other)
      const c = cleanFeedback({ ...f, stage: f.stage !== null && (FEEDBACK_STAGES as readonly string[]).includes(f.stage) ? f.stage : null });
      if (c.ok) await appendFeedback(feedbackFile, c.entry);
    },
    lessons: (names) => improver.lessonsFor(names),
    runnerKind: () => runner,
    claudeJson: () => fs.readFile(path.join(os.homedir(), '.claude.json'), 'utf8').catch(() => ''),
    nodeBin: process.execPath,
    engineReady: (e) => (runner === 'claude' && !engines[e].ok ? engines[e].detail : null),
    adobeClosed: () => {
      const label = closedApp;
      closedApp = null;
      return label;
    },
    missingSkills: async (names) => {
      if (runner !== 'claude') return [];
      const have = new Set((await listSkills(skillDirs())).map((x) => x.name));
      return names.filter((n) => skillStatus(n, have) === 'missing');
    },
    ...(mockRunner
      ? {
        generateConcept: (r) => mockConcept(r), generateConceptPart: (r) => mockConceptPart(r), runCreator: (r) => mockCreate(r), runVerifier: (r) => mockVerify(r), reviewFinal: (r) => mockReviewFinal(r), scoreThumbnail: (r) => mockScoreThumbnail(r),
        checkStructure: async (r) => mockStructure(orch.get(r.jobId)?.orchestration?.registry.map((a) => a.name) ?? []),
      }
      : {
        ...realDeps({ env: process.env, claudeBin, appDir: process.cwd(), skillDirs, models, usageFile }),
        // Flow diagram step 10: the real Illustrator opens artwork.ai and reports its structure.
        checkStructure: async (r) => {
          const cli = illustratorCliFor(process.env, await fs.readFile(path.join(os.homedir(), '.claude.json'), 'utf8').catch(() => ''));
          if (!cli) return { ok: false as const, error: 'No Illustrator connector is registered (the "illustrator" MCP server in ~/.claude.json, or LUMORA_ILLUSTRATOR_CLI).' };
          return structureChecker({ command: cli })(r);
        },
      }),
  });

  /** S3: intake packets written by the portal reader (Lumora only reads them); confirm makes the job through POST jobs. */
  const intake = createIntake({
    dir: path.resolve(process.env.LUMORA_INTAKE_DIR ?? 'production/intake'),
    submitJob: (request, settings) => submitJob(request, settings),
  });

  const ready = (async () => {
    await fs.mkdir(jobsDir, { recursive: true });
    // Reload earlier jobs; anything that was mid-run when the server stopped is marked as interrupted.
    for (const id of await fs.readdir(jobsDir)) {
      if (!JOB_ID.test(id)) continue;
      try {
        const saved = JSON.parse(await fs.readFile(path.join(jobsDir, id, 'status.json'), 'utf8')) as JobView & { skill?: string };
        if (saved.orchestration) continue; // the orchestrator loads its own jobs
        // Jobs saved before skills were per job had a single "skill" and no file list.
        const { skill: oldSkill, ...view } = saved;
        const skills: SkillUse[] = Array.isArray(view.skills) ? view.skills : oldSkill ? [{ name: oldSkill, role: 'style' }] : [];
        const interrupted = view.status === 'queued' || view.status === 'running';
        jobs.set(id, {
          ...view, skills, files: Array.isArray(view.files) ? view.files : [], layers: view.layers ?? null, dir: path.join(jobsDir, id),
          ...(interrupted ? { status: 'failed' as JobStatus, message: 'Interrupted: the app was restarted before this job finished.' } : {}),
        });
      } catch {
        /* not a job folder */
      }
    }
    const wanted = process.env.LUMORA_RUNNER;
    // Subscription only: nothing real starts while this PC is set up in a way that would bill an API account.
    const preflight = subscriptionPreflight(process.env, await fs.readFile(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8').catch(() => ''));
    if (wanted !== 'mock' && !preflight.ok) {
      detail = preflight.message;
    } else if (wanted === 'mock') {
      runner = 'mock';
      detail = 'Demo runner: jobs finish with a placeholder image. No artwork is made.';
      engines = { adobe: { ok: true, detail: 'Demo runner.' }, craft: { ok: true, detail: 'Demo runner.' } };
    } else if (wanted === 'off') {
      detail = 'The runner is switched off (LUMORA_RUNNER=off). Jobs are saved but not started.';
    } else if ((await runProcess(claudeBin, ['--version'], jobsDir, null, 20_000, null, agentEnv(process.env))) === 0) {
      // Claude Code is here: check both pairs of drawing apps — the Photoshop 2023 / Illustrator 2022 connectors
      // and PhotoCraft / VectorCraft. The agent runs when at least one pair is ready; the designer picks per job.
      const claudeJson = await fs.readFile(path.join(os.homedir(), '.claude.json'), 'utf8').catch(() => '');
      claudeFound = true;
      // Slice A: a quick check first (opens nothing); closed apps are opened in the background after startup.
      const [adobe, craft] = await Promise.all([
        reconnectAdobe({ claudeBin, roots: [os.homedir(), jobsDir], registered: readRegisteredServers(claudeJson), open: false }),
        ensureCraft({ registered: readCraftServers(claudeJson) }),
      ]);
      adobeLights = adobe.lights;
      adobeCheck = adobe;
      craftReadiness = craft;
      // Until the background check has asked each app, Adobe jobs wait with a clear reason instead of hanging.
      const both = combineReadiness(adobe.ok ? { ok: false, detail: ADOBE_CHECKING } : adobe, craft);
      runner = adobe.ok ? 'claude' : both.runner;
      engines = both.engines;
      // Free, licence-checked assets (icons, fonts, textures, public-domain art). Optional: drawing works without them.
      const assets = await ensureDesignAssets({
        claudeBin, claudeJson, nodeBin: process.execPath, serverFile: path.resolve('mcp/design-assets/server.mjs'), roots: [jobsDir, path.join(os.homedir(), 'Documents', 'Lumora-assets')],
      });
      const on = runner === 'claude';
      const ignored = unusedAccountVars(process.env);
      detail = [
        both.detail, on && !assets.ok ? assets.message : '',
        ignored.length ? `${ignored.join(", ")} ${ignored.length > 1 ? "are" : "is"} set but no longer used: Lumora runs on this computer’s Claude login only.` : "",
      ].filter(Boolean).join(' ');
    } else {
      detail = 'The drawing agent is not set up on this computer yet, so jobs are saved but cannot start. Ask your studio admin — the setup steps are in the README.';
    }
    await orch.ready;
    // Jobs parked by a usage limit before a restart: try them again (they pause again if the limit still holds).
    if (runner !== 'off') orch.resumeAfterLimit();
    orch.kick();
    // Slice A: open a closed app and make sure each open one really answers (in the background: the page is not held up).
    if (claudeFound) void reconnect();
  })();

  /** Slice A: check the Adobe connectors again and open a closed app; the header lights and job readiness follow. */
  function reconnect(): Promise<void> {
    reconnecting ??= (async () => {
      const claudeJson = await fs.readFile(path.join(os.homedir(), '.claude.json'), 'utf8').catch(() => '');
      const adobe = await reconnectAdobe({ claudeBin, roots: [os.homedir(), jobsDir], registered: readRegisteredServers(claudeJson) });
      adobeLights = adobe.lights;
      adobeCheck = adobe;
      lightsAt = Date.now();
      const both = combineReadiness(adobe, craftReadiness);
      runner = both.runner;
      engines = both.engines;
      orch.kick();
    })().finally(() => {
      reconnecting = null;
    });
    return reconnecting;
  }

  /** Slice A: while an Adobe job draws, an app that closes pauses it ("reopen it and press Resume"). */
  const appWatch = createAppWatch({
    probe: () => probeRunningApps(),
    active: () => runner === 'claude' && orch.list().some((j) => j.engine === 'adobe' && j.orchestration?.state === 'PRODUCTION'),
    onClosed: (app) => {
      closedApp = APP_LABEL[app];
      orch.appClosed(APP_LABEL[app]);
    },
  });
  process.once('exit', () => appWatch.stop());

  /** Agent screen, slice 2: the designer types or clicks in Photoshop / Illustrator while it draws → the job pauses. */
  let handsOffOn = true;
  void screens.setting().then((s) => (handsOffOn = s.handsOff));
  const handsOffWatch = createHandsOff({
    active: () => runner === 'claude' && orch.list().some((j) => j.engine === 'adobe' && j.orchestration?.state === 'PRODUCTION'),
    enabled: () => handsOffOn,
    onTouched: (app, seen) => void orch.handsOff(app, seen),
  });
  process.once('exit', () => handsOffWatch.stop());

  const save = async (job: StoredJob) => {
    const { dir, ...view } = job;
    await writeJsonAtomic(path.join(dir, 'status.json'), view);
  };
  const update = async (id: string, patch: Partial<StoredJob>) => {
    const job = jobs.get(id);
    if (!job) return;
    Object.assign(job, patch);
    await save(job).catch(() => undefined);
  };

  /** Demo runner: a placeholder preview and a skeleton 3-layer PSD, judged exactly like a real job. */
  async function runMock(out: string): Promise<number> {
    await new Promise((r) => setTimeout(r, 700));
    await fs.writeFile(path.join(out, 'preview.png'), PLACEHOLDER_PNG);
    await fs.writeFile(path.join(out, 'artwork.psd'), fakePsd(3));
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ ok: true, files: ['artwork.psd', 'preview.png'], notes: 'Demo runner — placeholder files. No artwork was made.' }));
    return 0;
  }

  async function runJob(job: StoredJob): Promise<void> {
    const out = path.join(job.dir, 'output');
    await fs.mkdir(out, { recursive: true });
    // The agent can draw in the job's apps and read/write files — no shell, no network tools.
    const args = ['-p', '--allowedTools', productionAllowedTools(engineOf(job.engine).id), '--output-format', 'stream-json', '--verbose', ...roleArgs((await models()).creator)];
    const logFile = path.join(job.dir, 'agent.log');
    let exitCode: number | null;
    let account: string | null = null;
    if (runner === 'mock') {
      exitCode = await runMock(out);
    } else {
      const prompt = await fs.readFile(path.join(job.dir, 'prompt.txt'), 'utf8');
      const run = await runOnLogin(async (acct) => {
        await update(job.id, { account: acct.label });
        const code = await runProcess(claudeBin, args, job.dir, prompt, AGENT_TIMEOUT_MS, logFile, runEnv(process.env));
        await recordUsage('creator', logFile, job.id);
        const drew = await exists(path.join(out, 'preview.png'));
        const log = drew ? '' : await fs.readFile(logFile, 'utf8').catch(() => '');
        return { problem: drew ? null : accountProblem(log.slice(-4000)), value: code };
      });
      exitCode = run.value;
      account = run.account.label;
      // Stopped by the usage limit: back to the front of the queue, which pauses until the limit resets.
      const hit = (await exists(path.join(out, 'preview.png'))) ? null : detectLimit(await fs.readFile(logFile, 'utf8').catch(() => ''), Date.now());
      if (hit) {
        limits.pause(hit);
        queue.unshift(job.id);
        await update(job.id, { status: 'queued', message: `Paused: ${limits.status()?.label ?? 'usage limit'}. It starts again when the limit resets.`, account });
        return;
      }
    }

    let notes: string | null = null;
    let reportedOk: boolean | null = null;
    try {
      const result = JSON.parse(await fs.readFile(path.join(out, 'result.json'), 'utf8')) as Record<string, unknown>;
      reportedOk = result.ok === true;
      notes = String(result.notes ?? result.reason ?? '').slice(0, 600) || null;
    } catch {
      /* the agent did not write a result file */
    }
    const files: DownloadFile[] = [];
    for (const f of SOURCE_FILES) if (await exists(path.join(out, f))) files.push(f);
    const hasPsd = files.includes('artwork.psd');
    const hasPreview = await exists(path.join(out, 'preview.png'));
    const verdict = judgeResult({
      hasPreview, hasPsd, hasAi: files.includes('artwork.ai'), psdLayers: hasPsd ? await psdLayerCountOfFile(path.join(out, 'artwork.psd')) : null,
      reportedOk, notes, exitCode,
      agentLog: hasPreview ? null : (await fs.readFile(path.join(job.dir, 'agent.log'), 'utf8').catch(() => '')).slice(-4000),
    });
    const message = verdict.message;
    await update(job.id, { status: verdict.status, message, layers: verdict.layers, hasPreview, files, account });
  }

  /* ---------- skills: read on every request so a change (in the app or by hand) applies to the next job ---------- */

  async function skillsState(): Promise<SkillsState> {
    const [{ map, error }, installed] = await Promise.all([readSkillMap(skillsFile), listSkills(skillDirs())]);
    return { map, installed, fileError: error };
  }

  /** Changes to skills.json run one at a time, so two quick edits can't overwrite each other. */
  let mapLock: Promise<unknown> = Promise.resolve();
  function withMapLock<T>(work: () => Promise<T>): Promise<T> {
    const run = mapLock.then(work, work);
    mapLock = run.catch(() => undefined);
    return run;
  }

  /** One job at a time: Photoshop and Illustrator are single shared apps. */
  async function pump(): Promise<void> {
    if (busy || runner === 'off' || limits.paused()) return;
    const id = queue.shift();
    const job = id ? jobs.get(id) : undefined;
    if (!job) return;
    busy = true;
    try {
      await update(job.id, { status: 'running', message: null });
      await runJob(job);
    } catch (e) {
      await update(job.id, { status: 'failed', message: `Bridge error: ${e instanceof Error ? e.message : 'unknown'}` });
    } finally {
      busy = false;
      void pump();
    }
  }

  /**
   * Claude reads the brief (as data, from brief.json) and replies with a design plan. Nothing is drawn and the
   * Adobe apps are not touched, so this can run while a job is drawing. The folder is removed afterwards unless
   * planning failed (its log helps find out why).
   */
  async function makePlan(job: ProductionJob, note: string | null, previous: DesignPlan | null): Promise<{ ok: true; plan: DesignPlan } | { ok: false; error: string }> {
    if (runner === 'mock') {
      await new Promise((r) => setTimeout(r, 300));
      return { ok: true, plan: demoPlan(job) };
    }
    const dir = path.join(jobsDir, '.plans', randomBytes(6).toString('hex'));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'brief.json'), JSON.stringify(planBriefData(job, { note, previous }), null, 2));
    await writePlanReferences(job, dir);
    const mcpFile = path.join(dir, 'mcp.json');
    await fs.writeFile(mcpFile, JSON.stringify({ mcpServers: {} }));
    const logFile = path.join(dir, 'planner.log');
    const prompt = buildPlanPrompt(job, dir);
    const run = await runOnLogin(async () => {
      await runProcess(claudeBin, [...PLAN_ARGS, ...roleArgs((await models()).drafter)], dir, prompt, PLAN_TIMEOUT_MS, logFile, runEnv(process.env));
      await recordUsage('drafter', logFile, null);
      const output = await fs.readFile(logFile, 'utf8').catch(() => '');
      const reply = coveredPlan(readPlanReply(output), job.refinedBrief); // E2: a plan that leaves a requirement id uncovered is refused
      const hit = reply.ok ? null : detectLimit(output, Date.now());
      if (hit) limits.pause(hit);
      return { problem: reply.ok ? null : accountProblem(output.slice(-4000)), value: hit ? { ok: false as const, error: `Paused: Claude’s ${limits.status()?.label ?? 'usage limit'} was reached, so it can’t plan right now. ${hit.message}` } : reply };
    });
    if (run.value.ok) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    return run.value;
  }

  async function createJob(job: ProductionJob, note?: string): Promise<StoredJob> {
    const id = randomBytes(6).toString('hex');
    const dir = path.join(jobsDir, id);
    await fs.mkdir(path.join(dir, 'output'), { recursive: true });
    const { reference, ...rest } = job;
    if (reference) await fs.writeFile(path.join(dir, `reference.${reference.ext}`), Buffer.from(reference.base64, 'base64'));
    await fs.writeFile(
      path.join(dir, 'job.json'),
      JSON.stringify({ ...rest, reference: reference ? { file: `reference.${reference.ext}`, role: reference.role } : null }, null, 2),
    );
    const createdAt = Date.now();
    const mode = job.handmade?.mode ?? null;
    const briefExcerpt = job.brief === '' && mode ? 'Exact copy of the client’s original' : job.brief.length > 140 ? `${job.brief.slice(0, 140)}…` : job.brief;
    const base = { id, dir, createdAt, engine: engineOf(job.engine).id, styleName: job.styleName, skills: job.skills, ratio: job.ratio, templateTitle: job.templateTitle, briefExcerpt, runner, handmade: mode, layers: null, hasPreview: false };

    // Hand-made: no agent at all, ever (the hand-made skill forbids agent drawing). The sheet is built from the designer's notes and the hand-made skill's text.
    if (mode === 'strict') {
      const skillName = HAND_MADE_SKILL;
      const sheet = handmadeJobSheet(job, { id, createdAt, skillName, skillText: await readSkillText(skillDirs(), skillName), referenceFile: reference ? `reference.${reference.ext}` : null });
      await fs.writeFile(path.join(dir, 'output', JOB_SHEET), sheet);
      const stored: StoredJob = { ...base, status: 'done', message: note ?? 'Job sheet ready. A designer draws this by hand — no AI was used for this job.', files: [JOB_SHEET] };
      jobs.set(id, stored);
      await save(stored);
      return stored;
    }

    await fs.writeFile(path.join(dir, 'prompt.txt'), buildAgentPrompt(job, dir));
    const stored: StoredJob = { ...base, status: 'queued', message: runner === 'off' ? 'Saved. It will not start until a runner is available.' : null, files: [] };
    jobs.set(id, stored);
    await save(stored);
    if (runner !== 'off') {
      queue.push(id);
      void pump();
    }
    return stored;
  }

  async function handle(req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> {
    const url = (req.url ?? '').split('?')[0];
    // Local-only gate for everything under /api (see ./local-only.ts): loopback address, exact Host, own Origin.
    if (url.startsWith('/api/')) {
      const local = checkLocalRequest({ method: req.method, host: req.headers.host, origin: req.headers.origin, remoteAddress: req.socket.remoteAddress, port: req.socket.localPort });
      if (!local.ok) return send(res, local.status, { error: local.error });
    }
    if (!url.startsWith('/api/production/')) return next();
    await ready;
    const route = url.slice('/api/production/'.length);
    if (route.startsWith('route-b/') && (await renderRoute.handle(req, res, route.slice('route-b/'.length)))) return;

    if (req.method === 'GET' && route === 'health') {
      const health: BridgeHealth = { online: true, runner, detail, engines, subscriptionOnly: true, pause: limits.status(), adobe: await freshLights(), reconnecting: reconnecting !== null };
      return send(res, 200, health);
    }
    if (req.method === 'POST' && route === 'adobe/reconnect') {
      if (runner === 'mock') return send(res, 200, { adobe: adobeLights });
      if (!claudeFound) return send(res, 409, { error: detail });
      await reconnect();
      return send(res, 200, { adobe: adobeLights, engines });
    }
    if (req.method === 'GET' && route === 'models') {
      return send(res, 200, await readModels(modelsFile));
    }
    if (req.method === 'GET' && route === 'brief-presets') {
      return send(res, 200, await refiner.presets());
    }
    if (req.method === 'GET' && route === 'usage') {
      const all = await readUsage(usageFile);
      return send(res, 200, { summary: summarizeUsage(all), recent: all.slice(-30).reverse() });
    }
    const skillFeedback = /^skills\/([a-z0-9][a-z0-9-]{0,63})\/feedback$/.exec(route);
    if (req.method === 'GET' && skillFeedback) {
      const view = await improver.overview(skillFeedback[1]);
      return view ? send(res, 200, view) : send(res, 404, { error: 'That skill is not installed.' });
    }
    if (req.method === 'GET' && route === 'skills') {
      return send(res, 200, await skillsState());
    }
    if (req.method === 'GET' && route === 'screens') {
      const [list, setting] = await Promise.all([screens.list(), screens.setting()]);
      const target = list.find((s) => s.index === setting.screen);
      return send(res, 200, { screens: list, setting, layout: target ? agentLayout(target.work, setting.layout) : null });
    }
    if (req.method === 'GET' && route === 'jobs') {
      const list: JobView[] = listJobs([...[...jobs.values()].map(({ dir: _dir, ...view }) => view), ...orch.list()]);
      return send(res, 200, { jobs: list, unreadable: orch.unreadable() });
    }
    const intakeHit = intakeRoute(req.method, route);
    if (intakeHit?.kind === 'list') {
      const r = await intake.list();
      return send(res, r.status, r.body);
    }
    if (intakeHit?.kind === 'detail') {
      const r = await intake.detail(intakeHit.order);
      return send(res, r.status, r.body);
    }

    const action = /^jobs\/([a-z0-9]{12})\/(concept\/approve|concept\/pick|concept\/reject|concept\/part|pass\/approve|pass\/reject|pass\/override|final\/approve|final\/reject|resume|cancel|change|pause|guide|answer|goal|rewind|redo|settings|breakpoints|lock)$/.exec(route);
    const improve = /^(?:skills\/([a-z0-9][a-z0-9-]{0,63})\/(improve|rollback)|proposals\/([a-f0-9]{12})\/(approve|reject))$/.exec(route);
    const appFocus = /^apps\/(photoshop|illustrator)\/focus$/.exec(route);
    if (req.method !== 'POST' || (!action && !improve && !appFocus && intakeHit?.kind !== 'confirm' && !['jobs', 'plan', 'skills/assign', 'skills/add', 'limits/resume', 'models', 'feedback', 'brief-presets', 'brief/analyse', 'brief/write', 'brief/traits', 'screens'].includes(route))) return handleFiles(req, res, route);
    // Every POST is JSON. Browsers can't send JSON to another site without asking first, which blocks other websites.
    if (!(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'Send JSON.' });
    let body: unknown;
    try {
      body = await readJson(req);
    } catch (e) {
      const tooLarge = e instanceof Error && e.message === 'too-large';
      return send(res, tooLarge ? 413 : 400, { error: tooLarge ? 'The request is too large.' : 'The request is not valid JSON.' });
    }

    if (action) {
      if (!orch.has(action[1])) return send(res, 404, { error: 'That job is not there.' });
      const b = (body ?? {}) as {
        version?: unknown; feedback?: unknown; sha256?: unknown; note?: unknown; stage?: unknown; save?: unknown;
        text?: unknown; answer?: unknown; saveForSkill?: unknown; goal?: unknown; checkpoint?: unknown; asset?: unknown; pin?: unknown; settings?: unknown; thumbnails?: unknown;
      };
      const [id, what] = [action[1], action[2]];
      const r = what === 'concept/approve' ? await orch.approveConcept(id, b.version)
        : what === 'concept/pick' ? await orch.pickConcept(id, b.version)
        : what === 'concept/reject' ? await orch.rejectConcept(id, b.feedback, undefined, { thumbnails: b.thumbnails })
        : what === 'concept/part' ? await orch.reviseConceptPart(id, body)
        : what === 'pass/approve' ? await orch.approvePass(id, b.sha256)
        : what === 'pass/reject' ? await orch.rejectPass(id, b.feedback, undefined, { asset: b.asset, pin: b.pin })
        // the designer's approval over the verifier: only this dashboard route calls it (local-only + origin checks above)
        : what === 'pass/override' ? await orch.approveOverVerifier(id, b.note)
        : what === 'final/approve' ? await orch.approveFinal(id, b.version)
        : what === 'final/reject' ? await orch.rejectFinal(id, b.feedback)
        : what === 'resume' ? await orch.resume(id, b.feedback)
        : what === 'change' ? await orch.requestChange(id, { note: b.note, stage: b.stage, save: b.save })
        : what === 'pause' ? await orch.pause(id)
        : what === 'guide' ? await orch.guide(id, b.text)
        : what === 'answer' ? await orch.answer(id, { answer: b.answer, saveForSkill: b.saveForSkill })
        : what === 'goal' ? await orch.setGoal(id, b.goal)
        : what === 'settings' ? await orch.setSettings(id, b.settings)
        : what === 'rewind' ? await orch.rewind(id, b.checkpoint, b.note)
        : what === 'redo' ? await orch.redoPart(id, { asset: b.asset, stage: b.stage, note: b.note })
        : what === 'breakpoints' ? await orch.setBreakpoints(id, (b as { breakpoints?: unknown }).breakpoints)
        : what === 'lock' ? await orch.lockPart(id, { asset: b.asset, locked: (b as { locked?: unknown }).locked })
        : await orch.cancel(id);
      return r.ok ? send(res, 200, { job: r.job }) : send(res, r.status, { error: r.error });
    }

    if (intakeHit?.kind === 'confirm') {
      const r = await intake.confirm(intakeHit.order, body);
      return send(res, r.status, r.body);
    }

    if (route === 'feedback') {
      const r = await improver.addFeedback(body);
      return r.ok ? send(res, 201, { entry: r.entry }) : send(res, r.status, { error: r.error });
    }
    if (improve) {
      const [, skill, skillAct, proposalId, proposalAct] = improve;
      const r = skillAct === 'improve' ? await improver.improve(skill)
        : skillAct === 'rollback' ? await improver.rollback(skill, String((body as { ts?: unknown } | null)?.ts ?? ''))
        : proposalAct === 'approve' ? await improver.approve(proposalId)
        : await improver.reject(proposalId);
      return r.ok ? send(res, 200, r) : send(res, r.status, { error: r.error });
    }

    if (route === 'models') {
      const checked = validateModels((body as { models?: unknown } | null)?.models);
      if (!checked.ok) return send(res, 400, { error: checked.error });
      await writeModels(modelsFile, checked.models);
      return send(res, 200, await readModels(modelsFile));
    }

    if (route === 'brief-presets') {
      const r = await refiner.savePresets((body as { presets?: unknown } | null)?.presets);
      return r.ok ? send(res, 200, { presets: r.presets, error: null }) : send(res, 400, { error: r.error });
    }

    if (route === 'brief/analyse' || route === 'brief/write' || route === 'brief/traits') {
      if (runner === 'off') return send(res, 503, { error: `Claude can’t read the brief right now. ${detail}` });
      const asked = validatePlanRequest((await skillsState()).map, body);
      if (!asked.ok) return send(res, 400, { error: asked.errors.join(' ') });
      if (planning >= MAX_PLANS_AT_ONCE) return send(res, 429, { error: 'Claude is already busy with two briefs or plans. Try again in a minute.' });
      planning += 1;
      try {
        const r = route === 'brief/traits' ? await refiner.traits(asked.job) : route === 'brief/analyse' ? await refiner.analyse(asked.job) : await refiner.write(asked.job, (body as { refine?: unknown }).refine);
        return r.ok ? send(res, 200, r.value) : send(res, 502, { error: r.error });
      } finally {
        planning -= 1;
      }
    }

    if (appFocus) {
      // The designer clicked a live view: bring that app forward. Lumora's own jump is not "the designer worked in it".
      handsOffWatch.quiet(3000);
      return send(res, 200, await screens.focus(appFocus[1] === 'photoshop' ? 'Photoshop' : 'Illustrator'));
    }
    if (route === 'screens') {
      // Saves the agent monitor and layout; with place: true also moves the open Adobe windows there (no focus taken).
      // A save that leaves out the hands-off switch keeps the one already saved.
      const raw = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
      const setting = cleanScreenSetting('handsOff' in raw ? raw : { ...raw, handsOff: (await screens.setting()).handsOff });
      if (setting.screen === null) return send(res, 400, { error: 'Choose the agent monitor.' });
      await screens.save(setting);
      handsOffOn = setting.handsOff;
      if ((body as { place?: unknown } | null)?.place !== true) return send(res, 200, { setting });
      const placed = await screens.place(setting);
      return placed.ok ? send(res, 200, { setting, results: placed.results }) : send(res, 409, { error: placed.error });
    }
    if (route === 'limits/resume') {
      // The owner's Resume: lift the pause (or, after a restart, pick up parked jobs) and start the queue.
      if (!limits.resume()) {
        orch.resumeAfterLimit();
        void pump();
      }
      return send(res, 200, { pause: limits.status() });
    }

    if (route === 'skills/assign') {
      return withMapLock(async () => {
        const { map, installed } = await skillsState();
        const changed = applySkillChange(map, body, new Set(installed.map((s) => s.name)));
        if (!changed.ok) return send(res, 400, { error: changed.error });
        await writeSkillMap(skillsFile, changed.map);
        send(res, 200, await skillsState());
      });
    }

    if (route === 'skills/add') {
      const b = (body ?? {}) as { content?: unknown; useFor?: unknown };
      const parsed = typeof b.content === 'string' ? parseSkillFile(b.content) : { ok: false as const, error: 'Add the SKILL.md text.' };
      if (!parsed.ok) return send(res, 400, { error: parsed.error });
      return withMapLock(async () => {
        const before = await skillsState();
        if (before.installed.some((s) => s.name === parsed.name)) {
          return send(res, 409, { error: `A skill called “${parsed.name}” is already installed. Pick it from the lists below, or change the name: line in the file.` });
        }
        try {
          await installSkill(skillInstallDir(), parsed.name, b.content as string);
        } catch (e) {
          return send(res, 409, { error: e instanceof Error ? e.message : 'The skill could not be added.' });
        }
        let note: string | null = null;
        if (b.useFor && typeof b.useFor === 'object') {
          const after = await skillsState();
          const changed = applySkillChange(after.map, { ...(b.useFor as object), skill: parsed.name }, new Set(after.installed.map((s) => s.name)));
          if (changed.ok) await writeSkillMap(skillsFile, changed.map);
          else note = `Added, but not assigned: ${changed.error}`;
        }
        send(res, 201, { ...(await skillsState()), added: parsed.name, note });
      });
    }

    if (route === 'plan') {
      if (runner === 'off') return send(res, 503, { error: `Claude can’t plan right now. ${detail}` });
      const asked = validatePlanRequest((await skillsState()).map, body);
      if (!asked.ok) return send(res, 400, { error: asked.errors.join(' ') });
      const cardGate = cardGateError(asked.job, (await refiner.presets()).presets); // E3: the designer confirms the character card before planning
      if (cardGate) return send(res, 409, { error: cardGate });
      if (planning >= MAX_PLANS_AT_ONCE) return send(res, 429, { error: 'Claude is already planning two jobs. Try again in a minute.' });
      planning += 1;
      try {
        const made = await planWithCounts((n, p) => makePlan(asked.job, n, p), asked.job, asked.note, asked.previous, loadAnatomyLibrary(path.resolve(process.env.LUMORA_ANATOMY_DIR ?? 'anatomy')), { fillMissing: runner === 'mock' });
        return made.ok ? send(res, 200, { plan: withPaletteSource(made.plan, asked.job.refinedBrief) }) : send(res, 502, { error: made.error });
      } finally {
        planning -= 1;
      }
    }

    // POST jobs
    const made = await submitJob(body);
    return send(res, made.status, made.body);
  }

  /**
   * POST jobs: the one path every new job takes (the job form and the intake confirm). It checks the request
   * (validateJobRequest), resolves skills, sends AI-forbidden briefs to the hand-made route, and refuses missing
   * skills or drawing apps that are not ready. `settings` (intake confirm only, already cleaned) are on the job
   * before its first round; a hand-made job runs no agent, so it takes none.
   */
  async function submitJob(body: unknown, settings?: JobSettings): Promise<{ status: number; body: { job?: JobView; error?: string } }> {
    const reply = (status: number, b: { job?: JobView; error?: string }) => ({ status, body: b });
    const { map, installed } = await skillsState();
    const checked = validateJobRequest(map, body);
    if (!checked.ok) return reply(400, { error: checked.errors.join(' ') });
    // A real agent can't draw with a skill that isn't installed — say so now instead of failing later.
    // (A strict hand-made job runs no agent, so a missing skill only means its steps are left out of the sheet.)
    // A brief that forbids AI never reaches the AI flow: it becomes a hand-made job (no concept, no agent).
    // An existing film / TV / game / anime character (fan art) is drawn by the designer, never by the AI (owner rule 2026-12-05).
    const existing = !checked.job.handmade && checked.job.existingCharacter === true;
    const aiForbidden = !checked.job.handmade && (forbidsAi(checked.job.brief) || (body as { aiPermission?: unknown }).aiPermission === 'forbidden');
    if (existing || aiForbidden) {
      const human: ProductionJob = { ...checked.job, skills: [{ name: HAND_MADE_SKILL, role: 'artwork' }], handmade: { mode: 'strict', add: [], remove: [] } };
      const { dir: _d, ...humanView } = await createJob(human, existing
        ? EXISTING_CHARACTER_STATUS
        : 'This brief does not allow AI, so it went to the hand-made route: no concept was generated and no agent will draw it. A designer draws it from the job sheet.');
      return reply(201, { job: humanView });
    }
    // The brief names an existing character but the designer unticked the box (the client owns it): keep that on record.
    const clientOwns = !checked.job.handmade && (namesExistingCharacter(checked.job.brief) || namesExistingCharacter(checked.job.refinedBrief ?? ''));
    if (runner === 'claude' && checked.job.handmade?.mode !== 'strict') {
      const have = new Set(installed.map((s) => s.name));
      const names = [ORCHESTRATION_SKILL, ...checked.job.skills.map((s) => s.name)].filter((n, i, all) => all.indexOf(n) === i);
      const missing = names.filter((n) => skillStatus(n, have) === 'missing').map((n) => `“${n}”`);
      if (missing.length > 0) {
        return reply(409, { error: `The skill ${missing.join(' and ')} is not installed on this computer, so this can’t be drawn yet. Pick another one on the Skills screen.` });
      }
    }
    // The designer picked the drawing apps for this job: if that pair is not connected, say so now and stop.
    const notReady = checked.job.handmade?.mode === 'strict' ? null : engineRefusal(runner, engines, checked.job.engine);
    if (notReady) return reply(409, { error: notReady });
    if (!checked.job.handmade) return reply(201, { job: await orch.create(checked.job, settings, clientOwns ? CLIENT_OWNS_NOTE : undefined) });
    const { dir: _dir, ...view } = await createJob(checked.job);
    return reply(201, { job: view });
  }

  /**
   * A designer hands in the artwork they drew for a hand-made job. The body is the file itself
   * (application/octet-stream, which other websites can't send without asking first). It is saved to a
   * temporary file, checked from its real bytes, and only then moved to its fixed name.
   */
  async function handIn(req: IncomingMessage, res: ServerResponse, id: string, kind: HandInKind): Promise<void> {
    const job = jobs.get(id);
    if (!job && orch.has(id)) return send(res, 409, { error: 'Only hand-made jobs take a hand-in. The agent saves the files for other jobs.' });
    if (!job) return send(res, 404, { error: 'That job is not there.' });
    if (!job.handmade) return send(res, 409, { error: 'Only hand-made jobs take a hand-in. The agent saves the files for other jobs.' });
    if (job.status !== 'done') return send(res, 409, { error: 'This job’s sheet is not ready yet.' });
    if ((req.headers['content-type'] ?? '').split(';')[0].trim() !== 'application/octet-stream') return send(res, 415, { error: 'Send the file itself.' });
    if (Number(req.headers['content-length'] ?? 0) > MAX_HAND_IN_BYTES) return send(res, 413, { error: 'That file is larger than 1 GB.' });

    const out = path.join(job.dir, 'output');
    const temp = path.join(out, `.hand-in-${randomBytes(6).toString('hex')}.part`);
    let size: number;
    try {
      size = await saveCapped(req, temp, MAX_HAND_IN_BYTES);
    } catch (e) {
      const tooLarge = e instanceof Error && e.message === 'too-large';
      return send(res, tooLarge ? 413 : 400, { error: tooLarge ? 'That file is larger than 1 GB.' : 'The upload did not finish. Try again.' });
    }
    try {
      const head = Buffer.alloc(16);
      const handle = await fs.open(temp, 'r');
      await handle.read(head, 0, 16, 0).finally(() => handle.close());
      const verdict = judgeHandIn({ kind, size, head, psdLayers: kind === 'psd' ? await psdLayerCountOfFile(temp) : null });
      if (!verdict.ok) return send(res, 400, { error: verdict.error });
      const name = HAND_IN[kind];
      await fs.rename(temp, path.join(out, name));
      await update(id, {
        files: DOWNLOAD_FILES.filter((f) => f === name || job.files.includes(f)),
        ...(kind === 'psd' ? { layers: verdict.layers } : {}),
        handedInAt: Date.now(),
      });
      const { dir: _dir, ...view } = job;
      return send(res, 200, { job: view });
    } finally {
      await fs.rm(temp, { force: true });
    }
  }

  function sendPng(res: ServerResponse, file: string): void {
    streamFile(res, file, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  }

  async function handleFiles(req: IncomingMessage, res: ServerResponse, route: string): Promise<void> {
    const handInRoute = /^jobs\/([a-z0-9]+)\/hand-in\/(psd|ai)$/.exec(route);
    if (req.method === 'POST' && handInRoute && JOB_ID.test(handInRoute[1])) return handIn(req, res, handInRoute[1], handInRoute[2] as HandInKind);
    const concept = /^jobs\/([a-z0-9]+)\/concepts\/([1-9][0-9]{0,3})$/.exec(route);
    if (req.method === 'GET' && concept && JOB_ID.test(concept[1])) {
      const file = orch.conceptFile(concept[1], Number(concept[2]));
      if (!file || !(await exists(file))) return send(res, 404, { error: 'No such concept.' });
      return sendPng(res, file);
    }
    const conceptAsset = /^jobs\/([a-z0-9]+)\/concepts\/([1-9][0-9]{0,3})\/assets\/([a-z0-9][a-z0-9-]{0,59})$/.exec(route);
    if (req.method === 'GET' && conceptAsset && JOB_ID.test(conceptAsset[1])) {
      const file = orch.conceptAssetFile(conceptAsset[1], Number(conceptAsset[2]), conceptAsset[3]);
      if (!file || !(await exists(file))) return send(res, 404, { error: 'No such preview asset.' });
      return sendPng(res, file);
    }
    // C4: the part the job stopped after for a quick look (only while it waits on that look)
    const look = /^jobs\/([a-z0-9]+)\/part-look$/.exec(route);
    if (req.method === 'GET' && look && JOB_ID.test(look[1])) {
      const o = orch.get(look[1])?.orchestration;
      const file = o ? partLookFile(jobsDir, look[1], o) : null;
      if (!file || !(await exists(file))) return send(res, 404, { error: 'No quick look for this job.' });
      return sendPng(res, file);
    }
    const breakdown = /^jobs\/([a-z0-9]+)\/breakdown\/([1-3])$/.exec(route);
    if (req.method === 'GET' && breakdown && JOB_ID.test(breakdown[1])) {
      const file = orch.breakdownFile(breakdown[1], Number(breakdown[2]));
      if (!file || !(await exists(file))) return send(res, 404, { error: 'No such breakdown image.' });
      return sendPng(res, file);
    }
    // Live dock: Photoshop and Illustrator as they are now, whatever the job, and which one the agent works in.
    if (req.method === 'GET' && route === 'apps/live') {
      const drawing = orch.list().filter((j) => (j.engine ?? 'adobe') === 'adobe' && j.orchestration && DRAWING_STATES.has(j.orchestration.state));
      const apps = DOCK_APPS.map((app) => {
        const seen = capture.look(app);
        const job = drawing.find((j) => orch.live(j.id)?.app === app);
        return { app, capture: seen?.status ?? null, agent: job ? { jobId: job.id, title: job.templateTitle ?? job.styleName } : null };
      });
      return send(res, 200, { apps });
    }
    const appFrame = /^apps\/(photoshop|illustrator)\/live\.jpg$/.exec(route);
    if (req.method === 'GET' && appFrame) {
      const seen = capture.look(appFrame[1] === 'photoshop' ? 'Photoshop' : 'Illustrator');
      if (!seen || seen.status.state !== 'ok' || !(await exists(seen.file))) return send(res, 404, { error: 'No live frame right now.' });
      return streamFile(res, seen.file, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    }
    const liveRoute = /^jobs\/([a-z0-9]+)\/(live|live\.jpg)$/.exec(route);
    if (req.method === 'GET' && liveRoute && JOB_ID.test(liveRoute[1]) && orch.has(liveRoute[1])) {
      const id = liveRoute[1];
      const job = orch.get(id)!;
      const live = orch.live(id) ?? null;
      // The app the agent used last, else the job's vector app (the one every job starts in).
      const app = live?.app ?? engineOf(job.engine).apps.Illustrator;
      const seen = capture.look(app);
      if (liveRoute[2] === 'live.jpg') {
        if (!seen || seen.status.state !== 'ok' || !(await exists(seen.file))) return send(res, 404, { error: 'No live frame right now.' });
        return streamFile(res, seen.file, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      }
      return send(res, 200, { app, live, capture: seen?.status ?? null, checkpoints: await orch.checkpoints(id) });
    }
    const preview = /^jobs\/([a-z0-9]+)\/preview$/.exec(route);
    if (req.method === 'GET' && preview && JOB_ID.test(preview[1])) {
      const job = jobs.get(preview[1]);
      const file = orch.has(preview[1]) ? orch.previewFile(preview[1]) : job ? path.join(job.dir, 'output', 'preview.png') : null;
      if (!file || !(await exists(file))) return send(res, 404, { error: 'No preview for this job.' });
      return sendPng(res, file);
    }
    // Only fixed file names (the two sources and the hand-made job sheet) can ever be served — no paths from the request reach the disk.
    const download = /^jobs\/([a-z0-9]+)\/files\/([a-z.-]+)$/.exec(route);
    if (req.method === 'GET' && download && JOB_ID.test(download[1])) {
      const name = DOWNLOAD_FILES.find((f) => f === download[2]);
      const job = jobs.get(download[1]) ?? orch.get(download[1]);
      // Orchestrated jobs: only the exported, designer-approved version is ever downloadable.
      const file = !job || !name ? null : orch.has(download[1]) ? orch.exportFile(download[1], name) : path.join((job as StoredJob).dir, 'output', name);
      if (!file || !name || !(await exists(file))) return send(res, 404, { error: 'That file is not there.' });
      const base = (job?.templateTitle ?? 'artwork').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'artwork';
      return streamFile(res, file, {
        'Content-Type': name.endsWith('.psd') ? 'image/vnd.adobe.photoshop' : name.endsWith('.md') ? 'text/markdown; charset=utf-8' : name.endsWith('.png') ? 'image/png' : 'application/postscript',
        'Content-Disposition': `attachment; filename="${base}-${download[1]}${path.extname(name)}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    handle(req, res, next).catch(() => send(res, 500, { error: 'The production bridge hit an unexpected error.' }));
  };

  return {
    name: 'lumora-production-bridge',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

/** Mock runner: a fixed, valid refiner reply (tests and demos; no Claude run). */
function mockRefineReply(prompt: string): string {
  if (prompt.includes('write a character card')) {
    const body = [{ key: 'view_angle', value: 'Mock: three-quarter', from: ['picture 1'] }, { key: 'body_shape', value: 'Mock: pear', from: ['picture 1'] }];
    return JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ body, traits: [{ kind: 'other', label: 'Mock trait', value: 'Mock value', from: ['brief'] }], conflicts: [] }) });
  }
  const result = prompt.includes('Step 1 of 2')
    ? {
        understood: 'Mock: the brief as read.',
        questions: [{ id: 'mock_detail', question: 'Mock question: which detail matters most?', why: 'Mock.', suggestions: ['The face', 'The outfit'], blocking: true }],
        assumptions: [{ questionId: 'mock_detail', assumption: 'The face.' }],
      }
    : { sections: [{ field: 'subject', items: [{ text: 'Mock subject from the brief', source: 'client' }, { text: 'Mock assumed detail', source: 'assumed' }] }] };
  return JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(result) });
}
