import { createReadStream, promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { ServerResponse } from 'node:http';
import type { JobView } from '../src/state/production';

/**
 * Stream a file to the browser. A file that vanished or cannot be read answers 404 (or ends the response if the
 * headers already went out) instead of an unhandled stream error, which would stop the whole bridge.
 */
export function streamFile(res: ServerResponse, file: string, headers: Record<string, string>): void {
  const stream = createReadStream(file);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ error: 'That file is not there any more.' }));
    } else res.destroy();
  });
  stream.once('open', () => {
    res.statusCode = 200;
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    stream.pipe(res);
  });
}

/** The 30 newest jobs, plus every older one that waits for the designer or failed (those must never drop off the list). */
export function listJobs(all: JobView[], newest = 30): JobView[] {
  const sorted = [...all].sort((a, b) => b.createdAt - a.createdAt);
  return [...sorted.slice(0, newest), ...sorted.slice(newest).filter((j) => j.status === 'review' || j.status === 'failed')];
}

/** Write JSON through a temp file and a rename, so a crash mid-write never leaves a half-written file. */
export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await renameRetry(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

/** Windows refuses a rename onto a file another writer is replacing at the same moment (EPERM/EBUSY): retry briefly. */
async function renameRetry(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await fs.rename(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 20 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      await new Promise((r) => setTimeout(r, 10 + i * 5));
    }
  }
}
