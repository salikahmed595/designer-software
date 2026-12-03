/**
 * Claude Code's own error text, made safe to show a designer. Lumora runs on this PC's Claude subscription only
 * (owner, 2026-12-02: no API keys of any kind, no fallback), so the CLI's advice to "use an Anthropic API key
 * instead" is never passed on.
 */
const PAST_DUE = /can.t use your Claude subscription|payment is past due/i;
const KEY_ADVICE = /,?\s*(or\s+)?use an Anthropic API key instead\.?/gi;

export function explainCliError(text: string): string {
  if (PAST_DUE.test(text)) {
    return 'Claude Code cannot use the Claude subscription on this PC, usually because a payment is past due. The owner pays or renews at https://claude.ai/settings/billing, then tries again. Lumora runs on the subscription only, never an API key.';
  }
  const cleaned = text.replace(KEY_ADVICE, '').trim();
  const ended = cleaned !== text.trim() && !/[.!?]$/.test(cleaned) ? `${cleaned}.` : cleaned;
  return ended.slice(0, 300);
}
