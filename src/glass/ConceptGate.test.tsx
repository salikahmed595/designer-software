import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { newOrchestration, type ConceptVersion, type Orchestration } from '../state/orchestration';
import { ConceptGate, conceptStateLabel, type FeedbackBox } from './ConceptGate';

const v = (version: number, round: number, option: string, kind?: 'final'): ConceptVersion => ({
  version, round, option, file: `concepts/reference_only/concept-v${version}.png`, sha256: `sha${version}`, createdAt: version,
  attempt: 1, width: 100, height: 100, qa: { passed: true, problems: [] }, feedback: null, ...(kind ? { kind } : {}),
});
const review = (versions: ConceptVersion[], concept: Partial<Orchestration['concept']> = {}): Orchestration => {
  const o = newOrchestration(0);
  return { ...o, state: 'CONCEPT_REVIEW', concept: { ...o.concept, versions, ...concept } };
};
const Feedback: FeedbackBox = ({ label, button }) => <div><span>{label}</span><button type="button">{button}</button></div>;

describe('B1 concept gate on the job card', () => {
  it('step 1: the designer picks a thumbnail; there is no approve button and it says nothing is drawn yet', async () => {
    const run = vi.fn(async () => undefined);
    const o = review([v(1, 1, 'A'), v(2, 1, 'B'), v(3, 1, 'C')]);
    render(<ConceptGate jobId="abc" o={o} busy={false} apps="Illustrator / Photoshop" run={run} Feedback={Feedback} />);
    expect(screen.getByRole('heading', { name: /Step 1 of 2: pick a thumbnail/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.getByText(/does/)).toHaveTextContent(/Picking one does not start drawing/);
    await userEvent.click(screen.getByRole('button', { name: 'Pick option B' }));
    expect(run).toHaveBeenCalledWith('concept/pick', { version: 2 });
    expect(conceptStateLabel(o)).toMatch(/pick one/);
  });

  it('step 2: one large final concept; only "Approve final concept" starts drawing; redraw and new thumbnails are offered', async () => {
    const run = vi.fn(async () => undefined);
    const o = review([v(1, 1, 'A'), v(2, 1, 'B'), v(4, 2, 'Final', 'final')], { step: 'final', picked: 2 });
    render(<ConceptGate jobId="abc" o={o} busy={false} apps="Illustrator / Photoshop" run={run} Feedback={Feedback} />);
    expect(screen.getByRole('heading', { name: /Step 2 of 2: approve the final concept/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Final concept (version 4)' })).toBeInTheDocument();
    expect(screen.getByText(/Drawn in detail from thumbnail B/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pick option/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Redraw the final concept' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make new thumbnails' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve final concept (start drawing)' }));
    expect(run).toHaveBeenCalledWith('concept/approve', { version: 4 });
    expect(conceptStateLabel(o)).toMatch(/Final concept ready/);
  });
});
