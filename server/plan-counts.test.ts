/**
 * C2: the plan's body counts are checked by code against the anatomy pack ranges for the job's style, before any
 * drawing. Code counts; no vision model is asked (research 03: models miss counts on familiar subjects).
 */
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadAnatomyLibrary, type AnatomyLibrary } from './anatomy';
import { checkPlanCounts, fillMissingCounts, planWithCounts } from './plan-counts';
import type { DesignPlan } from '../src/state/plan';
import type { ProductionJob } from '../src/state/production';

const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy')) as AnatomyLibrary;

const job = (styleId: string, styleName: string, brief = 'A streamer girl waving and laughing.'): ProductionJob => ({
  styleId, styleName, skills: [], ratio: 'Auto', canvas: null, brief, templateId: null, templateTitle: 'Emote', madeIn: 'Illustrator', text: '', reference: null, handmade: null, plan: null,
} as unknown as ProductionJob);

const plan = (counts?: DesignPlan['counts'], parts: DesignPlan['parts'] = [
  { name: 'Background', app: 'Illustrator', detail: 'flat' },
  { name: 'Character > Hand', app: 'Illustrator', detail: 'waving' },
  { name: 'Character > Mouth', app: 'Illustrator', detail: 'open laugh' },
]): DesignPlan => ({
  understood: 'u', concept: 'c', composition: '', palette: [{ name: 'a', hex: '#000000' }, { name: 'b', hex: '#FFFFFF' }], typography: '',
  parts, assets: [], assumptions: [], styleNote: null, ...(counts ? { counts } : {}),
});

describe('checkPlanCounts', () => {
  it('passes correct anime counts and correct stylised chibi counts (4 fingers is fine for chibi)', () => {
    const anime = checkPlanCounts(plan([{ part: 'Character > Hand', fingersPerHand: 5 }, { part: 'Character > Mouth', upperTeeth: 1, lowerTeeth: 0, tongueWidthPctOfMouth: 45 }]), job('anime-cel', 'Anime'), lib);
    expect(anime).toMatchObject({ ok: true });
    const chibi = checkPlanCounts(plan([{ part: 'Character > Hand', fingersPerHand: 4 }, { part: 'Character > Mouth', upperTeeth: 1, lowerTeeth: 1, tongueWidthPctOfMouth: 40 }]), job('chibi', 'Chibi / Super Deformed'), lib);
    expect(chibi).toMatchObject({ ok: true });
  });

  it('refuses six fingers with a plain message naming the part, the number and the allowed range', () => {
    const r = checkPlanCounts(plan([{ part: 'Character > Hand', fingersPerHand: 6 }, { part: 'Character > Mouth', upperTeeth: 1, lowerTeeth: 1, tongueWidthPctOfMouth: 40 }]), job('chibi', 'Chibi / Super Deformed'), lib);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/Character > Hand/);
      expect(r.error).toMatch(/6 fingers per hand/);
      expect(r.error).toMatch(/4 to 5/);
      expect(r.error).toMatch(/before any drawing/i);
    }
  });

  it('refuses 4 fingers for anime (the style range is exactly 5)', () => {
    const r = checkPlanCounts(plan([{ part: 'Character > Hand', fingersPerHand: 4 }, { part: 'Character > Mouth', upperTeeth: 1, lowerTeeth: 1, tongueWidthPctOfMouth: 40 }]), job('anime-cel', 'Anime'), lib);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/exactly 5/);
  });

  it('refuses wrong teeth (a row of 8 in a chibi mouth) and a tongue wider than the mouth allows', () => {
    const r = checkPlanCounts(plan([{ part: 'Character > Hand', fingersPerHand: 5 }, { part: 'Character > Mouth', upperTeeth: 8, lowerTeeth: 1, tongueWidthPctOfMouth: 90 }]), job('chibi', 'Chibi'), lib);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems.map((p) => p.key).sort()).toEqual(['tongueWidthPctOfMouth', 'upperTeeth']);
      expect(r.error).toMatch(/8 upper teeth/);
    }
  });

  it('refuses a plan that leaves out the counts of a part that needs them, and says what to add', () => {
    const r = checkPlanCounts(plan(), job('chibi', 'Chibi'), lib);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems.every((p) => p.kind === 'missing')).toBe(true);
      expect(r.error).toMatch(/"counts"/);
      expect(r.error).toMatch(/fingers per hand/);
    }
  });

  it('refuses half fingers', () => {
    const r = checkPlanCounts(plan([{ part: 'Character > Hand', fingersPerHand: 4.5 }, { part: 'Character > Mouth', upperTeeth: 1, lowerTeeth: 1, tongueWidthPctOfMouth: 40 }]), job('chibi', 'Chibi'), lib);
    expect(r.ok).toBe(false);
  });

  it('refuses wrong legs once a pack has leg counts (packs from other threads may add them later)', () => {
    const legsLib: AnatomyLibrary = {
      ...lib,
      packs: { ...lib.packs, 'legs-weight-balance': { ...lib.packs['legs-weight-balance'], counts: { base: { legs: { min: 2, max: 2 } }, byStyle: {}, notes: [] } } },
    };
    const parts = [{ name: 'Character > Legs', app: 'Illustrator' as const, detail: 'standing' }];
    expect(checkPlanCounts(plan([{ part: 'Character > Legs', legs: 3 }], parts), job('cartoon', 'Cartoon'), legsLib).ok).toBe(false);
    expect(checkPlanCounts(plan([{ part: 'Character > Legs', legs: 2 }], parts), job('cartoon', 'Cartoon'), legsLib).ok).toBe(true);
    // the committed library now has leg counts (legs 2), so a three-legged plan is refused there too
    expect(checkPlanCounts(plan([{ part: 'Character > Legs', legs: 3 }], parts), job('cartoon', 'Cartoon'), lib).ok).toBe(false);
  });

  it('does not hold an animal to human ranges (a dragon claw has no human finger count) and passes when there is no library', () => {
    const parts = [{ name: 'Dragon > Claw', app: 'Illustrator' as const, detail: 'three talons' }];
    expect(checkPlanCounts(plan([{ part: 'Dragon > Claw', fingersPerHand: 3 }], parts), job('cartoon', 'Cartoon', 'A dragon'), lib).ok).toBe(true);
    expect(checkPlanCounts(plan([{ part: 'Character > Hand', fingersPerHand: 6 }]), job('chibi', 'Chibi'), null).ok).toBe(true);
  });

  it('matches the part name loosely (case and spaces) and parts with no anatomy need no counts', () => {
    const parts = [{ name: 'Title', app: 'Illustrator' as const, detail: 'ABOUT ME' }, { name: 'Background', app: 'Illustrator' as const, detail: '' }];
    expect(checkPlanCounts(plan(undefined, parts), job('chibi', 'Chibi'), lib).ok).toBe(true);
    const r = checkPlanCounts(plan([{ part: 'character  >  hand', fingersPerHand: 5 }], [{ name: 'Character > Hand', app: 'Illustrator', detail: '' }]), job('chibi', 'Chibi'), lib);
    expect(r.ok).toBe(true);
  });
});

describe('planWithCounts: a refused plan goes back to the planner with the reason', () => {
  const six = plan([{ part: 'Character > Hand', fingersPerHand: 6 }, { part: 'Character > Mouth', upperTeeth: 1, lowerTeeth: 1, tongueWidthPctOfMouth: 40 }]);
  const five = plan([{ part: 'Character > Hand', fingersPerHand: 5 }, { part: 'Character > Mouth', upperTeeth: 1, lowerTeeth: 1, tongueWidthPctOfMouth: 40 }]);

  it('retries with the refusal as the note and the refused plan as the previous plan, then returns the fixed plan', async () => {
    const make = vi.fn().mockResolvedValueOnce({ ok: true, plan: six }).mockResolvedValueOnce({ ok: true, plan: five });
    const r = await planWithCounts(make, job('chibi', 'Chibi'), 'Make it warmer', null, lib);
    expect(r).toEqual({ ok: true, plan: five });
    expect(make).toHaveBeenCalledTimes(2);
    const [note, previous] = make.mock.calls[1];
    expect(note).toMatch(/6 fingers per hand/);
    expect(note).toMatch(/Make it warmer/);
    expect(previous).toEqual(six);
  });

  it('gives up after the retries with the plain message (nothing is drawn)', async () => {
    const make = vi.fn().mockResolvedValue({ ok: true, plan: six });
    const r = await planWithCounts(make, job('chibi', 'Chibi'), null, null, lib, { retries: 2 });
    expect(make).toHaveBeenCalledTimes(3);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/6 fingers per hand/);
  });

  it('passes a planner failure through unchanged', async () => {
    const make = vi.fn().mockResolvedValue({ ok: false, error: 'Claude did not answer. Try again.' });
    expect(await planWithCounts(make, job('chibi', 'Chibi'), null, null, lib)).toEqual({ ok: false, error: 'Claude did not answer. Try again.' });
  });

  it('demo plans (no model) get missing counts filled from the style range; wrong stated counts are still refused', async () => {
    const filled = fillMissingCounts(plan(), job('chibi', 'Chibi'), lib);
    expect(checkPlanCounts(filled, job('chibi', 'Chibi'), lib).ok).toBe(true);
    const make = vi.fn().mockResolvedValue({ ok: true, plan: plan() });
    expect((await planWithCounts(make, job('chibi', 'Chibi'), null, null, lib, { fillMissing: true })).ok).toBe(true);
    const bad = vi.fn().mockResolvedValue({ ok: true, plan: six });
    expect((await planWithCounts(bad, job('chibi', 'Chibi'), null, null, lib, { fillMissing: true, retries: 0 })).ok).toBe(false);
  });
});
