/**
 * Agent screen (docs/agent-screen-brief.md): which monitors this PC has, and putting the real Photoshop and
 * Illustrator windows on the agent's monitor next to Lumora's Agent screen panel.
 * Windows are moved with SetWindowPos + SWP_NOACTIVATE (screens.ps1), so the designer's keyboard focus stays where
 * it is. Nothing here talks to the apps themselves; moving a window is not a command to Photoshop or Illustrator.
 * It runs only when the designer presses the button, never on its own.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execProgram, type Exec } from './adobe';

export interface Rect { x: number; y: number; w: number; h: number }
export interface Screen { index: number; name: string; primary: boolean; bounds: Rect; work: Rect }
export type ScreenLayout = 'split' | 'full';
/** handsOff: pause the job when the designer types or clicks in Photoshop / Illustrator while it draws (on by default). */
export interface ScreenSetting { screen: number | null; layout: ScreenLayout; handsOff: boolean }
export type PlaceResult = { state: 'placed' | 'not-open' } | { state: 'error'; error: string };
export type PlacedApp = 'Illustrator' | 'Photoshop';
export const PLACED_APPS: PlacedApp[] = ['Illustrator', 'Photoshop'];

const PANEL_MAX = 420;
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/** screens.ps1 -Action list → the monitors, numbered from 1 in Windows' order. */
export function parseScreens(stdout: string): Screen[] {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim());
  } catch {
    return [];
  }
  const list = Array.isArray(raw) ? raw : [raw];
  const out: Screen[] = [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const n = ['x', 'y', 'w', 'h', 'wx', 'wy', 'ww', 'wh'].map((k) => int(o[k]));
    if (n.some((v) => v === null) || n[2]! <= 0 || n[3]! <= 0 || n[6]! <= 0 || n[7]! <= 0) continue;
    const [x, y, w, h, wx, wy, ww, wh] = n as number[];
    out.push({ index: out.length + 1, name: typeof o.name === 'string' ? o.name.slice(0, 80) : `Monitor ${out.length + 1}`, primary: o.primary === true, bounds: { x, y, w, h }, work: { x: wx, y: wy, w: ww, h: wh } });
  }
  return out;
}

/** Where everything goes on the agent's monitor: the apps on the left, the Agent screen panel in a column on the right. */
export function agentLayout(work: Rect, layout: ScreenLayout): { panel: Rect; Illustrator: Rect; Photoshop: Rect } {
  const panelW = Math.min(PANEL_MAX, Math.floor(work.w * 0.3));
  const area = work.w - panelW;
  const panel = { x: work.x + area, y: work.y, w: panelW, h: work.h };
  if (layout === 'full') {
    const r = { x: work.x, y: work.y, w: area, h: work.h };
    return { panel, Illustrator: r, Photoshop: { ...r } };
  }
  const left = Math.floor(area / 2);
  return { panel, Illustrator: { x: work.x, y: work.y, w: left, h: work.h }, Photoshop: { x: work.x + left, y: work.y, w: area - left, h: work.h } };
}

export function cleanScreenSetting(raw: unknown): ScreenSetting {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const s = int(o.screen);
  return { screen: s !== null && s >= 1 && s <= 16 ? s : null, layout: o.layout === 'full' ? 'full' : 'split', handsOff: o.handsOff !== false };
}

/** One status line of screens.ps1 -Action place. */
export function parsePlace(code: number | null, stdout: string): PlaceResult {
  try {
    const o = JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? '') as { state?: unknown; error?: unknown };
    if (o.state === 'placed' || o.state === 'not-open') return { state: o.state };
    if (o.state === 'error') return { state: 'error', error: typeof o.error === 'string' ? o.error.slice(0, 200) : 'Windows could not move the window.' };
  } catch {
    /* not JSON */
  }
  return { state: 'error', error: code === null ? 'Windows did not answer in time.' : 'Windows could not move the window.' };
}

export type FocusResult = { state: 'focused' | 'not-open' } | { state: 'error'; error: string };

/** The status line of screens.ps1 -Action focus. */
export function parseFocus(code: number | null, stdout: string): FocusResult {
  try {
    const o = JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? '') as { state?: unknown; error?: unknown };
    if (o.state === 'focused' || o.state === 'not-open') return { state: o.state };
    if (o.state === 'error') return { state: 'error', error: typeof o.error === 'string' ? o.error.slice(0, 200) : 'Windows could not bring the window forward.' };
  } catch {
    /* not JSON */
  }
  return { state: 'error', error: code === null ? 'Windows did not answer in time.' : 'Windows could not bring the window forward.' };
}

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, 'screens.ps1');
const ps = (args: string[]) => ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args];

export function createScreens(deps: { exec?: Exec; file?: string } = {}) {
  const exec: Exec = deps.exec ?? ((bin, args) => execProgram(bin, args, 20_000));

  async function list(): Promise<Screen[]> {
    const r = await exec('powershell.exe', ps(['-Action', 'list']));
    return r.code === 0 ? parseScreens(r.stdout) : [];
  }

  async function setting(): Promise<ScreenSetting> {
    if (!deps.file) return cleanScreenSetting(null);
    try {
      return cleanScreenSetting(JSON.parse(await fs.readFile(deps.file, 'utf8')));
    } catch {
      return cleanScreenSetting(null);
    }
  }

  async function save(s: ScreenSetting): Promise<void> {
    if (!deps.file) return;
    await fs.mkdir(path.dirname(deps.file), { recursive: true });
    await fs.writeFile(deps.file, JSON.stringify(s, null, 2));
  }

  /** Moves the open Photoshop and Illustrator windows onto the chosen monitor, without activating them. */
  async function place(s: Pick<ScreenSetting, 'screen' | 'layout'>): Promise<{ ok: true; results: Record<PlacedApp, PlaceResult> } | { ok: false; error: string }> {
    const screens = await list();
    const target = screens.find((x) => x.index === s.screen);
    if (!target) return { ok: false, error: s.screen ? `Monitor ${s.screen} is not connected to this PC.` : 'Choose the agent monitor first.' };
    const rects = agentLayout(target.work, s.layout);
    const results = {} as Record<PlacedApp, PlaceResult>;
    for (const app of PLACED_APPS) {
      const r = rects[app];
      const out = await exec('powershell.exe', ps(['-Action', 'place', '-Names', app, '-X', String(r.x), '-Y', String(r.y), '-W', String(r.w), '-H', String(r.h)]));
      results[app] = parsePlace(out.code, out.stdout);
    }
    return { ok: true, results };
  }

  /** Brings one app's real window to the front, only when the designer clicks its live view. */
  async function focus(app: PlacedApp): Promise<FocusResult> {
    const out = await exec('powershell.exe', ps(['-Action', 'focus', '-Names', app]));
    return parseFocus(out.code, out.stdout);
  }

  return { list, setting, save, place, focus };
}
export type Screens = ReturnType<typeof createScreens>;
