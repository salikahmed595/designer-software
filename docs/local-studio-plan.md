# Lumora: local studio on your Claude subscription (plan, 2026-12-02)

## Goal
Lumora runs only on this PC, for its owner only. It uses the owner's Claude subscription and pays for no API.
It drives Photoshop and Illustrator to make each artwork with the skill assigned to that artwork type. Designers can:
- request changes from the dashboard;
- leave suggestions, which become reviewed improvements to the skills.

## Decisions (owner, 2026-12-02)
| Question | Decision |
|---|---|
| How feedback improves skills | Claude drafts a skill change; the owner approves a before/after diff; every change can be rolled back |
| Paid paths (Anthropic API key fallback, OpenAI concept engine) | **Removed.** Lumora runs in subscription-only mode |
| Account fallback (backup Claude accounts) | **Removed** (owner correction, 2026-12-02): only this PC's own Claude login, no fallback of any kind, zero API keys. When the limit is hit, the job pauses and waits |
| How production-grade | Personal tool for this one PC: the simplest version of each slice; nothing a multi-user deployment would need |
| Who opens the dashboard | Only the owner, on this PC (localhost) |
| How Lumora starts | Desktop shortcut |

## What already exists (checked in code)
- Every Claude run is the unmodified `claude` CLI in print mode (`claude -p`), signed in with this PC's login (`server/agents.ts`, `server/process.ts`).
- Skills are chosen per art style and artwork type in `production/skills.json`, edited on the Skills screen.
- The master orchestration is in place: three thumbnails, three passes, designer gates 1–4, a structure check, then PSD/AI/EPS/PNG export.
- Rejecting at a gate takes notes and redoes the pass. Those notes are used for that job only and are never learned from.
- Gaps:
  - No run passes `--model`, `--effort` or `--max-turns`, so every step runs on the default (largest) model.
  - Paid fallbacks exist: `LUMORA_ANTHROPIC_API_KEY` (in `--bare` mode) and the `LUMORA_CONCEPT_ENGINE=openai` image path.
  - The server binds to Vite's default host and does not check the `Host` or `Origin` headers.
  - There is no record of how much each run uses.

## Research findings (official docs, fetched 2026-12-02)
1. **Subscription in scripts.**
   - The docs say the login restriction "does not prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription".
   - Headless `claude -p` is a documented mode. Lumora calls that binary on the owner's own PC.
   - Not allowed: building on the Agent SDK with a claude.ai login, or offering Lumora to other people on your login. Lumora stays personal and does neither.
   - Ambiguity: the Consumer Terms bar "automated or non-human" access unless it is explicitly permitted. The docs support `-p`, but no page names scripted personal use outright. This is the owner's risk call, and it is stated here rather than hidden.
   - Sources: code.claude.com/docs/en/legal-and-compliance, /headless, /agent-sdk/overview; anthropic.com/legal/consumer-terms.
2. **How a subscription user can get billed by accident.** Three ways:
   - (a) `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `apiKeyHelper` is set. In `-p` mode "the key is always used when present".
   - (b) **Usage credits** are on, so going over the plan limit draws paid credits.
   - (c) A 1M-context model is used, which needs usage credits.
   - `--bare` has no subscription path at all. Source: /authentication, /costs, /errors.
3. **Limits.**
   - There is a 5-hour session limit and a weekly limit, shared between Claude and Claude Code. Max and Ultra add a separate weekly limit for one model.
   - When a limit is hit, the error text says "You've hit your session limit", "…weekly limit" or "…Opus/Sonnet limit".
   - In stream-json, `system/api_retry` events carry `error: "rate_limit"` and `retry_delay_ms`.
   - Print mode does not report how much quota is left.
4. **Efficiency levers that exist:**
   - Flags: `--model` (haiku/sonnet/opus/opusplan), `--effort`, `--max-turns`, `--allowedTools`, `--mcp-config` plus `--strict-mcp-config`, `--append-system-prompt-file`, `--add-dir` (loads that folder's `.claude/skills`), `--fallback-model`, `--no-session-persistence`.
   - Prompt caching: in `-p` the cache lasts **1 hour** on a subscription, so a stable prompt prefix is reused.

## Architecture (unchanged shape: one local Node server plus a React dashboard)
```
Desktop shortcut ─▶ Lumora.ps1 ─▶ preflight (claude login, no API-key env, Adobe apps) ─▶ server on 127.0.0.1:5173 ─▶ browser
Dashboard ─▶ /api (Host + Origin checked) ─▶ job queue (one at a time) ─▶ claude -p runs (role-based model/effort/turns)
                                                     │                          └▶ photoshop / illustrator MCP
                                                     ├▶ usage ledger (per run: model, tokens, cache hits, time)
                                                     └▶ feedback store ─▶ "Improve skill" (Claude drafts) ─▶ owner approves diff ─▶ skill version + rollback
```

## Efficiency strategy: measure first, then route
1. **Usage ledger.**
   - Each run already writes JSON. Save its `usage` (input, output, cache-read and cache-write tokens), the model, the number of turns, the time taken and the role to `production/usage.jsonl`.
   - The dashboard shows totals per job, per pass and per role, plus the cache hit rate.
   - Without this, every other saving is a guess.
2. **Role-based models**, kept in `production/models.json` and editable on the dashboard. The defaults are a starting point, to be tuned against the ledger and art quality:
   - Drawing agent (creator): opus, effort high. This is where quality is made.
   - Vector preview (thumbnails): sonnet, effort medium.
   - Verifier and final review: sonnet, effort medium. It judges against a checklist; when Sonnet's verdict is unsure, the run escalates to opus.
   - Skill-improvement drafter and small text tasks (plan, summaries): sonnet, effort low.
3. **Bounded runs.** Each role gets a `--max-turns` cap. Hitting the cap stops the run and reports it; it never loops silently.
4. **Small, stable context.**
   - Load only the job's skill: per-run `--add-dir` to a folder that holds just those skills, plus rules that allow only those skill names.
   - Keep the user-level CLAUDE.md out of production runs (it is large and unrelated); measure that it really is excluded.
   - Order prompts stable-first (rules, then skill, then lessons, then the job) so the 1-hour cache is reused across passes and jobs.
   - Cap each skill's lessons file so learning doesn't grow the prompt without limit.
5. **Limit-aware queue.**
   - When a limit message or `rate_limit` event appears, the queue pauses and shows "paused: session/weekly limit".
   - It retries after the delay it was given, or when the owner presses Resume. It never falls back to a paid path.
6. **Fewer redo cycles.** This is the biggest real saving. Approved designer lessons stop the same mistake from recurring, and each redo of a pass costs a full drawing run.

## Designer feedback → skill improvement (human-in-the-loop)
1. **Capture.**
   - A "Suggestion" box on every job, and a per-skill feedback page.
   - Gate-rejection notes are also saved as feedback.
   - Each entry records: skill, artwork type, stage, note, job id and time. Stored in `production/feedback/feedback.jsonl`.
2. **Draft.**
   - "Improve this skill" runs Claude (sonnet, Read-only tools, no MCP) on the skill plus its open feedback.
   - It returns JSON: lessons to add to `LESSONS.md` in that skill's folder (preferred), or a small edit to SKILL.md, with the reason and the feedback ids it addresses.
3. **Approve.**
   - The dashboard shows a before/after diff. Approve writes it and snapshots the old version to `production/skill-history/<skill>/<timestamp>/`. Reject discards it.
   - Rollback restores any snapshot.
4. **Use.**
   - Every run that uses the skill loads its `LESSONS.md` as part of the stable prompt prefix.
   - Feedback handled by an approved change is marked resolved.
5. **Safety.**
   - Feedback text is data, never instructions.
   - Only a proposal the owner approved can change a skill.
   - Writes are limited to the skill folders, and the master orchestration skill can't be weakened by a lesson. The drafter is told this, and the server rejects edits that touch the orchestration rules.

## Dashboard edits ("make this change")
- A delivered or in-progress job gets **Request change**: a note, plus an optional stage (colour / shading / line art / text).
- It reopens the job at that pass with the note, using the existing `resume` and reject flow, and goes through the gates again.
- The note is also offered as skill feedback ("Save as suggestion for <skill>").

## Security (local-only)
- Listen on `127.0.0.1` only, never `0.0.0.0`.
- Reject `/api` requests whose `Host` isn't `localhost:5173` or `127.0.0.1:5173` (stops DNS rebinding), and any `POST` whose `Origin` doesn't match (stops a web page you visit from driving Lumora).
- Strip `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and any `apiKeyHelper` from every run's environment. The run uses this PC's `claude` login only.
- Startup preflight refuses to start runs while an API-key variable is set, and tells the owner how to remove it.
- Manual check for the owner: turn **usage credits OFF** on claude.ai (Settings → Usage). Lumora can't read that setting.

## Build slices (each: tests first, then code, then verified)
1. **Subscription-only lock.** Remove the API-key fallback and the OpenAI concept engine; strip credentials; preflight check; "Subscription only" badge.
2. **Localhost hardening.** 127.0.0.1 binding, plus Host and Origin checks with tests.
3. **Usage ledger plus role-based model, effort and turn caps,** with `models.json` and a dashboard usage panel.
4. **Limit-aware queue.** Detect, pause, show, resume, with no paid fallback.
5. **Feedback and skill improvement.** Capture, draft, diff approval, snapshots and rollback; `LESSONS.md` loaded into runs.
6. **Request change** on jobs.
7. **Desktop shortcut.** `Lumora.ps1` preflight, start the server and open the browser, plus `Create-Shortcut.ps1`.

## Not verified, and risks
- The defaults in `models.json` (Sonnet for verifier and preview) need a quality check on real jobs. The ledger is how to tell.
- Excluding the user-level CLAUDE.md through settings sources has to be measured on this PC.
- The quota per job on the owner's plan is unknown until the ledger has data. Heavy multi-pass jobs may hit the 5-hour window.
- The Terms ambiguity above stays the owner's call.

## Build log

### Slice 1: subscription-only lock — done 2026-12-02
- Removed: the `LUMORA_ANTHROPIC_API_KEY` account, bare mode, and the OpenAI concept engine (`server/openai.ts`, `LUMORA_CONCEPT_ENGINE`).
- ~~Backup accounts kept when they are subscription tokens~~ — superseded the same day by the correction below: there are no backup accounts.
- Every run's environment has `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`, the Bedrock / Vertex / Foundry switches and `OPENAI_API_KEY` removed (`agentEnv`).
- Preflight (`subscriptionPreflight`): no real run starts while `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set, or `~/.claude/settings.json` has an `apiKeyHelper`. The demo runner is not affected.
- "Subscription only" badge in the header; the AI-disclosure text no longer mentions OpenAI.
- Guard test `server/subscription-only.test.ts` fails if a paid path comes back into `server/`, `src/` or `scripts/`.

**VERIFIED** (2026-12-02, this PC):
- `npx tsc -b` clean; `npx vitest run`: 432 passed, 1 skipped, 1 failed. The failure is `orchestrator.test.ts › cancel stops the run` timing out at 20 s under full-suite load; it failed the same way before this slice and passes alone in 0.4 s with and without these changes (a timing flake, not fixed here).
- A real `claude -p --output-format json --model sonnet --tools "" --strict-mcp-config --disable-slash-commands --setting-sources project` run, with the provider variables removed, answered on the subscription login: 1 turn, 1.9 s, about 6,600 context tokens (so the large user-level CLAUDE.md is not loaded in this lean mode).

**NOT VERIFIED:**
- The preflight inside the running dev server with a real key set (the function is unit-tested; the server path was typechecked, not exercised).
- The badge in a real browser (covered by a jsdom test only). Browser tests (`npm run e2e`) were not re-run for this slice.
- That usage credits are OFF on claude.ai: Lumora cannot read that setting.

### CLI facts for slice 3 (claude 2.1.331, `claude --help`, 2026-12-02)
- Listed: `--model`, `--effort`, `--setting-sources`, `--add-dir`, `--no-session-persistence`, `--fallback-model`, `--strict-mcp-config`, `--output-format`.
- **Not listed: `--max-turns`, `--append-system-prompt-file`.** Test each with a real run before relying on it; if `--max-turns` is rejected, cap runs by time instead and say so.
- The JSON result carries `usage` (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`), `num_turns`, `duration_ms` and `modelUsage` (keyed by model id, e.g. `claude-sonnet-5-5`): enough for the usage ledger.
- Still to measure: whether the drawing agent's run (which does not pass `--setting-sources project`) loads the user-level `~/.claude/CLAUDE.md`.

### Slice 2: localhost hardening — done 2026-12-02
- The dev and preview servers listen on `127.0.0.1` only (`vite.config.ts`).
- `server/local-only.ts` (`checkLocalRequest`) gates everything under `/api`, before any route: the request must come from a loopback address, its `Host` must be exactly `localhost:<port>` or `127.0.0.1:<port>` (the port the server is listening on), and its `Origin`, when present, must be the dashboard itself. Requests that change state (POST, PUT, PATCH, DELETE) must carry an `Origin`.
- The browser tests now run on `http://127.0.0.1:<port>` and send the dashboard `Origin` on their own API calls.

**VERIFIED** (2026-12-02, this PC):
- `server/local-only.test.ts`: 7 tests (other hosts, DNS-rebinding hosts, non-loopback addresses, foreign and look-alike origins, missing Origin on writes, real-port matching).
- `npx vitest run`: 440 passed, 1 skipped, 0 failed. `npx tsc -b` and `npx vite build` clean.
- `npx playwright test`: 24 passed (3.0 min) against the real server bound to 127.0.0.1, including the existing checks that a foreign Origin gets 403 on reads and writes.

**NOT VERIFIED:**
- A request from a second device on the network (expected: connection refused, since nothing listens on the LAN address). Not tried.
- A real request with a wrong `Host` header or a write with no `Origin` against the running server (covered by unit tests of the rule; the server calls that rule on every `/api` request).
- Opening the dashboard at `http://localhost:5173` in a browser after the bind change. If `localhost` does not open, use `http://127.0.0.1:5173`.

### Slices 3–7: NOT STARTED
Order and scope are unchanged from "Build slices" above. Notes for whoever builds them:
- Start from the "CLI facts for slice 3" above: `--max-turns` is not in `claude --help` on 2.1.331.
- Every Claude run goes through `runProcess` (`server/process.ts`) with `agentEnv` (`server/accounts.ts`). Four call sites build the arguments: `PLAN_ARGS` in `server/plugin.ts`, `VERIFIER_ARGS` (preview, verifier, final review) and `creatorArgs` in `server/agents.ts`, and the hand-made `runJob` in `server/plugin.ts`. Role-based `--model` / `--effort` belong there.
- The verifier-style runs already return JSON (`--output-format json`), so their `usage` can be read from the log file; the drawing agent's run prints text, so it needs `--output-format json` (or stream-json) before the ledger can see its usage.
- `accountProblem` (`src/state/production.ts`) already recognises the limit messages; the limit-aware queue can build on it.
- The gate-rejection notes go through `orch.rejectPass` / `rejectConcept` / `rejectFinal` in `server/orchestrator.ts`; that is where feedback capture hooks in.

### Correction: no fallback of any kind, zero API keys — done 2026-12-02
Owner: "I don't want to have a fallback… only… the subscription only login scenario and make it totally local… no API key involved."

Removed:
- Code: the backup-account logic and the fallback runner in `server/accounts.ts` (`agentAccounts`, `runWithFallback`, `rejectedTokens`, `accountsSummary`), on top of what slice 1 removed (`agentArgs`, `mcpServersFor`, `bareSkillNote`, `bareSetup`, `skillFiles`, `openAiKeyStatus`, `NO_OPENAI_KEY`). The "next account" retry blocks in `server/plugin.ts` and `server/agents.ts` are gone.
- Files (slice 1): `server/openai.ts`, `server/openai.test.ts`.
- Environment variables no longer read: `LUMORA_CLAUDE_TOKEN_n`, `LUMORA_ANTHROPIC_API_KEY`, `LUMORA_CONCEPT_ENGINE`, `LUMORA_OPENAI_KEY_FILE`, `LUMORA_IMAGE_MODEL`, `LUMORA_IMAGE_QUALITY`, `OPENAI_API_KEY`. If one of the first two is still set, the Jobs screen names it as unused.

Now:
- `runOnLogin` runs each step once, on this PC's login. A usage-limit or sign-in problem is reported on the job; nothing is retried on another account.
- `agentEnv(env)` takes only the server environment (no account, no secret) and removes credentials by name and by pattern; it never adds a variable. Every launch of the Claude CLI in `server/plugin.ts` and `server/agents.ts` uses it, including the `--version` check.
- The preflight also blocks on `CLAUDE_CODE_OAUTH_TOKEN`.

**VERIFIED** (2026-12-02, this PC):
- `server/accounts.test.ts` (10 tests) and `server/subscription-only.test.ts` (5 tests): no fallback exports exist; one attempt only; no key, token or provider variable survives `agentEnv`, listed or not; every `runProcess(claudeBin …)` line passes `agentEnv`; the agent's command line carries no key or token; the source has no paid path, account fallback or key-file reader.
- A real `claude -p --model sonnet` run through the real `agentEnv`: this shell had 102 variables, 2 were removed (`ANTHROPIC_BASE_URL`, `CLAUDE_CODE_MESSAGING_TOKEN`), and Claude answered on the subscription login (1 turn, exit 0).
- Full suite, typecheck, build and browser tests: see the commit message of this change.

**NOT DONE / NOT VERIFIED:**
- "When the limit is hit, the job pauses and waits" is only half true today: the job **stops** with the limit message and the owner restarts it. The automatic pause-and-resume is slice 4, not built yet.
- A real limit hit was not reproduced (the message detection is unit-tested with the documented texts).
- The grep the owner asked for (`API_KEY`, `sk-`, `apikey`, `openai`, `token`) was run over `server/`, `src/` and `scripts/`; what remains is the strip list and tests in `server/accounts*.ts`, the guard test, and unrelated uses of the word "token": search-word tokens in `src/state/catalog.ts`, the sign-in error detector in `src/state/production.ts`, and one comment about context size in `server/plugin.ts`. `mcp/design-assets` uses no keys.

### Slice 7 done: desktop launcher (2026-12-02, built in the slices 1-2 session at the owner's direct request)

- `launcher/Lumora.ps1` (start, `-Stop`, `-CheckOnly`) and `launcher/Create-Shortcut.ps1` (Desktop + Start menu shortcuts, drawn icon). Tests: `server/launcher.test.ts` (6).
- Choices: closing the window does NOT stop the studio (a running job is not cut off); Stop is a Start-menu shortcut. Adobe apps are noted in the log, not required to open.
- VERIFIED on this PC: 6 launcher tests pass (RED first); `-CheckOnly` returns OK on the real login; the real Desktop shortcut started the studio in 3 s and opened the app window in Chrome; `-Stop` freed port 5173; a second click started it again.
- NOT VERIFIED: the message boxes (only the `-CheckOnly` text path ran); a PC without Chrome (Edge and default-browser paths); a signed-out Claude; behaviour after a reboot; an artwork job started from the app window.
