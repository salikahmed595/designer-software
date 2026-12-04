# First real run (slice S6), 2026-12-04

The first time Lumora ran a whole job with the **real Claude login** (not the demo runner) and drew it in real apps.
Everything below was really run on the studio PC. Where a step did not finish, this says so and why.

**Job used for both engines:** one Twitch emote, fan art of Godzilla, "Tiny Angry Rage", chibi style, 1120 × 1120 px.
The brief was written in my own words from the order in `testset/UP-502` (fan-art commission, our own line work, no
tracing). No client name or personal detail went into Lumora. Dev server: this worktree, port 5181, started with the
Claude/Anthropic variables of the calling session removed (like the desktop launcher).

Screenshots are in `docs/first-real-run/` (Lumora screens only).

## Before the run: status lights

- Photoshop light green, Illustrator light green, **Subscription only** badge shown, runner `claude`
  (`01-start-status-lights.jpg`).
- PhotoCraft 0.23.1 and VectorCraft 0.24.1 connected (headless).
- The connectors drive **Photoshop 2023** and **Illustrator 2024** (the connector's own check says so).
  The status line said "Illustrator 2022". **Bug 1, fixed** (see below).

## Engine 1: Photoshop + Illustrator (Adobe)

| Step | What happened | Time |
|---|---|---|
| Brief refiner | Real Claude run. Asked 2 "nice to know" questions (framing, which Godzilla era). I picked answers, it wrote the refined brief, I clicked **Use this brief** (`02-adobe-refiner-questions.jpg`). | ~40 s + ~50 s |
| Plan | Real Claude run. First plan had **22 parts**, too many for one emote. As designer I asked for at most 8 / 6 parts with "Redo the plan" (`03-adobe-plan-ready.jpg`). | ~60 s per plan |
| First send | The job went to the **hand-made route** and nothing was drawn. The brief said "no AI-looking render", and the no-AI rule (`forbidsAi` in `src/state/orchestration.ts`) reads "no AI" there as "the client forbids AI". It is built to fail closed, so I recorded it and did not change it (not my file). I sent a new job with the words "must not look machine-made". **Finding A.** | — |
| Three thumbnails | Real Claude SVG runs; all 3 passed the automatic checks (`04-adobe-thumbnails.jpg`). | A 1 min 48 s, B 1 min 54 s, C 1 min 51 s |
| Designer pick | I picked **B** (strongest stomp). Concept locked, production started. | — |
| Pass 1, colour comp, run 1 | The agent drew in real Illustrator (live view worked). After 5 min the job paused with **"Illustrator closed"**, but Illustrator was open the whole time (same process since 15:18). **Bug 2, not fixed: outside my files** (`05-adobe-false-app-closed.jpg`). I pressed Resume. | 5 min |
| Pass 1, run 2 | Drew all 6 parts in Illustrator and saved `artwork.psd`, `.ai` and `.eps`. The independent verifier (real, read-only) found 16 defects, so a correction run started on its own. | 31 min + 1 min verify |
| Pass 1, run 3 | Correction run. 3 parts passed. The body part was **blocked** after 2 corrections ("same defect / still failing") and the job asked for me (`06-adobe-comp-blocked-needs-designer.jpg`). I resumed with one change note: delete the sage bar under the chin, give the raised foot three full claws. | 31 min + 1 min |
| Pass 1, run 4 | 5 of 6 parts now passed. The body part was blocked **again on its very first new failure**, so my resume had bought only one try. **Bug 3, fixed** (see below). I resumed with a second note about the claws. | 23 min + 1 min |
| Pass 1, runs 5 and 6 | Paused twice, at 15 min and then at 2 min: **"you worked in Illustrator while the agent was drawing"**. The owner's team was using Photoshop and Illustrator at that time, so this pause was right. **Paused by the designer, working as intended.** The job was left paused, as the coordinator and owner asked. | — |

**Where Adobe stopped:** Pass 1 (colour comp), before Gate 1. State `HUMAN_INTERVENTION_REQUIRED`, waiting for the
designer to press Resume once the apps are free. Gates 1 to 4, the structure check and the export were **not reached**,
so nothing was exported or delivered yet.

**Files made so far** (in the job's `production/output/`, not exported):
- `artwork.psd`: 1120 × 1120, opened with psd-tools: 6 named groups, one per part ("Head", "Steam puffs", …), each with
  a "03 Color" group and a named smart object of that part's own vector drawing. Layers are named and separate.
- `artwork.ai`: 6 named Illustrator layers, one per part (read from the file's layer list).
- `artwork.eps`, and one PNG per part in `parts/`.
- I did not open them in Photoshop or Illustrator myself. Adobe was in use by the team, and I was told not to touch it.
- The drawing is real native vector work in Illustrator (custom paths, named parts). It was not placed or traced from
  the preview. The verifier's notes were about craft (claw shapes, a stray bar, plate outlines), not about tracing.

## Engine 2: PhotoCraft + VectorCraft

Same brief (with "at most 6 parts, every shadow its own shape, no clipping masks" written into it), **Plan without
refining**, size set to 1120 × 1120 in Job settings right after sending.

| Step | What happened | Time |
|---|---|---|
| Plan | Real Claude run, 6 parts at the first try. Approved. | ~60 s |
| Three thumbnails | All 3 passed the automatic checks (`07-craft-thumbnails.jpg`). Thumbnail A is Godzilla fan art as asked. **B and C turned the brief into an "original kaiju"** and said they would not draw the copyrighted character. **Finding D.** | A 2 min 0 s, B 1 min 23 s, C 1 min 25 s |
| Designer pick | I picked **A**. | — |
| Pass 1, colour comp, run 1 | Drew all 6 parts in headless VectorCraft and PhotoCraft. No errors from the engines or the guard. The verifier failed all 6 parts (23 findings) and a correction run started on its own. | 13 min + 1 min verify |
| Pass 1, run 2 | Correction run. The verifier still failed all 6 parts (23 findings again, spread differently). | 31 min + 1 min |
| Run 3 | Started on its own. **Cancelled** with Lumora's Cancel button route (`POST jobs/<id>/cancel`) once run 2's stage had finished, as the coordinator asked. State `CANCELLED`. | — |

**Where Craft stopped:** cancelled on purpose during pass 1 (colour comp), before Gate 1. Gates 1 to 4, the structure
check and the export were not reached.

**Files made so far** (job `production/output/`, not exported):
- `artwork.psd` (from PhotoCraft): 1120 × 1120, opened with psd-tools: one named group per part, each with
  "03 Color", "02 Line Art" and "01 Sketch" groups, named smart objects of each part's vector, and named fill layers
  (for example "Left cheek flush"). Layers are named and separate.
- `artwork.ai` (from VectorCraft, a PDF-based file): saved. Its layer names are not in the PDF's layer list, so I could
  not read them without opening it in an app. **Not checked.**
- `artwork.eps`, PNG parts. Nothing was placed or traced from the preview.
- Note: Lumora's structure check opens `artwork.ai` in the **real Illustrator**, even for a Craft job. So a Craft job
  also needs Adobe at the end (**Finding E**).

## Bugs fixed (regression test first, then the fix)

Commit `6e4c040` on branch `s6-first-real-run`:

1. **Wrong Illustrator version on the status line** (`server/adobe.ts`). It said "Illustrator 2022". The connector
   drives Illustrator 2024 and says so in its check reply. Now `parseCheck` keeps the app and version the connector
   reports, and `adobeSummary` names them. Tests: `server/adobe.test.ts` ("keeps the app and version the connector
   reports", "names the versions the connectors actually reported").
2. **A designer resume of a blocked stage bought only one try** (`server/orchestrator.ts`). A stage blocked after its
   corrections kept its attempt count over the limit, so its next failed verdict blocked it again at once. Now Resume
   gives blocked stages a fresh correction budget. Their open defects stay, so the next run still fixes exactly them,
   and "the same defect twice" still blocks. Test: `server/orchestrator.test.ts` ("a designer resume of a blocked
   stage gives it a fresh correction budget").

## Not fixed (outside the files this slice may edit), for the owner of those files

- **Bug 2: false "Illustrator closed" pause** (`server/adobe-live.ts`, `runningApps`). On this PC `tasklist` sometimes
  took about 18 s. When it fails or times out, `runningApps` reads the empty output as "no app running". The app watch
  then reports **both** apps closed, and the message names the last one, Illustrator. Fix: in `runningApps`, throw when
  `tasklist` exits non-zero or prints no rows. `createAppWatch` already ignores a probe that throws. I wrote a failing
  test for it (3 cases; it reproduced the bug: `[ 'photoshop', 'illustrator' ]` reported closed after one failed probe).
  My edit to that file was refused as outside my slice, so I removed it again. A later probe of 10 `tasklist` calls
  through `execProgram` all worked (about 0.8 s each), so the failure comes and goes.
- **Finding A:** "no AI-looking render" in a brief sends the job to the hand-made route (`forbidsAi`,
  `src/state/orchestration.ts`). This is on purpose (it fails closed), but real client feedback uses those words ("AI
  vibe"). Consider asking the designer to confirm instead of switching routes without asking.
- **Finding B:** with size "Auto", the style contract says "the standard size for this artwork type" even when the
  brief says 1120 × 1120. I set the canvas in **Job settings** right after sending. The PSD came out at 1120 × 1120.
- **Finding D:** two of the three Craft thumbnails swapped the client's fan-art character for an "original kaiju". The
  designer must check that the picked thumbnail is the character the client asked for.
- **Finding E:** a Craft job's final structure check needs the real Illustrator. A Craft job can't finish while the team
  is using Adobe.
- **Finding C:** at 14:33 UTC the server logged "Interrupted: the app was restarted during production". The agent
  process kept running and its run finished normally (run 3, exit 1). The cause of the restart was not found.

## Usage (Lumora's usage ledger, `production/usage.jsonl`)

| | Runs logged | Claude time | Output tokens | Prompt-cache reads |
|---|---|---|---|---|
| Adobe job `79fce434c0b0` | 9 | 92 min | 352,455 | 146.0 M |
| Craft job `0bc77f93fc59` | 7 | 50 min | 271,513 | 46.6 M |
| All runs today (incl. refiner, plans, the hand-made mis-route) | 23 | 145 min | 640,598 | 192.7 M (99.4 % cache hit) |

By role: creator (drawing agent) 5 logged runs, 128 min; preview (thumbnails) 6 runs, 10 min; verifier 5 runs, 5 min;
drafter (plans) 5 runs, 2 min; refiner 2 runs, under 1 min. Runs that were paused or cancelled mid-way write no result
line, so they are missing from the ledger: Adobe runs 1, 5 and 6 and Craft run 3.

## Time per step (minutes, wall clock)

| Step | Adobe | Craft |
|---|---|---|
| Refiner (2 calls) | 1.5 | skipped |
| Plan (per call) | 1 | 1 |
| Three thumbnails | 5.6 | 4.8 |
| Colour comp, first full drawing run | 31 (run 2; run 1 was cut off at 5) | 13 |
| Each correction run | 31, 23 | 31 |
| Verifier per run | 1 | 1 |
| Gates 1 to 4, structure check, export | not reached | not reached |

## Summary

- **Worked, for real:** subscription-only runs, refiner, planner, three Claude SVG thumbnails, designer pick and lock,
  per-job connectors rooted in the job folder, native drawing in Illustrator 2024 / Photoshop 2023 and in headless
  VectorCraft / PhotoCraft, layered PSD + AI + EPS with named parts, the independent verifier and automatic correction
  runs, designer resume with notes, the hands-off pause, the live view of the app window, Cancel.
- **Not reached in either engine:** Gate 1 and everything after it. The verifier is strict: neither engine got every
  part of the colour comp past it in 2 to 4 runs.
- **Adobe:** paused by the designer, working as intended (the team was using Photoshop and Illustrator). It is left
  paused at pass 1.

## Tests

`npm run typecheck`: clean. `npx vitest run`: 670 passed, 1 skipped. One file does not load: `server/gate.test.ts`.
It was already broken before this work: CRLF line endings in this worktree checkout. It passes in the main checkout.
