/** E6 run map, the pure part: [STEP] / [UNSURE] tags in the agent's output → the live step list, drift, pins. */
import { describe, expect, it } from 'vitest';
import {
  applyLive, editRemainingSteps, emptyLive, readLiveLine, runMapSummary, startMap, stepKey, type LiveState,
} from './studio-live';

const say = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const feed = (s: LiveState, text: string, at: number) => readLiveLine(say(text)).reduce((acc, e) => applyLive(acc, e, at), s);
const PLAN = [
  '[STEP PLAN 1/3 background comp] Background shapes',
  '[STEP PLAN 2/3 fox comp] Fox body blocks',
  '[STEP PLAN 3/3 fox-mouth comp] Mouth and teeth',
].join('\n');
const base = () => ({ ...emptyLive(), runMap: startMap(['background', 'fox', 'fox-mouth'], ['comp']) });

describe('run map tags', () => {
  it('parses the plan, the step being drawn and its end, and keeps tag lines out of "Says"', () => {
    let s = feed(base(), PLAN, 1000);
    expect(s.runMap!.steps.map((x) => [x.n, x.asset, x.stage, x.status])).toEqual([[1, 'background', 'comp', 'planned'], [2, 'fox', 'comp', 'planned'], [3, 'fox-mouth', 'comp', 'planned']]);
    expect(s.actions).toEqual([]); // a message of tags only is not shown as "Says"
    s = feed(s, '[STEP 1/3 background comp] Background shapes\nStarting with the sky.', 2000);
    expect(s.runMap!.steps[0]).toMatchObject({ status: 'now', startedAt: 2000 });
    expect(s.actions.at(-1)!.text).toBe('Says: Starting with the sky.');
    s = feed(s, '[STEP 1/3 DONE] Sky and hill blocked in', 62_000);
    expect(s.runMap!.steps[0]).toMatchObject({ status: 'done', doneAt: 62_000, summary: 'Sky and hill blocked in' });
    expect(s.runMap!.drift).toBeNull();
  });

  it('now, the next stop and a time range from the steps done so far', () => {
    let s = feed(base(), PLAN, 0);
    expect(runMapSummary(s.runMap!, [], 0)).toMatchObject({ now: null, estimate: null, remaining: 3, nextStop: { kind: 'gate', step: { n: 3 } } });
    s = feed(s, '[STEP 1/3 background comp] x', 0);
    s = feed(s, '[STEP 1/3 DONE]', 60_000);
    s = feed(s, '[STEP 2/3 fox comp] x', 60_000);
    const sum = runMapSummary(s.runMap!, [stepKey('fox', 'comp')], 70_000);
    expect(sum.now).toMatchObject({ n: 2, asset: 'fox' });
    expect(sum.nextStop).toMatchObject({ kind: 'breakpoint', step: { n: 2 } });
    expect(sum.remaining).toBe(2);
    expect(sum.estimate).toEqual({ minMs: 60_000 * 2 - 10_000, maxMs: 60_000 * 2 - 10_000 });
    s = feed(s, '[STEP 2/3 DONE]', 180_000);
    const later = runMapSummary(s.runMap!, [], 180_000);
    expect(later.estimate).toEqual({ minMs: 60_000, maxMs: 120_000 }); // one step left: fastest and slowest done step
  });

  it('"plan drifted" when the agent works on a step that is not in its list, or on another part than planned', () => {
    let s = feed(base(), PLAN, 0);
    s = feed(s, '[STEP 2/3 background comp] x', 1);
    expect(s.runMap!.drift).toMatch(/Step 2.*fox.*background/);
    s = feed(s, PLAN, 2); // a new plan clears it
    expect(s.runMap!.drift).toBeNull();
    s = feed(s, '[STEP 5/3 fox comp] x', 3);
    expect(s.runMap!.drift).toMatch(/Step 5 is not in the plan/);
    s = feed(base(), '[STEP PLAN 1/1 dragon comp] x', 0);
    expect(s.runMap!.drift).toMatch(/dragon.*not a part of this job/);
    s = feed(base(), '[STEP 1/1 fox comp] x', 0);
    expect(s.runMap!.drift).toMatch(/before posting a step plan/);
    s = feed(base(), '[STEP PLAN 1/1 fox line_art] x', 0);
    expect(s.runMap!.drift).toMatch(/line_art.*not drawn in this pass/);
  });

  it('a re-posted plan replaces only the steps not started yet', () => {
    let s = feed(base(), PLAN, 0);
    s = feed(s, '[STEP 1/3 background comp] x', 1);
    s = feed(s, '[STEP PLAN 1/2 fox comp] changed\n[STEP PLAN 2/2 fox-mouth comp] Mouth first', 2);
    expect(s.runMap!.steps.map((x) => [x.n, x.asset, x.status])).toEqual([[1, 'background', 'now'], [2, 'fox-mouth', 'planned']]);
  });

  it('unsure flags become pins and never stop anything', () => {
    let s = feed(base(), PLAN, 0);
    s = feed(s, '[STEP 2/3 fox comp] x', 1);
    s = feed(s, '[UNSURE fox low] Left hand may read as 6 fingers at 28 px\n[UNSURE - med] Background a bit busy', 5);
    expect(s.runMap!.flags).toEqual([
      { at: 5, asset: 'fox', confidence: 'low', worry: 'Left hand may read as 6 fingers at 28 px', step: 2 },
      { at: 5, asset: null, confidence: 'med', worry: 'Background a bit busy', step: 2 },
    ]);
    expect(s.finished).toBe(false);
    for (let i = 0; i < 30; i++) s = feed(s, `[UNSURE fox low] worry ${i}`, i);
    expect(s.runMap!.flags.length).toBe(12);
  });

  it('tags from an old server state without a run map are still read', () => {
    const s = feed(emptyLive(), PLAN, 0);
    expect(s.runMap!.steps).toHaveLength(3);
    expect(s.runMap!.drift).toBeNull(); // parts unknown: nothing to check against
  });
});

describe('editing the steps not started yet', () => {
  it('becomes one guidance message that renumbers after the started steps', () => {
    let s = feed(base(), PLAN, 0);
    s = feed(s, '[STEP 1/3 background comp] x', 1);
    const r = editRemainingSteps(s.runMap!, [{ asset: 'fox-mouth', stage: 'comp', label: 'Mouth first' }, { asset: 'fox', stage: 'comp', label: 'Fox body' }]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.text).toMatch(/steps you have not started/);
    expect(r.text).toContain('2/3 fox-mouth comp — Mouth first');
    expect(r.text).toContain('3/3 fox comp — Fox body');
    expect(r.text).toMatch(/\[STEP PLAN n\/N asset stage\]/);
    expect(r.text.length).toBeLessThanOrEqual(1000);
  });

  it('refuses unknown parts, stages of another pass and empty labels', () => {
    const m = feed(base(), PLAN, 0).runMap!;
    expect(editRemainingSteps(m, [{ asset: 'dragon', stage: 'comp', label: 'x y' }])).toMatchObject({ ok: false, error: /dragon/ });
    expect(editRemainingSteps(m, [{ asset: 'fox', stage: 'color', label: 'x y' }])).toMatchObject({ ok: false, error: /color/ });
    expect(editRemainingSteps(m, [{ asset: 'fox', stage: 'comp', label: ' ' }])).toMatchObject({ ok: false, error: /name/ });
    expect(editRemainingSteps(m, Array.from({ length: 31 }, () => ({ asset: 'fox', stage: 'comp', label: 'x' })))).toMatchObject({ ok: false });
  });
});
