import { describe, expect, it } from 'vitest';
import { COUNT_KEYS, PLAN_COUNTS_PROMPT, parsePackCounts, parsePlanCounts, planCountsField, rangesFor, styleKeyFor } from './plan-counts';
import { buildPlanPrompt, parsePlan } from './plan';
import type { ProductionJob } from './production';

const pack = {
  base: { fingersPerHand: { min: 4, max: 5 } },
  byStyle: { anime: { fingersPerHand: { min: 5, max: 5 } }, chibi: { fingersPerHand: { min: 4, max: 5 } }, 'semi-real': { fingersPerHand: { min: 5, max: 5 } } },
  notes: ['thumb counts'],
  source: 'rules/anatomy/hands.md',
};

describe('parsePlanCounts (untrusted: from the model or the browser)', () => {
  it('keeps a part name and only the known count keys with numbers', () => {
    expect(parsePlanCounts([{ part: ' Hands ', fingersPerHand: 5, wings: 2, eyes: '2', legs: 2 }])).toEqual([{ part: 'Hands', fingersPerHand: 5, legs: 2 }]);
  });
  it('drops entries without a part or without any count, and caps the list', () => {
    expect(parsePlanCounts([{ fingersPerHand: 5 }, { part: 'Hair' }, null, 'x'])).toEqual([]);
    expect(parsePlanCounts(Array.from({ length: 80 }, (_, i) => ({ part: `P${i}`, eyes: 2 })))).toHaveLength(30);
    expect(parsePlanCounts('nope')).toEqual([]);
  });
  it('planCountsField adds the field only when there are counts', () => {
    expect(planCountsField(undefined)).toEqual({});
    expect(planCountsField([{ part: 'Mouth', upperTeeth: 1 }])).toEqual({ counts: [{ part: 'Mouth', upperTeeth: 1 }] });
  });
});

describe('parsePlan and the planner prompt carry the counts', () => {
  const plan = {
    understood: 'A chibi streamer waving.', concept: 'Wave', palette: [{ hex: '#000' }, { hex: '#fff' }],
    parts: [{ name: 'Hands', app: 'Illustrator', detail: 'waving' }], counts: [{ part: 'Hands', fingersPerHand: 4 }],
  };
  it('parsePlan keeps the stated counts', () => {
    const r = parsePlan(plan);
    expect(r.ok && r.plan.counts).toEqual([{ part: 'Hands', fingersPerHand: 4 }]);
  });
  it('the prompt asks for counts per part, named the same as the part', () => {
    const job = { styleId: 'chibi', styleName: 'Chibi', skills: [], ratio: 'Auto', canvas: null, brief: 'x', templateId: null, templateTitle: null, madeIn: 'Illustrator', text: '', reference: null, handmade: null, plan: null } as unknown as ProductionJob;
    const prompt = buildPlanPrompt(job, 'C:/p');
    for (const line of PLAN_COUNTS_PROMPT) expect(prompt).toContain(line);
    for (const k of COUNT_KEYS) expect(prompt).toContain(k);
  });
});

describe('ranges per style', () => {
  it('maps Lumora style ids to the counts files style names', () => {
    expect(styleKeyFor('chibi')).toBe('chibi');
    expect(styleKeyFor('anime-cel')).toBe('anime');
    expect(styleKeyFor('pastel-anime')).toBe('anime');
    expect(styleKeyFor('semi-real')).toBe('semi-real');
    expect(styleKeyFor('cartoon')).toBe('cartoon');
    expect(styleKeyFor('pixel-art')).toBeNull();
    expect(styleKeyFor(null)).toBeNull();
  });
  it('a style range replaces the base range; an unknown style keeps the wide base range', () => {
    expect(rangesFor(pack, 'anime-cel').fingersPerHand).toEqual({ min: 5, max: 5 });
    expect(rangesFor(pack, 'chibi').fingersPerHand).toEqual({ min: 4, max: 5 });
    expect(rangesFor(pack, 'pixel-art').fingersPerHand).toEqual({ min: 4, max: 5 });
  });
  it('parsePackCounts accepts the synced shape and refuses junk', () => {
    expect(parsePackCounts(pack)).toEqual(pack);
    expect(parsePackCounts({ base: { fingersPerHand: { min: 6, max: 4 } }, byStyle: {} })).toBeNull();
    expect(parsePackCounts(null)).toBeNull();
  });
});
