import { describe, expect, it } from 'vitest';
import { focusJob, noticeFor, popupFeatures } from './agent-screen';
import { newOrchestration, type Orchestration } from './orchestration';
import type { JobView } from './production';

const job = (id: string, createdAt: number, o: Partial<Orchestration> | null): JobView =>
  ({ id, createdAt, status: 'running', styleName: 'Flat vector', templateTitle: 'Icon', briefExcerpt: 'A fox icon', orchestration: o ? { ...newOrchestration(1), ...o } : undefined }) as unknown as JobView;

describe('which job the agent screen follows', () => {
  it('the job that is drawing, hands off', () => {
    const f = focusJob([job('a', 1, { state: 'PASS_REVIEW' }), job('b', 2, { state: 'PRODUCTION' })]);
    expect(f).toMatchObject({ badge: 'drawing', job: { id: 'b' } });
    expect(f.label).toMatch(/hands off/i);
  });

  it('a question from the agent needs the designer, even while it draws', () => {
    const q = { question: 'Ears pointed or round?', why: '', options: ['Pointed', 'Round'], asset: null, run: 1, at: 1 };
    expect(focusJob([job('a', 1, { state: 'PRODUCTION', question: q })])).toMatchObject({ badge: 'needs-you', job: { id: 'a' } });
  });

  it('no drawing: a gate waiting for the designer, then a paused job', () => {
    expect(focusJob([job('a', 1, { state: 'CONCEPT_REVIEW' })])).toMatchObject({ badge: 'needs-you' });
    expect(focusJob([job('a', 1, { state: 'FINAL_REVIEW' })]).label).toMatch(/needs you/i);
    const paused = focusJob([job('p', 1, { state: 'HUMAN_INTERVENTION_REQUIRED', blocker: 'Paused by the designer. Resume continues the same drawing session.' })]);
    expect(paused).toMatchObject({ badge: 'paused', job: { id: 'p' } });
    expect(focusJob([job('x', 1, { state: 'HUMAN_INTERVENTION_REQUIRED', blocker: 'The stage failed twice.' })])).toMatchObject({ badge: 'needs-you' });
  });

  it('idle when nothing is drawing or waiting (finished, cancelled and non-orchestrated jobs are ignored)', () => {
    expect(focusJob([job('a', 1, { state: 'DELIVERED' }), job('b', 2, { state: 'CANCELLED' }), job('c', 3, null)])).toEqual({ badge: 'idle', job: null, label: 'Idle — nothing is drawing' });
    expect(focusJob([])).toMatchObject({ badge: 'idle' });
  });
});

describe('notifications', () => {
  it('one notice when a job starts needing the designer, none while it stays the same or while drawing', () => {
    const drawing = focusJob([job('a', 1, { state: 'PRODUCTION' })]);
    const gate = focusJob([job('a', 1, { state: 'PASS_REVIEW' })]);
    expect(noticeFor(null, drawing)).toBeNull();
    const n = noticeFor(drawing, gate);
    expect(n).toMatchObject({ title: expect.stringMatching(/needs you/i) });
    expect(n!.body).toContain('Icon');
    expect(noticeFor(gate, gate)).toBeNull();
  });
});

describe('popup position', () => {
  it('opens the agent screen as a popup exactly on the panel rectangle', () => {
    expect(popupFeatures({ x: 3420, y: 0, w: 420, h: 1032 })).toBe('popup,left=3420,top=0,width=420,height=1032');
  });
});
