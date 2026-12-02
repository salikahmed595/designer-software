import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runProcess } from './process';

// Bug audit of c5a87c3, findings 1, 2 and 14: runProcess must always come back, never crash the server, and say why.
let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-process-'));
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

describe('runProcess', () => {
  it('a timeout stops the whole tree and resolves (on Windows the shell is cmd.exe, the real program its child)', async () => {
    const started = Date.now();
    const code = await runProcess(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], tmp, null, 800, path.join(tmp, 'log.txt'));
    expect(code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await fs.readFile(path.join(tmp, 'log.txt'), 'utf8')).toMatch(/stopped after 1 s|timed out/i);
  }, 20_000);

  it('a program that exits without reading stdin does not crash the server (EPIPE/EOF is handled)', async () => {
    const big = 'x'.repeat(3 * 1024 * 1024);
    for (let i = 0; i < 3; i++) {
      const code = await runProcess(process.execPath, ['-e', 'process.exit(3)'], tmp, big, 10_000, null);
      expect(code).toBe(3);
    }
    expect(await runProcess(path.join(tmp, 'no-such-program'), [], tmp, big, 10_000, null)).not.toBe(0);
  }, 30_000);

  it.runIf(process.platform === 'win32')('an argument the shell cannot take safely fails with the reason in the log', async () => {
    const log = path.join(tmp, 'log.txt');
    expect(await runProcess(process.execPath, ['-e', 'console.log("hi")'], tmp, null, 10_000, log)).toBe(null);
    expect(await fs.readFile(log, 'utf8')).toMatch(/could not start.*unsafe argument/i);
  });

  it('normal runs still return the exit code and the output', async () => {
    const log = path.join(tmp, 'log.txt');
    expect(await runProcess(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], tmp, 'hello', 10_000, log)).toBe(0);
    expect(await fs.readFile(log, 'utf8')).toBe('hello');
  });
});
