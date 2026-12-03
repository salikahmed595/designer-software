import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandsOff, readSample, touchedApp, type Sample } from './hands-off';

const S = (o: Partial<Sample>): Sample => ({ fg: null, under: null, idleMs: 60_000, mouse: false, keys: false, ...o });

describe('reading the watcher', () => {
  it('reads one sample line and ignores anything else', () => {
    expect(readSample('{"fg":"Photoshop","under":"Photoshop","idle":120,"mouse":true,"keys":false}')).toEqual({ fg: 'Photoshop', under: 'Photoshop', idleMs: 120, mouse: true, keys: false });
    expect(readSample('{"fg":null,"under":null,"idle":5}')).toEqual({ fg: null, under: null, idleMs: 5, mouse: false, keys: false });
    expect(readSample('nope')).toBeNull();
    expect(readSample('{"fg":"x"}')).toBeNull();
  });
});

describe('did the designer touch Photoshop or Illustrator?', () => {
  it('typing while an Adobe app is in front', () => {
    expect(touchedApp(S({ fg: 'Photoshop', idleMs: 200, keys: true }), null)).toBe('Photoshop');
  });

  it('clicking inside the Adobe window that is in front', () => {
    expect(touchedApp(S({ fg: 'Illustrator', under: 'Illustrator', idleMs: 100, mouse: true }), 'Illustrator')).toBe('Illustrator');
  });

  it('bringing an Adobe app to the front by hand (fresh input, the app just came forward)', () => {
    expect(touchedApp(S({ fg: 'illustrator', idleMs: 300 }), 'chrome')).toBe('Illustrator');
  });

  it('not when the designer only moves the mouse across, works elsewhere, or input is old', () => {
    expect(touchedApp(S({ fg: 'Photoshop', under: 'Photoshop', idleMs: 100 }), 'Photoshop')).toBeNull();
    expect(touchedApp(S({ fg: 'Photoshop', under: 'chrome', idleMs: 100, mouse: true }), 'Photoshop')).toBeNull();
    expect(touchedApp(S({ fg: 'chrome', idleMs: 50, keys: true }), 'chrome')).toBeNull();
    expect(touchedApp(S({ fg: 'Photoshop', idleMs: 5000, keys: true }), 'Photoshop')).toBeNull();
    expect(touchedApp(S({ fg: 'Photoshop', idleMs: 5000 }), 'chrome')).toBeNull();
  });
});

describe('the hands-off watch', () => {
  afterEach(() => vi.useRealTimers());

  function fakeChild() {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter() }) as unknown as ChildProcess;
    const say = (s: Partial<Sample>) => (child.stdout as EventEmitter).emit('data', Buffer.from(`${JSON.stringify({ fg: s.fg ?? null, under: s.under ?? null, idle: s.idleMs ?? 60_000, mouse: !!s.mouse, keys: !!s.keys })}\n`));
    return { child, say };
  }

  it('runs only while an Adobe job draws and the switch is on; pauses once per touch, after the designer was away from Adobe', () => {
    vi.useFakeTimers();
    let drawing = false;
    const { child, say } = fakeChild();
    const start = vi.fn(() => child);
    const stop = vi.fn();
    const touched: string[] = [];
    const w = createHandsOff({ start, stop, active: () => drawing, enabled: () => true, onTouched: (a) => touched.push(a), checkMs: 1000 });

    vi.advanceTimersByTime(1000);
    expect(start).not.toHaveBeenCalled();
    drawing = true;
    vi.advanceTimersByTime(1000);
    expect(start).toHaveBeenCalledTimes(1);

    // Still in Photoshop when the job started: not armed until the designer leaves Adobe.
    say({ fg: 'Photoshop', idleMs: 100, keys: true });
    expect(touched).toEqual([]);
    say({ fg: 'chrome', idleMs: 100 });
    say({ fg: 'Photoshop', idleMs: 100, keys: true });
    expect(touched).toEqual(['Photoshop']);
    // Same visit: no second pause.
    say({ fg: 'Photoshop', idleMs: 50, keys: true });
    expect(touched).toEqual(['Photoshop']);

    drawing = false;
    vi.advanceTimersByTime(1000);
    expect(stop).toHaveBeenCalledWith(child);
    w.stop();
  });

  it('Lumora bringing an app forward on the designer\'s click is not a touch; their typing after the quiet time is', () => {
    vi.useFakeTimers();
    const { child, say } = fakeChild();
    const touched: string[] = [];
    const w = createHandsOff({ start: () => child, stop: vi.fn(), active: () => true, enabled: () => true, onTouched: (a) => touched.push(a), checkMs: 1000 });
    vi.advanceTimersByTime(1000);
    say({ fg: 'chrome', idleMs: 100 });
    w.quiet(2000);
    say({ fg: 'Photoshop', idleMs: 50, keys: true });
    say({ fg: 'Photoshop', idleMs: 50 });
    expect(touched).toEqual([]);
    vi.advanceTimersByTime(2500);
    say({ fg: 'Photoshop', idleMs: 80, keys: true });
    expect(touched).toEqual(['Photoshop']);
    w.stop();
  });

  it('the switch off: no watcher at all', () => {
    vi.useFakeTimers();
    const start = vi.fn();
    const w = createHandsOff({ start, stop: vi.fn(), active: () => true, enabled: () => false, onTouched: () => undefined, checkMs: 1000 });
    vi.advanceTimersByTime(3000);
    expect(start).not.toHaveBeenCalled();
    w.stop();
  });
});
