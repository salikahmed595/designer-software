import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BriefPage, type Bridge } from './Produce';
import { initialFlow, type FlowState } from '../state/flow';

/** The UP-502 order's character line (owner rule 2026-12-05: existing characters are drawn by the designer). */
const UP502 = 'Characters (all from existing shows or films; fan art): Rias Gremory (from High School DxD), Godzilla, Natsu Dragneel (from Fairy Tail).\nExpressions (quantity 3): Cheeky Blush, Tiny Angry Rage, Overexcited Hype';
const ORIGINAL = 'Three chibi emotes of our own mascot, an original character: a fox knight.';
const EXISTING = /existing film \/ tv \/ game \/ anime character/i;

function stateWith(prompt: string): FlowState {
  const s = initialFlow();
  return { ...s, page: 'brief', brief: { ...s.brief, templateId: 'static-emotes', artStyleId: 'chibi', prompt } };
}

function bridge(): Bridge {
  return {
    health: { online: true, runner: 'claude', detail: 'Ready.' }, jobs: [], offline: false, unreadable: [], activeJobs: 0,
    refresh: vi.fn(async () => undefined),
    send: vi.fn(async () => undefined),
    plan: vi.fn(async () => { throw new Error('no plan in this test'); }),
  } as unknown as Bridge;
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ presets: null, error: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
});
afterEach(() => vi.unstubAllGlobals());

describe('New job: the existing-character box', () => {
  it('is pre-ticked for UP-502-like text, and the job goes straight to the designer (no plan, no AI)', async () => {
    const b = bridge();
    const user = userEvent.setup();
    render(<BriefPage state={stateWith(UP502)} dispatch={vi.fn()} onAddReference={() => undefined} bridge={b} skillMap={null} />);
    const box = screen.getByRole('checkbox', { name: EXISTING });
    expect(box).toBeChecked();
    expect(box).toHaveAccessibleName(/the designer draws this \(hand-made route\)/i);
    await user.click(screen.getByRole('button', { name: /send to the designer/i }));
    await waitFor(() => expect(b.send).toHaveBeenCalledTimes(1));
    expect(b.plan).not.toHaveBeenCalled();
    expect((b.send as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ existingCharacter: true, brief: UP502 });
  });

  it('is not ticked for an original-character brief', () => {
    render(<BriefPage state={stateWith(ORIGINAL)} dispatch={vi.fn()} onAddReference={() => undefined} bridge={bridge()} skillMap={null} />);
    expect(screen.getByRole('checkbox', { name: EXISTING })).not.toBeChecked();
    expect(screen.queryByRole('button', { name: /send to the designer/i })).toBeNull();
  });

  it('the designer can untick it (the client owns the character): the normal AI flow, with the flag false', async () => {
    const b = bridge();
    const user = userEvent.setup();
    render(<BriefPage state={stateWith(UP502)} dispatch={vi.fn()} onAddReference={() => undefined} bridge={b} skillMap={null} />);
    await user.click(screen.getByRole('checkbox', { name: EXISTING }));
    expect(screen.getByRole('checkbox', { name: EXISTING })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    await waitFor(() => expect(b.plan).toHaveBeenCalledTimes(1));
    expect((b.plan as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ existingCharacter: false });
    expect(b.send).not.toHaveBeenCalled();
  });
});
