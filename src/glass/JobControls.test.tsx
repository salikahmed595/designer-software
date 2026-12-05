import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { newOrchestration, type Orchestration } from '../state/orchestration';
import { JobSettingsPanel, PartLookPanel } from './JobControls';

const PARTS = [{ id: 'background', name: 'Background', detail: '' }, { id: 'fox', name: 'Fox', detail: '' }, { id: 'fox-mouth', name: 'Fox mouth', detail: '' }];

describe('C4 pause for a quick look (job settings)', () => {
  it('defaults to the riskiest part, names it, and sends the choice with the settings', async () => {
    const onSave = vi.fn(async () => undefined);
    render(<JobSettingsPanel parts={PARTS} onSave={onSave} />);
    const select = screen.getByRole('combobox', { name: /Pause for a quick look after/ });
    expect(select).toHaveValue('auto');
    expect(screen.getByRole('option', { name: /Riskiest part \(now: Fox mouth/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ pauseAfter: 'auto' }));
    await userEvent.selectOptions(select, 'off');
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ pauseAfter: 'off' }));
    await userEvent.selectOptions(select, 'background');
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ pauseAfter: 'background' }));
  });
});

describe('C4 the parked quick look', () => {
  const parked = (over: Partial<Orchestration> = {}): Orchestration => ({
    ...newOrchestration(0), state: 'HUMAN_INTERVENTION_REQUIRED', productionRuns: 1,
    mouthFirst: { seen: ['comp/fox-mouth'], look: { asset: 'fox-mouth', name: 'Fox mouth', stage: 'comp', pass: 'comp', run: 1, at: 5, capture: true, label: 'mouth/teeth' } },
    ...over,
  });

  it('shows the part capture while the job waits on that look', () => {
    render(<PartLookPanel jobId="abc" o={parked()} />);
    expect(screen.getByRole('img', { name: /Fox mouth/ })).toHaveAttribute('src', expect.stringContaining('/api/production/jobs/abc/part-look'));
  });

  it('shows nothing once the job went on, or when there is no capture', () => {
    const { container, rerender } = render(<PartLookPanel jobId="abc" o={parked({ state: 'PRODUCTION' })} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<PartLookPanel jobId="abc" o={parked({ productionRuns: 2 })} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<PartLookPanel jobId="abc" o={parked({ mouthFirst: { seen: [], look: { asset: 'fox-mouth', name: 'Fox mouth', stage: 'comp', pass: 'comp', run: 1, at: 5, capture: false, label: null } } })} />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText(/no capture/i)).toBeInTheDocument();
  });
});
