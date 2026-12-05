import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { newOrchestration, type ConceptVersion, type Orchestration } from '../state/orchestration';
import type { ConceptAnatomy } from '../state/concept-check';
import { ConceptChecklist } from './ConceptChecklist';
import { ConceptGate, type FeedbackBox } from './ConceptGate';

const ANATOMY: ConceptAnatomy = {
  advisory: true, at: 1, ran: true, note: null,
  parts: [
    { asset: 'mouth', name: 'Mouth', packs: ['mouth-teeth-tongue'], keyPoints: ['Teeth follow one row'], defects: ['Teeth differ in size', 'Tongue sits on the lower teeth'], status: 'problem', issues: [{ problem: 'Tongue sits on the lower teeth', where: 'lower jaw, centre', fix: 'tuck the tongue behind the lower teeth' }], note: null },
    { asset: 'hands', name: 'Hands', packs: ['hands'], keyPoints: ['Knuckles on an arc'], defects: ['Knuckles in a straight row'], status: 'ok', issues: [], note: null },
    { asset: 'background', name: 'Background', packs: [], keyPoints: [], defects: [], status: 'not_checked', issues: [], note: 'No anatomy notes for this part.' },
  ],
};
const final = (anatomy?: ConceptAnatomy): ConceptVersion => ({
  version: 4, round: 2, option: 'Final', kind: 'final', file: 'concepts/reference_only/concept-v4.png', sha256: 's', createdAt: 4, attempt: 1, width: 100, height: 100,
  qa: { passed: true, problems: [] }, feedback: null,
  vector: { final: 'f.svg', assets: ['mouth', 'hands', 'background'].map((id) => ({ id, name: id, svg: `${id}.svg`, png: `${id}.png` })) },
  ...(anatomy ? { anatomy } : {}),
});

describe('B2 + B5-text: the anatomy checklist beside the final concept', () => {
  it('shows a green tick or red notes per part, with where and how to fix, and says it is advisory', () => {
    render(<ConceptChecklist jobId="abc" v={final(ANATOMY)} />);
    const mouth = screen.getByRole('listitem', { name: /Mouth/ });
    expect(within(mouth).getByText(/1 problem/)).toHaveClass('check-problem');
    expect(mouth).toHaveTextContent('Tongue sits on the lower teeth');
    expect(mouth).toHaveTextContent('lower jaw, centre');
    expect(mouth).toHaveTextContent('tuck the tongue behind the lower teeth');
    expect(within(screen.getByRole('listitem', { name: /Hands/ })).getByText(/Looks OK/)).toHaveClass('check-ok');
    expect(within(screen.getByRole('listitem', { name: /Background/ })).getByText(/Not checked/)).toBeInTheDocument();
    expect(screen.getByText(/advisory/i)).toHaveTextContent(/never blocks/i);
    expect(screen.getByText(/1 looks OK, 1 with problems, 1 not checked/)).toBeInTheDocument();
    expect(within(mouth).getByRole('img')).toHaveAttribute('src', '/api/production/jobs/abc/concepts/4/assets/mouth');
  });

  it('shows the pack key points and the Defects list beside each part', () => {
    render(<ConceptChecklist jobId="abc" v={final(ANATOMY)} />);
    const mouth = screen.getByRole('listitem', { name: /Mouth/ });
    expect(mouth).toHaveTextContent('Teeth follow one row');
    expect(mouth).toHaveTextContent('Teeth differ in size');
    expect(mouth).toHaveTextContent('mouth-teeth-tongue');
  });

  it('says plainly when the checker could not run', () => {
    render(<ConceptChecklist jobId="abc" v={final({ ...ANATOMY, ran: false, note: 'The checker did not answer.' })} />);
    expect(screen.getByText(/The checker did not answer/)).toBeInTheDocument();
  });

  it('the gate shows the checklist with the final concept, and Approve stays enabled even with problems', () => {
    const o0 = newOrchestration(0);
    const o: Orchestration = { ...o0, state: 'CONCEPT_REVIEW', concept: { ...o0.concept, versions: [{ ...final(), version: 1, option: 'A', kind: undefined }, final(ANATOMY)], step: 'final', picked: 1 } };
    const Feedback: FeedbackBox = ({ label }) => <span>{label}</span>;
    render(<ConceptGate jobId="abc" o={o} busy={false} apps="Illustrator / Photoshop" run={vi.fn(async () => undefined)} Feedback={Feedback} />);
    expect(screen.getByRole('region', { name: /Anatomy checklist/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve final concept (start drawing)' })).toBeEnabled();
  });
});
