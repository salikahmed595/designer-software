import { afterEach, describe, expect, it, vi } from 'vitest';
import { appLight, createAppWatch, currentLights, parseTasklist, probeRunningApps, reconnectAdobe, type AdobeLight } from './adobe-live';
import type { AppReadiness, Exec } from './adobe';

const OK = (app: 'photoshop' | 'illustrator'): AppReadiness => ({ app, ok: true, message: 'installed' });

describe('status lights (slice A)', () => {
  it('red when the connector is not ready, amber when the app is not open, green when it is open and answers', () => {
    expect(appLight({ app: 'photoshop', ok: false, message: 'Photoshop 2023 is not installed.' }, false, null)).toEqual({ app: 'photoshop', light: 'red', reason: 'Photoshop 2023 is not installed.' });
    expect(appLight(OK('illustrator'), false, null)).toMatchObject({ light: 'amber', reason: expect.stringMatching(/not open.*Reconnect/) });
    expect(appLight(OK('photoshop'), true, { ok: false, message: 'Photoshop is running but stuck behind a dialog.' })).toMatchObject({ light: 'amber', reason: expect.stringContaining('stuck behind a dialog') });
    expect(appLight(OK('photoshop'), true, { ok: true, message: '' })).toMatchObject({ light: 'green', reason: expect.stringMatching(/open and connected/i) });
    expect(appLight(OK('photoshop'), true, null)).toMatchObject({ light: 'green' });
  });

  it('reads which apps are running from tasklist CSV, ignoring case and other programs', () => {
    const out = '"chrome.exe","1","Console","1","10 K"\r\n"Photoshop.exe","2","Console","1","900 K"\r\n"ILLUSTRATOR.EXE","3","Console","1","9 K"\r\n';
    expect(parseTasklist(out)).toEqual({ photoshop: true, illustrator: true });
    expect(parseTasklist('INFO: No tasks are running which match the specified criteria.')).toEqual({ photoshop: false, illustrator: false });
  });
});

describe('Reconnect (slice A)', () => {
  const tasklist = (ps: boolean, ai: boolean) => `${ps ? '"Photoshop.exe","2","C","1","1 K"\r\n' : ''}${ai ? '"Illustrator.exe","3","C","1","1 K"\r\n' : ''}`;

  it('checks each connector, opens a closed app by asking it for its info, and reports a light per app', async () => {
    const calls: string[] = [];
    let open = { ps: false, ai: true };
    const exec: Exec = async (bin, args) => {
      calls.push([bin, ...args].join(' '));
      if (bin === 'tasklist') return { code: 0, stdout: tasklist(open.ps, open.ai) };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      if (args.join(' ') === '--json app info') {
        if (bin === 'ps.exe') open = { ...open, ps: true };
        return { code: 0, stdout: '{"ok":true,"result":{"app":"x"}}' };
      }
      return { code: 1, stdout: '' };
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:\\'], registered: { photoshop: 'ps.exe', illustrator: 'ai.exe' }, exec });
    expect(r.lights.map((l: AdobeLight) => l.light)).toEqual(['green', 'green']);
    expect(r.ok).toBe(true);
    expect(calls.filter((c) => c === 'ps.exe --json app info')).toHaveLength(1); // closed: opened
    expect(calls.filter((c) => c === 'ai.exe --json app info')).toHaveLength(1); // already open: asked once, so a broken link shows
  });

  it('an app that is open but does not answer is amber, and Adobe jobs are refused with the reason', async () => {
    const exec: Exec = async (bin, args) => {
      if (bin === 'tasklist') return { code: 0, stdout: tasklist(true, true) };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      if (bin === 'ps.exe') return { code: 1, stdout: '{"ok":false,"error":"Server execution failed."}' };
      return { code: 0, stdout: '{"ok":true,"result":{}}' };
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:/'], registered: { photoshop: 'ps.exe', illustrator: 'ai.exe' }, exec });
    expect(r.lights.map((l) => l.light)).toEqual(['amber', 'green']);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('Server execution failed.');
  });

  it('an app that will not open stays amber with the reason; a missing connector is red; the job check says what to fix', async () => {
    const exec: Exec = async (bin, args) => {
      if (bin === 'tasklist') return { code: 0, stdout: '' };
      if (bin === 'where') return { code: 1, stdout: '' };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      if (args.join(' ') === '--json app info') return { code: 1, stdout: '{"ok":false,"error":"Photoshop 2023 did not answer within 3 minutes."}' };
      return { code: 1, stdout: '' };
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:\\'], registered: { photoshop: 'ps.exe' }, exec });
    expect(r.lights[0]).toMatchObject({ app: 'photoshop', light: 'amber', reason: expect.stringContaining('did not answer') });
    expect(r.lights[1]).toMatchObject({ app: 'illustrator', light: 'red', reason: expect.stringContaining('not installed') });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('not installed');
  });
});

describe('app watch: an Adobe app closing mid-job (slice A)', () => {
  afterEach(() => vi.useRealTimers());

  it('reports an app that was open and then closed, once, and only while a job is drawing', async () => {
    vi.useFakeTimers();
    const seq = [{ photoshop: true, illustrator: true }, { photoshop: true, illustrator: true }, { photoshop: false, illustrator: true }, { photoshop: false, illustrator: true }];
    let i = 0;
    let active = true;
    const closed: string[] = [];
    const probes: number[] = [];
    const w = createAppWatch({
      probe: async () => {
        probes.push(i);
        return seq[Math.min(i++, seq.length - 1)];
      },
      active: () => active,
      onClosed: (app) => closed.push(app),
      intervalMs: 1000,
    });
    for (let t = 0; t < 5; t++) await vi.advanceTimersByTimeAsync(1000);
    expect(closed).toEqual(['photoshop']);
    active = false;
    const n = probes.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(probes.length).toBe(n); // idle: no probing
    w.stop();
  });

  it('an app that was never open during the job is not reported as closed', async () => {
    vi.useFakeTimers();
    const closed: string[] = [];
    const w = createAppWatch({ probe: async () => ({ photoshop: false, illustrator: true }), active: () => true, onClosed: (a) => closed.push(a), intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(4000);
    expect(closed).toEqual([]);
    w.stop();
  });
});

describe('Reconnect: an app that will not open blocks Adobe jobs (slice A)', () => {
  it('connectors ready but Photoshop would not open: not ok, and the detail says why and to press Reconnect', async () => {
    const exec: Exec = async (bin, args) => {
      if (bin === 'tasklist') return { code: 0, stdout: '"Illustrator.exe","3","C","1","1 K"' };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      if (args.join(' ') === '--json app info') return { code: null, stdout: '' };
      return { code: 1, stdout: '' };
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:/'], registered: { photoshop: 'ps.exe', illustrator: 'ai.exe' }, exec });
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/Photoshop did not answer in time.*Reconnect/);
    expect(r.lights.map((l) => l.light)).toEqual(['amber', 'green']);
  });

  it('with opening switched off, a closed app is amber but jobs may still start', async () => {
    const exec: Exec = async (bin, args) => {
      if (bin === 'tasklist') return { code: 0, stdout: '' };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      throw new Error(`unexpected ${bin} ${args.join(' ')}`);
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:/'], registered: { photoshop: 'ps.exe', illustrator: 'ai.exe' }, exec, open: false });
    expect(r.ok).toBe(true);
    expect(r.lights.map((l) => l.light)).toEqual(['amber', 'amber']);
  });
});

describe('lights follow the apps running now (slice A, found on this PC)', () => {
  it('a light that was green turns amber once its app is no longer running, and back to green when it is', async () => {
    const exec: Exec = async (bin, args) => {
      if (bin === 'tasklist') return { code: 0, stdout: '"Photoshop.exe","2","C","1","1 K"\r\n"Illustrator.exe","3","C","1","1 K"' };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      return { code: 0, stdout: '{"ok":true,"result":{}}' };
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:/'], registered: { photoshop: 'ps.exe', illustrator: 'ai.exe' }, exec });
    expect(r.lights.map((l) => l.light)).toEqual(['green', 'green']);
    expect(currentLights(r, { photoshop: false, illustrator: true }).map((l) => l.light)).toEqual(['amber', 'green']);
    expect(currentLights(r, { photoshop: true, illustrator: true }).map((l) => l.light)).toEqual(['green', 'green']);
  });

  it('an app that would not open stays amber with its reason until the next Reconnect, even once it is running', async () => {
    const exec: Exec = async (bin, args) => {
      if (bin === 'tasklist') return { code: 0, stdout: '' };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      return { code: 1, stdout: '{"ok":false,"error":"Stuck behind a dialog."}' };
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:/'], registered: { photoshop: 'ps.exe', illustrator: 'ai.exe' }, exec });
    expect(currentLights(r, { photoshop: false, illustrator: false })[0]).toMatchObject({ light: 'amber', reason: expect.stringContaining('Stuck behind a dialog.') });
    expect(currentLights(r, { photoshop: true, illustrator: false })[0]).toMatchObject({ light: 'amber', reason: expect.stringContaining('Stuck behind a dialog.') });
  });
});

describe('Reconnect: a slow cold start (slice A, found on this PC)', () => {
  it('when the first call fails but the app has come up, it asks once more; a second answer makes it green', async () => {
    let infos = 0;
    let up = false;
    const exec: Exec = async (bin, args) => {
      if (bin === 'tasklist') return { code: 0, stdout: [up ? '"Photoshop.exe","2","C","1","1 K"' : '', '"Illustrator.exe","3","C","1","1 K"'].join('\n') };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      if (args.join(' ') === '--json app info') {
        infos++;
        up = true;
        return infos === 1 ? { code: 1, stdout: '{"ok":false,"error":"Server execution failed"}' } : { code: 0, stdout: '{"ok":true,"result":{}}' };
      }
      return { code: 1, stdout: '' };
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:/'], registered: { photoshop: 'ps.exe', illustrator: 'ai.exe' }, exec });
    expect(infos).toBe(2);
    expect(r.ok).toBe(true);
    expect(r.lights.map((l) => l.light)).toEqual(['green', 'green']);
  });

  it('an app that did not stay open is not asked again, and the reason says to open it by hand and press Reconnect', async () => {
    let infos = 0;
    const exec: Exec = async (bin, args) => {
      if (bin === 'tasklist') return { code: 0, stdout: '"Illustrator.exe","3","C","1","1 K"' };
      if (args.join(' ') === '--json app check') return { code: 0, stdout: '{"ok":true,"result":{"ok":true,"message":"installed"}}' };
      if (bin === 'ai.exe') return { code: 0, stdout: '{"ok":true,"result":{}}' };
      if (args.join(' ') === '--json app info') {
        infos++;
        return { code: 1, stdout: '{"ok":false,"error":"Server execution failed."}' };
      }
      return { code: 1, stdout: '' };
    };
    const r = await reconnectAdobe({ claudeBin: 'claude', roots: ['D:/'], registered: { photoshop: 'ps.exe', illustrator: 'ai.exe' }, exec });
    expect(infos).toBe(1);
    expect(r.ok).toBe(false);
    // a startup warning (e.g. Photoshop's "graphics processor is incompatible" check) blocks the connection until it is closed
    expect(r.lights[0]).toMatchObject({ light: 'amber', reason: expect.stringMatching(/Server execution failed\. Open Photoshop yourself, close any startup warning in it \(tick "Do not show again"\), then press Reconnect\./) });
  });
});

describe('app watch probe: a failed or empty tasklist says nothing (found in the first real run)', () => {
  const exec = (code: number | null, stdout: string): Exec => async () => ({ code, stdout, stderr: '' });
  const row = (name: string) => `"${name}","42","Console","1","900,000 K"\r\n`;
  const rows = row('System') + row('Illustrator.exe') + row('Photoshop.exe');
  it('throws when tasklist fails, so the watch does not report the apps closed', async () => {
    await expect(probeRunningApps(exec(1, ''))).rejects.toThrow();
    await expect(probeRunningApps(exec(null, ''))).rejects.toThrow();
  });
  it('throws when tasklist prints no rows', async () => {
    await expect(probeRunningApps(exec(0, '  \r\n'))).rejects.toThrow();
  });
  it('reads a real list', async () => {
    expect((await probeRunningApps(exec(0, rows))).illustrator).toBe(true);
  });
  it('a watch fed by this probe never reports an app closed after one failed tasklist', async () => {
    vi.useFakeTimers();
    const closed: string[] = [];
    let calls = 0;
    const w = createAppWatch({ probe: () => { calls += 1; return probeRunningApps(calls === 2 ? exec(1, '') : exec(0, rows)); }, active: () => true, onClosed: (a) => closed.push(a), intervalMs: 10 });
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(10);
    w.stop();
    vi.useRealTimers();
    expect(calls).toBeGreaterThan(2);
    expect(closed).toEqual([]);
  });
});
