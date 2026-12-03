import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentScreen } from './AgentScreen';
import { newOrchestration } from '../state/orchestration';

const drawingJob = (state: string, blocker: string | null = null) => ({
  id: 'abc123def456', createdAt: 1, status: 'running', styleName: 'Flat vector', templateTitle: 'Fox icon', briefExcerpt: 'A fox',
  message: null, orchestration: { ...newOrchestration(1), state, blocker, pass: 'colour' },
});

function serve(job: ReturnType<typeof drawingJob>) {
  const posts: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      return new Response('{}', { status: 200 });
    }
    if (url.endsWith('/jobs')) return new Response(JSON.stringify({ jobs: [job] }));
    if (url.endsWith('/live')) return new Response(JSON.stringify({ app: 'Illustrator', capture: { state: 'not-open' }, live: { actions: [{ at: 1, text: 'Illustrator: path draw “fox/ears”' }] } }));
    return new Response('{}', { status: 404 });
  }));
  return posts;
}

afterEach(() => vi.unstubAllGlobals());

describe('Agent screen panel', () => {
  it('while drawing: hands-off badge, the app, the last steps, and Pause sends the pause', async () => {
    const posts = serve(drawingJob('PRODUCTION'));
    render(<AgentScreen />);
    expect(await screen.findByText('Drawing — hands off')).toBeInTheDocument();
    expect(await screen.findByText(/path draw “fox\/ears”/)).toBeInTheDocument();
    expect(screen.getByText(/Illustrator · pass colour/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Pause — I'll fix it/ }));
    await waitFor(() => expect(posts).toEqual([{ url: '/api/production/jobs/abc123def456/pause', body: {} }]));
  });

  it('when paused: says how to fix it and Resume sends what the designer fixed', async () => {
    const posts = serve(drawingJob('HUMAN_INTERVENTION_REQUIRED', 'Paused by the designer. Resume continues the same drawing session.'));
    render(<AgentScreen />);
    expect(await screen.findByText(/Paused — fix it, then Resume/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/What you fixed/), 'Rounded the left ear');
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(posts).toEqual([{ url: '/api/production/jobs/abc123def456/resume', body: { feedback: 'Rounded the left ear' } }]));
  });
});
