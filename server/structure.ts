/**
 * The structure check before Gate 4 (flow diagram step 10): the Illustrator connector opens artwork.ai,
 * counts compound paths and clipping masks, lists layers and groups, and closes it again unsaved.
 * Its reply is tool output, so it is validated field by field; anything unexpected means "could not run",
 * never "clean".
 */
import { execFile } from 'node:child_process';
import type { StructureReport } from '../src/state/quality';

export type StructureResult = { ok: true; report: StructureReport } | { ok: false; error: string };

/** The Illustrator connector CLI: LUMORA_ILLUSTRATOR_CLI, else the command of the registered "illustrator" MCP server. */
export function illustratorCliFor(env: Record<string, string | undefined>, claudeJsonText: string): string | null {
  const own = env.LUMORA_ILLUSTRATOR_CLI?.trim();
  if (own) return own;
  try {
    const cmd = (JSON.parse(claudeJsonText) as { mcpServers?: Record<string, { command?: unknown }> }).mcpServers?.illustrator?.command;
    return typeof cmd === 'string' && cmd.trim() ? cmd.trim() : null;
  } catch {
    return null;
  }
}

const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.map((x) => x.slice(0, 200)).slice(0, 500) : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

function parseReply(stdout: string): StructureResult {
  const line = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).pop();
  if (!line) return { ok: false, error: 'The Illustrator connector gave an unexpected reply (no JSON).' };
  let reply: { ok?: unknown; result?: Record<string, unknown>; error?: unknown };
  try {
    reply = JSON.parse(line) as typeof reply;
  } catch {
    return { ok: false, error: 'The Illustrator connector gave an unexpected reply (bad JSON).' };
  }
  if (reply.ok !== true) return { ok: false, error: `The Illustrator connector refused: ${String(reply.error ?? 'no reason given').slice(0, 300)}` };
  const r = reply.result ?? {};
  const compoundPaths = count(r.compoundPaths);
  const clipping = count(r.clipping);
  const layers = strings(r.layers);
  const groups = strings(r.groups);
  const generic = strings(r.generic);
  if (compoundPaths === null || clipping === null || !layers || !groups || !generic) {
    return { ok: false, error: 'The Illustrator connector gave an unexpected reply (missing or malformed counts).' };
  }
  return { ok: true, report: { ...(typeof r.document === 'string' ? { document: r.document.slice(0, 200) } : {}), compoundPaths, clipping, layers, groups, generic } };
}

/** A checker for the orchestrator: runs `<cli> --json doc structure --path <file>` (no shell). */
export function structureChecker(cli: { command: string; args?: string[] }, timeoutMs = 180_000) {
  return (r: { file: string; jobId: string }): Promise<StructureResult> =>
    new Promise((resolve) => {
      // Windows cannot start a .cmd/.bat script without a shell, and file paths must never go through one.
      if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cli.command)) {
        return resolve({ ok: false, error: `The Illustrator connector command (${cli.command.slice(-120)}) is a .cmd/.bat script, which cannot be started without a shell. Point LUMORA_ILLUSTRATOR_CLI (or the "illustrator" connector) at the connector's .exe.` });
      }
      try {
        execFile(cli.command, [...(cli.args ?? []), '--json', 'doc', 'structure', '--path', r.file], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
          const parsed = parseReply(String(stdout ?? ''));
          if (parsed.ok) return resolve(parsed);
          if (err && !/refused/.test(parsed.error)) return resolve({ ok: false, error: `The Illustrator connector could not run the check: ${err.message.slice(0, 300)}` });
          resolve(parsed);
        });
      } catch (e) {
        resolve({ ok: false, error: `The Illustrator connector could not be started: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}` });
      }
    });
}
