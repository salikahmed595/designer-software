/**
 * Hands-off auto-pause (docs/agent-screen-brief.md, slice 2). While the agent draws in Photoshop / Illustrator, a
 * read-only watcher (hands-off.ps1) reports which app is in front, which app is under the mouse, how long since the
 * designer's last own input (GetLastInputInfo counts only real keyboard and mouse input, never the agent's COM
 * calls), and whether a key or mouse button was pressed. When the designer types or clicks in an Adobe app, the
 * job pauses so the two never fight over the same app. It runs only while an Adobe job draws and the switch is on.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { killTree } from './kill';

export interface Sample { fg: string | null; under: string | null; idleMs: number; mouse: boolean; keys: boolean }
export type AdobeLabel = 'Photoshop' | 'Illustrator';

const ADOBE: Record<string, AdobeLabel> = { photoshop: 'Photoshop', illustrator: 'Illustrator' };
const adobeOf = (name: string | null): AdobeLabel | null => (name ? ADOBE[name.toLowerCase()] ?? null : null);
/** The designer's own input must be this fresh to count. */
export const FRESH_MS = 1500;

export function readSample(line: string): Sample | null {
  try {
    const o = JSON.parse(line) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : null);
    if (typeof o.idle !== 'number' || !Number.isFinite(o.idle)) return null;
    return { fg: str(o.fg), under: str(o.under), idleMs: Math.max(0, o.idle), mouse: o.mouse === true, keys: o.keys === true };
  } catch {
    return null;
  }
}

/**
 * Which Adobe app the designer just touched, or null: typing while it is in front, clicking inside it, or bringing
 * it to the front by hand (it came forward together with fresh input). Moving the mouse across it is not a touch.
 */
export function touchedApp(s: Sample, prevFg: string | null): AdobeLabel | null {
  const app = adobeOf(s.fg);
  if (!app || s.idleMs > FRESH_MS) return null;
  if (s.keys) return app;
  if (s.mouse && adobeOf(s.under) === app) return app;
  if (!adobeOf(prevFg) && s.idleMs <= 1000) return app;
  return null;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultStart = (): ChildProcess =>
  spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'hands-off.ps1')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });

export function createHandsOff(opts: {
  active: () => boolean;
  enabled: () => boolean;
  onTouched: (app: AdobeLabel) => void;
  start?: () => ChildProcess;
  stop?: (c: ChildProcess) => void;
  checkMs?: number;
}) {
  const start = opts.start ?? defaultStart;
  const stopChild = opts.stop ?? killTree;
  let child: ChildProcess | null = null;
  // Armed only once the designer has been seen outside Adobe, so a job that starts while they are in Photoshop,
  // or the same visit after a pause, never pauses again.
  let armed = false;
  let prevFg: string | null = null;
  // Lumora itself brings an app forward when the designer clicks its live view: no touch counts for a moment.
  let quietUntil = 0;

  const onSample = (s: Sample) => {
    if (Date.now() < quietUntil) {
      prevFg = s.fg;
      return;
    }
    if (!adobeOf(s.fg)) armed = true;
    else if (armed) {
      const app = touchedApp(s, prevFg);
      if (app) {
        armed = false;
        opts.onTouched(app);
      }
    }
    prevFg = s.fg;
  };

  const halt = () => {
    if (!child) return;
    const c = child;
    child = null;
    stopChild(c);
  };

  const check = () => {
    const want = opts.active() && opts.enabled();
    if (!want) return halt();
    if (child) return;
    armed = false;
    prevFg = null;
    const c = start();
    child = c;
    let pending = '';
    c.stdout?.on('data', (d: Buffer) => {
      pending += d.toString('utf8');
      let i: number;
      while ((i = pending.indexOf('\n')) >= 0) {
        const s = readSample(pending.slice(0, i).trim());
        pending = pending.slice(i + 1);
        if (s && child === c) onSample(s);
      }
    });
    c.on?.('exit', () => {
      if (child === c) child = null;
    });
  };

  const timer = setInterval(check, opts.checkMs ?? 1000);
  return {
    stop: () => {
      clearInterval(timer);
      halt();
    },
    running: () => child !== null,
    /** Ignore everything for ms (Lumora is about to bring an app forward); the watch stays armed. */
    quiet: (ms: number) => {
      quietUntil = Date.now() + ms;
    },
  };
}
