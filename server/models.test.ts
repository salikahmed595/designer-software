import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_MODELS, ROLES, readModels, roleArgs, validateModels, writeModels } from './models';

let tmp: string;
beforeEach(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-models-')); });
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('role models (production/models.json)', () => {
  it('ships the owner’s defaults: creator opus/medium (the 20-minute job); preview, verifier, final review sonnet/medium; drafter sonnet/low', () => {
    expect(ROLES).toEqual(['creator', 'preview', 'concept', 'verifier', 'finalReview', 'drafter', 'refiner']);
    // B1 (2026-12-05): the final concept the designer approves is drawn on the stronger model
    expect(DEFAULT_MODELS.concept).toMatchObject({ model: 'opus', effort: 'high' });
    expect(DEFAULT_MODELS.refiner).toMatchObject({ model: 'sonnet', effort: 'medium' });
    expect(DEFAULT_MODELS.refiner.maxTurns).toBeLessThanOrEqual(10);
    expect(DEFAULT_MODELS.creator).toMatchObject({ model: 'opus', effort: 'medium' });
    for (const r of ['preview', 'verifier', 'finalReview'] as const) expect(DEFAULT_MODELS[r]).toMatchObject({ model: 'sonnet', effort: 'medium' });
    expect(DEFAULT_MODELS.drafter).toMatchObject({ model: 'sonnet', effort: 'low' });
    for (const r of ROLES) expect(DEFAULT_MODELS[r].maxTurns).toBeGreaterThan(0);
  });

  it('turns a role into the CLI flags that exist on this PC (--model, --effort, --max-turns)', () => {
    expect(roleArgs({ model: 'sonnet', effort: 'medium', maxTurns: 30 })).toEqual(['--model', 'sonnet', '--effort', 'medium', '--max-turns', '30']);
  });

  it('accepts aliases and full model names; refuses unknown models, 1M-context names, bad effort and bad turn caps', () => {
    const ok = validateModels({ ...DEFAULT_MODELS, verifier: { model: 'claude-sonnet-5-5', effort: 'high', maxTurns: 12 } });
    expect(ok.ok).toBe(true);
    const bad = (over: unknown) => validateModels({ ...DEFAULT_MODELS, creator: over });
    expect(bad({ model: 'gpt-4', effort: 'high', maxTurns: 10 })).toMatchObject({ ok: false, error: expect.stringMatching(/model/i) });
    // a 1M-context model needs paid usage credits: never
    expect(bad({ model: 'claude-opus-5-5[1m]', effort: 'high', maxTurns: 10 })).toMatchObject({ ok: false });
    expect(bad({ model: 'opus --dangerously-skip-permissions', effort: 'high', maxTurns: 10 })).toMatchObject({ ok: false });
    expect(bad({ model: 'opus', effort: 'turbo', maxTurns: 10 })).toMatchObject({ ok: false, error: expect.stringMatching(/effort/i) });
    expect(bad({ model: 'opus', effort: 'high', maxTurns: 0 })).toMatchObject({ ok: false, error: expect.stringMatching(/turns/i) });
    expect(bad({ model: 'opus', effort: 'high', maxTurns: 10.5 })).toMatchObject({ ok: false });
    expect(validateModels(null)).toMatchObject({ ok: false });
  });

  it('a missing role in the file keeps its default; unknown keys are dropped', () => {
    const r = validateModels({ drafter: { model: 'haiku', effort: 'low', maxTurns: 5 }, evil: { model: 'x' } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.models.drafter.model).toBe('haiku');
    expect(r.models.creator).toEqual(DEFAULT_MODELS.creator);
    expect(Object.keys(r.models)).toEqual([...ROLES]);
  });

  it('reads the file (defaults when there is none; defaults plus the reason when it is broken) and writes it back', async () => {
    const file = path.join(tmp, 'models.json');
    expect(await readModels(file)).toEqual({ models: DEFAULT_MODELS, error: null });
    await fs.writeFile(file, '{ not json');
    expect(await readModels(file)).toEqual({ models: DEFAULT_MODELS, error: expect.stringMatching(/models\.json/) });
    await writeModels(file, { ...DEFAULT_MODELS, preview: { model: 'haiku', effort: 'low', maxTurns: 6 } });
    expect((await readModels(file)).models.preview).toEqual({ model: 'haiku', effort: 'low', maxTurns: 6 });
  });
});
