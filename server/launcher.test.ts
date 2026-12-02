import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
