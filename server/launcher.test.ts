import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLOCKING_ENV_VARS } from './accounts';

/** The desktop launcher (launcher/Lumora.ps1): one click, this computer only, subscription login only. */
const launcher = path.resolve('launcher/Lumora.ps1');
const text = () => readFileSync(launcher, 'utf8');
const check = (env: Record<string, string>) =>
  spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher, '-CheckOnly'], {
    env: { ...process.env, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '', ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
const windows = process.platform === 'win32';

describe('desktop launcher', () => {
  it('refuses on every variable the server refuses on, and checks the Claude login', () => {
    for (const name of BLOCKING_ENV_VARS) expect(text(), name).toContain(`'${name}'`);
    expect(text()).toMatch(/auth status/);
    expect(text()).toMatch(/claude\.ai/);
  });

  it('opens only this computer’s own address', () => {
    expect(text()).toContain("'http://127.0.0.1:5173'");
    expect(text()).not.toMatch(/0\.0\.0\.0|--host/);
  });

  it('never sets, stores or passes a key or token', () => {
    expect(text()).not.toMatch(/\$env:[A-Z_]*(KEY|TOKEN|SECRET)[A-Z_]*\s*=[^=]/i);
    expect(text()).not.toMatch(/SetEnvironmentVariable\(/);
    expect(text()).not.toMatch(/sk-ant|--bare|setup-token/);
  });

  it('the shortcut maker points at the launcher and adds nothing else', () => {
    const maker = readFileSync(path.resolve('launcher/Create-Shortcut.ps1'), 'utf8');
    expect(maker).toContain('Lumora.ps1');
    expect(maker).not.toMatch(/KEY|TOKEN|SECRET/);
  });

  it.runIf(windows)('a key set on this PC stops the launcher, names the variable and never prints its value', () => {
    const r = check({ ANTHROPIC_API_KEY: 'sk-test-DO-NOT-PRINT' });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('ANTHROPIC_API_KEY');
    expect(r.stdout + r.stderr).not.toContain('sk-test-DO-NOT-PRINT');
  });

  it.runIf(windows)('reports whether Photoshop and Illustrator are installed and open (drawing needs them; opening the studio does not)', () => {
    const r = check({});
    // on a PC that is not signed in the check stops earlier; this PC is signed in with the subscription
    if (r.status !== 0) return expect(r.stdout).toMatch(/BLOCKED/);
    expect(r.stdout).toMatch(/Photoshop: (installed|not found)/);
    expect(r.stdout).toMatch(/Illustrator: (installed|not found)/);
  });

  it('looks for the Adobe apps where Creative Cloud installs them, and never blocks on them', () => {
    expect(text()).toMatch(/Adobe Photoshop/);
    expect(text()).toMatch(/Adobe Illustrator/);
    expect(text()).not.toMatch(/Stop-WithMessage[^\n]*(Photoshop|Illustrator)/);
  });

  it.runIf(windows)('a second account token stops it too', () => {
    const r = check({ CLAUDE_CODE_OAUTH_TOKEN: 'tok-DO-NOT-PRINT' });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(r.stdout + r.stderr).not.toContain('tok-DO-NOT-PRINT');
  });
});

// Bug audit of c5a87c3, findings 10 and 11: the launcher's "is it up" check and its pid file.
describe.runIf(windows)('launcher helpers (launcher/LumoraLib.ps1)', () => {
  const lib = path.resolve('launcher/LumoraLib.ps1');
  const ps = (command: string) =>
    spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference='Stop'; . '${lib}'; ${command}`], { encoding: 'utf8', timeout: 60_000 });
  const tmpDir = () => mkdtempSync(path.join(os.tmpdir(), 'lumora-launcher-'));
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  it('10: another program answering 200 on the port is not Lumora; only the health answer counts', async () => {
    const other = createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<html>someone else</html>'); });
    const lumora = createServer((q, r) => {
      if (q.url === '/api/production/health') { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end('{"online":true}'); } else { r.writeHead(200); r.end('<html></html>'); }
    });
    await Promise.all([other, lumora].map((s) => new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))));
    const url = (s: typeof other) => `http://127.0.0.1:${(s.address() as { port: number }).port}`;
    try {
      const [a, b] = await Promise.all([url(other), url(lumora)].map((u) => new Promise<string>((ok) => {
        const c = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `. '${lib}'; Test-LumoraUp -Url '${u}'`]);
        let out = '';
        c.stdout.on('data', (d) => (out += d));
        c.on('close', () => ok(out.trim()));
      })));
      expect(a).toBe('False');
      expect(b).toBe('True');
    } finally {
      other.close();
      lumora.close();
    }
  }, 60_000);

  it('11: a corrupt pid file is removed without an error', () => {
    const dir = tmpDir();
    const pidFile = path.join(dir, 'server.pid');
    writeFileSync(pidFile, 'not a number\u0000\u0001');
    const r = ps(`Stop-LumoraServer -PidFile '${pidFile}'`);
    expect(r.stderr).toBe('');
    expect(r.stdout.trim()).toBe('False');
    expect(existsSync(pidFile)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  it('11: a reused PID that belongs to some other command window is left alone; the studio’s own is stopped', () => {
    const dir = tmpDir();
    const pidFile = path.join(dir, 'server.pid');
    const stranger = spawn('cmd.exe', ['/c', 'ping', '-n', '30', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
    const studio = spawn('cmd.exe', ['/c', 'node', '-e', 'setInterval(Date.now,1000)', String.raw`node_modules\vite\bin\vite.js`], { stdio: 'ignore', windowsHide: true });
    try {
      writeFileSync(pidFile, String(stranger.pid));
      expect(ps(`Stop-LumoraServer -PidFile '${pidFile}'`).stdout.trim()).toBe('False');
      expect(alive(stranger.pid!)).toBe(true);
      writeFileSync(pidFile, String(studio.pid));
      expect(ps(`Stop-LumoraServer -PidFile '${pidFile}'`).stdout.trim()).toBe('True');
      for (let i = 0; i < 50 && alive(studio.pid!); i++) spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 100']);
      expect(alive(studio.pid!)).toBe(false);
    } finally {
      spawnSync('taskkill', ['/pid', String(stranger.pid), '/T', '/F']);
      spawnSync('taskkill', ['/pid', String(studio.pid), '/T', '/F']);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('the launcher uses the helpers (and the fixed address)', () => {
    expect(text()).toMatch(/\. \(Join-Path \$PSScriptRoot 'LumoraLib\.ps1'\)/);
    expect(text()).toMatch(/Test-LumoraUp -Url \$Url/);
    expect(text()).toMatch(/Stop-LumoraServer -PidFile \$PidFile/);
    expect(text()).not.toMatch(/Get-Process -Id \$id|-eq 200 \} catch/);
  });
});
