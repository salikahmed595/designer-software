/**
 * Limit-aware pause (owner, 2026-12-02: subscription only, no fallback of any kind).
 * When a `claude -p` run stops on the plan's usage limit, the queue pauses and waits. It resumes after the delay the
 * CLI gave (or the reset time it printed), or when the owner presses Resume. Nothing ever switches to another
 * account or a paid path.
 */
export type LimitKind = 'session' | 'weekly' | 'model' | 'rate_limit';
export interface LimitHit { kind: LimitKind; message: string; retryAt: number | null }
export interface PauseStatus extends LimitHit { label: string; since: number }

const LIMIT_TEXT = /you(?:['’]ve| have) hit your ([a-z0-9 .\-]{0,30}?)\s*limit[^\r\n"]*/i;
const LABEL: Record<LimitKind, string> = { session: 'session limit', weekly: 'weekly limit', model: 'model limit', rate_limit: 'rate limit' };

/** "resets 3pm" / "resets 11:30pm (Asia/Karachi)" → the next time that time of day comes round (this PC's clock). */
export function nextResetAt(text: string, now: number): number | null {
  const m = /resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text);
  if (!m) return null;
  const h12 = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h12 < 1 || h12 > 12 || min > 59) return null;
  const hour = (h12 % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  const d = new Date(now);
  d.setHours(hour, min, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function kindOf(word: string): LimitKind {
  const w = word.toLowerCase();
  if (w.includes('weekly')) return 'weekly';
  if (/opus|sonnet|haiku|fable/.test(w)) return 'model';
  return 'session';
}

/** Did this run stop on a usage limit? Reads the text and, for stream-json logs, the api_retry and result events. */
export function detectLimit(log: string | null | undefined, now: number): LimitHit | null {
  if (!log) return null;
  let lastRetry: number | null = null;
  let resultOk: boolean | null = null;
  for (const line of log.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try {
      const e = JSON.parse(line) as { type?: string; subtype?: string; error?: string; retry_delay_ms?: unknown; is_error?: unknown };
      if (e.type === 'system' && e.subtype === 'api_retry' && e.error === 'rate_limit') {
        lastRetry = typeof e.retry_delay_ms === 'number' && e.retry_delay_ms >= 0 ? e.retry_delay_ms : 0;
      }
      if (e.type === 'result') resultOk = e.is_error === false;
    } catch {
      /* not a JSON line */
    }
  }
  // The run finished normally: whatever text it contains, it was not stopped by a limit.
  if (resultOk === true) return null;
  const text = LIMIT_TEXT.exec(log);
  if (text) return { kind: kindOf(text[1]), message: text[0].trim().slice(0, 200), retryAt: nextResetAt(text[0], now) };
  if (lastRetry !== null) return { kind: 'rate_limit', message: 'Claude answered “rate limit” and the run stopped.', retryAt: now + lastRetry };
  return null;
}

/** The queue's pause switch. One at a time; the newest limit replaces the older one. */
export function createPauseGate(o: {
  now?: () => number;
  onResume: (by: 'timer' | 'owner') => void;
  schedule?: (ms: number, fn: () => void) => () => void;
}) {
  const now = o.now ?? Date.now;
  const schedule = o.schedule ?? ((ms, fn) => {
    // setTimeout caps at ~24.8 days; a weekly reset is well inside that.
    const t = setTimeout(fn, Math.min(ms, 2 ** 31 - 1));
    t.unref?.();
    return () => clearTimeout(t);
  });
  let state: PauseStatus | null = null;
  let cancelTimer: (() => void) | null = null;

  const open = (by: 'timer' | 'owner'): boolean => {
    if (!state) return false;
    state = null;
    cancelTimer?.();
    cancelTimer = null;
    o.onResume(by);
    return true;
  };

  return {
    pause(hit: LimitHit): void {
      cancelTimer?.();
      cancelTimer = null;
      state = { ...hit, label: LABEL[hit.kind], since: now() };
      if (hit.retryAt !== null) cancelTimer = schedule(Math.max(0, hit.retryAt - now()), () => void open('timer'));
    },
    resume: (): boolean => open('owner'),
    paused: (): boolean => state !== null,
    status: (): PauseStatus | null => (state ? { ...state } : null),
  };
}
export type PauseGate = ReturnType<typeof createPauseGate>;
