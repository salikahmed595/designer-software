import { describe, expect, it, vi } from 'vitest';
import { createPauseGate, detectLimit, nextResetAt } from './limits';

const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime(); // 2 Dec 2026, 10:00 local

describe('detectLimit: the usage-limit texts and stream-json events of claude -p', () => {
  it('finds the session, weekly and per-model limit messages', () => {
    expect(detectLimit('Error: You’ve hit your session limit · resets 3pm', NOW)).toMatchObject({ kind: 'session' });
    expect(detectLimit("You've hit your weekly limit", NOW)).toMatchObject({ kind: 'weekly', retryAt: null });
    expect(detectLimit("You've hit your Opus limit · resets 11:30pm (Asia/Karachi)", NOW)).toMatchObject({ kind: 'model' });
    expect(detectLimit("You've hit your Sonnet limit", NOW)).toMatchObject({ kind: 'model' });
  });

  it('reads the reset time of day as the next time it comes round', () => {
    expect(detectLimit("You've hit your session limit · resets 3pm", NOW)!.retryAt).toBe(new Date(2026, 11, 2, 15, 0).getTime());
    expect(nextResetAt('resets 9:15am', NOW)).toBe(new Date(2026, 11, 3, 9, 15).getTime()); // already past today
    expect(nextResetAt('resets soon', NOW)).toBeNull();
    expect(nextResetAt('resets 13pm', NOW)).toBeNull();
  });

  it('a stream-json api_retry rate_limit event on a run that failed pauses for retry_delay_ms', () => {
    const log = [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      JSON.stringify({ type: 'system', subtype: 'api_retry', error: 'rate_limit', retry_delay_ms: 1000 }),
      JSON.stringify({ type: 'system', subtype: 'api_retry', error: 'rate_limit', retry_delay_ms: 90_000 }),
      JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'API Error: 429' }),
    ].join('\n');
    expect(detectLimit(log, NOW)).toEqual({ kind: 'rate_limit', message: expect.any(String), retryAt: NOW + 90_000 });
  });

  it('a run that recovered after retrying is not a limit; other retries and other errors are not limits', () => {
    const recovered = [
      JSON.stringify({ type: 'system', subtype: 'api_retry', error: 'rate_limit', retry_delay_ms: 2000 }),
      JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }),
    ].join('\n');
    expect(detectLimit(recovered, NOW)).toBeNull();
    expect(detectLimit(JSON.stringify({ type: 'system', subtype: 'api_retry', error: 'server_error', retry_delay_ms: 2000 }), NOW)).toBeNull();
    expect(detectLimit('Error: not logged in · please run /login', NOW)).toBeNull();
    expect(detectLimit('', NOW)).toBeNull();
    expect(detectLimit(null, NOW)).toBeNull();
  });

  it('the limit text inside a successful result (the agent quoting it) does not pause', () => {
    const log = JSON.stringify({ type: 'result', is_error: false, result: 'The brief says "You’ve hit your session limit" as a joke' });
    expect(detectLimit(log, NOW)).toBeNull();
  });
});

describe('createPauseGate: pause, show, resume after the delay or on the owner’s click', () => {
  function gate() {
    let t = NOW;
    const timers: Array<{ at: number; fn: () => void; cancelled: boolean }> = [];
    const onResume = vi.fn();
    const g = createPauseGate({
      now: () => t,
      onResume,
      schedule: (ms, fn) => {
        const timer = { at: t + ms, fn, cancelled: false };
        timers.push(timer);
        return () => { timer.cancelled = true; };
      },
    });
    const advance = (ms: number) => {
      t += ms;
      for (const x of timers) if (!x.cancelled && x.at <= t) { x.cancelled = true; x.fn(); }
    };
    return { g, onResume, advance };
  }

  it('starts open; a pause shows what limit was hit and until when', () => {
    const { g } = gate();
    expect(g.paused()).toBe(false);
    expect(g.status()).toBeNull();
    g.pause({ kind: 'session', message: "You've hit your session limit", retryAt: NOW + 60_000 });
    expect(g.paused()).toBe(true);
    expect(g.status()).toEqual({ kind: 'session', label: 'session limit', message: "You've hit your session limit", since: NOW, retryAt: NOW + 60_000 });
  });

  it('resumes by itself when the delay is over, once', () => {
    const { g, onResume, advance } = gate();
    g.pause({ kind: 'rate_limit', message: 'rate limited', retryAt: NOW + 5000 });
    advance(4000);
    expect(g.paused()).toBe(true);
    advance(2000);
    expect(g.paused()).toBe(false);
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onResume).toHaveBeenCalledWith('timer');
  });

  it('with no known reset time it waits for the owner; Resume opens it at once', () => {
    const { g, onResume, advance } = gate();
    g.pause({ kind: 'weekly', message: "You've hit your weekly limit", retryAt: null });
    advance(7 * 24 * 3600_000);
    expect(g.paused()).toBe(true);
    expect(g.resume()).toBe(true);
    expect(g.paused()).toBe(false);
    expect(onResume).toHaveBeenCalledWith('owner');
    expect(g.resume()).toBe(false); // nothing to resume
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('a second limit while paused replaces the first; the old timer no longer fires', () => {
    const { g, onResume, advance } = gate();
    g.pause({ kind: 'rate_limit', message: 'a', retryAt: NOW + 1000 });
    g.pause({ kind: 'weekly', message: 'b', retryAt: null });
    advance(5000);
    expect(onResume).not.toHaveBeenCalled();
    expect(g.status()?.kind).toBe('weekly');
  });
});
