import { test, expect, type Page, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { attachReferenceImages, mapIntakePacket, validateIntakePacket } from '../src/state/intake';
import { FROM_BRIEF, proposeIntake } from '../src/state/intake-pick';
import type { IntakeConfirmBody, IntakeDetailReply, IntakeListReply } from '../src/state/intake-api';

// "From the portal" (slice S4) against the real dev server and the demo runner (LUMORA_RUNNER=mock).
// The three intake routes are NOT merged yet (slice S3), so they are mocked here with page.route.
// The confirm mock does what S3's server will do: it turns the confirmed choice into a real job
// through the real POST /api/production/jobs, so the job that appears in Jobs is a real one.

// read as a file: Node needs an import attribute for JSON modules
const fixture = JSON.parse(readFileSync('src/state/__fixtures__/intake-UP-502.json', 'utf8')) as { brief: Record<string, string> } & Record<string, unknown>;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const h1 = (page: Page, name: RegExp) => page.getByRole('heading', { level: 1, name });
const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(0);
};

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test('From the portal: packet → confirm → the job appears in Jobs', async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  // a unique word in the brief, so this run's job is easy to find among older test jobs
  const token = `E2E${Date.now().toString(36)}${info.project.name}`;
  const checked = validateIntakePacket({ ...fixture, brief: { ...fixture.brief, idea: `${token} ${fixture.brief.idea}`, description: 'Chibi style please, 1000x1000 px each.' } });
  if (!checked.ok) throw new Error(checked.errors.join(' '));
  const packet = checked.packet;
  const mapping = mapIntakePacket(packet);
  const proposal = proposeIntake({ brief: `${packet.brief.idea}\n${packet.brief.characterAndPose}\n${packet.brief.description}`, platform: packet.brief.platform, item: packet.item.portalName });
  const images = Object.fromEntries(packet.references.map((r) => [r.file, PNG]));
  const detail: IntakeDetailReply = { packet, mapping, proposal, images };
  const list: IntakeListReply = {
    packets: [
      { order: 'UP-502', clientAlias: 'client-UP502', item: packet.item, readAt: packet.source.readAt, by: 'testset', valid: true },
      { order: 'GW-119', clientAlias: 'client-GW119', item: { portalName: 'Overlay', quantity: 1 }, readAt: '2026-12-02T09:00:00Z', by: 'portal-browser', valid: false, error: 'The brief is empty. Read the order’s brief page again.' },
    ],
  };

  const confirmed: IntakeConfirmBody[] = [];
  let jobId: string | null = null;
  const fulfil = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/production/intake', (route) => fulfil(route, list));
  await page.route('**/api/production/intake/UP-502', (route) => fulfil(route, detail));
  await page.route('**/api/production/intake/UP-502/confirm', async (route) => {
    expect(route.request().method()).toBe('POST');
    const body = route.request().postDataJSON() as IntakeConfirmBody;
    confirmed.push(body);
    // what S3's server will do: the designer's choice → a real job request
    const chosen = mapIntakePacket(packet, { styleId: body.styleId, ratio: body.ratio, engine: body.engine });
    const job = { ...attachReferenceImages(chosen.request, body.references, images), existingCharacter: body.existingCharacter };
    const res = await request.post('/api/production/jobs', { data: job });
    expect(res.status(), await res.text()).toBe(201);
    jobId = ((await res.json()) as { job: { id: string } }).job.id;
    await fulfil(route, { jobId });
  });

  // Home → From the portal
  await expect(h1(page, /what does the client need/i)).toBeVisible();
  await page.getByRole('button', { name: /from the portal/i }).click();
  await expect(h1(page, /from the portal/i)).toBeVisible();
  const packets = page.getByRole('list', { name: 'Packets' });
  await expect(packets.getByRole('button', { name: /UP-502/ })).toContainText('Emote Static × 3');
  await expect(packets.getByRole('button', { name: /GW-119/ })).toHaveCount(0);
  await expect(packets).toContainText('The brief is empty.');
  await noOverflow(page);
  await page.screenshot({ path: `test-results/intake-${info.project.name}-1-list.png`, fullPage: true });

  // confirm screen: proposals with their reason and source label
  await packets.getByRole('button', { name: /UP-502/ }).click();
  await expect(h1(page, /confirm order UP-502/i)).toBeVisible();
  await expect(page.getByTestId('style-reason')).toHaveText("Chibi / Super Deformed, because the brief says 'Chibi style'");
  await expect(page.getByTestId('size-source')).toHaveText(FROM_BRIEF);
  await expect(page.getByRole('list', { name: 'Pictures the job uses' }).getByRole('listitem')).toHaveCount(6);
  await expect(page.getByRole('list', { name: 'Left out pictures' }).getByRole('listitem')).toHaveCount(2);
  await noOverflow(page);
  await page.screenshot({ path: `test-results/intake-${info.project.name}-2-confirm.png`, fullPage: true });
  expect(confirmed, 'nothing is sent before Confirm').toHaveLength(0);

  // the designer's edits: craft engine, Square, swap a picture
  await page.getByRole('radio', { name: /PhotoCraft/ }).click();
  await page.getByRole('radio', { name: 'Square' }).click();
  await page.getByRole('button', { name: 'Leave out refs/other-1.jpg' }).click();
  await page.getByRole('button', { name: 'Use this picture refs/character-3.jpg' }).click();
  await expect(page.getByRole('checkbox', { name: /existing film \/ tv \/ game \/ anime character/i })).toBeChecked();
  await page.getByRole('button', { name: /^confirm/i }).click();

  // → Jobs, with the new job in the list
  await expect(h1(page, /^jobs$/i)).toBeVisible();
  expect(confirmed).toHaveLength(1);
  // UP-502 is fan art (Rias Gremory, Godzilla, Natsu): the existing-character box was pre-ticked, so the designer draws it
  expect(confirmed[0]).toMatchObject({ styleId: 'chibi', ratio: 'Square', engine: 'craft', canvas: { width: 1000, height: 1000 }, existingCharacter: true });
  expect(confirmed[0].references.map((r) => r.file)).toEqual(['refs/style-1.png', 'refs/other-2.jpg', 'refs/character-1.jpg', 'refs/character-2.jpg', 'refs/other-3.jpg', 'refs/character-3.jpg']);
  expect(jobId).not.toBeNull();
  const card = page.getByRole('list', { name: 'Jobs' }).getByRole('listitem').filter({ hasText: token });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Chibi');
  await noOverflow(page);
  await page.screenshot({ path: `test-results/intake-${info.project.name}-3-jobs.png`, fullPage: true });
  expect(errors).toEqual([]);
});

test('From the portal: a failed confirm shows the plain error and starts nothing', async ({ page }, info) => {
  const checked = validateIntakePacket(fixture);
  if (!checked.ok) throw new Error(checked.errors.join(' '));
  const packet = checked.packet;
  const detail: IntakeDetailReply = { packet, mapping: mapIntakePacket(packet), proposal: proposeIntake({ brief: packet.brief.idea, platform: '', item: packet.item.portalName }), images: {} };
  await page.route('**/api/production/intake', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ packets: [{ order: 'UP-502', clientAlias: 'client-UP502', item: packet.item, readAt: packet.source.readAt, by: 'testset', valid: true }] }) }));
  await page.route('**/api/production/intake/UP-502', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(detail) }));
  await page.route('**/api/production/intake/UP-502/confirm', (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'This packet was already confirmed as a job.' }) }));

  await page.getByRole('button', { name: /from the portal/i }).click();
  await page.getByRole('list', { name: 'Packets' }).getByRole('button', { name: /UP-502/ }).click();
  await expect(h1(page, /confirm order UP-502/i)).toBeVisible();
  await page.getByLabel('Style for this job').selectOption('chibi');
  await page.getByRole('button', { name: /^confirm/i }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'This packet was already confirmed as a job.' })).toBeVisible();
  await expect(h1(page, /confirm order UP-502/i)).toBeVisible();
  await page.screenshot({ path: `test-results/intake-${info.project.name}-4-error.png`, fullPage: true });
});
