/** Runs a CLI (the Claude Code agent) with a timeout, an optional log file and an optional cancel signal. */
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { shellArg } from './adobe';
import { CLOSE_GRACE_MS, killTree } from './kill';
import { userLine } from '../src/state/studio-live';

/**
 * A live run (claude -p --input-format stream-json --output-format stream-json): the prompt goes in as the first
 * stream-json message and stdin stays open, so the server can send the designer's guidance while it runs. Every
 * stdout line is passed on as it arrives; stdin is closed when the run's result arrives (that ends the run).
 */
export interface LiveChannel {
  onLine(line: string): void;
  /** the writer for this run (null when it ended); it returns false when the message could not be sent */
  attach(write: ((text: string) => boolean) | null): void;
}

function isResultLine(line: string): boolean {
  try {
    return (JSON.parse(line) as { type?: unknown } | null)?.type === 'result';
  } catch {
    return false;
  }
}

/**
 * Always resolves: with the exit code, or null when it could not start, was stopped or timed out. The reason for a
 * null is written to the log, so the job can say why (bug audit c5a87c3, findings 1, 2, 14).
 */
export function runProcess(
  bin: string, args: string[], cwd: string, stdin: string | null, timeoutMs: number, logFile: string | null, env?: NodeJS.ProcessEnv, signal?: AbortSignal,
  live?: LiveChannel,
): Promise<number | null> {
  return new Promise((resolve) => {
    const log: Buffer[] = [];
    const note = (text: string) => log.push(Buffer.from(`${log.length ? '\n' : ''}[Lumora] ${text}\n`));
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    let stop = () => undefined as void;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener('abort', stop);
      live?.attach(null);
      // The log is complete before the caller reads it.
      if (logFile) void fs.writeFile(logFile, Buffer.concat(log)).catch(() => undefined).then(() => resolve(code));
      else resolve(code);
    };

    // shell is needed on Windows for .cmd shims; arguments are fixed constants or our own paths, quoted for cmd.
    const viaShell = process.platform === 'win32';
    let command = bin;
    let argv = args;
    try {
      if (viaShell) {
        command = /\s/.test(bin) && !bin.startsWith('"') ? `"${bin}"` : bin;
        argv = args.map(shellArg);
      }
    } catch (e) {
      note(`Lumora could not start the run: ${e instanceof Error ? e.message : 'bad argument'}.`);
      finish(null);
      return;
    }
    const child = spawn(command, argv, { cwd, shell: viaShell, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(env ? { env } : {}) });
    // After the program exits, give its pipes a moment, then stop waiting ('close' can wait forever on a leftover child).
    const graceThen = (code: number | null) => {
      clearTimeout(grace);
      grace = setTimeout(() => finish(code), CLOSE_GRACE_MS);
    };
    let killed = false;
    stop = () => {
      if (killed) return;
      killed = true;
      killTree(child);
      graceThen(null);
    };
    timer = setTimeout(() => {
      note(`The run was stopped after ${Math.round(timeoutMs / 1000)} s (timed out).`);
      stop();
    }, timeoutMs);
    if (signal?.aborted) stop();
    signal?.addEventListener('abort', stop, { once: true });
    let pending = '';
    let open = true;
    const endInput = () => {
      if (!open) return;
      open = false;
      live?.attach(null);
      try {
        child.stdin.end();
      } catch {
        /* already gone */
      }
    };
    child.stdout.on('data', (d: Buffer) => {
      log.push(d);
      if (!live) return;
      pending += d.toString('utf8');
      let i: number;
      while ((i = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, i).trim();
        pending = pending.slice(i + 1);
        if (!line) continue;
        try {
          live.onLine(line);
        } catch {
          /* a viewer problem never stops the run */
        }
        // The run's result ends the run. Its keys come in any order (claude 2.1.330 puts "type" late), so parse it.
        if (line.includes('"result"') && isResultLine(line)) endInput();
      }
    });
    child.stderr.on('data', (d: Buffer) => log.push(d));
    child.on('error', (e) => {
      note(`Lumora could not start the run: ${e.message}`);
      finish(null);
    });
    child.on('exit', (code) => graceThen(killed ? null : code));
    child.on('close', (code) => finish(killed ? null : code));
    // A program that exits before reading its input closes the pipe: that is not a server error.
    child.stdin.on('error', () => undefined);
    try {
      if (live) {
        child.stdin.write(userLine(stdin ?? ''));
        live.attach((text) => {
          if (!open || finished) return false;
          try {
            return child.stdin.write(userLine(text)) || true;
          } catch {
            return false;
          }
        });
      } else {
        if (stdin !== null) child.stdin.write(stdin);
        child.stdin.end();
      }
    } catch {
      /* the program is already gone; 'exit' / 'close' report it */
    }
  });
}
