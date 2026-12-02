/**
 * The usage ledger: one line per `claude -p` run in production/usage.jsonl — role, model, tokens (input, output,
 * cache read, cache write), turns and time. Print mode reports no quota left, so this is how the owner sees what
 * a job costs on the plan and whether the prompt cache is being reused.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Role, UsageSummary, UsageTotals } from '../src/state/models';

export type { UsageSummary, UsageTotals };

export interface RunUsage {
  model: string | null; input: number; output: number; cacheRead: number; cacheWrite: number; turns: number; durationMs: number; ok: boolean; stop: string | null;
}
export interface UsageEntry extends RunUsage { at: number; role: Role; jobId: string | null; run: number | null }

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** The run's result event (the single object of --output-format json, or the last "result" line of stream-json). */
export function parseRunUsage(log: string | null | undefined): RunUsage | null {
  if (!log) return null;
  let result: Record<string, unknown> | null = null;
  for (const line of log.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const e = JSON.parse(t) as Record<string, unknown>;
      if (e.type === 'result') result = e;
    } catch {
      /* not JSON */
    }
  }
  if (!result) return null;
  const u = (result.usage ?? {}) as Record<string, unknown>;
  const models = Object.keys((result.modelUsage ?? {}) as object);
  return {
    model: models.length ? models.join(', ') : null,
    input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens),
    turns: num(result.num_turns), durationMs: num(result.duration_ms), ok: result.is_error === false, stop: typeof result.subtype === 'string' ? result.subtype : null,
  };
}

export async function appendUsage(file: string, entry: UsageEntry): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, `${JSON.stringify(entry)}\n`);
}

export async function readUsage(file: string): Promise<UsageEntry[]> {
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  const out: UsageEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as UsageEntry;
      if (typeof e.at === 'number' && typeof e.role === 'string') out.push(e);
    } catch {
      /* a broken line is skipped */
    }
  }
  return out;
}


const empty = (): UsageTotals => ({ runs: 0, failed: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, durationMs: 0 });
function add(t: UsageTotals, e: UsageEntry): void {
  t.runs += 1;
  if (!e.ok) t.failed += 1;
  t.input += e.input;
  t.output += e.output;
  t.cacheRead += e.cacheRead;
  t.cacheWrite += e.cacheWrite;
  t.turns += e.turns;
  t.durationMs += e.durationMs;
}

export function summarizeUsage(entries: UsageEntry[]): UsageSummary {
  const total = empty();
  const byRole: UsageSummary['byRole'] = {};
  const byJob: UsageSummary['byJob'] = {};
  for (const e of entries) {
    add(total, e);
    add((byRole[e.role] ??= empty()), e);
    if (e.jobId) add((byJob[e.jobId] ??= empty()), e);
  }
  const context = total.input + total.cacheRead + total.cacheWrite;
  return { runs: total.runs, total, cacheHitRate: context > 0 ? total.cacheRead / context : null, byRole, byJob };
}
