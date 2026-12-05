import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

// These tests run against the real dev server and its production bridge, with the demo runner
// (LUMORA_RUNNER=mock in playwright.config.ts) so no real agent is ever started.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** A minimal layered PSD (header + layer count only), like the demo runner's. */
const psd = (layers: number) => {
  const b = Buffer.alloc(26 + 4 + 4 + 10);
  b.write('8BPS', 0, 'latin1');
  b.writeUInt16BE(1, 4);
  b.writeUInt16BE(3, 12);
  b.writeUInt32BE(64, 14);
  b.writeUInt32BE(64, 18);
  b.writeUInt16BE(8, 22);
  b.writeUInt16BE(3, 24);
  b.writeUInt32BE(6, 34);
  b.writeUInt32BE(2, 38);
  b.writeInt16BE(layers, 42);
  return b;
};
const h1 = (page: Page, name: RegExp) => page.getByRole('heading', { level: 1, name });
const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(0);
};
const thumbsHaveSize = async (page: Page, selector: string, min: number) => {
  const thumbs = await page.locator(selector).all();
  expect(thumbs.length).toBeGreaterThan(0);
  for (const t of thumbs) expect((await t.boundingBox())?.height ?? 0).toBeGreaterThan(min);
};

type ApiJob = { id: string; status: string; handmade?: string | null; files: string[]; orchestration?: { state: string; blocker: string | null; finalCandidate: { version: string } | null; passCandidate: { sha256: string } | null; concept: { versions: Array<{ version: number; feedback: string | null }>; locked: { version: number } | null } } };
const jobOf = async (request: APIRequestContext, id: string) =>
  ((await (await request.get('/api/production/jobs')).json()) as { jobs: ApiJob[] }).jobs.find((j) => j.id === id);
const waitState = (request: APIRequestContext, id: string, state: string) =>
  expect.poll(async () => (await jobOf(request, id))?.orchestration?.state, { timeout: 20000 }).toBe(state);
const act = (request: APIRequestContext, id: string, action: string, data: unknown = {}) => request.post(`/api/production/jobs/${id}/${action}`, { data });
/** Gates 1–3 of the flow diagram (colour comp, colour, sketch + line art), approved through the API until final review. */
async function throughGates(request: APIRequestContext, id: string) {
  for (let gate = 0; gate < 3; gate++) {
    await expect.poll(async () => (await jobOf(request, id))?.orchestration?.state, { timeout: 20000 }).toMatch(/^(PASS_REVIEW|FINAL_REVIEW)$/);
    const o = (await jobOf(request, id))!.orchestration!;
    if (o.state === 'FINAL_REVIEW') break;
    expect((await act(request, id, 'pass/approve', { sha256: 'f'.repeat(64) })).status(), 'a gate is bound to the exact preview').toBe(409);
    expect((await act(request, id, 'pass/approve', { sha256: o.passCandidate!.sha256 })).status()).toBe(200);
  }
  await waitState(request, id, 'FINAL_REVIEW');
}
/** B1: pick a thumbnail (the final concept is drawn from it), then approve that final concept, through the API. */
async function pickThenApprove(request: APIRequestContext, id: string, version = 1) {
  await waitState(request, id, 'CONCEPT_REVIEW');
  expect((await act(request, id, 'concept/pick', { version })).status()).toBe(200);
  await expect.poll(async () => { const o = (await jobOf(request, id))?.orchestration; return o?.state === 'CONCEPT_REVIEW' && o.concept.step === 'final'; }, { timeout: 20000 }).toBe(true);
  const final = (await jobOf(request, id))!.orchestration!.concept.versions.at(-1)!;
  expect((await act(request, id, 'concept/approve', { version: final.version })).status()).toBe(200);
}
/** Thumbnail pick → final concept → three passes with their gates → final approval, through the API. */
async function deliver(request: APIRequestContext, id: string) {
  await pickThenApprove(request, id);
  await throughGates(request, id);
  const version = (await jobOf(request, id))!.orchestration!.finalCandidate!.version;
  expect((await act(request, id, 'final/approve', { version })).status()).toBe(200);
  await waitState(request, id, 'DELIVERED');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test('the whole job: choose artwork → brief → send → finished in Jobs', async ({ page, isMobile }) => {
  // the full flow diagram: three thumbnails, three passes with designer gates (one redo), final approval
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  // Step 1
  await expect(h1(page, /what does the client need/i)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('button')).toHaveText(['New artwork', 'Jobs', 'Skills']);
  await expect(page.getByRole('tab', { name: /3D Artwork/ })).toBeDisabled();
  await thumbsHaveSize(page, '.artwork-card [data-thumb]', 60);
  await noOverflow(page);

  await page.getByRole('tab', { name: 'Characters & VTubers' }).click();
  const cards = page.getByRole('list', { name: 'Artwork' }).getByRole('button');
  await expect(cards).toHaveCount(8);
  await cards.filter({ hasText: 'Mascot Character' }).click();

  // Step 2
  await expect(h1(page, /brief for mascot character/i)).toBeVisible();
  await thumbsHaveSize(page, '.style-card [data-thumb]', 60);
  await noOverflow(page);

  // "Always refine before planning" is on by default: the first click asks Claude to read the brief.
  await page.getByRole('button', { name: /refine brief with claude/i }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Choose an art style.' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Write the client brief.' })).toBeVisible();

  const brief = `E2E ${Date.now()} ${isMobile ? 'm' : 'd'} — chibi fox mascot, orange and teal`;
  await page.getByRole('radio', { name: /^Chibi/ }).click();
  await page.getByLabel(/paste the client’s brief/i).fill(brief);
  await page.getByLabel(/mascot name/i).fill('Blaze');
  await page.getByLabel('Upload reference image').setInputFiles({ name: 'client-ref.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('client-ref.png')).toBeVisible();
  await page.getByRole('button', { name: /refine brief with claude/i }).click();
  await expect(page.getByRole('alert').filter({ hasText: /reference image should be used/i }).first()).toBeVisible();
  await page.getByRole('radio', { name: 'Character reference' }).click();
  // A second reference with its own role (the background the client showed).
  await page.getByLabel('Choose an extra reference image').setInputFiles({ name: 'bg-ref.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('radiogroup', { name: 'What is bg-ref.png for?' }).getByRole('radio', { name: 'Background reference' }).click();
  await page.getByRole('radiogroup', { name: 'Size' }).getByRole('radio', { name: 'Portrait', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Checklist' })).toContainText('Portrait · 1080 × 1350');
  // The designer picks the drawing apps per job; Adobe is the default.
  const drawWith = page.getByRole('radiogroup', { name: /draw with/i });
  await expect(drawWith.getByRole('radio', { name: /photoshop \+ illustrator/i })).toHaveAttribute('aria-checked', 'true');
  await expect(drawWith.getByRole('radio', { name: /photocraft \+ vectorcraft/i })).toBeEnabled();
  await expect(page.getByRole('list', { name: 'Checklist' })).toContainText(/Drawing apps\s*Photoshop \+ Illustrator/);

  // The unfinished brief survives a reload (except the uploaded image, which is never stored).
  await page.reload();
  await page.getByRole('button', { name: /continue/i }).click();
  await expect(page.getByLabel(/paste the client’s brief/i)).toHaveValue(brief);
  await expect(page.getByRole('radio', { name: /^Chibi/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Upload reference image').setInputFiles({ name: 'client-ref.png', mimeType: 'image/png', buffer: PNG });
  await page.getByRole('radio', { name: 'Character reference' }).click();

  // The brief refiner (demo runner: one fixed question, a fixed tagged brief): answer, write, edit, use.
  await page.getByRole('button', { name: /refine brief with claude/i }).click();
  const qs = page.getByRole('region', { name: /clarifying questions/i });
  await qs.getByRole('button', { name: 'The face', exact: true }).click();
  await qs.getByRole('button', { name: /^write the brief$/i }).click();
  const refinedBox = page.getByLabel(/refined brief/i);
  await expect(refinedBox).toHaveValue(/Mock assumed detail \[ASSUMED\]/);
  await refinedBox.fill(`${await refinedBox.inputValue()}\n- Teal scarf [answer]`);
  await page.getByRole('button', { name: /use this brief/i }).click();
  await expect(page.getByRole('list', { name: 'Checklist' })).toContainText(/refined brief\s*in use/i);
  await noOverflow(page);

  // Claude plans first (the demo runner returns a fixed plan); nothing is drawn until the designer approves it.
  await page.getByRole('button', { name: /plan with claude/i }).click();
  const plan = page.getByRole('region', { name: /claude’s design plan/i });
  await expect(plan.getByLabel(/what the client wants/i)).toHaveValue(/^Demo plan/);
  await expect(page.getByRole('list', { name: 'Checklist' })).toContainText(/ready to approve/i);
  await noOverflow(page);
  const concept = `Fox mascot waving, ${isMobile ? 'm' : 'd'}`;
  await plan.getByLabel(/^concept/i).fill(concept);
  await page.getByRole('button', { name: /approve plan and draw/i }).click();

  // Step 3 — the master orchestration: an AI concept (reference only) waits for the designer; nothing is drawn yet.
  await expect(h1(page, /^jobs$/i)).toBeVisible();
  const job = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem').filter({ hasText: brief });
  await expect(job).toBeVisible();
  await expect(job).toContainText('Mascot Character');
  await expect(job).toHaveAttribute('data-status', 'review', { timeout: 15000 });
  // Flow diagram: three thumbnails (Claude SVG), the designer picks one.
  const conceptReview = job.getByRole('region', { name: 'Thumbnail pick' });
  const thumbs = conceptReview.getByRole('list', { name: 'Thumbnails' });
  await expect(thumbs.getByRole('img')).toHaveCount(3);
  for (const [i, option] of ['A', 'B', 'C'].entries()) {
    const img = thumbs.getByRole('img', { name: `Thumbnail ${option} (version ${i + 1})` });
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
    await expect(thumbs.getByRole('button', { name: `Pick option ${option}` })).toBeEnabled();
  }
  const jobId = /job (\S+)\s*$/.exec((await job.locator('.job-meta').textContent()) ?? '')?.[1];
  expect(jobId).toBeTruthy();
  expect((await page.request.get(`/api/production/jobs/${jobId}/files/artwork.psd`)).status()).toBe(404);
  await noOverflow(page);
  await thumbs.getByRole('button', { name: 'Pick option A' }).click();
  // B1: the pick draws the final concept; nothing is drawn until the designer approves it
  const finalConcept = job.getByRole('region', { name: 'Final concept review' });
  await expect(finalConcept.getByRole('img', { name: 'Final concept (version 4)' })).toBeVisible({ timeout: 15000 });
  await noOverflow(page);
  await finalConcept.getByRole('button', { name: 'Approve final concept (start drawing)' }).click();

  // Production in three passes on one native file, each ending at a designer gate; changes redo only that pass.
  const passes = job.getByRole('list', { name: 'Passes' });
  await expect(passes.getByRole('listitem')).toHaveCount(4);
  for (const gate of ['Gate 1: approve the look', 'Gate 2: feedback on colour', 'Gate 3: feedback on line art']) {
    const region = job.getByRole('region', { name: gate });
    await expect(region).toBeVisible({ timeout: 20000 });
    const img = region.getByRole('img');
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
    await noOverflow(page);
    if (gate.startsWith('Gate 2')) {
      await region.getByLabel('What should change in this pass?').fill('Warmer shadows on the fur');
      await region.getByRole('button', { name: 'Request changes' }).click();
      // the note reopens only this pass; it comes back to the same gate
      await expect.poll(async () => JSON.stringify((await jobOf(page.request, jobId!))?.orchestration ?? {}), { timeout: 20000 }).toContain('Warmer shadows on the fur');
      await expect(job.getByRole('region', { name: gate })).toBeVisible({ timeout: 20000 });
      await expect(job.getByRole('region', { name: gate }).getByRole('button', { name: 'Approve and continue' })).toBeEnabled();
    }
    await job.getByRole('region', { name: gate }).getByRole('button', { name: 'Approve and continue' }).click();
    await expect(passes.getByRole('listitem').filter({ hasText: gate })).toContainText('✓', { timeout: 20000 });
  }
  const finalReview = job.getByRole('region', { name: 'Final review' });
  await expect(finalReview).toBeVisible({ timeout: 20000 });
  await expect(job.locator('td.is-passed').first()).toBeVisible();
  await expect(job.getByRole('list', { name: 'Checkpoints and evidence' })).toContainText(/checkpoints\/.+\/sketch\/\d+\//);
  await expect(job).toContainText(/Approved concept: v4/); // B1: the final concept drawn from thumbnail A
  // The client breakdown: the sketch, then the line art, then the coloured artwork.
  const breakdown = job.getByRole('region', { name: 'Client breakdown' });
  for (const name of ['1. Sketch', '2. Line art', '3. Colour']) {
    const img = breakdown.getByRole('img', { name });
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
  }
  await noOverflow(page);
  await expect(finalReview.getByLabel('Structure check')).toContainText(/0 compound paths, 0 clipping masks, \d+ groups — passed/);
  await finalReview.getByRole('button', { name: 'Approve this version' }).click();
  await expect(job).toHaveAttribute('data-status', 'done', { timeout: 15000 });
  await expect(job.getByRole('region', { name: 'Client breakdown' }).getByRole('img', { name: '3. Colour' })).toBeVisible();
  const colour = await page.request.get(`/api/production/jobs/${jobId}/breakdown/3`);
  expect(colour.status()).toBe(200);
  expect((await colour.body()).subarray(1, 4).toString('latin1')).toBe('PNG');
  expect((await page.request.get(`/api/production/jobs/${jobId}/breakdown/4`)).status()).toBe(404);
  // Flow diagram step 12: PSD, AI and a flat PNG of the approved artwork (EPS when the Illustrator run saved one).
  await expect(job.getByRole('link', { name: 'Download PNG' })).toBeVisible();
  const png = await page.request.get(`/api/production/jobs/${jobId}/files/artwork.png`);
  expect(png.status()).toBe(200);
  expect(png.headers()['content-type']).toBe('image/png');
  const gatesRecord = JSON.parse(await readFile(path.join('test-results', 'production-jobs', jobId!, 'final_report.json'), 'utf8')) as { gates: Array<{ pass: string }> };
  expect(gatesRecord.gates.map((g) => g.pass)).toEqual(['comp', 'color', 'lineart']);
  await expect(job).toContainText('universal-artwork-production-agent');
  await expect(job).toContainText('artstyle-chibi-sd'); // one skill per art style (Chibi → artstyle-chibi-sd)

  // The approved (edited) plan is saved with the job and handed to the drawing agent — without the concept.
  const jobDir = path.join('test-results', 'production-jobs', jobId!);
  const savedJob = JSON.parse(await readFile(path.join(jobDir, 'brief', 'job.json'), 'utf8')) as { plan: { concept: string } | null; brief: string; refinedBrief: string | null };
  expect(savedJob.plan?.concept).toBe(concept);
  // both briefs are kept side by side; the agent's sheet carries both
  expect(savedJob.brief).toBe(brief);
  expect(savedJob.refinedBrief).toMatch(/Mock assumed detail \[ASSUMED\][\s\S]*Teal scarf \[answer\]$/);
  const sheet = await readFile(path.join(jobDir, 'production', 'job.json'), 'utf8');
  expect((JSON.parse(sheet) as { plan: { concept: string } }).plan.concept).toBe(concept);
  expect(JSON.parse(sheet)).toMatchObject({ clientBrief: brief, refinedBrief: expect.stringContaining('Teal scarf') });
  expect(sheet).not.toMatch(/reference_only|concept-v\d/);
  expect(await readFile(path.join(jobDir, 'control', 'prompt-run-1.txt'), 'utf8')).toMatch(/universal-artwork-production-agent/);
  const report = JSON.parse(await readFile(path.join(jobDir, 'final_report.json'), 'utf8')) as { concept: { version: number }; aiDisclosure: string };
  expect(report.concept.version).toBe(4); // B1: the approved final concept
  expect(report.aiDisclosure).toMatch(/AI-assisted/);

  // The layered source is judged by the bridge (layer count read from the PSD) and can be downloaded.
  const psd = job.getByRole('link', { name: /download layered psd/i });
  await expect(psd).toContainText('3 layers');
  const href = await psd.getAttribute('href');
  const file = await page.request.get(href!);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-disposition']).toMatch(/^attachment; filename="mascot-character-[a-z0-9]{12}\.psd"$/);
  expect((await file.body()).subarray(0, 4).toString('latin1')).toBe('8BPS');
  await noOverflow(page);

  // The brief is cleared for the next client.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'New artwork' }).click();
  await expect(page.getByText(/unfinished brief/i)).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('search finds artwork by the words people use', async ({ page }) => {
  const box = page.getByRole('searchbox', { name: 'Search artwork' });
  await box.fill('brb');
  await expect(page.getByRole('list', { name: 'Search results' }).getByRole('button').first()).toContainText('BRB Screen');
  await box.fill('qqqqzz');
  await expect(page.getByText(/nothing matches/i)).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByRole('list', { name: 'Artwork' })).toBeVisible();
});

test('the brief shows the dedicated skills for the chosen style and artwork', async ({ page }) => {
  await page.getByRole('tab', { name: 'Characters & VTubers' }).click();
  await page.getByRole('list', { name: 'Artwork' }).getByRole('button').filter({ hasText: 'VTuber Model Art' }).click();
  await page.getByRole('radio', { name: /^Vector Artwork/ }).click();
  const drawnWith = page.getByRole('list', { name: 'Drawn with' });
  await expect(drawnWith.getByRole('listitem')).toHaveText([/Art style\s*2dvector-photoshop-illustrator-salik/, /Artwork\s*vtuber-master/]);
});

test('a designer adds their own skill, uses it for a style, and changes the default skill', async ({ page, isMobile }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const nav = page.getByRole('navigation', { name: 'Primary' });
  const toast = page.locator('.toast');
  const name = `e2e-${isMobile ? 'm' : 'd'}-${Date.now()}`;
  const skillFile = `---\nname: ${name}\ndescription: Test pixel style made by the E2E run.\n---\n\n# Pixel\n`;

  await nav.getByRole('button', { name: 'Skills' }).click();
  await expect(h1(page, /^skills$/i)).toBeVisible();
  await expect(page.getByRole('table', { name: 'Artwork types' }).getByRole('row')).toHaveCount(41); // 40 agent-drawn types + the header row (hand-made types have no drawing skill)
  const defaultPick = page.getByRole('combobox', { name: 'Default skill' });
  await expect(defaultPick).toHaveValue('2d-artwork-photoshop-illustrator');
  await noOverflow(page);

  // Add: upload the SKILL.md, see what it is, say where to use it, add.
  const add = page.getByRole('region', { name: 'Add a skill' });
  await expect(add.getByRole('button', { name: 'Add skill' })).toBeDisabled();
  await add.getByLabel(/skill\.md file/i).setInputFiles({ name: 'SKILL.md', mimeType: 'text/markdown', buffer: Buffer.from(skillFile) });
  await expect(add.getByText(/ready to add/i)).toContainText(name);
  await add.getByRole('combobox', { name: /use it for/i }).selectOption('style:pixel-art');
  await add.getByRole('button', { name: 'Add skill' }).click();
  await expect(toast).toContainText(`Added “${name}”`);
  await expect(page.getByRole('combobox', { name: 'Skill for Pixel Art' })).toHaveValue(name);

  // It really was installed and saved by the bridge (in the test's own folder).
  const state = (await (await page.request.get('/api/production/skills')).json()) as { map: { styles: Record<string, string | null> }; installed: { name: string; description: string }[] };
  expect(state.map.styles['pixel-art']).toBe(name);
  expect(state.installed).toContainEqual({ name, description: 'Test pixel style made by the E2E run.' });

  // The brief uses it straight away.
  await nav.getByRole('button', { name: 'New artwork' }).click();
  await page.getByRole('tab', { name: 'Streaming' }).click();
  await page.getByRole('list', { name: 'Artwork' }).getByRole('button').filter({ hasText: 'Stream Overlay' }).click();
  await page.getByRole('radio', { name: /^Pixel Art/ }).click();
  await expect(page.getByRole('list', { name: 'Drawn with' })).toContainText(name);

  // The default skill can be changed, and put back.
  await nav.getByRole('button', { name: 'Skills' }).click();
  await page.getByRole('combobox', { name: 'Default skill' }).selectOption(name);
  await expect(toast).toContainText(`Default skill is now ${name}`);
  await expect(page.getByRole('combobox', { name: 'Skill for Manga' }).locator('option').first()).toHaveText(`Default skill (${name})`);
  await page.getByRole('combobox', { name: 'Default skill' }).selectOption('2d-artwork-photoshop-illustrator');
  await expect(toast).toContainText('Default skill is now 2d-artwork-photoshop-illustrator');
  await page.getByRole('combobox', { name: 'Skill for Pixel Art' }).selectOption('');
  await expect(toast).toContainText('Pixel Art now uses the default skill');

  // Adding the same name again is refused with a clear reason.
  await add.getByLabel(/or paste/i).fill(skillFile);
  await add.getByRole('button', { name: 'Add skill' }).click();
  await expect(add.getByRole('alert')).toContainText(/already installed/i);
  await noOverflow(page);
  expect(errors).toEqual([]);
});

/** Opens the Hand-made Emblem brief, lists one change of each kind and adds the client's original. */
async function fillHandmadeBrief(page: Page, extra: string) {
  await page.getByRole('tab', { name: 'Hand-made' }).click();
  await page.getByRole('list', { name: 'Artwork' }).getByRole('button').filter({ hasText: 'Hand-made Emblem' }).click();
  await expect(h1(page, /brief for hand-made emblem/i)).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Art style' })).toHaveCount(0);
  await noOverflow(page);

  await page.getByRole('button', { name: /send to production/i }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Add the client’s original design' })).toBeVisible();

  await page.getByRole('textbox', { name: 'Something to add' }).fill(extra);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('textbox', { name: 'Something to take out' }).fill('The small tagline');
  await page.getByRole('textbox', { name: 'Something to take out' }).press('Enter');
  await expect(page.getByRole('list', { name: 'Take out of the design' }).getByRole('listitem')).toHaveCount(1);
  await page.getByLabel('Upload reference image').setInputFiles({ name: 'machine-corps.png', mimeType: 'image/png', buffer: PNG });
}

test('hand-made: a request for an agent redraw still becomes a job sheet — no agent ever draws it', async ({ request }) => {
  const made = await request.post('/api/production/jobs', {
    data: { templateId: 'handmade-emblem', brief: '', handmadeMode: 'draw', changes: { add: ['Gold rim'], remove: [] }, reference: { dataUrl: `data:image/png;base64,${PNG.toString('base64')}`, role: 'Original to redraw' } },
  });
  expect(made.status()).toBe(201);
  const { job } = (await made.json()) as { job: { id: string; handmade: string; status: string; files: string[] } };
  expect(job).toMatchObject({ handmade: 'strict', status: 'done', files: ['handmade-job-sheet.md'] });
  const dir = path.join('test-results', 'production-jobs', job.id);
  await expect(readFile(path.join(dir, 'prompt.txt'), 'utf8')).rejects.toThrow();
  const saved = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as { handmade: { mode: string; add: string[] } };
  expect(saved.handmade).toMatchObject({ mode: 'strict', add: ['Gold rim'] });
});

test('hand-made: no agent, a job sheet, then the designer hands in what they drew', async ({ page, isMobile }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const extra = `Silver rim ${isMobile ? 'm' : 'd'} ${Date.now()}`;
  await fillHandmadeBrief(page, extra);
  await expect(page.locator('.stage-sub')).toContainText(/a designer draws it by hand/i);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('button', { name: /send to production/i }).click();

  await expect(h1(page, /^jobs$/i)).toBeVisible();
  const job = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem').filter({ hasText: 'Hand-made Emblem' }).filter({ hasText: /job sheet/i }).first();
  await expect(job).toHaveAttribute('data-status', 'done');
  await expect(job).toContainText(/no ai was used/i);
  await expect(job.getByRole('link', { name: /psd|illustrator/i })).toHaveCount(0);
  const href = await job.getByRole('link', { name: 'Download job sheet' }).getAttribute('href');
  const sheet = await page.request.get(href!);
  expect(sheet.status()).toBe(200);
  expect(sheet.headers()['content-type']).toMatch(/^text\/markdown/);
  const text = await sheet.text();
  expect(text).toContain('No AI was used to prepare this job sheet');
  expect(text).toContain(`- Add: ${extra}`);
  expect(text).toContain('- Remove: The small tagline');
  expect(text).toMatch(/## The skill: hand-made/);

  // The designer draws it by hand, then hands in the layered PSD on the same job.
  await expect(job.getByText('Hand in the finished artwork')).toBeVisible();
  const drawn = psd(5);
  await job.getByLabel('Upload layered PSD').setInputFiles({ name: 'emblem-final.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: drawn });
  const psdLink = job.getByRole('link', { name: /download layered psd/i });
  await expect(psdLink).toContainText('5 layers');
  await expect(job).toContainText(/handed in/i);
  const back = await page.request.get((await psdLink.getAttribute('href'))!);
  expect(back.status()).toBe(200);
  expect(Buffer.compare(await back.body(), drawn)).toBe(0);
  await job.getByLabel('Upload Illustrator file').setInputFiles({ name: 'emblem-final.ai', mimeType: 'application/postscript', buffer: PNG });
  await expect(job.getByRole('alert')).toHaveText('This is not an Illustrator file (.ai).');
  await expect(job.getByRole('link', { name: /download illustrator file/i })).toHaveCount(0);
  await noOverflow(page);
  expect(errors).toEqual([]);
});

test('a hand-in is checked from its real bytes and only hand-made jobs take one', async ({ request }) => {
  const made = await request.post('/api/production/jobs', {
    data: { templateId: 'handmade-logo', brief: '', handmadeMode: 'sheet', changes: { add: [], remove: [] }, reference: { dataUrl: `data:image/png;base64,${PNG.toString('base64')}`, role: 'Original to redraw' } },
  });
  expect(made.status()).toBe(201);
  const { job } = (await made.json()) as { job: { id: string } };
  const handIn = (kind: string, data: Buffer, headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' }, id = job.id) =>
    request.post(`/api/production/jobs/${id}/hand-in/${kind}`, { data, headers });

  const flat = await handIn('psd', psd(1));
  expect(flat.status()).toBe(400);
  expect(((await flat.json()) as { error: string }).error).toMatch(/flattened/);
  expect((await handIn('psd', PNG)).status()).toBe(400);
  expect((await handIn('psd', Buffer.alloc(0))).status()).toBe(400);
  expect((await handIn('psd', psd(4), { 'Content-Type': 'text/plain' })).status()).toBe(415);
  expect((await handIn('psd', psd(4), { 'Content-Type': 'application/octet-stream', Origin: 'https://evil.example' })).status()).toBe(403);
  expect((await handIn('png', psd(4))).status()).toBe(404);
  expect((await handIn('psd', psd(4), undefined, 'zzzzzzzzzzzz')).status()).toBe(404);
  expect((await request.get(`/api/production/jobs/${job.id}/files/artwork.psd`)).status()).toBe(404);

  const pdfAi = Buffer.from('%PDF-1.6 % Illustrator test file');
  const ok = await handIn('ai', pdfAi);
  expect(ok.status()).toBe(200);
  expect(((await ok.json()) as { job: { files: string[] } }).job.files).toEqual(['artwork.ai', 'handmade-job-sheet.md']);
  expect((await (await request.get(`/api/production/jobs/${job.id}/files/artwork.ai`)).body()).toString()).toBe(pdfAi.toString());

  // A normal agent job never takes a hand-in: its files come from the agent and are judged on their own.
  const agentJob = await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief: `hand-in guard ${Date.now()}`, templateId: 'mascot' } });
  const { job: other } = (await agentJob.json()) as { job: { id: string } };
  await waitState(request, other.id, 'CONCEPT_REVIEW');
  expect((await handIn('psd', psd(4), undefined, other.id)).status()).toBe(409);
});

test('the skills API refuses bad input and other websites', async ({ request }) => {
  const assign = (data: unknown, headers: Record<string, string> = {}) => request.post('/api/production/skills/assign', { data, headers });
  expect((await assign({ kind: 'style', id: 'manga', skill: 'not-installed-anywhere-zz' })).status()).toBe(400);
  expect((await assign({ kind: 'style', id: '../../x', skill: null })).status()).toBe(400);
  expect((await assign({ kind: 'default', skill: null })).status()).toBe(400);
  expect((await assign({ kind: 'style', id: 'manga', skill: null }, { Origin: 'https://evil.example' })).status()).toBe(403);
  const add = (content: string) => request.post('/api/production/skills/add', { data: { content } });
  expect((await add('---\nname: ../../evil\ndescription: x\n---\n')).status()).toBe(400);
  expect((await add('no front matter')).status()).toBe(400);
  const plain = await request.post('/api/production/skills/add', { data: '---\nname: x\n---', headers: { 'Content-Type': 'text/plain' } });
  expect(plain.status()).toBe(415);
});

test('a PhotoCraft + VectorCraft job is drawn with only the Craft connectors, guard and instructions', async ({ request }) => {
  const health = (await (await request.get('/api/production/health')).json()) as { engines?: Record<string, { ok: boolean }> };
  expect(health.engines?.craft.ok).toBe(true);
  expect((await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief: 'x', templateId: 'mascot', engine: 'gimp' } })).status()).toBe(400);

  const made = await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief: `craft job ${Date.now()}`, templateId: 'mascot', engine: 'craft' } });
  expect(made.status()).toBe(201);
  const { job } = (await made.json()) as { job: { id: string; engine?: string } };
  expect(job.engine).toBe('craft');
  await deliver(request, job.id);

  const dir = path.join('test-results', 'production-jobs', job.id);
  const sheet = JSON.parse(await readFile(path.join(dir, 'production', 'job.json'), 'utf8')) as { drawingApps: Record<string, string> };
  expect(sheet.drawingApps).toEqual({ Photoshop: 'PhotoCraft', Illustrator: 'VectorCraft' });
  const guard = JSON.parse(await readFile(path.join(dir, 'control', 'guard.json'), 'utf8')) as { connectors: string[]; deniedCommands: string[] };
  expect(guard.connectors).toEqual(['mcp__photocraft__', 'mcp__vectorcraft__', 'mcp__design-assets__']);
  expect(guard.deniedCommands.length).toBeGreaterThan(0);
  const prompt = await readFile(path.join(dir, 'control', 'prompt-run-1.txt'), 'utf8');
  expect(prompt).toContain('PhotoCraft and/or VectorCraft');
  expect(prompt).not.toMatch(/Adobe|path_svg/);
  const report = JSON.parse(await readFile(path.join(dir, 'final_report.json'), 'utf8')) as { drawingApps: Record<string, string>; aiDisclosure: string };
  expect(report.drawingApps.Illustrator).toBe('VectorCraft');
  expect(report.aiDisclosure).toMatch(/built in PhotoCraft\/VectorCraft/);
});

test('the production bridge refuses bad input and other websites', async ({ request }) => {
  const bad = await request.post('/api/production/jobs', { data: { styleId: '../../x', ratio: 'Square', brief: 'x' } });
  expect(bad.status()).toBe(400);
  const foreign = await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief: 'x' }, headers: { Origin: 'https://evil.example' } });
  expect(foreign.status()).toBe(403);
  expect((await request.get('/api/production/jobs/zzzzzzzzzzzz/preview')).status()).toBe(404);
  expect((await request.get('/api/production/skills', { headers: { Origin: 'https://evil.example' } })).status()).toBe(403);
});

test('only the layered source files and the hand-made job sheet can ever be downloaded', async ({ request }) => {
  const made = await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief: `download guard ${Date.now()}`, templateId: 'mascot' } });
  expect(made.status()).toBe(201);
  const { job } = (await made.json()) as { job: { id: string } };
  await deliver(request, job.id);

  expect((await request.get(`/api/production/jobs/${job.id}/files/artwork.psd`)).status()).toBe(200);
  for (const evil of ['job.json', 'prompt.txt', 'result.json', 'final_report.json', 'concept-v1.png', '..%2Fjob.json', '..%2F..%2Fpackage.json', 'artwork.psd%00.png']) {
    expect((await request.get(`/api/production/jobs/${job.id}/files/${evil}`)).status(), evil).toBe(404);
  }
  expect((await request.get('/api/production/jobs/zzzzzzzzzzzz/files/artwork.psd')).status()).toBe(404);
});

test('master orchestration gates: reject with feedback, no step out of order, no-AI briefs go to a human, cancel', async ({ page, request, isMobile }) => {
  const made = await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief: `gates ${isMobile ? 'm' : 'd'} ${Date.now()} fox`, templateId: 'mascot' } });
  expect(made.status()).toBe(201);
  const { job } = (await made.json()) as { job: ApiJob };
  await waitState(request, job.id, 'CONCEPT_REVIEW');

  // Nothing out of order: no final approval, export or download before the concept is approved.
  expect((await act(request, job.id, 'final/approve', { version: 'x'.repeat(64) })).status()).toBe(409);
  expect((await act(request, job.id, 'concept/approve', { version: 7 })).status()).toBe(409);
  expect((await act(request, job.id, 'concept/reject', { feedback: '' })).status()).toBe(400);
  expect((await request.get(`/api/production/jobs/${job.id}/files/artwork.psd`)).status()).toBe(404);
  expect((await act(request, job.id, 'concept/approve', { version: 1 })).status(), 'a thumbnail is picked, never approved for production').toBe(409);
  await pickThenApprove(request, job.id);
  await expect.poll(async () => (await jobOf(request, job.id))?.orchestration?.state, { timeout: 20000 }).toBe('PASS_REVIEW');
  expect((await act(request, job.id, 'final/approve', { version: '0'.repeat(64) })).status(), 'no final approval before the gates').toBe(409);
  expect((await act(request, job.id, 'pass/reject', { feedback: '' })).status()).toBe(400);
  await throughGates(request, job.id);
  expect((await act(request, job.id, 'final/approve', { version: '0'.repeat(64) })).status()).toBe(409);
  expect((await request.get(`/api/production/jobs/${job.id}/files/artwork.psd`)).status()).toBe(404);
  const foreign = await request.post(`/api/production/jobs/${job.id}/cancel`, { data: {}, headers: { Origin: 'https://evil.example' } });
  expect(foreign.status()).toBe(403);

  // Cancel stops the job; later actions are refused.
  expect((await act(request, job.id, 'cancel')).status()).toBe(200);
  expect((await jobOf(request, job.id))?.orchestration?.state).toBe('CANCELLED');
  expect((await act(request, job.id, 'final/approve', { version: '0'.repeat(64) })).status()).toBe(409);

  // A brief that forbids AI never gets a concept or an agent: it becomes a hand-made job sheet.
  const human = await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief: `No AI please, fully hand drawn ${Date.now()}`, templateId: 'mascot' } });
  const { job: h } = (await human.json()) as { job: ApiJob };
  expect(h).toMatchObject({ handmade: 'strict', status: 'done', files: ['handmade-job-sheet.md'] });
  expect(h.orchestration).toBeUndefined();
  await expect(readFile(path.join('test-results', 'production-jobs', h.id, 'concepts', 'reference_only', 'concept-v1.png'))).rejects.toThrow();

  // In the app: the designer rejects a concept with feedback and gets a new version that carries it.
  const brief = `reject ${isMobile ? 'm' : 'd'} ${Date.now()} owl mascot`;
  const second = await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief, templateId: 'mascot' } });
  const { job: r } = (await second.json()) as { job: ApiJob };
  await waitState(request, r.id, 'CONCEPT_REVIEW');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Jobs' }).click();
  await page.getByRole('button', { name: 'Refresh' }).first().click();
  const card = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem').filter({ hasText: brief });
  const review = card.getByRole('region', { name: 'Thumbnail pick' });
  await review.getByLabel('None of them? Say what should change').fill('Make the owl purple');
  await review.getByRole('button', { name: 'Make new thumbnails' }).click();
  await expect(card.getByRole('img', { name: 'Thumbnail A (version 4)' })).toBeVisible({ timeout: 15000 });
  await expect(card.getByRole('img', { name: 'Thumbnail C (version 6)' })).toBeVisible();
  expect((await jobOf(request, r.id))?.orchestration?.concept.versions.slice(3).map((v) => v.feedback)).toEqual(['Make the owl purple', 'Make the owl purple', 'Make the owl purple']);
  expect((await act(request, r.id, 'concept/pick', { version: 1 })).status(), 'only a thumbnail of the newest round can be picked').toBe(409);
  await noOverflow(page);
});

// Slice B: designer controls on a real job card (mock runner): settings saved, a note for one asset pinned to the preview.
test('designer controls: job settings, and a gate note for one asset pinned to the preview', async ({ page, request, isMobile }) => {
  const brief = `controls ${isMobile ? 'm' : 'd'} ${Date.now()} fox`;
  const made = await request.post('/api/production/jobs', { data: { styleId: 'chibi', ratio: 'Square', brief, templateId: 'mascot' } });
  const { job } = (await made.json()) as { job: ApiJob };
  await waitState(request, job.id, 'CONCEPT_REVIEW');
  await pickThenApprove(request, job.id);
  await waitState(request, job.id, 'PASS_REVIEW');
  expect((await act(request, job.id, 'settings', { settings: { dpi: 5 } })).status()).toBe(400);

  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Jobs' }).click();
  await page.getByRole('button', { name: 'Refresh' }).first().click();
  const card = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem').filter({ hasText: brief });
  const panel = card.getByRole('group', { name: 'Job settings' });
  await panel.getByText('Job settings', { exact: true }).click();
  await panel.getByLabel(/Locked palette/).fill('#ff6a1a, #111111');
  await panel.getByLabel(/Redo cap/).fill('3');
  await panel.getByRole('button', { name: 'Save settings' }).click();
  await expect(panel.getByRole('status')).toHaveText(/Saved/);
  const settings = ((await jobOf(request, job.id))!.orchestration as unknown as { settings: { palette: string[]; maxRedos: number } }).settings;
  expect(settings).toMatchObject({ palette: ['#FF6A1A', '#111111'], maxRedos: 3 });
  await panel.getByText(/Advanced: model and effort/).click();
  await expect(panel.getByText(/effort/).first()).toBeVisible();

  const registry = ((await jobOf(request, job.id))!.orchestration as unknown as { registry: Array<{ id: string; name: string }> }).registry;
  const gate = card.getByRole('region', { name: /Gate 1/ });
  const img = gate.getByRole('img', { name: /preview/ });
  const box = (await img.boundingBox())!;
  await img.click({ position: { x: box.width * 0.3, y: box.height * 0.2 } });
  await expect(gate.getByText(/Pinned at 30% from the left, 20% from the top/)).toBeVisible();
  await gate.getByLabel('Which asset?').selectOption(registry[0].id);
  await gate.getByLabel('What should change in this pass?').fill('Softer edge here');
  await gate.getByRole('button', { name: 'Request changes' }).click();
  await waitState(request, job.id, 'PASS_REVIEW');
  const sent = JSON.parse(await readFile(path.join('test-results', 'production-jobs', job.id, 'production', 'job.json'), 'utf8')) as { corrections: string[] };
  expect(sent.corrections.join(' ')).toContain(`on asset "${registry[0].name}" (${registry[0].id}): Softer edge here — at 30% from the left and 20% from the top of the preview`);
  await noOverflow(page);
});
