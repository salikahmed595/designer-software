/**
 * C3 part checks (pure rules): the agent's own named shapes of a risky part are counted and measured by code —
 * fingers and toes per hand/foot against the plan, fingers not fused, teeth mirrored, eye sizes matched, legs counted.
 */
import { describe, expect, it } from 'vitest';
import { CROP_QUESTIONS, checkLineText, checkPartShapes, cropKind, parseShapes, type ShapeBox } from './part-checks';

const box = (name: string, x: number, y: number, w: number, h: number): ShapeBox => ({ name, bounds: [x, y, w, h] });
/** n separate fingers side by side on one hand */
const hand = (owner: string, n: number, x0 = 0): ShapeBox[] =>
  Array.from({ length: n }, (_, i) => box(`${owner}/finger-${i + 1}`, x0 + i * 12, 0, 10, 40));

describe('parseShapes (the stage report field is untrusted)', () => {
  it('keeps well-formed shapes and drops the field when anything is malformed', () => {
    expect(parseShapes([{ name: 'hand-L/finger-1', bounds: [0, 0, 10, 40] }])).toEqual([box('hand-L/finger-1', 0, 0, 10, 40)]);
    expect(parseShapes(undefined)).toBeNull();
    expect(parseShapes('shapes')).toBeNull();
    expect(parseShapes([{ name: 'x', bounds: [0, 0, 10] }])).toBeNull();
    expect(parseShapes([{ name: 'x', bounds: [0, 0, -1, 4] }])).toBeNull();
    expect(parseShapes([{ name: 7, bounds: [0, 0, 1, 1] }])).toBeNull();
  });
  it('caps the list and the name length', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ name: `n${i}`.padEnd(400, 'x'), bounds: [0, 0, 1, 1] }));
    const out = parseShapes(many)!;
    expect(out.length).toBe(2000);
    expect(out[0].name.length).toBe(200);
  });
});

describe('checkPartShapes: fingers and toes', () => {
  it('six fingers on a hand when the plan says five fails with the count', () => {
    const r = checkPartShapes(hand('hand-L', 6), { part: 'Fox paw', fingersPerHand: 5 });
    expect(r.status).toBe('fail');
    expect(r.problems.join(' ')).toMatch(/hand-L.*6 fingers.*plan says 5/i);
  });
  it('five separate fingers (thumb included) per hand pass; four pass when the plan says four', () => {
    const five = [...hand('hand-L', 4), box('hand-L/thumb', 60, 20, 10, 25), ...hand('hand-R', 4, 200), box('hand-R/thumb', 260, 20, 10, 25)];
    expect(checkPartShapes(five, { part: 'Hands', fingersPerHand: 5 })).toMatchObject({ status: 'ok', problems: [] });
    expect(checkPartShapes(hand('paw', 4), { part: 'Paw', fingersPerHand: 4 }).status).toBe('ok');
  });
  it('sub-shapes of one finger (nail, shine) count as that one finger', () => {
    const shapes = [box('hand-L/fingers', 0, 0, 60, 40), ...hand('hand-L', 5), box('hand-L/finger-1/nail', 2, 0, 6, 6), box('hand-L/finger-1/shine', 3, 10, 2, 8)];
    expect(checkPartShapes(shapes, { part: 'Hand', fingersPerHand: 5 }).status).toBe('ok');
  });
  it('two fingers drawn on top of each other are reported as fused', () => {
    const shapes = [...hand('hand-L', 4), box('hand-L/finger-5', 37, 1, 10, 39)];
    const r = checkPartShapes(shapes, { part: 'Hand', fingersPerHand: 5 });
    expect(r.status).toBe('fail');
    expect(r.problems.join(' ')).toMatch(/finger-4.*finger-5.*(fused|overlap)/i);
  });
  it('toes per foot against the plan', () => {
    const feet = [0, 1, 2].map((i) => box(`foot-L/toe-${i + 1}`, i * 12, 0, 10, 10));
    expect(checkPartShapes(feet, { part: 'Foot', toesPerFoot: 4 }).problems.join(' ')).toMatch(/foot-L.*3 toes.*plan says 4/i);
    expect(checkPartShapes(feet, { part: 'Foot', toesPerFoot: 3 }).status).toBe('ok');
  });
});

describe('checkPartShapes: teeth, eyes, legs', () => {
  const mirrored = [
    box('mouth', 0, 0, 100, 40),
    box('teeth-upper/tooth-1', 10, 0, 10, 12), box('teeth-upper/tooth-2', 30, 0, 12, 12), box('teeth-upper/tooth-3', 58, 0, 12, 12), box('teeth-upper/tooth-4', 80, 0, 10, 12),
    box('teeth-lower/tooth-1', 44, 30, 12, 10),
  ];
  it('mirrored teeth (and one centred tooth) pass; the plan counts per row are checked', () => {
    expect(checkPartShapes(mirrored, { part: 'Mouth', upperTeeth: 4, lowerTeeth: 1 })).toMatchObject({ status: 'ok' });
    expect(checkPartShapes(mirrored, { part: 'Mouth', upperTeeth: 6 }).problems.join(' ')).toMatch(/4 upper teeth.*plan says 6/i);
  });
  it('a tooth with no partner on the other side fails "teeth mirrored"', () => {
    const lopsided = mirrored.map((s) => (s.name === 'teeth-upper/tooth-4' ? box(s.name, 66, 0, 10, 12) : s));
    const r = checkPartShapes(lopsided, null);
    expect(r.status).toBe('fail');
    expect(r.problems.join(' ')).toMatch(/not mirrored/i);
  });
  it('eyes of very different height fail; a narrower far eye (3/4 view) passes', () => {
    expect(checkPartShapes([box('eye-L', 0, 0, 20, 30), box('eye-R', 50, 0, 20, 20)], { part: 'Face', eyes: 2 }).problems.join(' ')).toMatch(/eye.*size/i);
    expect(checkPartShapes([box('eye-L', 0, 0, 20, 30), box('eye-R', 50, 0, 12, 29), box('eye-R/pupil', 52, 10, 6, 6), box('eyebrow-L', 0, -10, 20, 4)], { part: 'Face', eyes: 2 }).status).toBe('ok');
    expect(checkPartShapes([box('eye-L', 0, 0, 20, 30)], { part: 'Face', eyes: 2 }).problems.join(' ')).toMatch(/1 eye.*plan says 2/i);
  });
  it('legs are counted over the whole part', () => {
    const legs = ['front-L', 'front-R', 'back-L', 'back-R', 'mid'].map((k, i) => box(`body/leg-${k}`, i * 30, 50, 20, 40));
    expect(checkPartShapes(legs, { part: 'Dragon', legs: 4 }).problems.join(' ')).toMatch(/5 legs.*plan says 4/i);
    expect(checkPartShapes(legs.slice(0, 4), { part: 'Dragon', legs: 4 }).status).toBe('ok');
  });
  it('counted but never compared with a plan number is "not checked", never "ok" (the counts stay for display)', () => {
    const seven = hand('hand-L', 7);
    const none = checkPartShapes(seven, null);
    expect(none.status).toBe('not_checked');
    expect(none.counted).toEqual(['hand-L: 7 fingers']);
    expect(checkPartShapes(seven, { part: 'Hand' }).status).toBe('not_checked');
    expect(checkPartShapes(seven, { part: 'Hand', fingersPerHand: 5 }).status).toBe('fail');
    expect(checkPartShapes(seven, { part: 'Hand', fingersPerHand: 7 }).status).toBe('ok');
    // a plan number for another kind does not make these fingers "compared"
    expect(checkPartShapes(seven, { part: 'Hand', legs: 2 }).status).toBe('not_checked');
    expect(checkLineText('Paw', 'Line art', none)).toMatch(/not checked.*hand-L: 7 fingers counted.*plan gives no number/i);
    expect(checkLineText('Paw', 'Line art', none)).not.toMatch(/counts OK/);
  });

  it('no recognisable shapes: not checked, never "ok"', () => {
    expect(checkPartShapes([box('body', 0, 0, 10, 10)], { part: 'X', fingersPerHand: 5 }).status).toBe('not_checked');
    expect(checkPartShapes([], null).status).toBe('not_checked');
  });
});

describe('the reviewer crops: one yes/no question per check, no subject names', () => {
  it('a risky part maps to a plain noun and short yes/no questions', () => {
    expect(cropKind({ name: 'Fox paw', detail: '' })).toBe('hands');
    expect(cropKind({ name: 'Background', detail: '' })).toBeNull();
    for (const qs of Object.values(CROP_QUESTIONS)) {
      expect(qs.questions.length).toBeGreaterThan(1);
      for (const q of qs.questions) expect(q).toMatch(/\?$/);
      expect(qs.noun).not.toMatch(/fox|dragon/i);
    }
  });
});
