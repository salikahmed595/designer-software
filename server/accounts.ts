/**
 * The one account Lumora uses: THIS COMPUTER'S OWN CLAUDE LOGIN (what `claude` is signed in with). Owner's decision,
 * 2026-12-02: subscription only, no fallback of any kind, zero API keys. Dev server only, this computer only.
 *
 *  - There are no backup accounts and nothing to switch to. A run happens once, on the login. If the plan's usage
 *    limit is hit, the job stops and waits for the owner; it never moves to another account or a paid service.
 *  - No key or token can reach a run: agentEnv() takes no secret and removes every credential-style variable from
 *    the run's environment, by name and by pattern.
 *  - subscriptionPreflight() refuses to start runs while a key or token is set on this PC, so a mistake is seen
 *    and fixed, not silently worked around.
 */
export interface AgentAccount { label: string; kind: 'login'; secret: null }
export type AccountProblem = 'limit' | 'auth' | null;
type Env = Record<string, string | undefined>;

export const LOGIN: AgentAccount = { label: 'This computer’s Claude login', kind: 'login', secret: null };

/** Set on this PC, any of these makes `claude -p` use something other than the stored subscription login. */
export const BLOCKING_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] as const;
/** Variables a run never inherits: provider settings by prefix, and anything named like a credential. */
const STRIP_PREFIX = /^(ANTHROPIC_|OPENAI_|GEMINI_|GOOGLE_API|AWS_|AZURE_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH|LUMORA_CLAUDE_TOKEN_|LUMORA_ANTHROPIC_|LUMORA_OPENAI_)/i;
const STRIP_SUFFIX = /(_KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)$/i;
const OLD_ACCOUNT_VAR = /^(LUMORA_ANTHROPIC_API_KEY|LUMORA_CLAUDE_TOKEN_(\d+))$/;

/** A run's environment: the server's, minus every credential and provider variable. Nothing is ever added. */
export function agentEnv(base: Env): Env {
  const env: Env = {};
  for (const [k, v] of Object.entries(base)) if (!STRIP_PREFIX.test(k) && !STRIP_SUFFIX.test(k)) env[k] = v;
  return env;
}

/** One attempt, on the login. The problem (usage limit, sign-in) is returned for the caller to report. */
export async function runOnLogin<T>(
  attempt: (account: AgentAccount) => Promise<{ problem: AccountProblem; value: T }>,
): Promise<{ value: T; account: AgentAccount; problem: AccountProblem }> {
  const r = await attempt(LOGIN);
  return { value: r.value, account: LOGIN, problem: r.problem };
}

/** Variables from the removed backup-account feature that are still set (they are ignored and never passed on). */
export function unusedAccountVars(env: Env): string[] {
  return Object.keys(env)
    .filter((k) => OLD_ACCOUNT_VAR.test(k) && (env[k] ?? '').trim() !== '')
    .sort((a, b) => Number(OLD_ACCOUNT_VAR.exec(a)?.[2] ?? -1) - Number(OLD_ACCOUNT_VAR.exec(b)?.[2] ?? -1));
}

export interface Preflight { ok: boolean; problems: string[]; message: string }

/**
 * Stops runs while this PC is set up to use a key or another account: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or
 * CLAUDE_CODE_OAUTH_TOKEN in the environment, or an `apiKeyHelper` in the user's Claude settings.
 * `claudeSettingsText` is the text of ~/.claude/settings.json ('' when there is none).
 */
export function subscriptionPreflight(env: Env, claudeSettingsText: string): Preflight {
  const problems: string[] = BLOCKING_ENV_VARS.filter((k) => (env[k] ?? '').trim() !== '');
  try {
    const helper = (JSON.parse(claudeSettingsText) as { apiKeyHelper?: unknown } | null)?.apiKeyHelper;
    if (typeof helper === 'string' && helper.trim() !== '') problems.push('apiKeyHelper');
  } catch {
    /* no settings file, or not JSON: nothing to check */
  }
  if (problems.length === 0) return { ok: true, problems, message: '' };
  const vars = problems.filter((p) => p !== 'apiKeyHelper');
  const parts = [
    vars.length ? `${vars.join(' and ')} ${vars.length > 1 ? 'are' : 'is'} set on this computer. Remove ${vars.length > 1 ? 'them' : 'it'} (PowerShell: ${vars.map((v) => `[Environment]::SetEnvironmentVariable('${v}', $null, 'User')`).join('; ')}), then restart Lumora.` : '',
    problems.includes('apiKeyHelper') ? 'Your Claude settings (~/.claude/settings.json) have an apiKeyHelper, which makes Claude Code use an API key. Remove that line, then restart Lumora.' : '',
  ].filter(Boolean);
  return { ok: false, problems, message: `Subscription login only: Lumora will not start a run while a key or token is set. ${parts.join(' ')}` };
}
