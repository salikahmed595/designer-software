import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { illustratorCliFor, structureChecker } from './structure';

/** The structure check runs the Illustrator connector's CLI: `--json doc structure --path <artwork.ai>`. */
const node = (script: string) => ({ command: process.execPath, args: ['-e', script, '--'] });

describe('the structure checker (Illustrator connector CLI)', () => {
  it('passes the file to the CLI and returns its report', async () => {
    const check = structureChecker(node(`
      const report = { document: 'artwork.ai', compoundPaths: 1, clipping: 0, layers: ['Artwork'], groups: ['Character'], generic: [] };
      console.log('noise before the json');
      console.log(JSON.stringify({ ok: true, result: report }));
    `));
    const r = await check({ file: 'D:\\jobs\\x\\production\\output\\artwork.ai', jobId: 'x' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.report).toEqual({ document: 'artwork.ai', compoundPaths: 1, clipping: 0, layers: ['Artwork'], groups: ['Character'], generic: [] });
  });

  it('sends the documented arguments', async () => {
    const check = structureChecker(node(`console.log(JSON.stringify({ ok: true, result: { compoundPaths: 0, clipping: 0, layers: process.argv.slice(1), groups: [], generic: [] } }))`));
    const r = await check({ file: 'C:\\a\\artwork.ai', jobId: 'x' });
    expect(r.ok && r.report.layers).toEqual(['--json', 'doc', 'structure', '--path', 'C:\\a\\artwork.ai']);
  });

  it('reports the connector error, a malformed reply, a crash or a missing CLI as "could not run" — never as clean', async () => {
    const err = await structureChecker(node(`console.log(JSON.stringify({ ok: false, error: 'No such command "structure".' })); process.exit(1)`))({ file: 'f.ai', jobId: 'x' });
    expect(err).toEqual({ ok: false, error: expect.stringMatching(/No such command/) });
    const bad = await structureChecker(node(`console.log(JSON.stringify({ ok: true, result: { compoundPaths: 'zero', groups: [1] } }))`))({ file: 'f.ai', jobId: 'x' });
    expect(bad).toEqual({ ok: false, error: expect.stringMatching(/unexpected reply/i) });
    const crash = await structureChecker(node(`process.exit(3)`))({ file: 'f.ai', jobId: 'x' });
    expect(crash.ok).toBe(false);
    const missing = await structureChecker({ command: 'D:\\does-not-exist\\cli.exe', args: [] })({ file: 'f.ai', jobId: 'x' });
    expect(missing.ok).toBe(false);
  });

  it('finds the CLI: LUMORA_ILLUSTRATOR_CLI first, else the registered illustrator MCP server', () => {
    const cfg = JSON.stringify({ mcpServers: { illustrator: { command: 'C:\\x\\cli-anything-illustrator.exe', args: ['mcp'] } } });
    expect(illustratorCliFor({ LUMORA_ILLUSTRATOR_CLI: 'D:\\y\\cli.exe' }, cfg)).toBe('D:\\y\\cli.exe');
    expect(illustratorCliFor({}, cfg)).toBe('C:\\x\\cli-anything-illustrator.exe');
    expect(illustratorCliFor({}, '')).toBeNull();
  });
});

// Real boundary: set LUMORA_ILLUSTRATOR_CLI (the repo connector's cli-anything-illustrator.exe) and STRUCTURE_FILE
// (an .ai with one compound path and a clipping group, e.g. the connector's e2e-structure.ai) to run it against Illustrator.
describe.runIf(process.env.LUMORA_ILLUSTRATOR_CLI && process.env.STRUCTURE_FILE)('the structure checker against the real Illustrator', () => {
  it('reads the compound path and the clipping mask from a saved .ai', async () => {
    const r = await structureChecker({ command: process.env.LUMORA_ILLUSTRATOR_CLI! })({ file: process.env.STRUCTURE_FILE!, jobId: 'real' });
    expect(r).toMatchObject({ ok: true, report: { compoundPaths: 1, groups: expect.arrayContaining(['Character']) } });
    expect(r.ok && r.report.clipping).toBeGreaterThanOrEqual(1);
  }, 180_000);
});

// Bug audit of c5a87c3, finding 12: a .cmd/.bat connector cannot be started without a shell (Node refuses with EINVAL).
describe.runIf(process.platform === 'win32')('structure check with a .cmd connector', () => {
  it('says plainly that it needs the .exe instead of a vague spawn error', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-shim-'));
    const shim = path.join(dir, 'connector.cmd');
    await fs.writeFile(shim, '@echo {"ok":true}\r\n');
    try {
      const r = await structureChecker({ command: shim })({ file: path.join(dir, 'artwork.ai'), jobId: 'abc' });
      expect(r).toEqual({ ok: false, error: expect.stringMatching(/\.cmd.*cannot be started.*\.exe/i) });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
