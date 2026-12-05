import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { buildRegistry } from '../state/orchestration';
import { LockParts } from './LockParts';

const plan = { parts: [{ name: 'Background', app: 'Photoshop' as const, detail: '' }, { name: 'Fox', app: 'Illustrator' as const, detail: '' }, { name: 'Fox mouth', app: 'Illustrator' as const, detail: '' }] };
const parts = () => buildRegistry(plan, { text: '' }).map((a) => (a.id === 'fox-mouth' ? a : {
  ...a,
  ...(a.id === 'background' ? { locked: { by: 'designer', at: 1 } } : {}),
  stages: { ...a.stages, comp: { ...a.stages.comp, status: 'passed' as const } },
}));

describe('D1 lock toggle', () => {
  it('locks a finished part, unlocks a locked one, and cannot lock a part with nothing finished', async () => {
    const onToggle = vi.fn(async () => undefined);
    render(<LockParts parts={parts()} busy={false} onToggle={onToggle} />);
    expect(screen.getByText(/1 locked/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Lock Fox' }));
    expect(onToggle).toHaveBeenLastCalledWith('fox', true);
    const unlock = screen.getByRole('button', { name: 'Unlock Background' });
    expect(unlock).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(unlock);
    expect(onToggle).toHaveBeenLastCalledWith('background', false);
    expect(screen.getByRole('button', { name: 'Lock Fox mouth' })).toBeDisabled();
  });

  it('shows nothing without parts', () => {
    const { container } = render(<LockParts parts={[]} busy={false} onToggle={() => undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
