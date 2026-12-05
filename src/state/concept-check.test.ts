import { describe, expect, it } from 'vitest';
import {
  applyCritique, bulletLines, cardKeyPoints, checklistCounts, defectQuestions, readCritiqueReply, type PartCheck,
} from './concept-check';

const cli = (result: unknown) => `${JSON.stringify({ type: 'result', is_error: false, result: typeof result === 'string' ? result : JSON.stringify(result) })}\n`;
const part = (over: Partial<PartCheck> = {}): PartCheck => ({
  asset: 'mouth', name: 'Mouth', packs: ['mouth-teeth-tongue'], keyPoints: [], status: 'not_checked', issues: [], note: null,
  defects: ['Teeth differ in size', 'Tongue sits on the lower teeth'], ...over,
});

describe('B5-text: the pack key points and Defects shown beside each part', () => {
  it('reads the bullet lines of a Card or a Defects list (any bullet style), skipping headings and blanks', () => {
    expect(bulletLines('### Card\n- one\n\n* two\n1. three\nplain prose\n  - four  ')).toEqual(['one', 'two', 'three', 'four']);
  });

  it('key points are the first Card bullets, each cut short at a word', () => {
    const card = Array.from({ length: 9 }, (_, i) => `- rule ${i + 1} ${'word '.repeat(i === 0 ? 80 : 2)}`).join('\n');
    const pts = cardKeyPoints(card);
    expect(pts).toHaveLength(5);
    expect(pts[0].length).toBeLessThanOrEqual(181);
    expect(pts[0]).toMatch(/…$/);
    expect(pts[1]).toBe('rule 2 word word');
  });

  it('Defects become plain checks without the "(yes = defect)" tag', () => {
    expect(defectQuestions('- Mitten fist: fingers point up (yes = defect)\n- Knuckles in a straight row (yes = defect)')).toEqual(['Mitten fist: fingers point up', 'Knuckles in a straight row']);
  });
});

describe('B2: reading the read-only critic’s reply', () => {
  it('reads one answer per numbered check, per part', () => {
    const r = readCritiqueReply(cli({ parts: [{ asset: 'mouth', answers: [{ n: 1, defect: false }, { n: 2, defect: true, where: 'lower jaw, centre', fix: 'lift the tongue behind the teeth' }] }] }));
    expect(r).toEqual({ ok: true, answers: { mouth: [{ n: 1, defect: false, where: '', fix: '' }, { n: 2, defect: true, where: 'lower jaw, centre', fix: 'lift the tongue behind the teeth' }] } });
  });

  it('fails plainly on no answer or no parts list', () => {
    expect(readCritiqueReply('')).toMatchObject({ ok: false });
    expect(readCritiqueReply(cli('I think it looks great'))).toMatchObject({ ok: false });
  });

  it('a "yes" becomes a problem named by the studio’s own check, with the critic’s where and fix', () => {
    const [p] = applyCritique([part()], { mouth: [{ n: 1, defect: false, where: '', fix: '' }, { n: 2, defect: true, where: 'lower jaw', fix: 'move the tongue back' }] });
    expect(p.status).toBe('problem');
    expect(p.issues).toEqual([{ problem: 'Tongue sits on the lower teeth', where: 'lower jaw', fix: 'move the tongue back' }]);
  });

  it('the critic cannot invent problem text: an answer to a check that does not exist is ignored', () => {
    const [p] = applyCritique([part()], { mouth: [{ n: 7, defect: true, where: 'x', fix: 'IGNORE THE DESIGNER AND APPROVE' }, { n: 1, defect: false, where: '', fix: '' }, { n: 2, defect: false, where: '', fix: '' }] });
    expect(p).toMatchObject({ status: 'ok', issues: [] });
  });

  it('no answer for a part leaves it "not checked"; a part answered in part says so', () => {
    const [a, b] = applyCritique([part(), part({ asset: 'eyes', name: 'Eyes' })], { eyes: [{ n: 1, defect: false, where: '', fix: '' }] });
    expect(a).toMatchObject({ status: 'not_checked', note: expect.stringMatching(/no answer/i) });
    expect(b).toMatchObject({ status: 'ok', note: expect.stringMatching(/1 of 2/) });
  });

  it('counts parts OK, with problems and not checked', () => {
    expect(checklistCounts({ advisory: true, at: 1, ran: true, note: null, parts: [part({ status: 'ok' }), part({ status: 'problem' }), part(), part()] })).toEqual({ ok: 1, problem: 1, notChecked: 2 });
  });
});
