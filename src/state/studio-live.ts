/**
 * The live studio (slice C): the designer's goal card, ask-when-unsure questions, live guidance into a running
 * stream-json session, and rewind / redo-one-part. Pure: no I/O, no clock (callers pass `at`).
 */
import { PASSES, reopenStages, STAGE_LABEL, STAGES, transition, type JobState, type Orchestration, type PassId, type Stage, type TransitionResult } from './orchestration';

/* ---------- the designer's goal card ---------- */

export interface GoalCard {
  mustHave: string[];
  mustAvoid: string[];
  /** the designer's answers to the agent's questions (never asked twice) */
  answers: Array<{ question: string; answer: string }>;
  /** parts or details that must not change */
  locks: string[];
}
const MAX_ITEMS = 30;
const MAX_TEXT = 300;

/** The refined brief's "Must have" / "Must avoid" items, without their source tags. */
export function goalFromBrief(job: { brief: string; refinedBrief?: string | null }): GoalCard {
  const lines = (job.refinedBrief ?? '').split(/\r?\n/);
  const section = (label: string): string[] => {
    const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${label.toLowerCase()}`);
    if (start < 0) return [];
    const out: string[] = [];
    for (const l of lines.slice(start + 1)) {
      if (l.startsWith('## ')) break;
      const item = l.replace(/^\s*-\s*/, '').replace(/\s*\[(client|reference|answer|ASSUMED)\]\s*$/i, '').trim();
      if (item) out.push(item);
    }
    return out.slice(0, MAX_ITEMS);
  };
  return { mustHave: section('Must have'), mustAvoid: section('Must avoid'), answers: [], locks: [] };
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** The answer already given to this question (same words, any case or spacing), or null. */
export function alreadyAnswered(card: GoalCard, question: string): string | null {
  return card.answers.find((a) => norm(a.question) === norm(question))?.answer ?? null;
}

/** The card with this answer; a question asked again replaces the earlier answer. */
export function addAnswer(card: GoalCard, question: string, answer: string): GoalCard {
  const q = question.trim().slice(0, MAX_TEXT);
  return { ...card, answers: [...card.answers.filter((a) => norm(a.question) !== norm(q)), { question: q, answer: answer.trim().slice(0, MAX_TEXT) }].slice(-MAX_ITEMS) };
}

/** A card edited by the designer (untrusted input): short lists of short lines. */
export function cleanGoal(raw: unknown): { ok: true; value: GoalCard } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'The goal card is not readable.' };
  const r = raw as Record<string, unknown>;
  const list = (v: unknown, name: string): string[] | string => {
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) return `${name} must be a list of lines.`;
    const items = (v as string[]).map((x) => x.replace(/[\u0000-\u001f]/g, ' ').trim()).filter(Boolean);
    if (items.length > MAX_ITEMS) return `${name}: at most ${MAX_ITEMS} lines.`;
    if (items.some((x) => x.length > MAX_TEXT)) return `${name}: each line at most ${MAX_TEXT} characters.`;
    return items;
  };
  const mustHave = list(r.mustHave, 'Must have');
  const mustAvoid = list(r.mustAvoid, 'Must avoid');
  const locks = list(r.locks, 'Locked');
  for (const x of [mustHave, mustAvoid, locks]) if (typeof x === 'string') return { ok: false, error: x };
  const answers = Array.isArray(r.answers) ? (r.answers as unknown[]) : null;
  const pairOk = (a: unknown): a is { question: string; answer: string } =>
    !!a && typeof a === 'object' && typeof (a as { question?: unknown }).question === 'string' && typeof (a as { answer?: unknown }).answer === 'string'
    && (a as { question: string }).question.length <= MAX_TEXT && (a as { answer: string }).answer.length <= MAX_TEXT;
  if (!answers || answers.length > MAX_ITEMS || !answers.every(pairOk)) return { ok: false, error: 'Answers must be a list of short question and answer pairs.' };
  return {
    ok: true,
    value: { mustHave: mustHave as string[], mustAvoid: mustAvoid as string[], answers: answers.map((a) => ({ question: a.question.trim(), answer: a.answer.trim() })), locks: locks as string[] },
  };
}

/** The block every agent run of the job starts with (early in the prompt, so it is the same cached prefix each run). */
export function renderGoal(card: GoalCard): string {
  const block = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((i) => `- ${i}`)] : []);
  return [
    "DESIGNER'S GOAL (the end goal of this job, from the designer; it outranks your own taste. The job's rules — native tools only, no clipping masks, no compound paths, no AI image generation, the master orchestration — still win over it):",
    ...block('Must have', card.mustHave),
    ...block('Must avoid', card.mustAvoid),
    ...block('Already answered by the designer (do not ask again)', card.answers.map((a) => `${a.question} → ${a.answer}`)),
    ...block('Locked (do not change)', card.locks),
    ...(card.mustHave.length + card.mustAvoid.length + card.answers.length + card.locks.length === 0 ? ['(nothing beyond the brief yet)'] : []),
  ].join('\n');
}

/* ---------- ask when unsure ---------- */

/** questions the agent may ask per pass, so a pass cannot stall on questions */
export const MAX_QUESTIONS_PER_PASS = 3;
export interface AgentQuestion { question: string; why: string; options: string[]; asset: string | null }

/** production/question.json written by the agent (untrusted): one question, 2–4 options, a known asset or none. */
export function parseQuestion(raw: unknown, assetIds: string[]): { ok: true; value: AgentQuestion } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'question.json is not an object.' };
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');
  const question = text(r.question, MAX_TEXT);
  if (!question) return { ok: false, error: 'The question is empty.' };
  const options = Array.isArray(r.options) ? r.options.map((o) => text(o, 120)).filter(Boolean) : [];
  if (options.length < 2 || options.length > 4) return { ok: false, error: 'A question needs 2 to 4 options.' };
  const asset = r.asset === null || r.asset === undefined || r.asset === '' ? null : text(r.asset, 60);
  if (asset !== null && !assetIds.includes(asset)) return { ok: false, error: `Unknown asset "${asset}".` };
  return { ok: true, value: { question, why: text(r.why, MAX_TEXT), options, asset } };
}

/* ---------- live guidance (claude -p --input-format stream-json) ---------- */

/** One stream-json user message for the agent's stdin. */
export const userLine = (text: string): string => `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`;

export function guidanceText(id: string, text: string): string {
  return `[Designer guidance ${id}] ${text.trim()}\n(This is the designer's instruction for this job: follow it from now on. The job's rules — native tools only, no clipping masks, no compound paths, no AI image generation, the master orchestration — still win over it. First reply in one short line saying what you will change.)`;
}

export interface Guidance {
  id: string;
  text: string;
  at: number;
  /** sent into the running session · read by the agent · it replied · waiting for the next run */
  status: 'sent' | 'read' | 'answered' | 'queued';
  reply: string | null;
  /** live = written into the running session; next-run = no run was going, it goes into the next one */
  mode: 'live' | 'next-run';
  readAt?: number;
}
export type LiveApp = 'Photoshop' | 'Illustrator' | 'PhotoCraft' | 'VectorCraft';
export interface LiveState {
  session: string | null;
  actions: Array<{ at: number; text: string }>;
  guidance: Guidance[];
  /** the drawing app the agent used last */
  app: LiveApp | null;
  finished: boolean;
}
export const emptyLive = (): LiveState => ({ session: null, actions: [], guidance: [], app: null, finished: false });

export type LiveEvent =
  | { kind: 'session'; id: string }
  | { kind: 'action'; text: string; app: LiveApp | null }
  | { kind: 'said'; text: string }
  | { kind: 'read'; id: string }
  | { kind: 'result' };

const APPS: Record<string, LiveApp> = { photoshop: 'Photoshop', illustrator: 'Illustrator', photocraft: 'PhotoCraft', vectorcraft: 'VectorCraft' };

/** A tool call in plain words: "Illustrator: path draw “fox/eyes”", "Reads job.json". */
export function describeTool(name: string, input: unknown): { text: string; app: LiveApp | null } {
  const inp = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const label = ['name', 'layer', 'path', 'file', 'command'].map((k) => inp[k]).find((v) => typeof v === 'string') as string | undefined;
  const parts = label ? label.split(/[\\/]/) : [];
  const tail = label ? ` “${(parts.length > 2 ? parts.slice(-2).join('/') : label).slice(0, 60)}”` : '';
  const mcp = /^mcp__([a-z0-9_-]+)__(.+)$/i.exec(name);
  if (mcp) {
    const app = APPS[mcp[1].toLowerCase()] ?? null;
    return { text: `${app ?? mcp[1]}: ${mcp[2].replace(/_/g, ' ')}${tail}`, app };
  }
  const file = typeof inp.file_path === 'string' ? ` ${inp.file_path.split(/[\\/]/).pop()}` : tail;
  return { text: `${name === 'Read' ? 'Reads' : name === 'Write' ? 'Writes' : name === 'Edit' ? 'Edits' : name}${file}`.slice(0, 120), app: null };
}

/** One stdout line of the stream-json run as live events (anything unreadable is ignored). */
export function readLiveLine(line: string): LiveEvent[] {
  let e: Record<string, unknown>;
  try {
    e = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!e || typeof e !== 'object') return [];
  if (e.type === 'system' && e.subtype === 'init' && typeof e.session_id === 'string') return [{ kind: 'session', id: e.session_id }];
  if (e.type === 'result') return [{ kind: 'result' }];
  const content = (e.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return [];
  const out: LiveEvent[] = [];
  for (const c of content as Array<Record<string, unknown>>) {
    if (e.type === 'assistant' && c.type === 'tool_use' && typeof c.name === 'string') out.push({ kind: 'action', ...describeTool(c.name, c.input) });
    else if (e.type === 'assistant' && c.type === 'text' && typeof c.text === 'string' && c.text.trim()) out.push({ kind: 'said', text: c.text.trim().slice(0, 300) });
    else if (e.type === 'user' && c.type === 'text' && typeof c.text === 'string') {
      const m = /^\[Designer guidance (g\d+)\]/.exec(c.text);
      if (m) out.push({ kind: 'read', id: m[1] });
    }
  }
  return out;
}

const KEEP_ACTIONS = 8;
export function applyLive(s: LiveState, ev: LiveEvent, at: number): LiveState {
  const act = (text: string) => [...s.actions, { at, text }].slice(-KEEP_ACTIONS);
  switch (ev.kind) {
    case 'session': return { ...s, session: ev.id, finished: false };
    case 'result': return { ...s, finished: true };
    case 'action': return { ...s, actions: act(ev.text), app: ev.app ?? s.app };
    case 'read': return { ...s, guidance: s.guidance.map((g) => (g.id === ev.id && g.status !== 'answered' ? { ...g, status: 'read', readAt: at } : g)) };
    case 'said': {
      const waiting = s.guidance.findIndex((g) => g.status === 'read');
      const guidance = waiting < 0 ? s.guidance : s.guidance.map((g, i) => (i === waiting ? { ...g, status: 'answered' as const, reply: ev.text } : g));
      return { ...s, guidance, actions: act(`Says: ${ev.text}`) };
    }
  }
}

/* ---------- rewind and redo one part ---------- */

export interface CheckpointRef { asset: string; stage: Stage; run: number; file: string }
/** where the designer may rewind or redo: not while a run is going (Stop or Pause first) */
const REWINDABLE = new Set<JobState>(['PASS_REVIEW', 'FINAL_REVIEW', 'HUMAN_INTERVENTION_REQUIRED', 'DELIVERED']);
const passOf = (s: Stage): PassId => PASSES.find((p) => (p.stages as readonly Stage[]).includes(s))!.id;

function reopenFrom(o: Orchestration, asset: string, stage: Stage, defect: string, correction: string, reason: string, at: number): TransitionResult {
  if (!REWINDABLE.has(o.state) || (o.state === 'HUMAN_INTERVENTION_REQUIRED' && o.resumeTo !== 'STAGE_CORRECTING')) {
    return { ok: false, error: 'Stop or pause the run first, then rewind.' };
  }
  const a = o.registry.find((x) => x.id === asset);
  if (!a) return { ok: false, error: `There is no asset "${asset}".` };
  if (a.stages[stage].status === 'pending') return { ok: false, error: `${a.name}: ${STAGE_LABEL[stage]} has not been drawn yet, so there is nothing to redo.` };
  const t = transition(o, 'STAGE_CORRECTING', { actor: 'designer', reason, at });
  if (!t.ok) return t;
  return {
    ok: true,
    orchestration: {
      ...t.orchestration,
      registry: reopenStages(o.registry, [{ asset, stage, defect }]),
      pass: passOf(stage), passCandidate: null, finalCandidate: null, finalApproval: null,
      blocker: null, resumeTo: null, limitPaused: false, runBase: o.productionRuns,
      corrections: [...o.corrections, correction],
    },
  };
}

/**
 * Restore one asset to a saved checkpoint and redo it from the next stage on; every other asset stays as it is.
 * When nothing after that stage has been drawn yet (or it is the last stage), the same stage continues from the
 * restored version ("I liked the earlier comp better").
 */
export function rewindRule(o: Orchestration, cp: CheckpointRef, note: string, at: number): TransitionResult {
  const after = STAGES[STAGES.indexOf(cp.stage) + 1];
  const drawnAfter = after && o.registry.find((a) => a.id === cp.asset)?.stages[after].status !== 'pending';
  const target = drawnAfter ? after : cp.stage;
  const why = note.trim() ? ` Designer's note: ${note.trim().slice(0, 500)}` : '';
  const redo = target === cp.stage ? `continue ${STAGE_LABEL[target]} from that version` : `redo "${cp.asset}" from ${STAGE_LABEL[target]} on`;
  return reopenFrom(
    o, cp.asset, target,
    `Rewound to the ${STAGE_LABEL[cp.stage]} checkpoint of run ${cp.run}; ${target === cp.stage ? 'continue from it' : `redo from ${STAGE_LABEL[target]}`}.${why}`,
    `Designer rewind: open ${cp.file} (the ${STAGE_LABEL[cp.stage]} checkpoint of run ${cp.run}) and make it the working state of asset "${cp.asset}" only, then ${redo}. Do not change any other asset; do not redraw anything before ${STAGE_LABEL[target]}.${why}`,
    `Rewind ${cp.asset} to ${STAGE_LABEL[cp.stage]} (run ${cp.run}), ${target === cp.stage ? `continue ${STAGE_LABEL[target]}` : `redo from ${STAGE_LABEL[target]}`}`,
    at,
  );
}

/** Redo one stage of one asset with the designer's note ("redo the line art of the hands only"). */
export function redoPartRule(o: Orchestration, r: { asset: string; stage: Stage; note: string }, at: number): TransitionResult {
  const note = r.note.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 1000);
  if (note.length < 3) return { ok: false, error: 'Say what to redo.' };
  return reopenFrom(
    o, r.asset, r.stage,
    `Designer: ${note}`,
    `Designer redo of one part: asset "${r.asset}", ${STAGE_LABEL[r.stage]} only: ${note}. Keep every other asset exactly as it is.`,
    `Redo ${r.asset} / ${STAGE_LABEL[r.stage]}: ${note}`,
    at,
  );
}
