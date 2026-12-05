import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { newOrchestration, type ConceptVersion, type Orchestration } from '../state/orchestration';
import { ConceptPartFix } from './ConceptPartFix';
import { ConceptGate, type FeedbackBox } from './ConceptGate';

const final: ConceptVersion = {
  version: 4, round: 2, option: 'Final', kind: 'final', file: 'concepts/reference_only/concept-v4.png', sha256: 's4', createdAt: 4,
  attempt: 1, width: 100, height: 100, qa: { passed: true, problems: [] }, feedback: null,
  vector: { final: 'f.svg', assets: [{ id: 'fox', name: 'Fox', svg: 'a.svg', png: 'a.png' }, { id: 'mouth', name: 'Mouth', svg: 'b.svg', png: 'b.png' }] },
};
const thumb: ConceptVersion = { ...final, version: 1, round: 1, option: 'A', kind: undefined };
const review = (concept: Partial<Orchestration['concept']> = {}): Orchestration => {
  const o = newOrchestration(0);
  return { ...o, state: 'CONCEPT_REVIEW', concept: { ...o.concept, versions: [thumb, final], step: 'final', picked: 1, ...concept } };
};

describe('B3: note, pin and "Redo this part" on the final concept', () => {
  it('each part has a note box; "Redo this part" sends only that part, with the pin', async () => {
    const run = vi.fn(async () => undefined);
    render(<ConceptPartFix jobId="abc" o={review()} v={final} busy={false} run={run} />);
    const pic = screen.getByRole('img', { name: 'Final concept (version 4)' });
    pic.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.click(pic, { clientX: 100, clientY: 25 });
    expect(screen.getByText(/Pinned at 50% from the left, 25% from the top/)).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: 'Redo this part' });
    expect(buttons).toHaveLength(2);
    expect(buttons[1]).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', { name: 'Note for Mouth' }), 'Smaller tongue');
    await userEvent.click(buttons[1]);
    expect(run).toHaveBeenCalledWith('concept/part', { version: 4, asset: 'mouth', note: 'Smaller tongue', pin: { x: 0.5, y: 0.25 } });
  });

  it('two or more notes can go as one batch', async () => {
    const run = vi.fn(async () => undefined);
    render(<ConceptPartFix jobId="abc" o={review()} v={final} busy={false} run={run} />);
    expect(screen.queryByRole('button', { name: /Redo all/ })).toBeNull();
    await userEvent.type(screen.getByRole('textbox', { name: 'Note for Fox' }), 'Longer tail');
    await userEvent.type(screen.getByRole('textbox', { name: 'Note for Mouth' }), 'Smaller tongue');
    await userEvent.click(screen.getByRole('button', { name: 'Redo all 2 parts with notes' }));
    expect(run).toHaveBeenCalledWith('concept/part', { version: 4, items: [{ asset: 'fox', note: 'Longer tail' }, { asset: 'mouth', note: 'Smaller tongue' }] });
  });

  it('says what the last redo did, or why it failed', () => {
    const { rerender } = render(<ConceptPartFix jobId="abc" o={review({ partRedo: { status: 'failed', from: 4, to: null, parts: ['mouth'], notes: [], at: 1, error: 'It contains a script.' } })} v={final} busy={false} run={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be redrawn.*It contains a script/);
    rerender(<ConceptPartFix jobId="abc" o={review({ partRedo: { status: 'done', from: 3, to: 4, parts: ['mouth'], notes: [], at: 1, error: null } })} v={final} busy={false} run={vi.fn()} />);
    expect(screen.getByText(/Mouth was redrawn \(v3 → v4\)\. Every other part is unchanged\./)).toBeInTheDocument();
  });

  it('the final step of the concept gate shows it; approve still works', async () => {
    const run = vi.fn(async () => undefined);
    const Feedback: FeedbackBox = ({ label, button }) => <div><span>{label}</span><button type="button">{button}</button></div>;
    render(<ConceptGate jobId="abc" o={review()} busy={false} apps="Illustrator / Photoshop" run={run} Feedback={Feedback} />);
    expect(screen.getByRole('textbox', { name: 'Note for Fox' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve final concept (start drawing)' }));
    expect(run).toHaveBeenCalledWith('concept/approve', { version: 4 });
  });
});
