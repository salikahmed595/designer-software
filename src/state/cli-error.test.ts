import { describe, expect, it } from 'vitest';
import { explainCliError } from './cli-error';
import { parseQuestions } from './brief-refine';
import { readPlanReply } from './plan';

const PAST_DUE = "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly), or use an Anthropic API key instead";
const reply = (text: string) => JSON.stringify({ type: 'result', is_error: true, result: text });

describe('explainCliError (subscription only, never an API key)', () => {
  it('turns the past-due error into a studio message without API-key advice', () => {
    const m = explainCliError(PAST_DUE);
    expect(m).toMatch(/subscription/i);
    expect(m).toContain('https://claude.ai/settings/billing');
    expect(m.toLowerCase()).not.toContain('api key instead');
    expect(m.toLowerCase()).not.toContain('use an anthropic api key');
  });

  it('drops an API-key suggestion from any other error', () => {
    expect(explainCliError('Something failed, or use an Anthropic API key instead.')).toBe('Something failed.');
  });

  it('keeps other errors as they are, cut to 300 characters', () => {
    expect(explainCliError('Overloaded')).toBe('Overloaded');
    expect(explainCliError('x'.repeat(500))).toHaveLength(300);
  });

  it('is used by the brief refiner and the planner', () => {
    const q = parseQuestions(reply(PAST_DUE));
    expect(q.ok).toBe(false);
    if (!q.ok) expect(q.error.toLowerCase()).not.toContain('api key instead');
    const p = readPlanReply(reply(PAST_DUE));
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.error.toLowerCase()).not.toContain('api key instead');
  });
});
