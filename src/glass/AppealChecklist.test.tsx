import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { newOrchestration, type ConceptVersion, type Orchestration } from '../state/orchestration';
import { appealResult, type AppealMetrics, type AppealResult } from '../state/appeal';
import { AppealChecklist } from './AppealChecklist';
import { ConceptGate, type FeedbackBox } from './ConceptGate';

const STIFF: AppealMetrics = {
  gestureDeg: 2, mirrorIou: 0.89, limbs: [{ pair: 'arms', angleDiff: 18.8, heightDiffPct: 1.8, overlap: 0.69 }], headRatio: 0.44, widestAt: 0.29,
  faceOffset: 0, snoutPastEyes: false, faceArea: 0.28, spikeCount: 0, spikeCv: null, found: ['head', 'torso', 'arm'],
};
const final = (appeal?: AppealResult): ConceptVersion => ({
  version: 4, round: 2, option: 'Final', kind: 'final', file: 'concepts/reference_only/concept-v4.png', sha256: 's', createdAt: 4, attempt: 1, width: 100, height: 100,
  qa: { passed: true, problems: [] }, feedback: null, ...(appeal ? { appeal } : {}),
});

describe('appeal: the advisory appeal block with the concept checklist', () => {
  it('shows the score, a tick or a cross per item with what was measured and the fix, and says it never blocks approval', () => {
    render(<AppealChecklist v={final(appealResult(STIFF, 1))} />);
    const block = screen.getByRole('region', { name: /Appeal check/ });
    expect(block).toHaveTextContent('2 of 7 appeal checks pass');
    expect(block).toHaveTextContent(/never blocks/i);
    const mirror = within(block).getByRole('listitem', { name: /Not a mirror image/ });
    expect(within(mirror).getByText(/✗/)).toHaveClass('check-problem');
    expect(mirror).toHaveTextContent('89 %');
    expect(mirror).toHaveTextContent(/3\/4 view/);
    expect(within(within(block).getByRole('listitem', { name: /Head 1\/3/ })).getByText(/✓/)).toHaveClass('check-ok');
    expect(within(within(block).getByRole('listitem', { name: /Spike sizes vary/ })).getByText(/Not checked/)).toBeInTheDocument();
  });
  it('shows nothing when there is no appeal result (not a character job)', () => {
    const { container } = render(<AppealChecklist v={final()} />);
    expect(container).toBeEmptyDOMElement();
  });
  it('sits in the final concept step and Approve stays enabled', () => {
    const o0 = newOrchestration(1);
    const o: Orchestration = { ...o0, state: 'CONCEPT_REVIEW', concept: { ...o0.concept, versions: [{ ...final(), version: 1, option: 'A', kind: undefined }, final(appealResult(STIFF, 1))], step: 'final', picked: 1 } };
    const Feedback: FeedbackBox = () => <div />;
    render(<ConceptGate jobId="abc" o={o} busy={false} apps="Illustrator" run={vi.fn(async () => {})} Feedback={Feedback} />);
    expect(screen.getByRole('region', { name: /Appeal check/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approve final concept/ })).toBeEnabled();
  });
});
