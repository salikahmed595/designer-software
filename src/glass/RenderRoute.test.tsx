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
  it('L4: the designer uploads a rough, runs the AI cleanup, then uploads the fixed line', async () => {
    const sha = (c: string) => c.repeat(64);
    const job = {
      id: 'rb-abc123', createdAt: '2026-12-08T10:00:00.000Z', order: 'F-7300', brief: 'An original fox knight', style: 'clean-anime-cel', existingCharacter: false,
      originalCheck: { by: 'Designer A', at: '2026-12-08T10:00:00.000Z' },
      disclosure: { clientTold: true, toldAt: '2026-12-08', wording: CLIENT_LINE, clientChoice: 'ai-assist', reference: 'portal message 1', recordedAt: '2026-12-08T10:00:00.000Z' },
      stage: 'line-art', rounds: [], history: [],
      rough: { sha256: sha('1'), width: 100, height: 100, at: '2026-12-08T10:01:00.000Z' },
      cleanup: { sha256: sha('2'), engine: 'mock', mock: true, licences: { engine: 'mock', mock: true, models: [] }, at: '2026-12-08T10:02:00.000Z' },
    };
    const posts: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (init?.method) { posts.push(url); return json(409, { error: 'Too little was fixed: 0.2% of the lines differ from the AI cleanup.' }); }
      if (url.endsWith('/jobs')) return json(200, { jobs: [job], engine: { name: 'mock', mock: true } });
      return json(200, { job, parts: [] });
    }));
    const user = userEvent.setup();
    render(<RenderRoutePage onBack={() => undefined} />);
    await user.click(await screen.findByRole('button', { name: /F-7300/ }));
    const source = await screen.findByLabelText('Where the lines came from');
    expect(source).toHaveValue('L4'); // a job with a rough opens on the L4 path
    expect(screen.getByAltText('The designer’s rough')).toBeInTheDocument();
    expect(screen.getByAltText('The AI cleanup (mock)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clean up the rough with AI' })).toBeInTheDocument();
    await user.upload(screen.getByLabelText(/Upload the line after you fixed it/), new File([new Uint8Array([1, 2, 3])], 'fixed.png', { type: 'image/png' }));
    expect(posts.at(-1)).toMatch(/\/line-art\?source=L4$/);
    expect(await screen.findByRole('alert')).toHaveTextContent('Too little was fixed');
  });
});
