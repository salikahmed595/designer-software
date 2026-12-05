import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RunMapPanel } from './RunMap';
import type { RunMap } from '../state/studio-live';

const MAP: RunMap = {
  parts: ['background', 'fox', 'fox-mouth'], stages: ['comp'], drift: null,
  steps: [
    { n: 1, total: 3, asset: 'background', stage: 'comp', label: 'Background shapes', status: 'done', startedAt: 0, doneAt: 60_000, summary: 'Sky blocked in' },
    { n: 2, total: 3, asset: 'fox', stage: 'comp', label: 'Fox body', status: 'now', startedAt: 60_000 },
    { n: 3, total: 3, asset: 'fox-mouth', stage: 'comp', label: 'Mouth and teeth', status: 'planned' },
  ],
  flags: [{ at: 70_000, asset: 'fox', confidence: 'low', worry: 'Left hand may read as 6 fingers at 28 px', step: 2 }],
};
const NAMES = { background: 'Background', fox: 'Fox', 'fox-mouth': 'Fox mouth' };

function show(over: Partial<Parameters<typeof RunMapPanel>[0]> = {}) {
  const run = vi.fn(async () => undefined);
  render(<RunMapPanel map={MAP} names={NAMES} breakpoints={[]} run={run} busy={false} at={70_000} {...over} />);
  return run;
}

describe('run map panel (E6)', () => {
  it('shows the list with now, the next stop and the time left as an estimate range', () => {
    show();
    expect(screen.getByText(/Now: step 2 of 3/)).toHaveTextContent('Fox · Colour comp');
    expect(screen.getByText(/Next stop:/)).toHaveTextContent(/the gate at the end of this pass, after step 3/);
    expect(screen.getByText(/left \(estimate/)).toHaveTextContent(/About 2 min left/);
    const list = screen.getByRole('list', { name: 'Steps of this pass' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(/Done.*Sky blocked in/);
  });

  it('"stop after this part" toggles send the designer’s stops; a stop becomes the next stop', async () => {
    const run = show({ breakpoints: ['fox-mouth/comp'] });
    expect(screen.getByText(/Next stop:/)).toHaveTextContent(/your stop after step 3/);
    await userEvent.click(screen.getByRole('checkbox', { name: /Stop after step 2/ }));
    expect(run).toHaveBeenCalledWith('breakpoints', { breakpoints: ['fox-mouth/comp', 'fox/comp'] });
    expect(screen.queryByRole('checkbox', { name: /Stop after step 1/ })).toBeNull(); // done steps have no stop
  });

  it('only steps not started yet can be edited, and the edit goes to the agent as guidance', async () => {
    const run = show();
    await userEvent.click(screen.getByText(/Change the steps not started yet/));
    const name = screen.getByRole('textbox', { name: /Step 3 name/ });
    expect(screen.queryByRole('textbox', { name: /Step 2 name/ })).toBeNull();
    await userEvent.clear(name);
    await userEvent.type(name, 'Mouth first, small teeth');
    await userEvent.click(screen.getByRole('button', { name: /Send the new steps/ }));
    expect(run).toHaveBeenCalledWith('guide', { text: expect.stringContaining('3/3 fox-mouth comp — Mouth first, small teeth') });
  });

  it('C3: each code check of a risky part is one result line, newest first', () => {
    show({ map: { ...MAP, checks: [
      { at: 1, asset: 'fox-mouth', stage: 'comp', status: 'ok', text: 'Fox mouth · Colour comp: counts OK (4 upper teeth).' },
      { at: 2, asset: 'fox', stage: 'comp', status: 'fail', text: 'Fox · Colour comp: hand-L has 6 fingers; the plan says 5.' },
    ] } });
    const lines = within(screen.getByRole('list', { name: 'Part checks by code' })).getAllByRole('listitem');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toHaveTextContent('Check failed: Fox · Colour comp: hand-L has 6 fingers; the plan says 5.');
    expect(lines[1]).toHaveTextContent(/Check OK: Fox mouth/);
  });

  it('a drifted plan is a warning; unsure flags are pins that do not stop anything', () => {
    show({ map: { ...MAP, drift: 'Plan drifted: Step 2 is not in the plan.' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Plan drifted/);
    const pins = screen.getByRole('list', { name: /unsure/i });
    expect(pins).toHaveTextContent(/Fox.*Left hand may read as 6 fingers/);
    expect(pins).toHaveTextContent(/low confidence/);
  });

  it('says so when the agent has not posted a plan yet', () => {
    show({ map: undefined });
    expect(screen.getByText(/has not posted its step plan/)).toBeInTheDocument();
  });
});
