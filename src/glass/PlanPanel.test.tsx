import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PlanPanel } from './PlanPanel';
import type { DesignPlan } from '../state/plan';

const PLAN: DesignPlan = {
  understood: 'a fox', concept: 'fox knight', composition: '', typography: '', assets: [], assumptions: [], styleNote: null,
  palette: [{ name: 'A', hex: '#111111' }, { name: 'B', hex: '#222222' }],
  parts: [{ name: 'Fox', app: 'Illustrator', detail: 'orange' }],
};
const panel = (plan: DesignPlan) => render(<PlanPanel plan={plan} madeIn="Illustrator" outdated={false} busy={false} onChange={() => undefined} onRedo={async () => true} />);

describe('PlanPanel: nothing is cut silently (see-everything)', () => {
  it('shows what the plan had to cut', () => {
    panel({ ...PLAN, warnings: ['Part "Fox" detail: 50 of 650 characters were dropped (the limit is 600).'] });
    expect(screen.getByRole('status', { name: /cut to fit/i }).textContent).toMatch(/Part "Fox" detail: 50 of 650/);
  });

  it('a long note is not blocked at 500 characters, and a warning says it is kept in full', () => {
    panel(PLAN);
    const note = screen.getByLabelText('What should Claude change?') as HTMLTextAreaElement;
    expect(note.maxLength).toBeGreaterThanOrEqual(8000);
    fireEvent.change(note, { target: { value: 'x'.repeat(2500) } });
    expect(screen.getByText(/kept in full/)).toBeTruthy();
  });
});
