/**
 * Live view of the drawing app (slice C). The server runs capture.ps1, a read-only screen grab of the
 * Photoshop / Illustrator (or PhotoCraft / VectorCraft) window, so it never competes with the agent's MCP
 * connection. One loop per app, started when someone looks and stopped after IDLE_MS with no viewer.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { killTree } from './kill';

export type CaptureState = 'starting' | 'ok' | 'minimized' | 'not-open' | 'error';
export interface CaptureStatus {
  state: CaptureState;
  app: string | null;
  title: string | null;
  at: number;
  error?: string;
}

/** The process names (without .exe) to look for, per app the job draws in. */
export const APP_PROCESSES: Record<string, string[]> = {
  Photoshop: ['Photoshop'],
  Illustrator: ['Illustrator'],
  PhotoCraft: ['PhotoCraft', 'photocraft'],
  VectorCraft: ['VectorCraft', 'vectorcraft'],
};

export const IDLE_MS = 10_000;

/** Reads one status line of capture.ps1; anything else is ignored. */
export function readCaptureLine(line: string, at: number): CaptureStatus | null {
  try {
    const o = JSON.parse(line) as { state?: unknown; app?: unknown; title?: unknown; error?: unknown };
    if (!['ok', 'minimized', 'not-open', 'error'].includes(String(o.state))) return null;
    return {
      state: o.state as CaptureState,
      app: typeof o.app === 'string' ? o.app : null,
      title: typeof o.title === 'string' ? o.title.slice(0, 200) : null,
      at,
      ...(typeof o.error === 'string' ? { error: o.error.slice(0, 300) } : {}),
    };
  } catch {
    return null;
  }
}

export interface CaptureDeps {
  outDir: string;
  /** starts the capture loop; default: powershell running capture.ps1 */
  start?: (names: string[], out: string) => ChildProcess;
  now?: () => number;
  idleMs?: number;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultStart = (names: string[], out: string): ChildProcess =>
  spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'capture.ps1'), '-Names', names.join(','), '-Out', out], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

export function createCapture(deps: CaptureDeps) {
  const start = deps.start ?? defaultStart;
  const now = deps.now ?? Date.now;
  const idleMs = deps.idleMs ?? IDLE_MS;
  const loops = new Map<string, { child: ChildProcess; status: CaptureStatus; idle: NodeJS.Timeout }>();

  const fileOf = (app: string) => path.join(deps.outDir, `${app.toLowerCase()}.jpg`);

  function stop(app: string) {
    const l = loops.get(app);
    if (!l) return;
    loops.delete(app);
    clearTimeout(l.idle);
    killTree(l.child);
  }

  /** Asks for the live view of one app: starts or keeps its loop, and returns the latest status and the frame file. */
  function look(app: string): { status: CaptureStatus; file: string } | null {
    const names = APP_PROCESSES[app];
    if (!names) return null;
    let l = loops.get(app);
    if (!l) {
      mkdirSync(deps.outDir, { recursive: true });
      const child = start(names, fileOf(app));
      const status: CaptureStatus = { state: 'starting', app: null, title: null, at: now() };
      const entry = { child, status, idle: setTimeout(() => undefined, 0) };
      let pending = '';
      child.stdout?.on('data', (d: Buffer) => {
        pending += d.toString('utf8');
        let i: number;
        while ((i = pending.indexOf('\n')) >= 0) {
          const s = readCaptureLine(pending.slice(0, i).trim(), now());
          pending = pending.slice(i + 1);
          if (s) entry.status = s;
        }
      });
      child.on('error', (e) => (entry.status = { state: 'error', app: null, title: null, at: now(), error: e.message }));
      child.on('exit', () => {
        if (loops.get(app) === entry) {
          clearTimeout(entry.idle);
          loops.delete(app);
        }
      });
      loops.set(app, entry);
      l = entry;
    }
    clearTimeout(l.idle);
    l.idle = setTimeout(() => stop(app), idleMs);
    return { status: l.status, file: fileOf(app) };
  }

  return {
    look,
    stopAll: () => [...loops.keys()].forEach(stop),
    running: () => [...loops.keys()],
  };
}
export type Capture = ReturnType<typeof createCapture>;
