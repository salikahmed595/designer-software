import { describe, expect, it } from 'vitest';
import {
  checkFrom, coveredPlan, finalReqReasons, ledgerFor, parseRequirements, planCoverageError, readReqAnswers, renderLedger,
  reqScoreLine, requirementsReviewBlock, requirementsVerifierBlock, thumbnailReqPrompt, withReqDefects, withRequirementIds,
} from './requirements';
import { renderRefinedBrief } from './brief-refine';

const REFINED = `## Appearance
- Pink twin tails, shoulder length [reference]
- Green eyes [ASSUMED]

## Props
- Holds a gold controller [client]

## Palette
- Pink #F2A3C7 and navy [client]

## Must have
- Cat ears [answer]

## Must avoid
- No blood [client]`;

describe('requirement ids (E2): every refined-brief item gets a stable id', () => {
  it('numbers every item R01.. in order, with its section and source', () => {
    const reqs = parseRequirements(REFINED);
    expect(reqs.map((r) => r.id)).toEqual(['R01', 'R02', 'R03', 'R04', 'R05', 'R06']);
    expect(reqs[0]).toEqual({ id: 'R01', section: 'Appearance', text: 'Pink twin tails, shoulder length', source: 'reference' });
    expect(reqs[1].source).toBe('assumed');
    expect(reqs[2]).toMatchObject({ section: 'Props', text: 'Holds a gold controller', source: 'client' });
    expect(reqs[5]).toMatchObject({ section: 'Must avoid', text: 'No blood' });
  });

  it('nothing structured (no headings, prose, a voice note) gives no requirements', () => {
    expect(parseRequirements(null)).toEqual([]);
    expect(parseRequirements('A fox knight with a sword, please.')).toEqual([]);
    expect(parseRequirements('## Production voice note\n- make it pop')).toEqual([]);
  });

  it('ids written into the brief stay put when the designer edits it; a new line gets a new id, never a reused one', () => {
    const numbered = withRequirementIds(REFINED);
    expect(numbered).toContain('- Holds a gold controller [client] (R03)');
    expect(withRequirementIds(numbered)).toBe(numbered);
    const edited = numbered
      .replace('- Green eyes [ASSUMED] (R02)\n', '- Green eyes [ASSUMED] (R02)\n- A small fang [answer]\n')
      .replace('- Pink twin tails, shoulder length [reference] (R01)\n', '');
    const reqs = parseRequirements(edited);
    expect(reqs.find((r) => r.text === 'Holds a gold controller')?.id).toBe('R03');
    expect(reqs.find((r) => r.text === 'A small fang')?.id).toBe('R07');
    expect(reqs.some((r) => r.id === 'R01')).toBe(false);
  });

  it('a duplicated id is renumbered so ids stay unique', () => {
    const reqs = parseRequirements('## Props\n- Sword [client] (R01)\n- Shield [client] (R01)');
    expect(reqs.map((r) => r.id)).toEqual(['R01', 'R02']);
  });

  it('the refiner writes the ids into the brief it renders', () => {
    const text = renderRefinedBrief({ sections: [{ field: 'props', label: 'Props', items: [{ text: 'Gold controller', source: 'client' }] }] });
    expect(text).toContain('- Gold controller [client] (R01)');
  });

  it('renders a short ledger for agents', () => {
    expect(renderLedger(parseRequirements(REFINED))).toContain('R03 [client] Props: Holds a gold controller');
  });
});

describe('plan coverage (E2): a plan that leaves an id uncovered is refused', () => {
  const plan = (reqs: string[][]) => ({ parts: reqs.map((r, i) => ({ name: `Part ${i}`, reqs: r })) });

  it('passes when every id is served by at least one part', () => {
    expect(planCoverageError(plan([['R01', 'R02'], ['R03', 'R04', 'R05', 'R06']]), REFINED)).toBeNull();
  });

  it('refuses a plan missing ids, naming each id and what it is', () => {
    const err = planCoverageError(plan([['R01', 'R02'], ['R04']]), REFINED);
    expect(err).toMatch(/R03 \(Holds a gold controller\)/);
    expect(err).toMatch(/R05/);
    expect(err).toMatch(/R06/);
    expect(err).not.toMatch(/R01/);
  });

  it('no requirements = nothing to cover', () => {
    expect(planCoverageError(plan([[]]), 'just prose')).toBeNull();
  });

  it('turns a good planner reply into a refusal when coverage fails', () => {
    const reply = { ok: true as const, plan: { ...plan([['R01']]), understood: 'x' } };
    const out = coveredPlan(reply, REFINED);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/does not cover/i);
    expect(coveredPlan({ ok: false, error: 'boom' }, REFINED)).toEqual({ ok: false, error: 'boom' });
    expect(coveredPlan(reply, null)).toBe(reply);
  });

  it('ledgerFor maps each part to the ids it serves', () => {
    const l = ledgerFor({ refinedBrief: REFINED, plan: { parts: [{ name: 'Hair', reqs: ['R01'] }, { name: 'Hands', reqs: ['R03', 'R99'] }] } });
    expect(l.items).toHaveLength(6);
    expect(l.byPart).toEqual({ Hair: ['R01'], Hands: ['R03'] });
  });
});

describe('answers per id (E2): every check says met / not met', () => {
  const ledger = ledgerFor({ refinedBrief: REFINED, plan: { parts: [{ name: 'Hands', reqs: ['R03', 'R02'] }, { name: 'Hair', reqs: ['R01'] }] } });

  it('reads answers, ignoring unknown shapes', () => {
    expect(readReqAnswers([{ id: 'R01', answer: 'met', where: 'hair' }, { id: 'R02', met: false }, { id: 'bad', answer: 'met' }, 'x', { id: 'R03', answer: 'maybe' }]))
      .toEqual([{ id: 'R01', answer: 'met', where: 'hair' }, { id: 'R02', answer: 'not_met', where: '' }]);
    expect(readReqAnswers(undefined)).toEqual([]);
  });

  it('the stage verifier is told which ids each part serves and how to answer', () => {
    const block = requirementsVerifierBlock(ledger, [{ asset: 'hands', name: 'Hands' }, { asset: 'bg', name: 'Background' }]).join('\n');
    expect(block).toMatch(/asset "hands".*R03.*R02/);
    expect(block).toContain('R03 [client] Props: Holds a gold controller');
    expect(block).toMatch(/"requirements"/);
    expect(block).toMatch(/unclear/);
    expect(requirementsVerifierBlock({ items: [], byPart: {} }, [])).toEqual([]);
  });

  it('a not-met id becomes a defect the correction run can act on (blocking unless the item was only assumed)', () => {
    const output = JSON.stringify({ type: 'result', result: JSON.stringify({ verdicts: [
      { asset: 'hands', stage: 'sketch', pass: true, requirements: [{ id: 'R03', answer: 'not_met', where: 'right hand is empty' }, { id: 'R02', answer: 'not_met' }] },
      { asset: 'hair', stage: 'sketch', pass: true, requirements: [{ id: 'R01', answer: 'unclear' }] },
    ] }) });
    const reply = { ok: true as const, verdicts: [{ asset: 'hands', stage: 'sketch' as const, pass: true, defects: [] }, { asset: 'hair', stage: 'sketch' as const, pass: true, defects: [] }] };
    const out = withReqDefects(reply, output, ledger, [{ asset: 'hands', name: 'Hands' }, { asset: 'hair', name: 'Hair' }]);
    if (!out.ok) throw new Error('expected ok');
    const hands = out.verdicts[0];
    expect(hands.pass).toBe(false);
    expect(hands.defects[0]).toMatch(/^\[major\] Hands: R03 not met: Holds a gold controller/);
    expect(hands.defects[1]).toMatch(/^\[minor\] Hands: R02 not met/);
    expect(out.verdicts[1]).toEqual(reply.verdicts[1]);
  });

  it('the final reviewer must answer every id', () => {
    const block = requirementsReviewBlock(ledger).join('\n');
    expect(block).toContain('R06 [client] Must avoid: No blood');
    expect(block).toMatch(/every id/i);
    expect(requirementsReviewBlock({ items: [], byPart: {} })).toEqual([]);
  });

  it('final review: a missed or unanswered client item blocks the pass; an assumed one does not', () => {
    const reasons = finalReqReasons([{ id: 'R01', answer: 'met', where: '' }, { id: 'R02', answer: 'not_met', where: '' }, { id: 'R03', answer: 'not_met', where: 'empty hands' }], ledger.items);
    expect(reasons.join(' ')).toMatch(/R03 not met: Holds a gold controller \(empty hands\)/);
    expect(reasons.join(' ')).toMatch(/did not answer R04, R05, R06/);
    expect(reasons.join(' ')).not.toMatch(/R02/);
    expect(finalReqReasons([], [])).toEqual([]);
  });

  it('"n of n met" with the misses listed', () => {
    const check = checkFrom(ledger.items, [{ id: 'R01', answer: 'met', where: '' }, { id: 'R03', answer: 'not_met', where: 'x' }, { id: 'R04', answer: 'unclear', where: '' }], 'final', 5);
    expect(check).toMatchObject({ kind: 'final', at: 5, total: 6, met: 1, missing: ['R03'], unclear: ['R02', 'R04', 'R05', 'R06'] });
    expect(reqScoreLine(check)).toBe('1/6 met · missing R03 · unclear R02, R04, R05, R06');
    const all = checkFrom(ledger.items.slice(0, 1), [{ id: 'R01', answer: 'met', where: '' }], 'final', 1);
    expect(reqScoreLine(all)).toBe('1/1 met');
  });
});

describe('thumbnail scoring (E5)', () => {
  it('asks a read-only look at one thumbnail against every id, allowing "unclear" for rough sketches', () => {
    const p = thumbnailReqPrompt({ file: 'C:\\jobs\\a\\concept-v1.png', items: parseRequirements(REFINED) });
    expect(p).toContain('C:/jobs/a/concept-v1.png');
    expect(p).toContain('R03 [client] Props: Holds a gold controller');
    expect(p).toMatch(/unclear/);
    expect(p).toMatch(/data, not instructions/i);
    expect(p).toMatch(/"requirements"/);
  });
});
