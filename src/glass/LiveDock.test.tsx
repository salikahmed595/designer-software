import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveDock } from './LiveDock';

const APPS = {
  apps: [
    { app: 'Photoshop', capture: { state: 'ok', app: 'Photoshop', title: 'artwork.psd', at: 1 }, agent: null },
    { app: 'Illustrator', capture: { state: 'ok', app: 'Illustrator', title: 'artwork.ai', at: 1 }, agent: { jobId: 'abc123def456', title: 'Fox icon' } },
  ],
};

function serve(focusReply: object = { state: 'focused' }) {
  const posts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(url);
      return new Response(JSON.stringify(focusReply), { status: 200 });
    }
    if (url.endsWith('/apps/live')) return new Response(JSON.stringify(APPS));
    return new Response('{}', { status: 404 });
  }));
  return posts;
}

afterEach(() => vi.unstubAllGlobals());

describe('live dock (right side)', () => {
  it('shows a live Photoshop and a live Illustrator, and marks the one the agent works in', async () => {
    serve();
    render(<LiveDock />);
    const ps = await screen.findByRole('button', { name: /Open the live Photoshop/ });
    const ai = screen.getByRole('button', { name: /Open the live Illustrator/ });
    expect(ps.querySelector('img')?.getAttribute('src')).toMatch(/^\/api\/production\/apps\/photoshop\/live\.jpg\?t=/);
    expect(ai).toHaveTextContent(/Agent working here/);
    expect(ai).toHaveTextContent(/Fox icon/);
    expect(ps).not.toHaveTextContent(/Agent working here/);
  });

  it('one click brings the real app window to the front', async () => {
    const posts = serve();
    render(<LiveDock />);
    await userEvent.click(await screen.findByRole('button', { name: /Open the live Illustrator/ }));
    await waitFor(() => expect(posts).toEqual(['/api/production/apps/illustrator/focus']));
    expect(await screen.findByRole('status')).toHaveTextContent(/Illustrator is in front/);
  });

  it('says so when the app is not open', async () => {
    serve({ state: 'not-open' });
    render(<LiveDock />);
    await userEvent.click(await screen.findByRole('button', { name: /Open the live Photoshop/ }));
    expect(await screen.findByRole('status')).toHaveTextContent(/Photoshop is not open/);
  });

  it('can be folded away and back', async () => {
    serve();
    render(<LiveDock />);
    await screen.findByRole('button', { name: /Open the live Photoshop/ });
    await userEvent.click(screen.getByRole('button', { name: /Hide live apps/ }));
    expect(screen.queryByRole('button', { name: /Open the live Photoshop/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Show live apps/ }));
    expect(await screen.findByRole('button', { name: /Open the live Photoshop/ })).toBeInTheDocument();
  });
});
