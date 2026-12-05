import { describe, expect, it } from 'vitest';
import {
  CONCEPT_LIMITS, NOTE_MAX, NOTE_WARN_AT, clientReferencesBlock, clientReferencesCompared, conceptCutWarnings, cutWarning, describeTouch,
  intakeReferenceWarning, keepNote, noteWarning, planCutWarnings, planReferenceLine, planReferences,
} from './see-everything';
import { PLAN_LIMITS, buildPlanPrompt, parsePlan, planBriefData } from './plan';
import { HARD_GATES, RUBRIC, judgeFinalReview, type FinalReviewReply } from './quality';
import { mapIntakePacket, validateIntakePacket } from './intake';
import realUp502 from './__fixtures__/intake-UP-502.json';
import type { ProductionJob } from './production';

const png = 'iVBORw0KGgo=';
const JOB: ProductionJob = {
  styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [], ratio: 'Square', canvas: null,
  brief: 'A fox knight', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: '',
  reference: { mime: 'image/png', ext: 'png', base64: png, role: 'Style reference' },
  moreReferences: [
    { mime: 'image/jpeg', ext: 'jpg', base64: png, role: 'Character reference' },
    { mime: 'image/png', ext: 'png', base64: png, role: 'Background reference' },
  ],
  plan: null,
};
const PLAN = {
  understood: 'a fox', concept: 'fox knight', palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#222222' }],
  parts: [{ name: 'Fox', app: 'Illustrator', detail: 'short' }],
};

describe('cut warnings (no silent cuts)', () => {
  it('says how many characters were dropped, and nothing when the text fits', () => {
    expect(cutWarning('Brief', 10, 20)).toBeNull();
    expect(cutWarning('Brief', 7000, 6000)).toBe('Brief: 1,000 of 7,000 characters were dropped (the limit is 6,000).');
  });
});

describe('E1: the planner sees every client picture', () => {
  it('lists the main picture and every extra picture, each with its own file and role', () => {
    expect(planReferences(JOB).map(({ file, role }) => ({ file, role }))).toEqual([
      { file: 'reference.png', role: 'Style reference' },
      { file: 'reference-2.jpg', role: 'Character reference' },
      { file: 'reference-3.png', role: 'Background reference' },
    ]);
    expect(planReferences({ ...JOB, reference: null, moreReferences: undefined })).toEqual([]);
  });

  it('brief.json and the planner prompt name all three pictures, not only the main one', () => {
    const data = planBriefData(JOB, {});
    expect(data.references).toEqual([
      { file: 'reference.png', role: 'Style reference' },
      { file: 'reference-2.jpg', role: 'Character reference' },
      { file: 'reference-3.png', role: 'Background reference' },
    ]);
    const prompt = buildPlanPrompt(JOB, 'C:/plans/x');
    for (const f of ['reference.png', 'reference-2.jpg', 'reference-3.png']) expect(prompt).toContain(`C:/plans/x/${f}`);
    expect(planReferenceLine([], 'C:/p')).toMatch(/no reference image/i);
  });
});

describe('E1: every checker gets the client pictures', () => {
  const refs = [{ file: 'D:/j/brief/reference.png', role: 'Style reference' }, { file: 'D:/j/brief/reference-more-1.png', role: 'Character reference' }];
  it('the block lists each client picture with its role and asks the checker to compare content', () => {
    const text = clientReferencesBlock(refs).join('\n');
    expect(text).toContain('D:/j/brief/reference.png (Style reference)');
    expect(text).toContain('D:/j/brief/reference-more-1.png (Character reference)');
    expect(text).toMatch(/client references/);
    expect(clientReferencesBlock([]).join('\n')).toMatch(/no reference pictures/i);
  });

  it('a final review that had client pictures but did not compare them does not pass', () => {
    const reply = (comparedWith: string[]): FinalReviewReply => ({
      scores: Object.fromEntries(RUBRIC.map((c) => [c.id, c.weight])),
      notApplicable: {}, gates: Object.fromEntries(HARD_GATES.map((g) => [g.id, true])),
      defects: [], targets: [], comparedWith,
    });
    expect(clientReferencesCompared(['brief'], 0)).toEqual([]);
    expect(clientReferencesCompared(['brief', 'client references'], 2)).toEqual([]);
    expect(clientReferencesCompared(['brief'], 2)[0]).toMatch(/2 client reference pictures/);
    expect(judgeFinalReview(reply(['brief', 'concept']), undefined, 2).reasons.join(' ')).toMatch(/client reference pictures/);
    expect(judgeFinalReview(reply(['brief', 'concept']), undefined, 0).pass).toBe(true);
    expect(judgeFinalReview(reply(['brief', 'concept', 'client references']), undefined, 2).pass).toBe(true);
  });
});

describe('E1: plan limits warn instead of cutting silently', () => {
  it('a part detail is kept up to the raised limit, and a longer one is cut with a warning on the plan', () => {
    expect(PLAN_LIMITS.detail).toBeGreaterThanOrEqual(600);
    const ok = parsePlan({ ...PLAN, parts: [{ name: 'Fox', app: 'Illustrator', detail: 'x'.repeat(500) }] });
    expect(ok.ok && ok.plan.parts[0].detail.length).toBe(500);
    expect(ok.ok && ok.plan.warnings).toBeUndefined();
    const long = parsePlan({ ...PLAN, parts: [{ name: 'Fox', app: 'Illustrator', detail: 'x'.repeat(PLAN_LIMITS.detail + 50) }] });
    expect(long.ok && long.plan.warnings?.join(' ')).toMatch(/Part "Fox" detail: 50 of/);
  });

  it('too many parts or list items are named in a warning', () => {
    const parts = Array.from({ length: PLAN_LIMITS.parts + 2 }, (_, i) => ({ name: `P${i}`, app: 'Illustrator', detail: '' }));
    const w = planCutWarnings({ ...PLAN, parts, assumptions: Array.from({ length: PLAN_LIMITS.list + 1 }, () => 'a') }, PLAN_LIMITS);
    expect(w.join(' ')).toMatch(/2 of 32 parts were dropped/);
    expect(w.join(' ')).toMatch(/1 of 13 assumptions were dropped/);
  });
});

describe('E1: the concept brief warns when cut', () => {
  it('names the brief, long notes and old notes that did not fit', () => {
    const w = conceptCutWarnings(CONCEPT_LIMITS.brief + 10, ['n'.repeat(CONCEPT_LIMITS.note + 1), 'a', 'b', 'c', 'd'], 100);
    expect(w.join(' ')).toMatch(/Concept brief: 10 of/);
    expect(w.join(' ')).toMatch(/1 older designer note/);
    expect(conceptCutWarnings(5, ['ok'], 100)).toEqual([]);
    expect(conceptCutWarnings(5, [], CONCEPT_LIMITS.prompt).join(' ')).toMatch(/concept prompt/i);
  });
});

describe('E1: client pictures over the job cap', () => {
  it('the intake mapping warns how many pictures will not reach the AI', () => {
    expect(intakeReferenceWarning(0, 6)).toBeNull();
    expect(intakeReferenceWarning(3, 6)).toMatch(/3 client pictures do not fit/);
    const r = validateIntakePacket(realUp502);
    if (!r.ok) throw new Error('fixture');
    const m = mapIntakePacket(r.packet, { styleId: 'chibi' });
    expect(m.leftOutReferences).toHaveLength(2);
    expect(m.referenceWarning).toMatch(/2 client pictures do not fit/);
  });
});

describe('D3: designer notes are kept, with a warning when long', () => {
  it('keeps a long note in full and warns; only text past the hard cap is cut, visibly', () => {
    const long = 'n'.repeat(NOTE_WARN_AT + 1);
    expect(keepNote(long)).toBe(long);
    expect(noteWarning(long)).toMatch(/kept in full/);
    expect(noteWarning('short')).toBeNull();
    const huge = keepNote('h'.repeat(NOTE_MAX + 5));
    expect(huge.startsWith('h'.repeat(NOTE_MAX))).toBe(true);
    expect(huge).toMatch(/5 more characters were cut/);
    expect(keepNote('  a\u0007b  ')).toBe('a b');
    expect(keepNote(42)).toBe('');
  });

  it('the plan request keeps a note longer than the old 500-character cut', () => {
    const data = planBriefData(JOB, { note: 'z'.repeat(1500) });
    expect(data.designerNote).toHaveLength(1500);
  });
});

describe('D3: hands-off evidence reads plainly', () => {
  it('says what was seen and when', () => {
    const at = Date.UTC(2026, 11, 5, 14, 3, 22);
    const text = describeTouch({ app: 'Photoshop', at, why: 'typed', fg: 'Photoshop', under: 'Code', prevFg: 'Photoshop', idleMs: 300, keys: true, mouse: false });
    expect(text).toMatch(/typed/);
    expect(text).toContain(new Date(at).toISOString());
    expect(text).toMatch(/Photoshop was in front/);
    expect(text).toMatch(/0\.3 s/);
  });
});
