import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCapture, readCaptureLine } from './capture';

const fakeLoop = (lines: string[]) => () =>
  spawn(process.execPath, ['-e', `for (const l of ${JSON.stringify(lines)}) console.log(l); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'ignore'] });

const waitFor = async (f: () => boolean) => {
  for (let i = 0; i < 300 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};

describe('live window capture', () => {
  it('reads the status lines of the capture loop and ignores anything else', () => {
    expect(readCaptureLine('{"state":"ok","app":"Illustrator","title":"fox.ai","width":10,"height":10}', 5)).toEqual({ state: 'ok', app: 'Illustrator', title: 'fox.ai', at: 5 });
    expect(readCaptureLine('{"state":"minimized","app":"Photoshop"}', 6)).toMatchObject({ state: 'minimized', app: 'Photoshop' });
    expect(readCaptureLine('{"state":"hacked"}', 1)).toBeNull();
    expect(readCaptureLine('WARNING: something', 1)).toBeNull();
  });

  it('starts one loop per app when someone looks, reports the window state, and stops when nobody looks', async () => {
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'lumora-cap-'));
    let started = 0;
    const cap = createCapture({
      outDir,
      idleMs: 150,
      start: (names, out) => {
        started++;
        expect(names).toEqual(['Illustrator']);
        expect(out).toBe(path.join(outDir, 'illustrator.jpg'));
        return fakeLoop(['noise', '{"state":"minimized","app":"Illustrator"}'])();
      },
    });
    expect(cap.look('Notepad')).toBeNull(); // only the drawing apps
    expect(cap.look('Illustrator')!.status.state).toBe('starting');
    await waitFor(() => cap.look('Illustrator')!.status.state === 'minimized');
    expect(started).toBe(1); // reused, not started again
    await waitFor(() => cap.running().length === 0);
  });
});
