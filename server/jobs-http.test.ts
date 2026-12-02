// @vitest-environment node
import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobView } from '../src/state/production';
import { listJobs, streamFile, writeJsonAtomic } from './jobs-http';

// Bug audit of c5a87c3, findings 7, 9 (legacy save) and 13.
let tmp: string;
beforeEach(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-http-')); });
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('streamFile', () => {
  it('a file that vanished after the check answers 404 instead of crashing the server', async () => {
    const server = createServer((_req, res) => streamFile(res, path.join(tmp, 'gone.png'), { 'Content-Type': 'image/png' }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`);
      expect(r.status).toBe(404);
      expect((await r.json()).error).toMatch(/not there/i);
      const again = await fetch(`http://127.0.0.1:${port}/`);
      expect(again.status).toBe(404); // the server is still up
    } finally {
      server.close();
    }
  });

  it('streams a real file with the given headers', async () => {
    await fs.writeFile(path.join(tmp, 'a.png'), 'PNGDATA');
    const server = createServer((_req, res) => streamFile(res, path.join(tmp, 'a.png'), { 'Content-Type': 'image/png' }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toBe('image/png');
      expect(await r.text()).toBe('PNGDATA');
    } finally {
      server.close();
    }
  });
});

describe('listJobs', () => {
  const job = (i: number, status: JobView['status']) => ({ id: `j${i}`, createdAt: i, status }) as unknown as JobView;
  it('shows the 30 newest, plus every older job that waits for review or failed', () => {
    const all = [job(1, 'review'), job(2, 'failed'), job(3, 'done'), ...Array.from({ length: 40 }, (_, i) => job(100 + i, 'done'))];
    const ids = listJobs(all).map((j) => j.id);
    expect(ids).toHaveLength(32);
    expect(ids.slice(0, 30)).toEqual(Array.from({ length: 30 }, (_, i) => `j${139 - i}`));
    expect(ids).toContain('j1');
    expect(ids).toContain('j2');
    expect(ids).not.toContain('j3');
  });
});

describe('writeJsonAtomic', () => {
  it('replaces the file whole and leaves no temp files', async () => {
    const f = path.join(tmp, 'status.json');
    await fs.writeFile(f, '{"old":true}');
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeJsonAtomic(f, { n: i, pad: 'x'.repeat(50_000) })));
    expect(JSON.parse(await fs.readFile(f, 'utf8')).pad).toHaveLength(50_000);
    expect(await fs.readdir(tmp)).toEqual(['status.json']);
  });
});
