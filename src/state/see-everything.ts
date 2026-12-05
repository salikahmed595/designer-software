/**
 * "See everything" (build plan E1 + D3, report 05 §6): every checker sees every client picture, and nothing the
 * client or the designer wrote is cut silently. Where a limit still applies, the cut is named in a warning the
 * designer can see ("N of M characters were dropped"). Pure functions only: safe in the browser and on the server.
 */
/** A designer note over this length is kept, with a warning that long notes can bury details. */
export const NOTE_WARN_AT = 2000;
/** The hard cap on one designer note (abuse guard); anything past it is cut, with a visible marker. */
export const NOTE_MAX = 8000;
/** The concept preview prompt's limits (orchestration.ts conceptPrompt). The brief fits the 8,000-character refined brief + the client's words. */
export const CONCEPT_LIMITS = { brief: 12_000, note: 800, notes: 4, prompt: 32_000 } as const;

const n = (v: number) => v.toLocaleString('en-US');

/** "Label: X of Y characters were dropped (the limit is Z)." or null when the text fits. */
export function cutWarning(label: string, length: number, limit: number): string | null {
  return length > limit ? `${label}: ${n(length - limit)} of ${n(length)} characters were dropped (the limit is ${n(limit)}).` : null;
}

const countWarning = (label: string, count: number, limit: number): string | null =>
  count > limit ? `${n(count - limit)} of ${n(count)} ${label} were dropped (the limit is ${n(limit)}).` : null;

// ---------- client pictures ----------

export interface ClientReference { file: string; role: string }
type JobPictures = {
  reference: { ext: string; base64: string; role: string } | null;
  moreReferences?: Array<{ ext: string; base64: string; role: string }>;
};

/** Every client picture of a new job, as the planner gets them: reference.ext, then reference-2.ext, reference-3.ext … */
export function planReferences(job: JobPictures): Array<ClientReference & { base64: string }> {
  const all = [...(job.reference ? [job.reference] : []), ...(job.moreReferences ?? [])];
  return all.map((r, i) => ({ file: i === 0 ? `reference.${r.ext}` : `reference-${i + 1}.${r.ext}`, role: r.role, base64: r.base64 }));
}

/** Step 2 of the planner prompt: look at every client picture. */
export function planReferenceLine(refs: ClientReference[], dir: string): string {
  if (!refs.length) return '2. There is no reference image.';
  if (refs.length === 1) return `2. Look at the reference image ${dir}/${refs[0].file} (its role is in brief.json).`;
  return `2. Look at every one of the ${refs.length} client reference images (their roles are in brief.json "references"): ${refs.map((r) => `${dir}/${r.file}`).join(' ; ')}. Use each for what its role says.`;
}

/** The client's own pictures for a checker (the stage verifier and the final reviewer). Paths are absolute. */
export function clientReferencesBlock(refs: ClientReference[]): string[] {
  if (!refs.length) return ['The client gave no reference pictures.'];
  return [
    `Client reference pictures (the client's own; Read every one and check the CONTENT matches them — character, outfit, colours, props, pose and layout where the brief asks for it — unless a designer decision or the brief says otherwise; if you compared them, add "client references" to "comparedWith" when the reply has one): ${refs.map((r) => `${r.file} (${r.role})`).join(' ; ')}`,
  ];
}

/** Final review: when the client gave pictures, the reviewer must say it compared them. */
export function clientReferencesCompared(comparedWith: string[], clientReferences: number): string[] {
  if (clientReferences <= 0) return [];
  if (comparedWith.some((x) => /client\s*ref/i.test(x))) return [];
  return [`The review did not compare the artwork with the ${clientReferences} client reference picture${clientReferences === 1 ? '' : 's'}.`];
}

/** Intake: packet pictures that do not fit in the job never reach the AI unless the designer swaps them in. */
export function intakeReferenceWarning(leftOut: number, max: number): string | null {
  if (leftOut <= 0) return null;
  return `${leftOut} client picture${leftOut === 1 ? ' does' : 's do'} not fit (a job holds ${max}). ${leftOut === 1 ? 'It' : 'They'} will not reach the AI unless you swap ${leftOut === 1 ? 'it' : 'them'} in below.`;
}

// ---------- plan limits ----------

interface PlanLimitSet { text: number; short: number; detail: number; list: number; parts: number; colours: number; note: number }
const len = (v: unknown) => (typeof v === 'string' ? v.trim().length : 0);

/** What parsePlan had to cut from the planner's (or the browser's) plan, in plain words. */
export function planCutWarnings(raw: Record<string, unknown>, L: PlanLimitSet): string[] {
  const out: Array<string | null> = [];
  for (const k of ['understood', 'concept', 'composition', 'typography'] as const) out.push(cutWarning(`Plan ${k}`, len(raw[k]), L.text));
  out.push(cutWarning('Plan style note', len(raw.styleNote), L.note));
  const parts = Array.isArray(raw.parts) ? raw.parts : [];
  out.push(countWarning('parts', parts.length, L.parts));
  for (const p of parts.slice(0, L.parts)) {
    const o = (p ?? {}) as Record<string, unknown>;
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, L.short) : '';
    out.push(cutWarning(`Part "${name}" name`, len(o.name), L.short), cutWarning(`Part "${name}" detail`, len(o.detail), L.detail));
  }
  for (const k of ['assets', 'assumptions'] as const) {
    const list = Array.isArray(raw[k]) ? (raw[k] as unknown[]) : [];
    out.push(countWarning(k, list.length, L.list));
    list.slice(0, L.list).forEach((x, i) => out.push(cutWarning(`Plan ${k} item ${i + 1}`, len(x), L.short * 2)));
  }
  const colours = Array.isArray(raw.palette) ? raw.palette.length : 0;
  out.push(countWarning('palette colours', colours, L.colours));
  return out.filter((w): w is string => w !== null);
}

// ---------- concept prompt ----------

/** What conceptPrompt drops (briefLength: briefForAI(job).length): the brief past its limit, long notes, older notes, and the whole prompt past its cap. */
export function conceptCutWarnings(briefLength: number, feedback: string[], promptLength: number): string[] {
  const out: Array<string | null> = [cutWarning('Concept brief', briefLength, CONCEPT_LIMITS.brief)];
  const kept = feedback.slice(-CONCEPT_LIMITS.notes);
  const older = feedback.length - kept.length;
  if (older > 0) out.push(`Concept: ${older} older designer note${older === 1 ? ' was' : 's were'} not sent (only the last ${CONCEPT_LIMITS.notes} go to the concept maker).`);
  kept.forEach((f, i) => out.push(cutWarning(`Concept designer note ${i + 1}`, f.length, CONCEPT_LIMITS.note)));
  if (promptLength >= CONCEPT_LIMITS.prompt) out.push(`The concept prompt reached its ${n(CONCEPT_LIMITS.prompt)}-character cap, so its end may have been dropped.`);
  return out.filter((w): w is string => w !== null);
}

// ---------- designer notes ----------

/** A designer note, cleaned of control characters and kept in full up to NOTE_MAX; past it, cut with a visible marker. */
export function keepNote(s: unknown): string {
  if (typeof s !== 'string') return '';
  const clean = s.replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim();
  if (clean.length <= NOTE_MAX) return clean;
  return `${clean.slice(0, NOTE_MAX)} … [${n(clean.length - NOTE_MAX)} more characters were cut: notes hold at most ${n(NOTE_MAX)}]`;
}

/** A long note is kept, but the designer is told it may bury details. */
export function noteWarning(note: string | null | undefined): string | null {
  const l = note?.trim().length ?? 0;
  if (l <= NOTE_WARN_AT) return null;
  return `Your note is long (${n(l)} characters). It was kept in full, but notes over ${n(NOTE_WARN_AT)} characters can bury details: put the most important change first.`;
}

// ---------- hands-off evidence ----------

/** What the hands-off watch saw when it paused a job (server/hands-off.ts), so a false pause can be spotted. */
export interface TouchEvidence {
  app: 'Photoshop' | 'Illustrator';
  /** when it was seen (ms since epoch) */
  at: number;
  why: 'typed' | 'clicked' | 'brought-forward';
  fg: string | null;
  under: string | null;
  prevFg: string | null;
  idleMs: number;
  keys: boolean;
  mouse: boolean;
}

const WHY: Record<TouchEvidence['why'], string> = {
  typed: 'a key was pressed',
  clicked: 'a mouse button was pressed inside it',
  'brought-forward': 'it came to the front together with fresh keyboard or mouse input',
};

/** One plain sentence: what was seen and when. */
export function describeTouch(e: TouchEvidence): string {
  return `Seen at ${new Date(e.at).toISOString()}: ${e.app} was in front and ${WHY[e.why]} (you typed or clicked ${(e.idleMs / 1000).toFixed(1)} s before; under the mouse: ${e.under ?? 'unknown'}; in front before: ${e.prevFg ?? 'unknown'}).`;
}
