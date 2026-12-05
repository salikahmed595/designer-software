import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ReqList, ReqScore } from './ReqList';
import { ConceptGate } from './ConceptGate';
import { checkFrom, parseRequirements } from '../state/requirements';
import { newOrchestration, type ConceptVersion, type Orchestration } from '../state/orchestration';

const items = parseRequirements('## Props\n- Gold controller [client]\n- Red cap [client]\n\n## Appearance\n- Green eyes [ASSUMED]');

describe('ReqList / ReqScore (E2, E5)', () => {
  it('the final review shows "n of n met" with the misses listed first', () => {
    const check = checkFrom(items, [{ id: 'R01', answer: 'met', where: 'right hand' }, { id: 'R02', answer: 'not_met', where: 'no cap' }, { id: 'R03', answer: 'met', where: '' }], 'final', 1);
    render(<ReqList check={check} />);
    const box = screen.getByRole('region', { name: 'Brief requirements' });
    expect(box.textContent).toMatch(/2 of 3 brief requirements met · missing R02/);
    const rows = box.querySelectorAll('li');
    expect(rows[0].textContent).toMatch(/R02.*not met.*Red cap.*no cap/);
    expect(rows[2].textContent).toMatch(/assumed/);
  });

  it('shows nothing when the job has no requirements', () => {
    const { container } = render(<><ReqList check={null} /><ReqScore check={checkFrom([], [], 'thumbnail', 1)} /></>);
    expect(container.textContent).toBe('');
  });

  it('each thumbnail shows its score under it before the pick, and the pick button stays enabled', () => {
    const base = newOrchestration(1);
    const v = (version: number, option: string, reqs: ConceptVersion['reqs']): ConceptVersion => ({
      version, file: `concepts/reference_only/concept-v${version}.png`, sha256: 'x', createdAt: 1, attempt: 1, round: 1, option, width: 1, height: 1,
      qa: { passed: true, problems: [] }, feedback: null, reqs,
    });
    const o: Orchestration = {
      ...base, state: 'CONCEPT_REVIEW',
      concept: { ...base.concept, round: 1, versions: [
        v(1, 'A', checkFrom(items, [{ id: 'R01', answer: 'met', where: '' }, { id: 'R02', answer: 'not_met', where: '' }, { id: 'R03', answer: 'met', where: '' }], 'thumbnail', 1)),
        v(2, 'B', checkFrom(items, items.map((r) => ({ id: r.id, answer: 'met' as const, where: '' })), 'thumbnail', 1)),
      ] },
    };
    render(<ConceptGate jobId="j" o={o} busy={false} apps="Ai / Ps" run={async () => undefined} Feedback={() => <span />} />);
    const scores = screen.getAllByRole('status', { name: 'Brief requirements score' }).map((s) => s.textContent);
    expect(scores[0]).toMatch(/2\/3 met · missing R02.*Red cap/);
    expect(scores[1]).toMatch(/3\/3 met/);
    expect((screen.getByRole('button', { name: 'Pick option A' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
