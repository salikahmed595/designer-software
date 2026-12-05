import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CharacterCard } from './CharacterCard';
import { parseTraitCard, type MeasuredPalette } from '../state/traits';
import { parseRequirements } from '../state/requirements';

const cli = (result: unknown) => JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(result) });
const parsed = parseTraitCard(cli({
  body: [{ key: 'view_angle', value: 'three-quarter', from: ['picture 1'] }, { key: 'head_type', value: 'snout past the eyes', from: ['picture 1'] }],
  traits: [{ kind: 'hair', label: 'Hair colour', value: 'pink', from: ['picture 1'] }, { kind: 'hair', label: 'Hair colour', value: 'mint', from: ['picture 2'] }],
}), 2);
if (!parsed.ok) throw new Error(parsed.error);
const CARD = parsed.value;
const PALETTE: MeasuredPalette = { swatches: [{ hex: '#F2A3C7', share: 0.4, from: 'picture 1' }, { hex: '#22314F', share: 0.2, from: 'picture 1' }], notes: ['picture 2 could not be read: broken'] };

function stub(reply: unknown, status = 200) {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? 'null')) });
    return new Response(JSON.stringify(reply), { status, headers: { 'Content-Type': 'application/json' } });
  }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const REFINED = '## Subject and identity\n- A fox gamer [client] (R01)';

describe('CharacterCard (E3, E4)', () => {
  it('reads the card, stops on a conflict, then writes the confirmed card and palette into the brief as requirements', async () => {
    const calls = stub({ card: CARD, palette: PALETTE });
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    render(<CharacterCard refined={REFINED} request={() => ({ brief: 'fox' })} busy={false} onConfirm={onConfirm} />);
    await user.click(screen.getByRole('button', { name: /read the character card/i }));
    expect(calls[0]).toEqual({ url: '/api/production/brief/traits', body: { brief: 'fox' } });

    const box = await screen.findByRole('region', { name: /character card/i });
    expect(within(box).getByLabelText(/view angle/i)).toHaveValue('three-quarter');
    expect(box.textContent).toMatch(/from picture 1/);
    // the pictures disagree: confirming is refused until the designer answers
    const conflicts = within(box).getByRole('group', { name: /the brief and the pictures disagree/i });
    await user.click(within(box).getByRole('button', { name: /confirm the card/i }));
    expect(within(box).getByRole('alert')).toHaveTextContent(/answer every conflict first: hair colour/i);
    expect(onConfirm).not.toHaveBeenCalled();
    await user.click(within(conflicts).getByRole('button', { name: 'pink (picture 1)' }));

    // edit the body plan; give the first swatch a part, leave the other unused
    const pose = within(box).getByLabelText(/^pose/i);
    await user.type(pose, 'sitting');
    expect(box.textContent).toMatch(/picture 2 could not be read/);
    await user.type(within(box).getByLabelText(/part for #F2A3C7/i), 'Hair');
    await user.click(within(box).getByRole('button', { name: /confirm the card/i }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    const text = onConfirm.mock.calls[0][0] as string;
    expect(text.startsWith('## Character card')).toBe(true);
    expect(text).toContain('- Hair colour: pink (designer) [answer]');
    expect(text).toContain('- Body plan, pose: sitting (designer) [answer]');
    expect(text).toContain('## Job palette\n- Hair: #F2A3C7 (measured from picture 1) [reference]');
    expect(text).not.toContain('#22314F');
    expect(parseRequirements(text).find((r) => r.text.startsWith('Body plan, view angle'))).toMatchObject({ source: 'reference' });
    expect(text).toContain('A fox gamer [client] (R01)');
  });

  it('says when the card is confirmed, and shows the server’s error plainly', async () => {
    stub({ error: 'Claude’s character card was not the expected JSON. Nothing was changed; try again.' }, 502);
    const user = userEvent.setup();
    render(<CharacterCard refined={'## Character card\n- Body plan, pose: sitting (picture 1) [reference] (R01)'} request={() => ({})} busy={false} onConfirm={() => undefined} />);
    expect(screen.getByRole('status')).toHaveTextContent(/card confirmed/i);
    await user.click(screen.getByRole('button', { name: /read the character card again/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/not the expected JSON/));
  });
});
