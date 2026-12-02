/**
 * Which Claude account a run uses — SUBSCRIPTION ONLY (owner's decision, 2026-12-02). Dev server only, this computer only.
 *
 * Tried in this order, moving on ONLY when an account is out of usage or cannot sign in:
 *   1. this computer's Claude login (what `claude` is signed in with),
 *   2. backup Claude subscriptions: env LUMORA_CLAUDE_TOKEN_2, _3, … — each a token from `claude setup-token`
 *      (an OAuth token, `sk-ant-oat…`), passed to the run as CLAUDE_CODE_OAUTH_TOKEN.
 * There is no pay-per-use path: no API key, no bare mode, no gateway, no other provider. Every run's environment has
 * all such variables removed, and subscriptionPreflight() stops runs from starting while one is set.
 * Secrets live only in environment variables — never in the repo, job files, prompts or logs.
 */
export type AccountKind = 'login' | 'token';
export interface AgentAccount { label: string; kind: AccountKind; secret: string | null }
export type AccountProblem = 'limit' | 'auth' | null;
type Env = Record<string, string | undefined>;

const TOKEN_VAR = /^LUMORA_CLAUDE_TOKEN_(\d+)$/;
/** What `claude setup-token` prints: a subscription OAuth token. An API key (`sk-ant-api…`) is never accepted here. */
const SUBSCRIPTION_TOKEN = /^sk-ant-oat[A-Za-z0-9_-]+$/;
/** Set on this PC, either of these makes `claude -p` bill an API account instead of the subscription. */
export const PAID_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const;
/** Credential and provider variables a run must never inherit from the server. */
const STRIPPED_VARS = [
  ...PAID_ENV_VARS, 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY', 'OPENAI_API_KEY', 'LUMORA_ANTHROPIC_API_KEY',
];

const tokenVars = (env: Env) =>
  Object.keys(env)
    .map((name) => ({ name, n: Number(TOKEN_VAR.exec(name)?.[1]), value: env[name]?.trim() ?? '' }))
    .filter((t) => Number.isInteger(t.n) && t.value)
    .sort((a, b) => a.n - b.n);

export function agentAccounts(env: Env): AgentAccount[] {
  const accounts: AgentAccount[] = [{ label: 'This computer’s Claude login', kind: 'login', secret: null }];
  tokenVars(env).filter((t) => SUBSCRIPTION_TOKEN.test(t.value)).forEach((t, i) => accounts.push({ label: `Backup Claude account ${i + 2}`, kind: 'token', secret: t.value }));
  return accounts;
}

/** LUMORA_CLAUDE_TOKEN_n variables that are set but are not subscription tokens (so they are ignored). */
export const rejectedTokens = (env: Env): string[] => tokenVars(env).filter((t) => !SUBSCRIPTION_TOKEN.test(t.value)).map((t) => t.name);

/** The run's environment: the server's, minus every credential and provider switch, plus this account's subscription token. */
export function agentEnv(base: Env, account: AgentAccount): Env {
  const env: Env = {};
  for (const [k, v] of Object.entries(base)) if (!STRIPPED_VARS.includes(k) && !TOKEN_VAR.test(k)) env[k] = v;
  if (account.kind === 'token' && account.secret) env.CLAUDE_CODE_OAUTH_TOKEN = account.secret;
  return env;
}

export interface Preflight { ok: boolean; problems: string[]; message: string }

/**
 * Stops runs while something on this PC would make Claude Code bill an API account: ANTHROPIC_API_KEY or
 * ANTHROPIC_AUTH_TOKEN in the environment, or an `apiKeyHelper` in the user's Claude settings. Runs strip these
 * anyway (agentEnv); refusing to start as well means a mistake is seen and fixed, not silently worked around.
 * `claudeSettingsText` is the text of ~/.claude/settings.json ('' when there is none).
 */
export function subscriptionPreflight(env: Env, claudeSettingsText: string): Preflight {
  const problems: string[] = PAID_ENV_VARS.filter((k) => (env[k] ?? '').trim() !== '');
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
  return { ok: false, problems, message: `Subscription only: Lumora will not start a run that could be billed to an API account. ${parts.join(' ')}` };
}

export function accountsSummary(accounts: AgentAccount[]): string {
  if (accounts.length < 2) return '';
  const names = accounts.map((a, i) => (i === 0 ? 'this computer’s Claude login' : a.label.replace(/^Backup/, 'backup')));
  return `If an account runs out, the next one is used: ${names.join(' → ')}.`;
}

/**
 * Run with each account in turn. Only an account problem (out of usage, cannot sign in) moves on;
 * any other result — success or a drawing failure — is final, so a job is never drawn twice.
 */
export async function runWithFallback<T>(
  accounts: AgentAccount[],
  attempt: (account: AgentAccount, index: number) => Promise<{ problem: AccountProblem; value: T }>,
): Promise<{ value: T; account: AgentAccount; tried: string[]; exhausted: boolean }> {
  const tried: string[] = [];
  let last: { value: T; account: AgentAccount } | null = null;
  for (const [i, account] of accounts.entries()) {
    tried.push(account.label);
    const r = await attempt(account, i);
    last = { value: r.value, account };
    if (!r.problem) return { ...last, tried, exhausted: false };
  }
  if (!last) throw new Error('No Claude account is set up.');
  return { ...last, tried, exhausted: true };
}
