/**
 * The brief screen's "Use this brief" waits for the confirmed character card. While it waits it must look disabled,
 * not like a bright green button the designer can press.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRIEF_PRESETS } from '../state/brief-refine';
import { briefSignature, initialFlow, type FlowState } from '../state/flow';
import { RefinePanel } from './RefinePanel';

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

function waitingForCard(): FlowState {
  const s = initialFlow();
  const brief = { ...s.brief, templateId: 'mascot' };
  return {
    ...s, brief,
    refine: { forBrief: briefSignature(brief, []), understood: 'a fox mascot', questions: [], answers: {}, skipped: [], refined: '## Must have\n- A fox', used: false },
  };
}

describe('"Use this brief" before the character card is confirmed', () => {
  it('is disabled (attribute), with the reason next to it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ presets: DEFAULT_BRIEF_PRESETS, error: null })));
    render(<RefinePanel state={waitingForCard()} dispatch={() => undefined} request={() => ({})} busy={false} setBusy={() => undefined} onSkip={null} error={null} setError={() => undefined} />);
    expect(await screen.findByText(/Confirm the character card before using this brief/)).toBeInTheDocument();
    const use = screen.getByRole('button', { name: 'Use this brief' });
    expect(use).toBeDisabled();
    expect(use).toHaveClass('btn-primary');
  });

  it('a disabled primary button drops the bright accent fill and glow (the stylesheet)', () => {
    const css = readFileSync(path.join(__dirname, '..', 'index.css'), 'utf8');
    const rule = /\.btn-primary:disabled\s*\{([^}]*)\}/.exec(css);
    expect(rule).not.toBeNull();
    const body = rule![1];
    expect(body).toMatch(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.06\)/);
    expect(body).not.toMatch(/var\(--accent\)/);
    expect(body).toMatch(/box-shadow:\s*none/);
    expect(body).toMatch(/color:\s*var\(--text-muted\)/);
  });
});
