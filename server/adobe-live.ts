/**
 * Slice A: Photoshop and Illustrator, connected and watched.
 *
 * - A status light per app for the header: red = the connector is not ready (not installed, not registered),
 *   amber = ready but the app is not open or does not answer, green = open and connected.
 * - Reconnect: checks each connector again and opens an app that is closed by asking it for its info
 *   (`<connector> --json app info`; the connector opens only its pinned version and waits until it answers).
 * - The app watch: while an Adobe job is drawing, it notices an app that was open and then closed,
 *   so the job can pause instead of failing its stage.
 * Read-only otherwise: the running apps are found with `tasklist`, which changes nothing.
 */
import { ADOBE_APPS, adobeSummary, ensureAdobe, execProgram, type AdobeApp, type AppReadiness, type Exec } from './adobe';

export type Light = 'green' | 'amber' | 'red';
export interface AdobeLight { app: AdobeApp; light: Light; reason: string }
export type Running = Record<AdobeApp, boolean>;

export const APP_LABEL: Record<AdobeApp, string> = { photoshop: 'Photoshop', illustrator: 'Illustrator' };
const EXE: Record<AdobeApp, string> = { photoshop: 'photoshop.exe', illustrator: 'illustrator.exe' };
/** Opening an Adobe app from cold can take a while on this PC. */
export const OPEN_TIMEOUT_MS = 180_000;

export function appLight(check: AppReadiness, running: boolean, answered: { ok: boolean; message: string } | null): AdobeLight {
  const { app } = check;
  if (!check.ok) return { app, light: 'red', reason: check.message };
  if (answered && !answered.ok) return { app, light: 'amber', reason: answered.message };
  if (!running) return { app, light: 'amber', reason: `${APP_LABEL[app]} is not open. Press Reconnect to open it.` };
  return { app, light: 'green', reason: `${APP_LABEL[app]} is open and connected.` };
}

/** `tasklist /FO CSV /NH` output → which of the two apps are running. */
export function parseTasklist(stdout: string): Running {
  const names = new Set(stdout.split(/\r?\n/).map((l) => /^"([^"]+)"/.exec(l.trim())?.[1]?.toLowerCase()).filter(Boolean));
  return { photoshop: names.has(EXE.photoshop), illustrator: names.has(EXE.illustrator) };
}

export async function runningApps(exec: Exec = execProgram): Promise<Running> {
  const r = await exec('tasklist', ['/FO', 'CSV', '/NH']);
  return parseTasklist(r.code === 0 ? r.stdout : '');
}

/**
 * For the app watch: the apps running now, or a throw when tasklist failed, timed out or printed nothing. A failed
 * probe must never read as "every app closed" (that paused a real job with a false "Illustrator closed").
 */
export async function probeRunningApps(exec: Exec = execProgram): Promise<Running> {
  const r = await exec('tasklist', ['/FO', 'CSV', '/NH']);
  if (r.code !== 0 || !r.stdout.trim()) throw new Error('tasklist gave no answer');
  return parseTasklist(r.stdout);
}

/** A connector's `--json app info` reply: ok, or the connector's own reason. */
export function parseInfo(app: AdobeApp, code: number | null, stdout: string): { ok: boolean; message: string } {
  try {
    const reply = JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? '') as { ok?: unknown; error?: unknown };
    if (reply.ok === true) return { ok: true, message: '' };
    if (typeof reply.error === 'string') return { ok: false, message: reply.error };
  } catch {
    /* not JSON */
  }
  return { ok: false, message: code === null ? `${APP_LABEL[app]} did not answer in time. Close any dialog in it, then press Reconnect.` : `${APP_LABEL[app]} did not open (exit code ${code}).` };
}

export interface Reconnected {
  ok: boolean; detail: string; lights: AdobeLight[]; results: AppReadiness[];
  /** why an app would not open on the last Reconnect */
  failed: Partial<Record<AdobeApp, string>>;
}

/** The lights again, against the apps running now: the last check is kept, the open/closed part is fresh. */
export function currentLights(last: Pick<Reconnected, 'results' | 'failed'>, running: Running): AdobeLight[] {
  return last.results.map((r) => {
    const why = last.failed[r.app];
    // A failure stays until the next Reconnect, so the light never says green while jobs are refused.
    return appLight(r, running[r.app], why ? { ok: false, message: why } : null);
  });
}

/** Check both connectors, open a closed app, and report a light per app. `ok` means both connectors are ready. */
export async function reconnectAdobe(opts: { claudeBin: string; roots: string[]; registered: Partial<Record<AdobeApp, string>>; exec?: Exec; open?: boolean }): Promise<Reconnected> {
  const exec: Exec = opts.exec ?? ((bin, args) => execProgram(bin, args, args.includes('info') ? OPEN_TIMEOUT_MS : 60_000));
  const checked = await ensureAdobe({ claudeBin: opts.claudeBin, roots: opts.roots, registered: opts.registered, exec });
  let running = await runningApps(exec);
  const answered: Partial<Record<AdobeApp, { ok: boolean; message: string }>> = {};
  if (opts.open !== false) {
    for (const r of checked.results) {
      if (!r.ok) continue;
      // Every ready app is asked for its info: a closed one is opened by it, an open one shows it really answers.
      const wasOpen = running[r.app];
      const command = opts.registered[r.app] ?? `cli-anything-${r.app}`;
      let reply = await exec(command, ['--json', 'app', 'info']);
      let got = parseInfo(r.app, reply.code, reply.stdout);
      // A cold start can outlast the first call; if the app did come up, ask once more.
      if (!got.ok && !wasOpen && (await runningApps(exec))[r.app]) {
        reply = await exec(command, ['--json', 'app', 'info']);
        got = parseInfo(r.app, reply.code, reply.stdout);
      }
      const hint = wasOpen ? `Close any dialog in ${APP_LABEL[r.app]} (or restart it), then press Reconnect.` : `Open ${APP_LABEL[r.app]} yourself, close any startup warning in it (tick "Do not show again"), then press Reconnect.`;
      answered[r.app] = got.ok ? got : { ok: false, message: `${got.message.replace(/\s*$/, '')} ${hint}` };
    }
    running = await runningApps(exec);
  }
  const lights = checked.results.map((r) => appLight(r, running[r.app], answered[r.app] ?? null));
  // A connector that is not ready, or an app that would not open, stops Adobe jobs with the reason.
  // An app that is simply closed does not: the connector opens it on the agent's first command.
  const failed: Partial<Record<AdobeApp, string>> = {};
  for (const a of ADOBE_APPS) if (answered[a] && !answered[a]!.ok) failed[a] = answered[a]!.message;
  const stuck = Object.values(failed);
  const summary = adobeSummary(checked.results);
  if (summary.ok && stuck.length) return { ok: false, detail: stuck.join(' '), lights, results: checked.results, failed };
  return { ...summary, lights, results: checked.results, failed };
}

/**
 * Polls the running apps only while `active()` (an Adobe job is drawing). An app seen open and then gone is
 * reported once. Going idle forgets what was seen, so the next job starts fresh.
 */
export function createAppWatch(opts: { probe: () => Promise<Running>; active: () => boolean; onClosed: (app: AdobeApp) => void; intervalMs?: number }) {
  let seen: Partial<Running> = {};
  let busy = false;
  const tick = async () => {
    if (busy) return;
    if (!opts.active()) {
      seen = {};
      return;
    }
    busy = true;
    try {
      const now = await opts.probe();
      for (const app of ADOBE_APPS) {
        if (seen[app] && !now[app]) opts.onClosed(app);
        seen[app] = now[app];
      }
    } catch {
      /* a failed probe says nothing about the apps */
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalMs ?? 3000);
  return { stop: () => clearInterval(timer) };
}
