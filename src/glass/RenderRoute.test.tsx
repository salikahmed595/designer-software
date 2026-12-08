import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RenderRoutePage } from './RenderRoute';
import { BLOCK_TEXT, CLIENT_LINE } from '../state/render-route';

const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

describe('AI colour route screen', () => {
  it('shows test mode and sends the order-time disclosure with the agreed wording; a fan-art block is shown plainly', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (!init?.method) return json(200, { jobs: [], engine: { name: 'mock', mock: true } });
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return json(422, { error: BLOCK_TEXT['fan-art'], code: 'fan-art' });
    }));
    const user = userEvent.setup();
    render(<RenderRoutePage onBack={() => undefined} />);
    expect(await screen.findByText(/Test mode:/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Order number'), 'F-7200');
    await user.type(screen.getByLabelText('Brief'), 'Pikachu emote set');
    // the brief itself already warns before anything is sent
    expect(screen.getByText(BLOCK_TEXT['fan-art'])).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Your name/), 'Designer A');
    await user.click(screen.getByLabelText(/no existing film/));
    await user.type(screen.getByLabelText(/Order message or note id/), 'portal message 9');
    await user.click(screen.getByLabelText(/The client was told/));
    await user.click(screen.getByRole('button', { name: 'Start this order' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('hand-made route');
    expect(calls[0].body).toMatchObject({ order: 'F-7200', disclosure: { clientTold: true, wording: CLIENT_LINE, clientChoice: 'ai-assist', reference: 'portal message 9' }, originalConfirmed: { confirmed: true, by: 'Designer A' } });
  });

  it('shows the not-told block from the server', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => (init?.method
      ? json(422, { error: BLOCK_TEXT['not-told'], code: 'not-told' })
      : json(200, { jobs: [], engine: { name: 'mock', mock: true } }))));
    const user = userEvent.setup();
    render(<RenderRoutePage onBack={() => undefined} />);
    await user.type(await screen.findByLabelText('Order number'), 'F-7201');
    await user.type(screen.getByLabelText('Brief'), 'An original robot');
    await user.click(screen.getByRole('button', { name: 'Start this order' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('not told at order time'));
  });
});
