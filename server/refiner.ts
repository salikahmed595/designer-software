/**
 * The brief refiner on this computer (owner, 2026-12-02). Two read-only Claude runs, each in a fresh folder that holds
 * only brief.json and the reference images: "analyse" asks clarifying questions, "write" writes the tagged brief.
 * The run itself (CLI flags, model, usage ledger, limit pause) is the plugin's; this module owns the files, the
 * checklists (production/brief-presets.json) and checking every reply. A bad reply never replaces the client's brief.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_BRIEF_PRESETS, analysePrompt, parseQuestions, parseRefinedBrief, presetFor, renderRefinedBrief, validateBriefPresets, writePrompt,
  type BriefPreset, type BriefPresets, type BriefQuestion, type RefineInput, type RefinedBrief,
} from '../src/state/brief-refine';
import type { ProductionJob } from '../src/state/production';
import { ART_STYLES } from '../src/state/styles';
import { parseTraitCard, traitsPrompt, withBriefConflicts, type MeasuredPalette, type TraitCard } from '../src/state/traits';
import { measureReferencePalette } from './palette';

export interface RefinerDeps {
  presetsFile: string;
  /** where each run's folder is made */
  workRoot: string;
  /** one read-only `claude -p` run in `dir`; returns its output (the CLI's JSON lines) */
  run: (prompt: string, dir: string) => Promise<string>;
  /** E4: the dominant colours of the reference pictures, measured by code (default: ./palette.ts) */
  measurePalette?: (job: ProductionJob) => Promise<MeasuredPalette>;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_ANSWER = 400;

export function createRefiner(deps: RefinerDeps) {
  async function presets(): Promise<{ presets: BriefPresets; error: string | null }> {
    let text: string;
    try {
      text = await fs.readFile(deps.presetsFile, 'utf8');
    } catch {
      return { presets: DEFAULT_BRIEF_PRESETS, error: null };
    }
    const name = path.basename(deps.presetsFile);
    try {
      const r = validateBriefPresets(JSON.parse(text));
      return r.ok ? { presets: r.presets, error: null } : { presets: DEFAULT_BRIEF_PRESETS, error: `${name}: ${r.error} The defaults are used until it is fixed.` };
    } catch {
      return { presets: DEFAULT_BRIEF_PRESETS, error: `${name} is not valid JSON. The defaults are used until it is fixed.` };
    }
  }

  async function savePresets(raw: unknown): Promise<{ ok: true; presets: BriefPresets } | { ok: false; error: string }> {
    const r = validateBriefPresets(raw);
    if (!r.ok) return r;
    await fs.mkdir(path.dirname(deps.presetsFile), { recursive: true });
    const tmp = `${deps.presetsFile}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(r.presets, null, 2)}\n`);
    await fs.rename(tmp, deps.presetsFile);
    return r;
  }

  /** A fresh folder with brief.json and the job's reference images; the prompt input that points at them. */
  async function prepare(job: ProductionJob, extra: Record<string, unknown>): Promise<{ dir: string; input: RefineInput }> {
    const preset = presetFor((await presets()).presets, job.templateId);
    const dir = path.join(deps.workRoot, randomBytes(6).toString('hex'));
    await fs.mkdir(dir, { recursive: true });
    const references: RefineInput['references'] = [];
    if (job.reference) {
      const file = `reference.${job.reference.ext}`;
      await fs.writeFile(path.join(dir, file), Buffer.from(job.reference.base64, 'base64'));
      references.push({ file, role: job.reference.role });
    }
    for (const [i, ref] of (job.moreReferences ?? []).entries()) {
      const file = `reference-more-${i + 1}.${ref.ext}`;
      await fs.writeFile(path.join(dir, file), Buffer.from(ref.base64, 'base64'));
      references.push({ file, role: ref.role });
    }
    const style = {
      name: job.styleName,
      description: ART_STYLES.find((s) => s.id === job.styleId)?.description ?? '',
      skill: job.skills.find((s) => s.role === 'style')?.name ?? null,
    };
    await fs.writeFile(path.join(dir, 'brief.json'), JSON.stringify({
      artwork: job.templateTitle ?? 'Artwork', artStyle: style, text: job.text, clientBrief: job.brief, references, ...extra,
    }, null, 2));
    return { dir, input: { artwork: job.templateTitle ?? 'Artwork', style, preset, dir, references } };
  }

  /** Runs, parses, and removes the folder after a good reply (a failed one keeps it, so its log can be read). */
  async function once<T>(dir: string, prompt: string, parse: (out: string) => Result<T>): Promise<Result<T>> {
    let out: string;
    try {
      out = await deps.run(prompt, dir);
    } catch (e) {
      return { ok: false, error: `Claude could not be started: ${e instanceof Error ? e.message : 'unknown error'}. The original brief is kept.` };
    }
    const r = parse(out);
    if (r.ok) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    return r;
  }

  async function analyse(job: ProductionJob): Promise<Result<{ understood: string; questions: BriefQuestion[]; preset: string }>> {
    const { dir, input } = await prepare(job, {});
    const r = await once(dir, analysePrompt(input), parseQuestions);
    return r.ok ? { ok: true, value: { ...r.value, preset: input.preset.id } } : r;
  }

  async function write(job: ProductionJob, raw: unknown): Promise<Result<{ brief: RefinedBrief; text: string; preset: string }>> {
    const qa = readAnswers(raw);
    if (!qa.ok) return qa;
    const { dir, input } = await prepare(job, { understood: qa.understood, answers: qa.answers });
    const preset: BriefPreset = input.preset;
    const r = await once(dir, writePrompt(input), (out) => parseRefinedBrief(out, preset));
    return r.ok ? { ok: true, value: { brief: r.value, text: renderRefinedBrief(r.value), preset: preset.id } } : r;
  }

  /**
   * E3 + E4: the character card (body plan and traits, each with the picture it came from; conflicts between the brief
   * and the pictures, or between pictures, left for the designer) from one read-only run, and the palette measured by code.
   */
  async function traits(job: ProductionJob): Promise<Result<{ card: TraitCard; palette: MeasuredPalette }>> {
    const { dir, input } = await prepare(job, {});
    const r = await once(dir, traitsPrompt({ artwork: input.artwork, dir: input.dir, references: input.references }), (out) => parseTraitCard(out, input.references.length));
    if (!r.ok) return r;
    let palette: MeasuredPalette;
    try {
      palette = await (deps.measurePalette ?? measureReferencePalette)(job);
    } catch (e) {
      palette = { swatches: [], notes: [`The colours could not be measured: ${e instanceof Error ? e.message : 'unknown error'}`] };
    }
    return { ok: true, value: { card: withBriefConflicts(r.value, job.brief), palette } };
  }

  return { presets, savePresets, analyse, write, traits };
}

/** The designer's answers, from the request: each question with its answer, or the assumption to use instead. */
function readAnswers(raw: unknown):
  | { ok: true; understood: string; answers: Array<{ question: string; answer: string } | { question: string; answer: null; useAssumption: string }> }
  | { ok: false; error: string } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!Array.isArray(r.questions) || r.questions.length > 15) return { ok: false, error: 'Send the questions with the answers.' };
  const given = (r.answers && typeof r.answers === 'object' ? r.answers : {}) as Record<string, unknown>;
  const answers = [];
  for (const q of r.questions as unknown[]) {
    const x = (q ?? {}) as Record<string, unknown>;
    if (typeof x.id !== 'string' || typeof x.question !== 'string') return { ok: false, error: 'A question is missing its id or text.' };
    const a = given[x.id];
    const question = x.question.slice(0, 400);
    if (typeof a === 'string' && a.trim()) answers.push({ question, answer: a.trim().slice(0, MAX_ANSWER) });
    else answers.push({ question, answer: null, useAssumption: typeof x.assumption === 'string' ? x.assumption.slice(0, 400) : 'Not assumed: choose what suits the brief and tag it assumed.' });
  }
  return { ok: true, understood: typeof r.understood === 'string' ? r.understood.slice(0, 1000) : '', answers };
}
