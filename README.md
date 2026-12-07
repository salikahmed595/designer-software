# Lumora — artwork studio for streamer and gamer clients

A small tool for a design studio. A designer picks what the client needs, adds the art style and the client's brief, and an agent draws it in Photoshop and Illustrator.

Three screens, nothing else:

1. **Choose artwork** — 40 artwork types for streamers and gamers (stream overlays, Discord art, characters and VTubers, emotes and badges, gaming branding), each with a thumbnail. Search understands everyday words (pfp, brb, facecam…).
2. **Brief** — art style, the client's brief, an optional reference image, and the size. A checklist shows what is still missing.
3. **Jobs** — what is being drawn, and the finished artwork with the agent's notes.

**3D** is listed as "coming soon": Photoshop and Illustrator are 2D tools, so 3D needs its own production pipeline before it can be offered.

## Thumbnails

Every card shows an illustration from `thumbnails/` (56 SVG files: 40 artwork types, 16 art styles).

- **Replace one with real studio work:** put a PNG, JPG, WebP or SVG in `thumbnails/` named after the card, for example `stream-overlay.jpg`. `thumbnails/README.md` lists every name. Remove the old `.svg` of the same name so there is only one file per card.
- **Regenerate the drawn ones:** `npm run thumbnails`. The drawings are built from shared parts in `scripts/thumbs/` (one sample character, one mascot, common scenes), so a change there updates every card that uses it. Three files are hand-drawn and not regenerated: `stream-overlay`, `style-anime-cel`, `style-semi-real`.
- If a card has no file, a simple built-in sketch is shown instead.

## Run

**One click (Windows):** double-click **Lumora** on the Desktop. It checks this PC, starts the studio on `127.0.0.1:5173` with no console window, and opens it in its own app window. Closing the window leaves the studio running, so a job in progress is not cut off; clicking Lumora again reopens the window. **Stop Lumora** is in the Start menu (Lumora folder).

- Make the shortcuts once (and again if this folder is moved): `powershell -ExecutionPolicy Bypass -File launcher\Create-Shortcut.ps1`
- The launcher (`launcher/Lumora.ps1`) refuses to start, with a message, while `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` is set, or when `claude` is not signed in with a Claude subscription. It never sets or passes a key.
- Logs: `%LOCALAPPDATA%\Lumora\launcher.log` (checks) and `lumora.log` (the studio).
- It is a shortcut to a script, not a packaged `.exe`: Node.js, Claude Code and this folder must stay installed. It runs the dev server, so edits to the code show up live.

From a terminal:

```
npm install
npm run dev        # http://localhost:5173  (also starts the production bridge)
npm test           # unit + integration tests
npm run e2e        # browser tests (system Chrome, desktop + phone), demo runner only
npm run build
```

## How production works

0. **Claude plans first.** On the Brief screen, **Plan with Claude** sends the brief to `POST /api/production/plan`. A short, tool-less Claude call reads it from `brief.json`, as data and never as instructions, and returns a design plan. The plan covers what the client wants, the concept, composition, colours, typography, the parts to draw (each in Photoshop or Illustrator), free assets to look for, and the choices it made. It can also suggest a better art style. The designer edits any of it, or asks Claude to redo it with a note, then presses **Approve plan and draw**. If the brief changes after planning, the plan is marked out of date and must be made again. The plan is checked on both sides (`src/state/plan.ts`), saved in `job.json`, and the drawing agent is told to follow it. The demo runner returns a fixed plan without calling Claude.
**Brief refiner (before the plan).** On the Brief screen, Claude can read the brief first and ask only what is unclear:
   - **Refine brief** (or the main button, while **Always refine before planning** is on, the default) runs one read-only Claude run: the `refiner` role (Sonnet, effort medium, 8 turns; Read only, no MCP, no slash commands), logged in the usage ledger. Its inputs are the client's brief, the references, the artwork type, the art style and that style's skill, all written to `brief.json` as data, never instructions.
   - Claude asks questions only where the brief is unclear, conflicts, or misses a field on that artwork's checklist. A one-line brief gets many questions; a rich one 0 to 2. Each question has a reason, 2 to 4 suggested answers, "Needed" (blocking) or "Nice to know", and the assumption Claude would use.
   - The designer picks a suggestion, types an answer, or chooses **Skip: use "…"**. **Copy questions for the client** puts the needed questions on the clipboard as a plain message. Answers are saved on this device and come back after a reload.
   - **Write the brief** runs a second read-only run that writes an in-depth brief organised by the checklist fields. Every detail is tagged `[client]`, `[reference]`, `[answer]` or `[ASSUMED]`. With needed questions unanswered, it warns first and offers **Continue with assumptions**.
   - The designer edits the brief and clicks **Use this brief**. The job keeps both: `brief` (the client's words) and `refinedBrief`. The planner, the preview, the drawing agent's `production/job.json`, the verifier and the final review get the refined brief first, with the client's words kept beside it.
   - A bad reply shows the error and keeps the client's brief. **Plan without refining** skips it for that job.
   - Checklists live in `production/brief-presets.json` (or `LUMORA_BRIEF_PRESETS_FILE`). They are edited on the Skills screen (**Brief checklists**), with one line per field: `Label — what it should say`. There is one checklist per category: characters/PFPs/VTubers, emotes/badges/stickers, logos, thumbnails/banners/posters, stream overlays. Without the file, the shipped defaults are used.
1. Every AI-assisted job then runs through the **master orchestration** below. It replaces the old "agent draws straight from the brief" flow.
2. A brief that forbids AI ("no AI", "without AI", "100% hand-made"…, or `aiPermission: "forbidden"` in the API) never reaches it: it becomes a hand-made job sheet (see Hand-made), with no concept and no agent.

### Master orchestration (every AI-assisted job)

The app enforces `skill/universal-artwork-production-agent/SKILL.md` for every job. The server, not the LLM, makes every state change: `src/state/orchestration.ts` holds the rules and `server/orchestrator.ts` runs them. The states are `BRIEF_PENDING → ART_DIRECTION_READY → CONCEPT_GENERATING → CONCEPT_QA → CONCEPT_REVIEW → CONCEPT_APPROVED → ASSET_PLANNING → PRODUCTION → STAGE_VERIFYING → (STAGE_CORRECTING) → ASSEMBLY → FINAL_QA → FINAL_REVIEW → EXPORTING → DELIVERED`, plus `HUMAN_INTERVENTION_REQUIRED` and `CANCELLED`. Only the designer can approve, reject, resume or cancel. Every change is saved with its reason and evidence in `status.json` and `logs/transitions.jsonl`.

0. **Brief, references and studio rules.** The brief can carry a main reference plus up to 5 more (character, background, style or other), each with its role. `production/rules.md` (or `LUMORA_RULES_FILE`) holds the studio rules: what to make, what must never be in it, errors to avoid. They are snapshotted into each job (`brief/rules.md`) and given to the preview, the drawing agent and both reviewers.
1. **Three thumbnails ("reverse engineering").** Each round makes three options (A: the most direct answer to the brief, B: a different composition, C: a bolder colour/light mood). By default Claude draws each one as SVG in a read-only run (no write tools, no connectors; it only returns JSON): one SVG per asset plus the merged design. The server sanitises every SVG (no scripts, external links, images or foreign content), merges the assets into named groups and rasterises them with Chrome (JavaScript off, network blocked). Everything goes to `concepts/reference_only/concept-vN/` (`final.svg`, `assets/<id>.svg|png`). No paid image API is used. There is no other concept engine. An option that fails its checks 4 times is left out; if all three fail, the job asks a human.
2. **The designer picks one.** In **Jobs**, the designer sees the three thumbnails and picks one (any option of the newest round that passed its checks), or asks for changes, which makes a new round of three that answers the note. On approval the version and its sha256 are locked (`approvals/concept.json`). If the file changes later, production is refused.
3. **Production gate.** No drawing agent runs before approval. Each run loads `universal-artwork-production-agent` first, then the style skills, and works **only** in `production/`. The concept is never reachable from there:
   - The per-job Photoshop/Illustrator connectors are started with `--allowed-root <job>/production`, so `place` / `doc_open` of the concept is refused by the connector itself. A test proves this against the real connectors.
   - `--strict-mcp-config`; no Bash, PowerShell or web tools; `Read`/`Edit` deny rules for the concept, approvals and control folders.
   - A PreToolUse hook (`server/production-guard.mjs`) refuses any tool call that names the concept folder or a path outside `production/`.
   - Final QA hashes every file in `production/` and refuses the job if a byte copy of any concept is found.
4. **Native clone, asset registry, three passes and gates.** The locked preview SVGs are copied to `production/blueprint/` with a scale factor. The agent starts a new, blank native document and rebuilds every asset from that geometry with native paths, one named group per asset, with no clipping masks and no compound paths; it never places, opens or imports the SVG files. The approved plan becomes the asset registry (`plans/asset_registry.json`). The work runs in three passes on the same file, one creator run each, and every pass ends at a designer gate bound to the sha256 of that pass's `preview.png`: **pass 1, the colour comp** in one batch (stage `comp`) → **Gate 1: approve the look**; **pass 2, colour, shading, effects and grade** (stage `color`) → **Gate 2: feedback on colour**; **pass 3, sketch and line art**, all parts in one pass (stages `sketch`, `line_art`) → **Gate 3: feedback on line art**. "Request changes" at a gate reopens only that pass's stages, with the note. For every stage of the pass the agent writes a native checkpoint, a capture and a report (`production/stages/<asset>/<stage>.json`). The server checks the files. A separate, read-only verifier run (no connectors, no write tools) then judges each stage from the captures. The outcomes:
   - a failed stage gets a targeted correction run;
   - the same defect twice, two corrections in a row that do not reduce the critical/major defects, or more than 6 corrections (`LUMORA_MAX_STAGE_CORRECTIONS`, 1–20) blocks the stage and asks a human;
   - a stage passes only with no critical or major defect; defects come back as `[severity] region: problem. Expected: … Fix: …` and the correction run gets exactly those;
   - an earlier failure invalidates the later stages;
   - "not applicable" needs a reason and the verifier's approval.
   The drawing agent gets the universal craft rules (`src/state/quality.ts`: custom Bezier construction, reference-driven sketch, tapered variable line weight, one light source, per-asset design) and must Read a full capture and a zoomed crop after every stage. A render alone is never a pass.
   The Jobs screen shows the passes and gates, and each asset's stage statuses (pending / executing / verifying / correcting / passed / not_applicable_verified / blocked / invalidated) with checkpoint and evidence paths.
5. **Final art review.** After the file checks, a separate read-only reviewer compares the finished art with the brief, the approved concept and the professional reference set (`production/references/<style or artwork id>/`, or `LUMORA_REFERENCES_DIR`; up to 8 images). It scores the 10-criterion rubric and the hard gates (exact text, size, all assets, brief must-haves/must-nots, organic construction). The **server** computes the score. Below 95/100, a failed gate or any critical/major defect reopens the named asset stages for correction. If the reviewer cannot run, the job asks a human. Results are in `logs/final_review.jsonl`.
6. **Structure check.** Final QA opens `artwork.ai` in the real Illustrator through the connector (`cli-anything-illustrator --json doc structure --path …`, from the registered `illustrator` MCP server or `LUMORA_ILLUSTRATOR_CLI`). Compound paths, clipping masks, an asset without its own named group, or generic layer/group names send the file back for a correction run. A check that cannot run stops the job for a human. The result is shown at final review and kept in `logs/structure-run-N.json` and `final_report.json`.
7. **Client breakdown, Gate 4 final approval and export.** The agent also exports `breakdown-1-sketch.png`, `breakdown-2-line-art.png` and `breakdown-3-color.png` from the same document, so the client can be shown the sketch, then the line art, then the coloured artwork; final QA sends the work back if any is missing. Masters are `artwork.psd`, `artwork.ai` and `artwork.eps`; the approved preview is delivered as `artwork.png`. Final QA hashes the master files into one version id. The designer approves that exact version or sends it back with notes. Only then are the files copied to `exports/` with `final_report.json` (approvals, stages, history, AI disclosure). Downloads serve only exported files. If a file changed after approval, nothing is exported.

Restarts: a job that was running when the app stopped is marked "Interrupted" and waits for **Resume**. **Cancel** stops the agent.

**Live studio (on each job card once a thumbnail is picked).**
- **Live view.** The Photoshop or Illustrator window, refreshed every 1.5 s while the agent draws. The server grabs the window itself (`server/capture.ps1`, read-only, never through the MCP connection) and only while someone is looking. A minimized window pauses the view and the card says so. Under the picture: the pass, the asset and stage being drawn, and the agent's last 8 actions in plain words, read from its `stream-json` output. The designer can also work in the real Adobe window.
- **Pause, Stop, Resume.** Pause stops the run and keeps its Claude session; Resume continues that same session (`--resume`). Stop cancels the job and kills the agent's whole process tree.
- **Tell the agent.** While it draws, the note goes straight into the running session as a `stream-json` user message. The agent reads it after its current step, and the card shows *Sent → Read → Read and answered*, with its one-line reply. With nothing drawing, the note waits for the next run. The job's rules (native tools only, no clipping masks, no AI image generation, the master orchestration) still win over any note.
- **Ask when unsure.** When the brief leaves something open, the agent writes one question (why, 2–4 options, the asset) and stops; the job shows *Needs you* with option buttons and free text. The answer resumes the same session and is saved on the end-goal card, so it is never asked again. "Save as a suggestion for <skill>" also files it as skill feedback. At most 3 questions per pass; after that the agent decides and says what it assumed.
- **End-goal card.** Must have and must avoid (from the refined brief), the answers, and what is locked. It is put first in every drawing prompt, and an edit applies from the next stage.
- **Rewind and redo one part.** A timeline of every saved checkpoint (`production/checkpoints/<asset>/<stage>/<run>/`). "Restore and redo from here" reopens that checkpoint and redoes only that asset from the next stage on; "Redo one part" redoes one asset and stage with the designer's note. Every other asset stays locked. Both are available at a gate, after delivery, or when paused, never while a run is going.

**Subscription login only: no fallback, zero API keys (owner decision, 2026-12-02).** Every Claude run is the unmodified `claude` CLI, signed in with this PC's own login. Lumora has no other account and no pay-per-use path: no backup tokens, no Anthropic API key, no bare mode, no gateway, no OpenAI. Each run's environment is the server's with every credential-style variable removed, by name and by pattern (`ANTHROPIC_*`, `OPENAI_*`, `AWS_*`, anything ending in `_KEY`, `TOKEN`, `SECRET`…), and nothing is ever added (`server/accounts.ts`). At startup a preflight refuses to start any run while `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` is set, or while `~/.claude/settings.json` has an `apiKeyHelper`, and the Jobs screen says how to remove it. The header shows a **Subscription only** badge. One thing Lumora cannot check for you: on claude.ai, keep **usage credits OFF** (Settings → Usage), or going over your plan limit can draw paid credits.

### Hand-made (the client's own design, drawn by a person — never generated)

For a client who wants their **own design recreated**, not AI-generated. Pick **Hand-made** on the first screen (Logo, Emblem, Illustration or Character).

- The brief asks for the **client's original** (required) instead of an art style. There is no size choice: the original decides.
- **Changes from the original**: two lists, *Add to the design* and *Take out of the design*. Type an item and press Add (or Enter); delete an item with ×. Empty lists mean an exact copy. Only approved changes go in; everything else stays as it is.
- **Send always makes a job sheet; no agent ever draws a hand-made job.** The `hand-made` skill (v3.0) forbids agent-controlled drawing for no-AI clients, so there is no redraw option. Send creates `handmade-job-sheet.md` at once — the rule (no generative AI, no auto-trace), the original's file name, the approved changes, the client's notes, a hand-over checklist and the full text of the `hand-made` skill — and a designer draws it by hand in Photoshop and Illustrator. Because no agent runs, the sheet can truthfully say no AI was used to prepare it. The bridge enforces this: a request that asks for an agent redraw (for example an old `handmadeMode: "draw"`) still becomes a job sheet.
- **Hand in the finished artwork**: on any hand-made job in **Jobs**, use **Upload layered PSD** / **Upload Illustrator file** (or **Replace…**) to add or replace the files after the designer draws it. The files are then downloadable from the job (with the PSD's layer count), and the job shows when they were handed in. The bridge checks the real file, not its name: a PSD must be a readable, layered `.psd` (a flattened one-layer PSD or a `.psb` is refused with the reason), an `.ai` must be an Illustrator file, and the limit is 1 GB. Only hand-made jobs take a hand-in.
- **Skills:** hand-made types are not on the Skills screen, because no agent draws them. The `hand-made` skill (`~/.claude/skills/hand-made/SKILL.md`) is the checklist in the job sheet; it can't be picked as a drawing skill.
- Older jobs made before this change (agent redraws) still show in Jobs with their files and a label saying how they were made.

### Free assets (icons, fonts, textures, public-domain art)

The drawing agent can use free, licence-checked assets through the **`design-assets`** connector (`mcp/design-assets/server.mjs`, no API keys). The studio registers it with Claude Code at startup, like the Adobe connectors. If that fails, jobs still run without it, and the Jobs screen shows the command to run.

- **Icons:** Iconify, 200k+ SVGs. Only sets that allow paid client work and logos (MIT, ISC, Apache, BSD, CC0, OFL). CC BY sets only when asked for, and never in a logo.
- **Fonts:** Fontsource, OFL/Apache only. `fonts_install` installs a font for the current Windows user, so Photoshop and Illustrator can use it for live text (they may need a restart).
- **Textures:** Poly Haven, CC0 ("Powered by Poly Haven").
- **Public-domain art reference:** Art Institute of Chicago.

Rules:
- Downloads go only into the job's `assets/` folder (or `Documents\Lumora-assets`) and are checked from their bytes.
- Each download is credited in `asset-credits.json` next to it.
- The agent lists the assets it used in `result.json`. It adapts icons and textures, redraws reference art by hand, and draws logo marks from scratch, because free licences give no trademark rights.

Why these sites and not Pexels, Pixabay, Unsplash or Freepik, and what to add next: see [docs/asset-platforms.md](docs/asset-platforms.md).

Tests: `npm run test:assets` (rules + live searches and downloads against the real sources).

### The Skills screen (add skills, default skill)

Click **Skills** in the header. Everything is saved the moment you change it and is used for the next job; no restart is needed.

- **Default skill**: draws every art style and artwork type that has no skill of its own. Pick it from the list. It can't be left empty.
- **Add a skill**: choose a `SKILL.md` file or paste its text. The screen shows the skill's name and description, or says in plain words what is wrong (for example a missing `name:` line). Optionally pick where to use it straight away (an art style, an artwork type or the default), then press **Add skill**. It is installed as `~/.claude/skills/<name>/SKILL.md`. An existing skill is never overwritten; a name that is already taken is refused.
- **Art styles / Artwork types**: one picker per row. A style's skill decides **how it looks** (Manga → `manga-effects`). An artwork type's skill decides **what is delivered**: layout, sizes, parts (VTuber Model Art → `vtuber-master`). "Default skill" means the default is used. Use the search box to find a row.

A job loads the style's skill first, then the artwork's skill (once, if they are the same). A skill that is chosen but not installed on this computer is marked **Not installed**, and a job that needs it is refused with a clear message instead of failing later.

The choices are stored in `production/skills.json` (`defaultSkill`, `styles`, `artworks`; `null` = default). You can edit it by hand too. If the file is broken, the screen says so, and the next save keeps the old file aside as `skills.json.broken-<time>`. Switches: `LUMORA_SKILLS_FILE` (another map file), `LUMORA_SKILLS_INSTALL_DIR` (where added skills go), `LUMORA_SKILLS_DIRS` (extra folders to look in, separated by `;` on Windows). Plugin skills (`plugin:skill`) can't be checked, so they are never marked missing.

A new art style also needs a thumbnail named `style-<id>` in `thumbnails/` (a test fails if it is missing).

### Turning the agent on (studio admin)

The bridge looks for a `claude` command. Until it finds one, jobs are saved but never start (hand-made job sheets don't need it), and the Jobs screen says the agent is not set up. If Claude Code is not installed as a command on the studio computer, install the Claude Code CLI, or set its full path before starting the app. (The copy inside the Claude desktop app works too, but its folder changes with every app update, so the CLI is the reliable choice.)

```
$env:LUMORA_CLAUDE_BIN = "C:\path\to\claude.exe"; npm run dev
```

The agent only uses **Photoshop 2023 and Illustrator 2022** (never another version). At startup the bridge checks both are installed and registers the `photoshop` / `illustrator` MCP servers with Claude Code if they are missing; if either app is missing, the Jobs screen says what to install.

**Job settings and pinned notes.**
- Each job card has **Job settings**: skill override, canvas, DPI, RGB/CMYK, locked palette, fonts, exact text, deliverables and a redo cap. They apply from the next drawing run.
- **Advanced** shows the model and effort of each role.
- At a gate you can send a note for one asset and pin it to a spot by clicking the preview. Only that asset is redone.

**Status lights and Reconnect.**
- The header shows a light for each app: green when it is open and answering, amber when it is closed or not answering, red when its connector is not set up. Hover a light for the reason.
- **Reconnect** checks again and opens a closed app. At startup the studio does this by itself, in the background.
- If Photoshop or Illustrator closes while a job draws, the job pauses with "reopen it and press Resume". Its files and drawing session are kept.

#### Drawing apps per job: Adobe or PhotoCraft + VectorCraft

On the brief screen the designer picks **Draw with**: Photoshop + Illustrator (Adobe, the default) or PhotoCraft + VectorCraft. Everything else is the same: preview, approvals, three stages, verification and the layered `artwork.psd` + `artwork.ai`. The job's agent gets only the chosen pair's connectors, rooted in that job's `production/` folder, with the window-driving tools (screenshots, pointer, keys, menus) and VectorCraft Image Trace refused. In a plan, "Illustrator" means the vector app and "Photoshop" the painting app, so with the Craft pair they mean VectorCraft and PhotoCraft.

PhotoCraft and VectorCraft must be registered with Claude Code as MCP servers named `photocraft` and `vectorcraft` (their installers do this). At startup the bridge runs each one's `--version`; the Jobs screen says which pair is connected and why one isn't. The agent runs when at least one pair is ready. A pair that isn't ready can't be picked, and a job sent for it is refused with the reason.

#### One account: this PC's Claude login

Every run uses the `claude` login on this computer and nothing else. There are no backup accounts and no fallback (owner decision, 2026-12-02). If the plan's usage limit is hit (session, weekly, model or rate limit), the queue pauses: the job waits, nothing else starts, and the Jobs screen says "Paused: session limit" with the reset time. It goes on by itself when the limit resets, or when you click **Resume now**. The old `LUMORA_CLAUDE_TOKEN_n` and `LUMORA_ANTHROPIC_API_KEY` variables are ignored, never passed to a run, and named on the Jobs screen if they are still set.

Other switches: `LUMORA_RUNNER=mock` (placeholder result — used by the tests), `LUMORA_RUNNER=off` (save jobs only), `LUMORA_JOBS_DIR` (where job folders go; it must be inside the Adobe tool servers' allowed folders). `LUMORA_JOB_MINUTES` (the job time budget, default 20: each drawing run is time-boxed — comp 3, colour 4, line art 5 minutes, a correction half of that — a pass gets one correction run, then its gate decides with the open findings named; the three thumbnails are drawn at the same time; `off` turns the budget off).

#### Usage and models

The **Usage and models** panel on the Jobs screen shows what the runs used (tokens written and read, the share read from the prompt cache, Claude time), per role. Every run is logged in `production/usage.jsonl`. **Edit models** sets, per role, the model, the effort and the turn cap, saved in `production/models.json`. Defaults: the drawing agent uses Opus at high effort; preview, verifier and final review use Sonnet at medium; the drafter (plans and skill lessons) uses Sonnet at low. Runs do not load your personal `~/.claude/CLAUDE.md` (`CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`), which saves about 3,700 tokens of context per run (measured: 61.8k → 58.1k).

#### Designer feedback improves the skills (only with your approval)

- **Suggest an improvement** on any job card or on the Skills screen, for the skill that drew it. Notes you give when you send work back at a gate are saved the same way. All of it goes to `production/feedback/feedback.jsonl`.
- On the Skills screen, **Improve a skill** → pick the skill → **Improve this skill**. Claude (read-only, Sonnet) turns the open suggestions into short lessons for that skill's `LESSONS.md`, or one small edit. You see the exact before/after; **nothing is written until you click Approve**. Reject drops it.
- Every approved change is saved first under `production/skill-history/<skill>/`, and **Roll back** restores any earlier version.
- Jobs that use a skill read its approved lessons first. `LESSONS.md` is capped at 6,000 characters. Lessons that would weaken the master orchestration (skip a gate, allow clipping masks, trace the preview, use another account…) are refused, and the master orchestration's own `SKILL.md` is never edited this way.

#### Request change

**Request change** on a job card sends a note (and, if you like, the stage it is about) to the job. At a gate it sends the work back; while Claude is drawing, the note goes into the next drawing run; on a delivered job, the job goes back to corrections and comes back to you for final approval. Tick **Save as suggestion** to also keep the note for the skill.

### Safety

- The bridge runs with `npm run dev` only and accepts requests only from this computer.
- The skills, canvas size and file names are decided on the server, never taken from the browser.
- An added skill's name must be lowercase letters, numbers and hyphens, so it can't point outside the skills folder; files are capped at about 200 KB and never overwrite an existing skill.
- The E2E tests use their own temporary copy of the skill map and their own install folder, so they never change your real skills.
- Downloads serve only `artwork.psd`, `artwork.ai` and `handmade-job-sheet.md` — from `exports/` after final approval for orchestrated jobs, from `output/` for hand-made jobs — no other file or path.
- A hand-in is saved under a fixed name (`artwork.psd` / `artwork.ai`), never the uploaded file's name. It is streamed to a temporary file with a 1 GB cap, checked from its bytes, and only then moved into place; a refused or broken upload leaves nothing behind. It must be sent as `application/octet-stream`, which other websites can't send without asking first.
- The client's text stays in `job.json` as data; the agent is told to treat it as art direction only.
- `production/jobs/` (client briefs and reference images) is never committed.

### Not verified yet

The tests use the demo runner. It writes placeholder concepts, stage checkpoints, captures and a skeleton layered PSD, and these go through the same orchestration, checks and approvals as a real job. Not verified in automated tests:

- live Claude creator and verifier runs under the orchestration (arguments, prompts and the reply parser are tested; the runs themselves are not);
- the `--settings` deny rules and the PreToolUse guard hook inside a real Claude Code run (the guard's decisions are unit-tested);
- real drawing quality in Photoshop 2023 / Illustrator 2022, or in PhotoCraft / VectorCraft, through all three stages. Only the connectors' refusal of the concept path was run against the real Adobe apps.

Run live on 2026-11-25 (not in the automated tests): the startup check found both pairs connected (PhotoCraft 0.23.1, VectorCraft 0.24.1); a real Claude plan and a concept (from the OpenAI engine, since removed) were made for a PhotoCraft + VectorCraft job, which stopped at concept review as it should.

## Where things are

- `src/state/catalog.ts` — categories, the 40 artwork types, search.
- `src/state/flow.ts` — the three screens and the brief (pure reducer, saved on this device).
- `production/skills.json` — which skill draws each art style and artwork type.
- `src/state/production.ts` — skill routing, job validation, the agent's instructions, judging the result.
- `src/state/styles.ts` — the art styles.
- `src/glass/Skills.tsx` — the Skills screen (default skill, add a skill, per-style and per-artwork pickers).
- `server/files.ts` — PSD layer count, listing and installing skills, reading and saving the skill map.
- `src/glass/Thumb.tsx` — one drawn thumbnail per artwork type and per art style.
- `src/glass/pages.tsx` (step 1), `src/glass/Produce.tsx` (steps 2 and 3), `src/glass/ui.tsx`, `src/index.css`.
- `server/plugin.ts` — the local production bridge.
- `launcher/Lumora.ps1`, `launcher/Create-Shortcut.ps1` — the one-click desktop launcher (checks the Claude login, refuses while a key or token is set, reports whether Photoshop and Illustrator are installed, starts the studio on 127.0.0.1:5173 and opens it) and the script that makes its shortcuts.
- `server/limits.ts` — usage-limit detection and the queue pause; `server/usage.ts` — the usage ledger; `server/models.ts` — per-role model, effort and turn cap.
- `server/feedback.ts`, `server/skill-improve.ts`, `server/improver.ts`, `src/glass/Feedback.tsx` — designer feedback, the drafted skill lessons, approval, snapshots and rollback; Request change.
- `server/accounts.ts` — which Claude subscription a run uses, the credential stripping and the billing preflight.
- `docs/local-studio-plan.md` — the plan for the local, subscription-only studio (decisions, slices, what is not verified).
- `src/state/orchestration.ts` — the master orchestration's rules: states, who may make each change, concept QA, the asset registry and stage verdicts.
- `server/orchestrator.ts` — runs those rules per job (concept, approvals, production queue, verification, export); `server/agents.ts` holds the real preview / creator / verifier workers and `server/mock-runner.ts` the demo ones.
- `server/gate.ts`, `server/production-guard.mjs` — the production gate (connector roots, deny rules, guard hook, provenance scan).
- `src/glass/Orchestration.tsx` — concept review, stage table, final approval on the Jobs screen.
