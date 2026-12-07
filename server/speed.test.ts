import { describe, expect, it } from 'vitest';
import { creatorMinutes, speedBlock, speedPlan } from './speed';

describe('speedPlan (the 20-minute job, owner 2026-12-07)', () => {
  it('defaults to a 20-minute job whose drawing runs and overhead fit inside it', () => {
    const s = speedPlan({})!;
    expect(s.totalMinutes).toBe(20);
    expect(s.runsPerPass).toBe(2);
    const drawing = s.pass.comp + s.pass.color + s.pass.lineart;
    expect(drawing + s.thumbnails + s.overhead).toBeLessThanOrEqual(20);
    expect(s.pass.lineart).toBeGreaterThan(s.pass.comp);
  });

  it('scales with LUMORA_JOB_MINUTES and can be switched off', () => {
    expect(speedPlan({ LUMORA_JOB_MINUTES: '40' })!.pass.color).toBeCloseTo(speedPlan({})!.pass.color * 2);
    expect(speedPlan({ LUMORA_JOB_MINUTES: 'off' })).toBeNull();
  });

  it('ignores a value that is not a sensible number of minutes', () => {
    for (const v of ['abc', '0', '-5', '2', '100000']) expect(speedPlan({ LUMORA_JOB_MINUTES: v })!.totalMinutes).toBe(20);
  });

  it('gives a correction run a shorter time box than the first run of its pass', () => {
    const s = speedPlan({})!;
    expect(creatorMinutes(s, 'color', false)).toBe(s.pass.color);
    expect(creatorMinutes(s, 'color', true)).toBeLessThan(s.pass.color);
    expect(creatorMinutes(s, 'done', true)).toBe(s.pass.done);
  });

  it('tells the drawing agent its time box and when the preview must be saved', () => {
    const text = speedBlock(5);
    expect(text).toMatch(/5 minutes/);
    expect(text).toMatch(/preview\.png/);
    expect(text).toMatch(/minute 4/);
  });
});
