import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CutWarnings } from './CutWarnings';

describe('CutWarnings (see-everything)', () => {
  it('lists every cut so the designer sees it, and shows nothing when nothing was cut', () => {
    const { container, rerender } = render(<CutWarnings warnings={[]} />);
    expect(container.textContent).toBe('');
    rerender(<CutWarnings warnings={['Concept brief: 10 of 12,010 characters were dropped (the limit is 12,000).']} />);
    expect(screen.getByRole('status', { name: 'Cut to fit' }).textContent).toMatch(/Concept brief: 10 of 12,010/);
  });
});
