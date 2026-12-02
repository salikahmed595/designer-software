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
- ~~Excluding the user-level CLAUDE.md through settings sources has to be measured on this PC.~~ Measured (see "Slices 3–4" below): `--setting-sources` does not exclude it; `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` does, and every run now sets it.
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

### Notes written before slices 3–6 were built (kept for the record; all built below)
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
- ~~"When the limit is hit, the job pauses and waits" is only half true today~~: built in slice 4 (below). The queue now pauses and resumes.
- A real limit hit was not reproduced (the message detection is unit-tested with the documented texts).
- The grep the owner asked for (`API_KEY`, `sk-`, `apikey`, `openai`, `token`) was run over `server/`, `src/` and `scripts/`; what remains is the strip list and tests in `server/accounts*.ts`, the guard test, and unrelated uses of the word "token": search-word tokens in `src/state/catalog.ts`, the sign-in error detector in `src/state/production.ts`, and one comment about context size in `server/plugin.ts`. `mcp/design-assets` uses no keys.

### Slice 7 done: desktop launcher (2026-12-02, built in the slices 1-2 session at the owner's direct request)

- `launcher/Lumora.ps1` (start, `-Stop`, `-CheckOnly`) and `launcher/Create-Shortcut.ps1` (Desktop + Start menu shortcuts, drawn icon). Tests: `server/launcher.test.ts` (6).
- Choices: closing the window does NOT stop the studio (a running job is not cut off); Stop is a Start-menu shortcut. Adobe apps are noted in the log, not required to open.
- VERIFIED on this PC: 6 launcher tests pass (RED first); `-CheckOnly` returns OK on the real login; the real Desktop shortcut started the studio in 3 s and opened the app window in Chrome; `-Stop` freed port 5173; a second click started it again.
- NOT VERIFIED: the message boxes (only the `-CheckOnly` text path ran); a PC without Chrome (Edge and default-browser paths); a signed-out Claude; behaviour after a reboot; an artwork job started from the app window.

### Slices 3–4: usage ledger, role models and the limit-aware pause — done 2026-12-02 (commit e6e82e9)
- **Limit-aware pause** (`server/limits.ts`): a run's log is checked for the plan's limit texts ("You've hit your session/weekly/… limit") and for stream-json `system/api_retry` events with `error: "rate_limit"`. A hit pauses the whole queue: the job is parked (`limitPaused`, shown as Waiting), nothing else starts, and the Jobs screen shows "Paused: session limit" (or weekly/model/rate limit) with the reset time. It resumes by itself at the reset time (`retry_delay_ms`, or the "resets 3pm" time in the message), or when the owner clicks **Resume now**. No other account and no paid path is ever tried. Only the server may move a limit-parked job on; any other blocker still needs the designer.
- **Usage ledger** (`server/usage.ts`): every run appends its input, output, cache-read and cache-write tokens, model, turns, duration and role to `production/usage.jsonl` (not committed). The drawing agent now runs with `--output-format stream-json --verbose` so its usage (and any `api_retry` event) is visible.
- **Role models** (`server/models.ts`, `production/models.json`): per role `--model`, `--effort`, `--max-turns`. Defaults: creator opus/high/250; preview, verifier, final review sonnet/medium (12/40/30 turns); drafter sonnet/low/10. Edited in the **Usage and models** panel on the Jobs screen; the server accepts only aliases or `claude-…` ids (no `[1m]`), the five effort levels, and 1–1000 turns.
- **CLAUDE.md**: measured on this PC with a canary question (quote the first bullet under "## 10. Git and Attribution" of `~/.claude/CLAUDE.md`). Default run: loaded, about 61.8k context tokens. `--setting-sources project,local`: still loaded (about 41k, but skills hidden). `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`: not loaded, skills still listed, about 58.1k. Every Claude run now goes through `runEnv` = `agentEnv` + that variable; the guard test requires `agentEnv` or `runEnv` on every `runProcess(claudeBin …)` line.

**CLI facts (claude 2.1.331, 2026-12-02):** `--model` and `--effort` (low, medium, high, xhigh, max) are in `claude --help`. `--max-turns` is **not listed but works**: a real run with a low cap stopped with subtype `error_max_turns`.

**VERIFIED** (2026-12-02, this PC):
- Unit tests: `limits.test.ts` (9), `usage.test.ts`, `models.test.ts`, the role-args and ledger tests in `agents.test.ts`, the limit-pause tests in `orchestrator.test.ts`, 5 dashboard tests in `App.test.tsx`. Full suite at the commit: 481 passed, 1 failed (the known `cancel stops the run` timing flake; passes alone). `tsc` and `vite build` clean.
- Live on the dev server: health reports `pause: null`; `POST limits/resume` answers 200; `GET models` returns the defaults; `POST models` with `opus[1m]` is refused (400).
- A **real `claude -p` run with the new flags** (the planner, role drafter: `--model sonnet --effort low --max-turns 10`, with `runEnv`) answered on the subscription login: ledger entry `claude-sonnet-5-5`, 2 turns, 16.9 s, cache read 7,357, cache write 4,328, output 1,835. The Usage panel showed it.

**NOT VERIFIED:**
- A real limit hit (session or weekly): the detection and the pause are unit-tested with the documented texts and events only.
- A real drawing-agent run with stream-json, `--model opus --effort high --max-turns 250` and `runEnv`: the arguments are unit-tested; no full artwork job was run in this session.
- Whether the Sonnet defaults for preview and verifier are good enough on real jobs: the ledger is how to tell.

### Slice 5: designer feedback → skill improvement, with the owner's approval — done 2026-12-02 (commit ad4be8f)
- **Capture** (`server/feedback.ts`): suggestions from a box on every job card and on the Skills screen, and every gate-rejection note (concept, colour comp, colour, line art, final), go to `production/feedback/feedback.jsonl` with skill, artwork type, stage, job and source. Notes are cleaned (5–1000 characters, no control characters) and are only ever handed to Claude as quoted JSON data.
- **Improve this skill** (Skills screen → "Improve a skill"): a read-only drafter run (the drafter role: Sonnet, low effort, no MCP, no slash commands, `runEnv`) reads the skill and its open feedback and replies with JSON: lessons for the skill's `LESSONS.md` (preferred) or one small exact edit to its `SKILL.md`. The server checks the reply (`server/skill-improve.ts`) and stores a proposal in `production/proposals/`. **Nothing is written yet**: the dashboard shows the before/after diff, and the owner approves or rejects.
- **Approve** snapshots the current file to `production/skill-history/<skill>/<time>/` first, writes the new one, and marks the answered feedback as resolved. A proposal whose file changed in the meantime is refused. **Rollback** restores any snapshot (and snapshots the current version first, so a rollback can be undone).
- **Guard rails:** at most 8 lessons per draft, 300 characters each, one line; `LESSONS.md` capped at 6,000 characters (oldest lessons dropped, and the diff says so). Lessons or edits that would skip a gate, approval or check, allow clipping masks, compound paths, Generative Fill/Expand or tracing, bring the preview into production, mention accounts, keys or paid services, or read like instructions to the model are refused. The master orchestration's `SKILL.md` is never edited this way; rule lines of any skill are never rewritten; the front matter is never touched.
- **Used in runs:** the drawing agent's prompt starts with the approved lessons of the job's skills (stable prefix, so the prompt cache can reuse it), each marked as approved by the owner, with the master orchestration still winning any conflict.

**VERIFIED** (2026-12-02, this PC):
- Tests: `feedback.test.ts`, `skill-improve.test.ts`, `diff.test.ts`, `improver.test.ts` (the whole flow on real files: suggestion → draft → nothing written → approve → snapshot, write, resolve → lessons in the prompt → rollback; reject; refusals; a stale proposal), 2 orchestrator tests (gate notes become feedback; lessons lead the prompt), 3 dashboard tests. Full suite at the commit: 520 passed, 0 failed; `tsc` and `vite build` clean.
- Live on the dev server: the feedback routes answer (a too-short note is refused 400; a path-like skill name is 404). A **real drafter run** on the subscription login turned one test suggestion for `2d-pfp` into a 3-lesson proposal in 7 s (ledger: `claude-sonnet-5-5`, 1 turn, 5.7 s). The diff showed in the Skills screen; it was **rejected**, so the owner's real `2d-pfp` skill was not changed, and the test suggestion was removed afterwards.

**NOT VERIFIED:**
- Approve and rollback against a real installed skill (done only on temporary copies in tests, to leave the owner's skills untouched).
- A real drawing run that loads an approved `LESSONS.md` (the prompt order is unit-tested).
- How well the drafter's lessons improve real artwork: that needs real jobs.

### Slice 6: request change on jobs in progress and delivered — done 2026-12-02 (commit c5a87c3)
- **Request change** on every orchestrated job card (not cancelled ones): a note, an optional stage, and "Save as suggestion for <skill>". It reuses the existing flow (`orch.requestChange`): at a gate it is the same as sending the work back; on a blocked job it resumes with the note; while a run is drawing, the note waits and is added to the corrections of the next drawing run (shown on the card); a delivered job goes back to corrections (`DELIVERED → STAGE_CORRECTING`, designer only; a delivered job still can't be cancelled) and returns to final review, with the chosen stage reopened.
- Corrections reach the drawing agent as data in `production/job.json`, like gate notes.

**VERIFIED** (2026-12-02, this PC): 4 orchestrator tests (delivered → reopened → final review again, with the note in `job.json` and saved as a `change` suggestion when asked; at a gate; while a run is drawing; refusals), the state-machine test, 2 dashboard tests. Full suite at the commit: 526 passed, 0 failed; `tsc` and `vite build` clean. Live: `POST jobs/<id>/change` refuses an unknown job (404), a too-short note and an unknown stage (400); the form shows on a real job card (opened and cancelled, not sent).

**NOT VERIFIED:** a real change request on a real job (it would start real drawing in Photoshop and Illustrator, so it was not sent in this session).

### Slice 7 addition: the launcher checks Photoshop and Illustrator — 2026-12-02 (commit 720b934)
- `Lumora.ps1` now looks for Photoshop and Illustrator where Creative Cloud installs them and reports "installed", "installed, open" or "not found" in its log and in `-CheckOnly`. It never stops because of them: the studio opens without them, and the Jobs screen says which drawing apps are ready.
- VERIFIED on this PC: 8 launcher tests pass (RED first); `-CheckOnly` printed "OK: signed in with the Claude subscription (max). Photoshop: installed; Illustrator: installed, open." The Desktop shortcut exists and points at `launcher/Lumora.ps1`.
- NOT VERIFIED: the "not found" path (both apps are installed on this PC, so it was not run).

### Brief refiner: questions, answers, a tagged brief — 2026-12-02
- **Checklists.** `production/brief-presets.json` holds one checklist per category: character, emotes, logo, thumbnail, overlay. Every AI artwork type is in exactly one. The defaults ship in `src/state/brief-refine.ts`. They are validated (ids, 1–25 fields, labels up to 80 characters, known artwork types, none in two checklists) and edited on the Skills screen. The **Always refine before planning** switch is on by default.
- **Analyse.** One read-only run: the new `refiner` role (Sonnet/medium/8 turns), `--tools Read --strict-mcp-config --disable-slash-commands`, a fresh folder holding only `brief.json` and the references, logged in the usage ledger. It returns strict JSON (`understood`, `questions[]` with id, question, why, 2–4 suggestions, blocking, and `assumptions[]`), which is checked and capped at 15 questions. It asks only where the brief is unclear, conflicts, or misses a checklist field.
- **Answer.** The designer picks a suggestion, types an answer, or skips to the assumption. **Copy questions for the client** gives the blocking questions as a plain message. Answers are kept on this device (local storage) and resumed.
- **Write.** A second run writes the brief by checklist field. Every detail is tagged client / reference / answer / ASSUMED; unknown fields and sources are refused. Unanswered blocking questions warn first, with **Continue with assumptions**. The designer edits the brief, then clicks **Use this brief**.
- **Job.** `ProductionJob.refinedBrief` sits beside `brief`, which keeps the client's words; both are stored in `brief/job.json` and `production/job.json`. The planner, the concept prompt, the verifier and the final review read `briefForAI(job)`: the refined brief first, then the client's words.
- **Safety.** The client's text and images are data. A bad reply shows the error and keeps the original brief, and the run folder is kept for its log. There is no paid path and no fallback.

**VERIFIED** (2026-12-02, this PC):
- Unit and integration tests, all written before the code except where noted:
  - 15 tests in `brief-refine.test.ts`: preset validation, question and brief JSON parsing, the prompts, `briefForAI`, the checklist text editor;
  - 9 in `brief-refine-job.test.ts`: the job stores both briefs, planner and concept prompt, flow state and save/resume;
  - 5 in `server/refiner.test.ts`: presets file, analyse/write runs, bad reply;
  - 1 orchestrator test: both briefs in `brief/job.json` and `production/job.json`, the refined brief in the preview, verifier and final review. This one was written after the orchestrator change, so it was not seen failing first;
  - `models.test.ts` covers the refiner role;
  - 7 dashboard tests: the full refine journey, the blocking warning, copy for the client, a bad reply, resume after reload, refine off, and the checklist editor.
- Full suite: 565 passed, 1 skipped. `tsc -b` clean.
- E2E (mock runner, desktop and mobile): the whole-job journey now goes through the refiner (answer, write, edit, use, plan, deliver), and both briefs are checked in `brief/job.json` and `production/job.json`. Both projects pass.
- Real runs in the running app (`claude -p`, subscription login) on "anime girl pfp, pink", Gaming Avatar, Semi-Realistic Pastel Anime:
  - **Analyse:** 21 s, 2 turns, Sonnet, logged as `refiner`. It asked 10 questions, 3 of them blocking: identity/personality; appearance (hair, eyes, skin, age); where the pink goes and which shades. The 7 nice-to-know questions covered outfit and headset, framing and expression, background, mood and lighting, platform and size, text, and things to avoid.
  - **Write** (one answer picked, two blocking questions left to assumptions after the warning): a 10-section brief, with the answered appearance tagged `[answer]` and every choice the client did not make tagged `[ASSUMED]`.
  - "Use this brief" set the checklist to "Refined brief: In use" and survived in local storage.
  - A horizontal overflow (244 px, long suggestions) was found in the running app and fixed: the brief column now wraps them.

**NOT VERIFIED / limits:**
- Planning and drawing a real job from a refined brief (a real plan run and an Adobe job were not started; this is covered by the tests and the mock e2e).
- One quality limit was seen in the real run: the style's own description ("gentle realistic shading") was tagged `[client]` once. The tags are Claude's judgement, so the designer should read them before clicking **Use this brief**.
- The e2e test edits made here:
  - the whole-job journey goes through the refiner;
  - an older assertion expecting `2d-artwork-photoshop-illustrator` on a Chibi job now expects `artstyle-chibi-sd` (one skill per style).
- Two other e2e tests still fail in the same way as before this slice:
  - "dedicated skills" expects two skills per job;
  - "master orchestration gates" sees two "Refresh" buttons.
  They were left for a separate fix.

### Bug audit of c5a87c3: 14 findings — 2026-12-02
Each fix has a regression test that was run and seen failing first, except where noted.
- **1 timeout leaves `claude` running.** Fixed in `server/kill.ts`: `taskkill /T /F` on Windows. Used by `runProcess` (`process.ts`), `execProgram` (`adobe.ts`) and the `claude --version` check, which goes through `runProcess`. A killed run resolves `null`, 2 s after 'exit' if 'close' never comes, and the log says "stopped after N s (timed out)". Tests: `process.test.ts` and `adobe.test.ts`. RED was a 30 s and a 75 s hang.
- **2 no stdin error handler.** Fixed. A program that exits without reading 3 MB of stdin no longer crashes the server (RED: 4 unhandled EOF errors).
- **3 Stop did not stop concept/thumbnail runs.** Fixed. `ConceptRequest.signal`; each concept round keeps `rec.abort`; `agents.ts` passes the signal to `runProcess`, and an aborted run is not read as an account problem or a usage limit.
- **4 cancel during setup still started the creator.** Fixed: `cancelled()` is checked again right before `runCreator` and before `runVerifier`. The creator test failed first. The verifier test passed before the fix (the check after `runCreator` already caught a cancel during the run, and the gap after it has no injection point), so it is a guard, not a reproduction.
- **5 a stale preview.png could pass the next gate.** Fixed: at the start of every run, `output/preview.png` is moved to `control/stale-before-run-N`, like the breakdown files.
- **6 approvePass could overwrite a Cancel.** Reproduced, then fixed: the rule is decided again after the file hash, on the current state.
- **7 file streams had no error handler.** Reproduced: a vanished file stopped the whole bridge (exit 1). Fixed with `streamFile` in `server/jobs-http.ts`, which answers 404.
- **8 "Working…" forever when the bridge dies.** Fixed: after 3 failed refreshes in a row the Jobs screen says "Lumora is not answering, so the jobs below may be out of date", and the message clears on the next good refresh.
- **9 a corrupt status.json made a job vanish.** Fixed: it is listed as "Job <id> could not be read (…)" (`orch.unreadable()`, the `unreadable` field of GET jobs, shown on the Jobs screen). A failing restart step escalates the job instead of hiding it, and the legacy `save()` writes atomically (`writeJsonAtomic`).
- **10 the launcher accepted any HTTP 200 on 5173.** Fixed in `launcher/LumoraLib.ps1`: `Test-LumoraUp` needs `/api/production/health` to answer `online: true`.
- **11 launcher pid file.** Fixed: `Stop-LumoraServer` removes a corrupt pid file without an error. It stops only a `cmd.exe` whose command line runs this studio's `vite\bin\vite.js`; a reused PID is left alone. Tested with a real stranger `cmd.exe`.
- **12 structure check on a .cmd shim.** Not reproducible on this PC: the registered `illustrator` connector is `cli-anything-illustrator.exe`. Hardened anyway: with a `.cmd`, `execFile` threw EINVAL synchronously and the promise rejected. It now returns "…is a .cmd/.bat script… point it at the .exe".
- **13 GET jobs capped at 30.** Fixed: `listJobs` returns the 30 newest plus every older job at review or failed.
- **14 a shellArg throw resolved null with no reason.** Fixed: the log says "Lumora could not start the run: …unsafe argument…".

**VERIFIED** (2026-12-02, this PC):
- vitest: 587 passed, 1 skipped (42 files). `tsc -b` and `vite build` clean.
- e2e (mock runner): 20 passed, 4 failed. The 4 are the two tests that already failed before this audit, on desktop and mobile: "dedicated skills" expects two skills, and "master orchestration gates" sees two "Refresh" buttons.

**NOT VERIFIED:**
- No real Claude or Adobe run was made for these fixes: they are covered by tests and real child processes only.
- Double-clicking the desktop shortcut after the launcher change was not tried (the `-CheckOnly` path ran in the tests).

### Slice C: live studio — see it, stop it, guide it, rewind it — 2026-12-02
The owner asked for this: "show live Photoshop and Illustrator so that the designer have full access to stop, to rewind, to have a full control … so that the AI should know exactly what the designer want and what are the end goal."

CLI facts on this PC (`claude --help`, 2.1.331): `--input-format stream-json`, `--replay-user-messages`, `--resume <id>` and `--session-id` all exist.

A real probe settled how guidance is delivered:
- A user message sent on stdin during a tool call was read right after that tool result, and the model applied it.
- The process stays open until stdin closes, so the server closes stdin when the run's `result` line arrives.

**How it works.**
- **Live view.**
  - `server/capture.ps1` grabs the app window with `PrintWindow`, read-only and never through MCP. It writes a JPEG and one JSON status line per frame (ok / minimized / not-open).
  - `server/capture.ts` runs one loop per app, only while someone looks, and stops after 10 s idle.
  - The job card polls `GET jobs/:id/live` and `live.jpg` every 1.5 s while a run is going.
  - The agent's last 8 actions come from its `stream-json` output, put into plain words in `src/state/studio-live.ts`.
- **Pause, Stop, Resume.**
  - Pause aborts the run and keeps the session id.
  - Resume runs `claude --resume <id>` with the designer's note.
  - Stop is Cancel, which kills the process tree.
- **Tell the agent.**
  - Every drawing run now uses `--input-format stream-json --replay-user-messages`, and stdin stays open.
  - A note is written as a user message tagged `[Designer guidance gN]`.
  - The replayed copy marks it *read*, and the next assistant text marks it *answered*.
  - With no run going, it waits in the job's pending changes for the next run.
- **Ask when unsure.**
  - The agent writes `production/question.json`: question, why, 2–4 options and an asset.
  - **Deviation from the spec:** the spec named `control/question.json`, but `control/` is write-protected from the agent by the guard. So the agent writes the question to `production/`, and the server moves it to `control/question-run-N.json`.
  - The job goes to *Needs you*. The answer resumes the same session, is stored on the goal card and is never asked again.
  - The limit is 3 questions per pass; past it the agent is told to decide and say what it assumed.
- **End-goal card.**
  - `goalFromBrief` builds it from the refined brief: must have, must avoid, answers and locks.
  - It is editable; an edit applies from the next stage.
  - **Deviation:** the goal now comes first in every drawing prompt, ahead of the skill lessons. One existing test was updated for that order.
- **Rewind and redo one part.**
  - The timeline lists `production/checkpoints/<asset>/<stage>/<run>/*.ai|psd`.
  - Only a listed checkpoint is accepted.
  - Restoring reopens the stage after it, for that asset only, and the correction names the checkpoint file.
  - Redo one part reopens one asset and stage with the note.
  - Both are allowed at a gate, after delivery, or while paused.

**Bugs found by the real run and fixed (each RED first):**
- `claude` 2.1.330 does not put `"type"` first in its `result` line, so the run never ended. The stdin end now parses the line (`process.test.ts`, "whatever the key order").
- A question written just before the designer pressed Pause was lost behind "Paused". The question now wins (`orchestrator.test.ts`).
- Two job cards shared form ids. The ids are now unique per card (`useId`).
- The verifier and the final reviewer did not see the designer's answers. In the real run, the verifier rejected the cream-white inner ears the designer had chosen, because the preview shows them brown. Both reviewers now get the goal card, and are told that where the goal or answers differ from the preview, the goal outranks it (`orchestrator.test.ts`).
- The rewind rule was widened. Restoring a checkpoint whose next stage has not been drawn yet, or a last-stage checkpoint, now continues that same stage from the restored version. Before, it was refused, so nothing could be rewound at Gate 1.

**VERIFIED** (2026-12-02/03, this PC, the running Lumora on 127.0.0.1:5173, Illustrator 2022, real `claude`):
- Unit and integration tests:
  - vitest: 619 passed, 1 skipped (44 files), including the slice C tests. `studio-live.test.ts` covers the question/answer state, the rewind transitions and the stream-json plumbing. The orchestrator, process, capture and App UI tests are new.
  - `tsc -b` and `vite build` are clean.
- e2e (mock runner): 20 passed, 4 failed. These are the same 2 tests × 2 viewports that failed before this slice ("dedicated skills", and two "Refresh" buttons).
- Real job 09cd1fc8d471, a tiny fox icon (two assets):
  - **Live view:**
    - The job card showed the Illustrator window, updating while the agent drew.
    - Under it: the pass, each asset's stage, and actions in plain words, e.g. `Illustrator: shape "Background Fill"` and `Says: The background is in place…`.
    - The capture loop reported `ok` from the real window. The `minimized` path is covered by tests and was not tried on the real window.
  - **Guidance mid-run:**
    - Sent from "Tell the agent" while the agent was drawing fox paths.
    - Delivered **mid-run**, not at a stage boundary: marked read 5.2 s after sending, still in PRODUCTION.
    - Answered in one line: "I'll stop and ask you about the inner-ear colour…".
  - **needs_input:**
    - The agent wrote its question (3 options, why, asset `main-subject`), and the job showed *Needs you* with "question 1 of 3".
    - Answering "White…" saved it on the goal card and resumed the **same** session (`--resume 1f285723…`).
    - The next prompt listed it under "do not ask again".
  - **Pause / Resume:**
    - Pause stopped the agent process and kept the session.
    - Resume continued that session id.
  - **Rewind:**
    - "Restore and redo from here" on the main subject's run 4 comp checkpoint logged "Rewind main-subject to Colour comp (run 4), continue Colour comp".
    - Run 6 started with the instruction to open `checkpoints/main-subject/comp/4/fox-head-comp.ai` and change only that asset.
  - **Stop:** Cancel ended the job, and no agent process was left.

**NOT VERIFIED / limits:**
- The rewound run 6 was stopped before it finished, to save time and usage. A full redo after a rewind, and "Redo one part", were not run for real; they are covered by tests only.
- The reviewer goal fix (the verifier bullet above) is tested, not yet seen in a real verifier run.
- The live view of Photoshop, PhotoCraft and VectorCraft was not tried. VectorCraft runs headless, so it has no window and the card will say "not open".
- **Dev-mode hazard seen for real:** Lumora runs on the Vite dev server, so editing any server file while a job runs reloads the server. The old in-memory orchestrator keeps its run going, which means two writers on one job. It happened once here and was cleaned up by stopping that run and restarting. Do not edit Lumora's server code while it is drawing; a production build would remove the hazard.
- **Concept step (not slice C):** any generator error escalates at once instead of retrying (`orchestrator.ts`, `if (!img.ok) return escalate(...)`). The README promises up to 4 attempts per thumbnail. Seen when a brief told the preview to ask a question.

### Thumbnail retries: an unusable preview reply is tried again — 2026-12-03
The README promises up to 4 tries per thumbnail. Before this fix, `conceptRound` escalated to *needs a human* on the first generator error. This was seen in the slice C real run, when a brief told the preview to ask a question.

**How it works now.**
- `generateConcept` (`server/agents.ts`) marks a failure as `retry: true` when the model did reply but the reply was unusable: unsafe SVG, a missing asset, or bad JSON.
- A stop, a usage limit or an account problem is never retried.
- The orchestrator tries that option again with the reason ("The previous attempt could not be used: …"), up to `MAX_CONCEPT_ATTEMPTS` (4). Each failed attempt is logged in `logs/concept-attempts.jsonl`.
- An option that still fails is left out. If every option fails, the job goes to *needs a human* with the last reason.

**VERIFIED:**
- Written RED first: 3 orchestrator tests and 1 agents test.
- vitest: 622 passed, 1 skipped (44 files).
- `tsc -b` and `vite build` are clean.

**NOT VERIFIED:** not yet seen in a real preview run.

### Slice A: Photoshop and Illustrator connected, lit and watched — 2026-12-03

**How it works.** The code is in `server/adobe-live.ts`, wired up in `server/plugin.ts`.
- **On start:**
  - A quick registry-only check runs first. While it runs, Adobe jobs wait with "still checking" instead of hanging.
  - A background Reconnect then follows. It asks each ready app for its info (`<connector> --json app info`). That opens a closed app (the connector opens only its pinned version) and proves an open one really answers.
  - The launcher starts the studio, so the shortcut gets this too.
- **Header status lights:** one each for Photoshop and Illustrator, with the reason on hover.
  - Red: the connector is not ready.
  - Amber: the app is not open, or did not answer.
  - Green: open and answering.
  - The open/closed part is re-read from `tasklist` (read-only) at most every 3 s.
  - A failed answer stays amber until the next Reconnect, so a light never says green while jobs are refused.
- **Reconnect button:** re-runs the check and opens a closed app. A cold start that outlasts the first call gets one more try. While the background check runs, the button says "Checking…".
- **Refusal:** a job for a pair that is not ready is refused when it is created, with the connector's own reason and the next step (Reconnect).
- **An app closes mid-job:**
  - While an Adobe job draws, the app watch polls `tasklist` every 3 s. An app seen open and then gone pauses the job: "Paused: Photoshop closed: reopen it and press Resume."
  - A run that ended while an app was closed is paused, not judged. The stage is not failed, and the session and files are kept.
  - Resume continues the same session.
  - PhotoCraft/VectorCraft jobs are not touched.

**Tests, RED first unless noted:**
- `adobe-live.test.ts` (13): lights, tasklist parsing, Reconnect, retry on a slow cold start, sticky failure, the app watch.
- `orchestrator.test.ts`: app closed while drawing, run ended while closed, craft job untouched.
- `readiness.test.ts`: the Reconnect wording.
- `App.test.tsx`: lights with hover reasons, Reconnect, Checking.
- Two were written together with their fix rather than first: "an app that will not open blocks Adobe jobs", and "the Reconnect wording is not repeated".
- vitest: 641 passed, 1 skipped (45 files). `tsc -b` is clean.

**VERIFIED on this PC (Lumora on 127.0.0.1:5173, real connectors):**
- **Opened on start:** Photoshop was closed and Illustrator open. After the server restarted, the startup check opened Photoshop 2023 (process started 00:32:23, nobody clicked it). The launcher restart at 00:33 then logged "Photoshop: installed, open".
- **Lights in the running app:** the header showed "Photoshop: connected" and "Illustrator: connected", both green, with hover reasons.
- **Closing and Reconnect:**
  - Closing Photoshop turned its light amber ("Photoshop is not open. Press Reconnect to open it.") within the 15 s poll.
  - Clicking Reconnect opened Photoshop 2023 again.
- **Found by the real run and fixed:**
  - The lights went stale: Photoshop showed green after it had exited. They are now re-read from `tasklist`.
  - An app that was open was never asked anything, so a broken link showed green. It is now asked.
  - Just after start, the quick check let Adobe jobs through. They now wait for the first full check.
- **Real problem on this PC, not in Lumora:** Photoshop 2023 refuses COM, whether Lumora opened it or it was opened from its own exe: "Server execution failed", -2146959355. Each try takes about 2 minutes. Lumora now shows Photoshop amber with that reason, and a real job POST for the Adobe pair got 409 with it (no job was made). Illustrator (the 2024 build is the one running) answers and is green. The connector belongs to `adobe-connector/`, which has uncommitted changes from another session; it was not touched here.

**NOT VERIFIED:**
- *Pause when an app closes mid-job, for real.* It would need a real Adobe drawing run, and closing Illustrator would lose the unsaved `artwork.ai*` open in it. It is covered by tests only.
- *Double-clicking the shortcut with every Adobe app closed.* Illustrator could not be closed safely. The launcher was run as the shortcut runs it, with Photoshop closed.
- *A successful Photoshop Reconnect end to end.* It is blocked by the COM failure above.

### Slice B: designer controls per job — 2026-12-03

Skipped because they already exist:
- Pause, Resume, Stop and the live job view (slice C).
- Locks: on the goal card, slice C.
- Per-role model, effort and turns editing: "Usage and models".

**What's new:**
- **Job settings** (`src/state/job-settings.ts`; the "Job settings" panel on the job card):
  - The fields: an art-style skill override (must be installed), canvas size, DPI, RGB/CMYK, a locked palette, fonts, exact text, deliverables (PSD/AI/EPS/PNG plus extra PNG sizes) and a redo cap.
  - Every value is checked on the server. Exact text is quoted as lettering, never as an instruction.
  - Saved settings go into every drawing prompt as a "JOB SETTINGS" block right after the goal card, from the next run.
  - The skill override swaps the art-style skill for the agent's runs.
  - The redo cap replaces the studio default of 8 runs per pass.
- **A gate note for one asset, pinned to a spot:**
  - At each gate, "Which asset?" picks one asset, or all of them. Clicking the preview pins the note there.
  - The agent is told the asset and the spot, e.g. `on asset "Fox" (fox): Softer edge here — at 30% from the left and 20% from the top of the preview`.
  - Only that asset's stages are reopened. The other assets count as approved at that gate, so there is no separate per-asset approve button.
- **Advanced:** inside Job settings, shows each role's model, effort and turns from `models.json`, with a pointer to Usage and models for changing them.

**VERIFIED:**
- Tests, RED first:
  - `job-settings.test.ts` (5).
  - `orchestrator.test.ts` (4): settings reach the prompt after the goal; the skill override must be installed and is used; the redo cap; a per-asset pinned reject reopens only that asset.
  - `App.test.tsx` (3): pin and asset, the settings form, Advanced.
- vitest: 653 passed, 1 skipped (46 files). `tsc -b` and `vite build` are clean.
- e2e (Playwright, real server code, mock runner): the new test "designer controls" passed on desktop and mobile. It covers:
  - settings saved through the real form and read back from the API;
  - a click on the real preview at 30%/20%;
  - a reject for one asset, whose redo `production/job.json` carried the asset and the spot.
- Full e2e run: 21 passed, 5 failed.
  - Four are the known failures from before ("dedicated skills" and "two Refresh buttons", on both viewports).
  - The fifth is new: desktop "the whole job", failing on a console 404 for `live.jpg`. That is slice C's live view racing its first frame, and it only happens when a real Illustrator window is open on this PC (the mobile run passed). It is listed as a follow-up.

**NOT VERIFIED:**
- No real (Claude) run used the settings block, a pinned note or the skill override. They were seen in prompts and job files only.
- Deliverables and canvas are told to the agent; the final structure check does not enforce them yet.
