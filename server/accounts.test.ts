import { describe, expect, it } from 'vitest';
import { accountsSummary, agentAccounts, agentEnv, rejectedTokens, runWithFallback, subscriptionPreflight, type AgentAccount } from './accounts';
import { accountProblem } from '../src/state/production';

const LOGIN: AgentAccount = { label: 'This computer’s Claude login', kind: 'login', secret: null };
const OAT_2 = 'sk-ant-oat01-twoTWOtwoTWOtwoTWOtwoTWO';
const OAT_10 = 'sk-ant-oat01-tenTENtenTENtenTENtenTEN';

describe('agentAccounts (subscription only)', () => {
  it('is just this computer’s login when nothing else is set up', () => {
    expect(agentAccounts({})).toEqual([LOGIN]);
  });

  it('adds backup subscription tokens in number order, and never an API key', () => {
    const accounts = agentAccounts({
      LUMORA_CLAUDE_TOKEN_10: OAT_10, LUMORA_CLAUDE_TOKEN_2: ` ${OAT_2} `, LUMORA_CLAUDE_TOKEN_3: '   ',
      LUMORA_ANTHROPIC_API_KEY: 'sk-ant-api03-paidPAIDpaid', ANTHROPIC_API_KEY: 'sk-ant-api03-paidPAIDpaid', LUMORA_CLAUDE_TOKEN_X: 'ignored',
    });
    expect(accounts.map((a) => [a.kind, a.secret])).toEqual([['login', null], ['token', OAT_2], ['token', OAT_10]]);
    expect(accounts.map((a) => a.label)).toEqual(['This computer’s Claude login', 'Backup Claude account 2', 'Backup Claude account 3']);
  });

  it('refuses a backup "token" that is really a pay-per-use API key, and names the variable', () => {
    const env = { LUMORA_CLAUDE_TOKEN_2: 'sk-ant-api03-paidPAIDpaidPAID', LUMORA_CLAUDE_TOKEN_3: 'not-a-token', LUMORA_CLAUDE_TOKEN_4: OAT_2 };
    expect(agentAccounts(env).map((a) => a.secret)).toEqual([null, OAT_2]);
    expect(rejectedTokens(env)).toEqual(['LUMORA_CLAUDE_TOKEN_2', 'LUMORA_CLAUDE_TOKEN_3']);
  });
});

describe('agentEnv', () => {
  const base = {
    PATH: 'C:\\bin', ANTHROPIC_API_KEY: 'inherited', ANTHROPIC_AUTH_TOKEN: 'inherited', CLAUDE_CODE_OAUTH_TOKEN: 'inherited',
    ANTHROPIC_BASE_URL: 'https://gateway.example', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', OPENAI_API_KEY: 'sk-openai',
    LUMORA_CLAUDE_TOKEN_2: OAT_2, LUMORA_ANTHROPIC_API_KEY: 'sk-key',
  };
  const STRIPPED = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'OPENAI_API_KEY', 'LUMORA_CLAUDE_TOKEN_2', 'LUMORA_ANTHROPIC_API_KEY'];

  it('uses the stored login with no credential or provider variables at all', () => {
    const env = agentEnv(base, LOGIN);
    expect(env.PATH).toBe('C:\\bin');
    for (const k of STRIPPED) expect(env[k], k).toBeUndefined();
  });

  it('gives a backup account only its own subscription token — never an API key', () => {
    const env = agentEnv(base, { label: 'b', kind: 'token', secret: OAT_2 });
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(OAT_2);
    for (const k of STRIPPED.filter((x) => x !== 'CLAUDE_CODE_OAUTH_TOKEN')) expect(env[k], k).toBeUndefined();
  });

  it('never changes the server’s own environment', () => {
    const copy = { ...base };
    agentEnv(base, { label: 'b', kind: 'token', secret: OAT_2 });
    expect(base).toEqual(copy);
  });
});

describe('subscriptionPreflight (blocks runs that could be billed)', () => {
  it('passes on a clean environment', () => {
    expect(subscriptionPreflight({ PATH: 'x' }, '{"theme":"dark"}')).toEqual({ ok: true, problems: [], message: '' });
  });

  it('blocks while ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is set, and says how to remove it', () => {
    const r = subscriptionPreflight({ ANTHROPIC_API_KEY: 'sk-ant-api03-x', ANTHROPIC_AUTH_TOKEN: ' t ' }, '');
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);
    expect(r.message).toMatch(/ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN/);
    expect(r.message).toMatch(/SetEnvironmentVariable/);
    expect(r.message).not.toContain('sk-ant');
  });

  it('ignores empty values, and blocks an apiKeyHelper in the Claude settings', () => {
    expect(subscriptionPreflight({ ANTHROPIC_API_KEY: '  ' }, '').ok).toBe(true);
    const r = subscriptionPreflight({}, JSON.stringify({ apiKeyHelper: 'C:/get-key.cmd' }));
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(['apiKeyHelper']);
    expect(subscriptionPreflight({}, '{not json').ok).toBe(true);
  });
});

describe('accountsSummary', () => {
  it('says nothing extra with one account, and lists the order with more', () => {
    expect(accountsSummary([LOGIN])).toBe('');
    expect(accountsSummary(agentAccounts({ LUMORA_CLAUDE_TOKEN_2: OAT_2 }))).toBe(
      'If an account runs out, the next one is used: this computer’s Claude login → backup Claude account 2.',
    );
  });
});

describe('accountProblem', () => {
  it('spots usage limits and sign-in failures, and nothing else', () => {
    expect(accountProblem('You’ve hit your 5-hour limit · resets 7:30pm (Asia/Karachi)')).toBe('limit');
    expect(accountProblem("You've hit your weekly limit")).toBe('limit');
    expect(accountProblem('Failed to authenticate. API Error: 401 OAuth access token is invalid.')).toBe('auth');
    expect(accountProblem('Invalid API key · Fix external API key')).toBe('auth');
    expect(accountProblem('Credit balance is too low')).toBe('limit');
    expect(accountProblem('Photoshop crashed')).toBeNull();
    expect(accountProblem('')).toBeNull();
  });
});

describe('runWithFallback', () => {
  const accounts = agentAccounts({ LUMORA_CLAUDE_TOKEN_2: OAT_2, LUMORA_CLAUDE_TOKEN_3: OAT_10 });

  it('stops at the first account that works', async () => {
    const seen: string[] = [];
    const r = await runWithFallback(accounts, async (a) => (seen.push(a.kind), { problem: null, value: 0 }));
    expect(seen).toEqual(['login']);
    expect(r).toMatchObject({ value: 0, account: accounts[0], tried: ['This computer’s Claude login'] });
  });

  it('moves to the next subscription account when one is out of usage or cannot sign in', async () => {
    const problems = ['limit', 'auth', null] as const;
    const r = await runWithFallback(accounts, async (_a, i) => ({ problem: problems[i], value: i }));
    expect(r.value).toBe(2);
    expect(r.account.kind).toBe('token');
    expect(r.tried).toHaveLength(3);
  });

  it('does not retry a drawing failure on another account', async () => {
    const seen: number[] = [];
    const r = await runWithFallback(accounts, async (_a, i) => (seen.push(i), { problem: null, value: 1 }));
    expect(seen).toEqual([0]);
    expect(r.value).toBe(1);
  });

  it('returns the last attempt when every account is out — there is no paid fallback', async () => {
    const r = await runWithFallback(accounts, async (_a, i) => ({ problem: 'limit' as const, value: i }));
    expect(r.value).toBe(2);
    expect(r.tried).toHaveLength(3);
    expect(r.exhausted).toBe(true);
  });
});
