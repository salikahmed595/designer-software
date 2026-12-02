import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendUsage, parseRunUsage, readUsage, summarizeUsage, type UsageEntry } from './usage';

let tmp: string;
beforeEach(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-usage-')); });
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

// The shape `claude -p --output-format json` printed on this PC (claude 2.1.331, 2026-12-02).
const RESULT = {
  type: 'result', subtype: 'success', is_error: false, num_turns: 3, duration_ms: 4200, result: 'ok',
  usage: { input_tokens: 12, output_tokens: 300, cache_read_input_tokens: 5000, cache_creation_input_tokens: 1200 },
  modelUsage: { 'claude-sonnet-5-5': { inputTokens: 12 } },
};

describe('parseRunUsage: a run’s tokens, model, turns and time from its log', () => {
  it('reads the single JSON result of --output-format json', () => {
    expect(parseRunUsage(JSON.stringify(RESULT))).toEqual({
      model: 'claude-sonnet-5-5', input: 12, output: 300, cacheRead: 5000, cacheWrite: 1200, turns: 3, durationMs: 4200, ok: true, stop: 'success',
    });
  });

  it('reads the last result event of a stream-json log', () => {
    const log = [JSON.stringify({ type: 'system', subtype: 'init' }), JSON.stringify({ type: 'assistant', message: {} }), JSON.stringify({ ...RESULT, subtype: 'error_max_turns', is_error: true, num_turns: 9 })].join('\n');
    expect(parseRunUsage(log)).toMatchObject({ turns: 9, ok: false, stop: 'error_max_turns' });
  });

  it('a log with no result (crash, timeout, plain text) gives null; missing numbers count as 0', () => {
    expect(parseRunUsage('Error: something')).toBeNull();
    expect(parseRunUsage('')).toBeNull();
    expect(parseRunUsage(JSON.stringify({ type: 'result', is_error: false }))).toMatchObject({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, model: null });
  });
});

describe('the usage ledger (production/usage.jsonl)', () => {
  const entry = (over: Partial<UsageEntry>): UsageEntry => ({
    at: 1, role: 'verifier', jobId: 'aaaaaaaaaaaa', run: 1, model: 'claude-sonnet-5-5', input: 10, output: 100, cacheRead: 900, cacheWrite: 90, turns: 2, durationMs: 1000, ok: true, stop: 'success', ...over,
  });

  it('appends one JSON line per run and reads them back, newest last; a broken line is skipped', async () => {
    const file = path.join(tmp, 'sub', 'usage.jsonl');
    await appendUsage(file, entry({ at: 1 }));
    await appendUsage(file, entry({ at: 2, role: 'creator' }));
    await fs.appendFile(file, 'not json\n');
    const all = await readUsage(file);
    expect(all.map((e) => e.at)).toEqual([1, 2]);
    expect(await readUsage(path.join(tmp, 'none.jsonl'))).toEqual([]);
  });

  it('totals per role and per job, with the cache hit rate', () => {
    const s = summarizeUsage([
      entry({ role: 'creator', jobId: 'j1', model: 'claude-opus-5-5', input: 100, output: 1000, cacheRead: 8000, cacheWrite: 1900, durationMs: 60_000 }),
      entry({ role: 'verifier', jobId: 'j1' }),
      entry({ role: 'verifier', jobId: 'j2', ok: false }),
    ]);
    expect(s.runs).toBe(3);
    expect(s.total).toMatchObject({ input: 120, output: 1200, cacheRead: 9800, cacheWrite: 2080 });
    expect(s.cacheHitRate).toBeCloseTo(9800 / (120 + 9800 + 2080), 5);
    expect(s.byRole.verifier).toMatchObject({ runs: 2, failed: 1, output: 200 });
    expect(s.byRole.creator).toMatchObject({ runs: 1, durationMs: 60_000 });
    expect(s.byJob.j1.runs).toBe(2);
    expect(summarizeUsage([]).cacheHitRate).toBeNull();
  });
});
