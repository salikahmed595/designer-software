import { describe, expect, it } from 'vitest';
import * as accounts from './accounts';
import { LOGIN, agentEnv, runOnLogin, subscriptionPreflight, unusedAccountVars } from './accounts';
import { accountProblem } from '../src/state/production';

/** Every credential-style variable a run could be handed, with values that look real. */
const LOADED = {
  PATH: 'C:\\bin', USERPROFILE: 'C:\\Users\\me',
  ANTHROPIC_API_KEY: 'sk-ant-api03-paidPAIDpaidPAID', ANTHROPIC_AUTH_TOKEN: 'tok', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-otherACCOUNT',
  ANTHROPIC_BASE_URL: 'https://gateway.example', ANTHROPIC_CUSTOM_HEADERS: 'x: y', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1',
  OPENAI_API_KEY: 'sk-openai', LUMORA_ANTHROPIC_API_KEY: 'sk-key', LUMORA_CLAUDE_TOKEN_2: 'sk-ant-oat01-backupBACKUP', LUMORA_CLAUDE_TOKEN_10: 'sk-ant-oat01-ten',
  GEMINI_API_KEY: 'g', AWS_SECRET_ACCESS_KEY: 'a', AWS_BEARER_TOKEN_BEDROCK: 'b',
};

describe('one account only: this computer’s Claude login', () => {
  it('has no backup accounts and no fallback of any kind', () => {
    expect(LOGIN).toEqual({ label: 'This computer’s Claude login', kind: 'login', secret: null });
    for (const gone of ['agentAccounts', 'runWithFallback', 'rejectedTokens', 'accountsSummary', 'agentArgs', 'mcpServersFor', 'bareSkillNote']) {
      expect(Object.keys(accounts), gone).not.toContain(gone);
    }
  });

  it('runs once, on the login — a usage limit or a sign-in failure is reported, never retried elsewhere', async () => {
    let calls = 0;
    const r = await runOnLogin(async (acct) => (calls += 1, { problem: 'limit' as const, value: acct.kind }));
    expect(calls).toBe(1);
    expect(r).toEqual({ value: 'login', account: LOGIN, problem: 'limit' });
    expect(await runOnLogin(async () => ({ problem: null, value: 7 }))).toEqual({ value: 7, account: LOGIN, problem: null });
  });
});

describe('agentEnv: no key or token can reach a run', () => {
  it('removes every credential, provider switch and token, whatever is set on this PC', () => {
    const env = agentEnv(LOADED);
    expect(env.PATH).toBe('C:\\bin');
    expect(env.USERPROFILE).toBe('C:\\Users\\me');
    expect(Object.keys(env).sort()).toEqual(['PATH', 'USERPROFILE']);
  });

  it('removes by pattern too, so a credential variable nobody listed is still not passed on', () => {
    const env = agentEnv({ PATH: 'x', SOME_NEW_API_KEY: 'k', MY_ACCESS_TOKEN: 't', X_SECRET: 's', ANTHROPIC_SOMETHING_NEW: 'v', HOME: 'h', TOKENIZERS_PARALLELISM: 'false' });
    expect(env).toEqual({ PATH: 'x', HOME: 'h', TOKENIZERS_PARALLELISM: 'false' });
  });

  it('takes no account and no secret, and never changes the server’s own environment', () => {
    expect(agentEnv.length).toBe(1);
    const copy = { ...LOADED };
    agentEnv(LOADED);
    expect(LOADED).toEqual(copy);
  });
});

describe('subscriptionPreflight (refuses to run while a key or token is set)', () => {
  it('passes on a clean environment', () => {
    expect(subscriptionPreflight({ PATH: 'x' }, '{"theme":"dark"}')).toEqual({ ok: true, problems: [], message: '' });
  });

  it('blocks on ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN and CLAUDE_CODE_OAUTH_TOKEN, and says how to remove them', () => {
    const r = subscriptionPreflight({ ANTHROPIC_API_KEY: 'sk-ant-api03-x', ANTHROPIC_AUTH_TOKEN: ' t ', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-x' }, '');
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']);
    expect(r.message).toMatch(/SetEnvironmentVariable\('CLAUDE_CODE_OAUTH_TOKEN', \$null, 'User'\)/);
    expect(r.message).not.toContain('sk-ant');
  });

  it('ignores empty values, and blocks an apiKeyHelper in the Claude settings', () => {
    expect(subscriptionPreflight({ ANTHROPIC_API_KEY: '  ' }, '').ok).toBe(true);
    expect(subscriptionPreflight({}, JSON.stringify({ apiKeyHelper: 'C:/get-key.cmd' })).problems).toEqual(['apiKeyHelper']);
    expect(subscriptionPreflight({}, '{not json').ok).toBe(true);
  });

  it('names old backup-account variables that are no longer used', () => {
    expect(unusedAccountVars(LOADED)).toEqual(['LUMORA_ANTHROPIC_API_KEY', 'LUMORA_CLAUDE_TOKEN_2', 'LUMORA_CLAUDE_TOKEN_10']);
    expect(unusedAccountVars({ PATH: 'x' })).toEqual([]);
  });
});

describe('accountProblem', () => {
  it('spots usage limits and sign-in failures, and nothing else', () => {
    expect(accountProblem('You’ve hit your 5-hour limit · resets 7:30pm (Asia/Karachi)')).toBe('limit');
    expect(accountProblem("You've hit your weekly limit")).toBe('limit');
    expect(accountProblem('Failed to authenticate. API Error: 401 OAuth access token is invalid.')).toBe('auth');
    expect(accountProblem('Photoshop crashed')).toBeNull();
    expect(accountProblem('')).toBeNull();
  });
});
