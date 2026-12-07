/**
 * Role-based model, effort and turn caps for every `claude -p` run (production/models.json, editable on the
 * dashboard). Only flags that exist on this PC's CLI are used: --model and --effort are in `claude --help`;
 * --max-turns is not listed there but was checked with a real run (2.1.331: it stops with "error_max_turns").
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { EFFORTS, MODEL_ALIASES, ROLES, ROLE_LABEL, type Effort, type Models, type Role, type RoleModel } from '../src/state/models';

export { EFFORTS, ROLES, ROLE_LABEL };
export type { Effort, Models, Role, RoleModel };

/** Owner's defaults (plan, 2026-12-02): quality is made by the creator; the checkers judge against a checklist. */
export const DEFAULT_MODELS: Models = {
  // 400: 6-part passes stopped at 250 turns in the full real run (2026-12-04); a job can set its own cap
  // effort medium (owner, 2026-12-07): the 20-minute job; most of a drawing run's time went to thinking at high
  creator: { model: 'opus', effort: 'medium', maxTurns: 400 },
  preview: { model: 'sonnet', effort: 'medium', maxTurns: 12 },
  // B1 (2026-12-05): the one detailed final concept the designer approves before any drawing; the stronger model
  concept: { model: 'opus', effort: 'high', maxTurns: 16 },
  verifier: { model: 'sonnet', effort: 'medium', maxTurns: 40 },
  finalReview: { model: 'sonnet', effort: 'medium', maxTurns: 30 },
  drafter: { model: 'sonnet', effort: 'low', maxTurns: 10 },
  // brief refiner: reads the brief and the references, asks questions, writes the brief (read-only, small)
  refiner: { model: 'sonnet', effort: 'medium', maxTurns: 8 },
};

const ALIASES = new Set<string>(MODEL_ALIASES);
/** A full model name: letters, digits and dashes only. No "[1m]" (1M context needs paid usage credits), no spaces. */
const FULL_NAME = /^claude-[a-z0-9-]{3,60}$/;
const MAX_TURNS = 1000;

export const roleArgs = (m: RoleModel): string[] => ['--model', m.model, '--effort', m.effort, '--max-turns', String(m.maxTurns)];

/** A run's log (json or stream-json) says it stopped at its turn cap: the CLI's result has subtype "error_max_turns". */
export function hitTurnCap(output: string): boolean {
  for (const line of output.split('\n')) {
    if (!line.includes('error_max_turns')) continue;
    try {
      const r = JSON.parse(line) as { type?: unknown; subtype?: unknown };
      if (r.type === 'result' && r.subtype === 'error_max_turns') return true;
    } catch {
      /* not a JSON line */
    }
  }
  return false;
}

export function validateModels(input: unknown): { ok: true; models: Models } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Send the models as an object with one entry per role.' };
  const raw = input as Record<string, unknown>;
  const models = { ...DEFAULT_MODELS };
  for (const role of ROLES) {
    const r = raw[role];
    if (r === undefined) continue;
    const { model, effort, maxTurns } = (r ?? {}) as Record<string, unknown>;
    const name = ROLE_LABEL[role];
    if (typeof model !== 'string' || !(ALIASES.has(model) || FULL_NAME.test(model))) {
      return { ok: false, error: `${name}: the model must be opus, sonnet, haiku, fable, opusplan or a full claude-… name (no 1M-context models).` };
    }
    if (typeof effort !== 'string' || !(EFFORTS as readonly string[]).includes(effort)) return { ok: false, error: `${name}: the effort must be one of ${EFFORTS.join(', ')}.` };
    if (typeof maxTurns !== 'number' || !Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > MAX_TURNS) {
      return { ok: false, error: `${name}: the turn cap (max turns) must be a whole number from 1 to ${MAX_TURNS}.` };
    }
    models[role] = { model, effort: effort as Effort, maxTurns };
  }
  return { ok: true, models };
}

/** The models in use: the file's, else the defaults (a broken file is reported, never guessed at). */
export async function readModels(file: string): Promise<{ models: Models; error: string | null }> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return { models: DEFAULT_MODELS, error: null };
  }
  try {
    const r = validateModels(JSON.parse(text));
    return r.ok ? { models: r.models, error: null } : { models: DEFAULT_MODELS, error: `${path.basename(file)}: ${r.error} The defaults are used until it is fixed.` };
  } catch {
    return { models: DEFAULT_MODELS, error: `${path.basename(file)} is not valid JSON. The defaults are used until it is fixed.` };
  }
}

export async function writeModels(file: string, models: Models): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(models, null, 2)}\n`);
  await fs.rename(tmp, file);
}
