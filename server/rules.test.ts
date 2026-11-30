import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_RULES_CHARS, readStudioRules, rulesBlock } from './rules';

let tmp: string;
beforeEach(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-rules-')); });
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('the studio rules file (rules.md)', () => {
  it('reads the file as text, trimmed', async () => {
    const f = path.join(tmp, 'rules.md');
    await fs.writeFile(f, '\n# Rules\n- No glow\n\n');
    expect(await readStudioRules(f)).toBe('# Rules\n- No glow');
  });

  it('is null when the file is missing or empty, so a job says there are no studio rules', async () => {
    expect(await readStudioRules(path.join(tmp, 'nope.md'))).toBeNull();
    const f = path.join(tmp, 'empty.md');
    await fs.writeFile(f, '   \n');
    expect(await readStudioRules(f)).toBeNull();
  });

  it('removes control characters and caps the length', async () => {
    const f = path.join(tmp, 'rules.md');
    await fs.writeFile(f, `a\u0000b\u0007c\n${'x'.repeat(MAX_RULES_CHARS + 500)}`);
    const r = (await readStudioRules(f))!;
    expect(r.startsWith('a b c\n')).toBe(true);
    expect(r.length).toBeLessThanOrEqual(MAX_RULES_CHARS);
  });

  it('rulesBlock gives agents the rules, or says plainly there are none', () => {
    expect(rulesBlock('- No glow')).toMatch(/Studio rules \(rules\.md\)[\s\S]*- No glow/);
    expect(rulesBlock(null)).toMatch(/no studio rules file/i);
  });
});
