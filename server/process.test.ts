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

// Slice C: a live run keeps stdin open (claude -p --input-format stream-json); the server can send messages mid-run.
describe('runProcess live channel', () => {
  // a stand-in for claude: echoes each stdin line back (like --replay-user-messages) and ends with a result after the 2nd
  const FAKE = `const rl=require('readline').createInterface({input:process.stdin});let n=0;console.log(JSON.stringify({type:'system',subtype:'init',session_id:'s-1'}));rl.on('line',(l)=>{n++;const m=JSON.parse(l);console.log(JSON.stringify({type:'user',isReplay:true,message:m.message}));if(n===2)console.log(JSON.stringify({type:'result',subtype:'success'}))});rl.on('close',()=>process.exit(0))`;

  it('sends the prompt as a stream-json message, delivers a message mid-run, and ends stdin on the result', async () => {
    const lines: string[] = [];
    let write: ((text: string) => boolean) | null = null;
    const live = {
      onLine: (l: string) => {
        lines.push(l);
        if (lines.length === 2 && write) write('guide me');
      },
      attach: (w: ((text: string) => boolean) | null) => { write = w; },
    };
    const log = path.join(tmp, 'log.txt');
    const code = await runProcess(process.execPath, ['-e', FAKE], tmp, 'first prompt', 20_000, log, undefined, undefined, live);
    expect(code).toBe(0);
    const texts = lines.map((l) => JSON.parse(l)).filter((e) => e.type === 'user').map((e) => e.message.content[0].text);
    expect(texts).toEqual(['first prompt', 'guide me']);
    expect(write).toBeNull(); // detached after the run
    expect(await fs.readFile(log, 'utf8')).toMatch(/"type":"result"/);
  }, 30_000);

  // Found in the real slice C run (claude 2.1.330): "type" is not the first key of the result line.
  it('ends stdin on a result line whatever the key order', async () => {
    const script = `const rl=require('readline').createInterface({input:process.stdin});rl.on('line',()=>console.log(JSON.stringify({ttft_ms:5,uuid:'u',type:'result',subtype:'success'})));rl.on('close',()=>process.exit(0))`;
    const code = await runProcess(process.execPath, ['-e', script], tmp, 'go', 8_000, null, undefined, undefined, { onLine: () => undefined, attach: () => undefined });
    expect(code).toBe(0); // null would mean it hung until the timeout
  }, 15_000);
});
