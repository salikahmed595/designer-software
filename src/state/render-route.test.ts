import { describe, expect, it } from 'vitest';
import {
  CLIENT_LINE, HAND_COLOUR_MIN_DIFF_FROM_RENDER, MAX_RENDER_ROUNDS, MIN_CLEANUP_FIX_SHARE, MIN_LINE_SURVIVAL, MIN_PAINTED_SHARE, approveFinal, canDeliver,
  checkIntake, checkLicenceList, deliveryNote, lockLineArt, namesKnownCharacter, newRouteJob, pickRender, recordCleanup, recordContribution, recordLineArt,
  recordRough, recordRound, rejectRound, renderRefusal, type IntakeInput, type RouteJob,
} from './render-route';

const NOW = '2026-12-08T10:00:00.000Z';
const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);
const SHA3 = 'c'.repeat(64);
const AFTER = 'd'.repeat(64);

const told = { clientTold: true, toldAt: '2026-12-08', wording: CLIENT_LINE, clientChoice: 'ai-assist', reference: 'portal message 4411' } as const;
const original = { confirmed: true, by: 'Designer A' } as const;
const input = (over: Partial<IntakeInput> = {}): IntakeInput => ({
  order: 'F-7100', brief: 'An original fox knight, full body, standing.', style: 'clean-anime-cel', existingCharacter: false, originalConfirmed: original, disclosure: told, ...over,
});

const SDXL = { name: 'SDXL base 1.0', licence: 'CreativeML Open RAIL++-M', url: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0', checked: '2026-12-08', commercialUse: true, file: 'sd_xl_base_1.0.safetensors' };
const REAL_LICENCES = { engine: 'comfyui', mock: false, models: [SDXL] };
const MOCK_LICENCES = { engine: 'mock', mock: true, models: [] };
const ALL_PAINTED = { face: 'painted', 'left-hand': 'painted', 'right-hand': 'painted', 'hair-edges': 'painted' } as const;
const GOOD_LOG = { designer: 'Designer A', minutes: 95, areas: ALL_PAINTED, layers: ['PO face', 'PO hands'], notes: 'Repainted face planes, both hands and the hair edge.', afterSha256: AFTER, changedShare: 0.12, lineSurvival: 0.99, closestRenderShare: 0.12 };

function started(over: Partial<IntakeInput> = {}): RouteJob {
  const checked = checkIntake(input(over), NOW);
  if (!checked.ok) throw new Error(checked.error);
  return newRouteJob('rb-1', checked.value, NOW);
}
const ok = <T>(r: { ok: true; job: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r.job;
};
const locked = (over: Partial<IntakeInput> = {}) => ok(lockLineArt(ok(recordLineArt(started(over), { sha256: SHA, source: 'L1', width: 10, height: 10 }, NOW)), { sha256: SHA, by: 'D' }, NOW));
const round = (job: RouteJob, mock = true) => ok(recordRound(job, {
  engine: mock ? 'mock' : 'comfyui', mock, renders: [SHA2, SHA3, SHA2].map((s, i) => ({ file: `r${i}.png`, sha256: s })), licences: mock ? MOCK_LICENCES : REAL_LICENCES,
}, '2026-12-08T11:00:00.000Z'));

/** A job walked through every gate with a real (non-mock) engine, ready for delivery. */
function readyJob(): RouteJob {
  let job = round(locked(), false);
  job = ok(pickRender(job, { index: 1, by: 'Designer A' }, NOW));
  job = ok(recordContribution(job, GOOD_LOG, NOW));
  return ok(approveFinal(job, { by: 'Designer A' }, NOW));
}

describe('Gate 0: intake blocks', () => {
  it('accepts an original painted-style order whose client was told at order time and a designer confirmed is original', () => {
    expect(checkIntake(input(), NOW).ok).toBe(true);
  });
  it('blocks an order the designer marked as fan art', () => {
    expect(checkIntake(input({ existingCharacter: true }), NOW)).toMatchObject({ ok: false, code: 'fan-art' });
  });
  it('blocks fan art the brief names with clear words', () => {
    expect(checkIntake(input({ brief: 'Fan art of Goku from Dragon Ball in our style' }), NOW)).toMatchObject({ ok: false, code: 'fan-art' });
  });
  it.each(['Draw Goku from Dragon Ball in a hoodie', 'Naruto PFP', 'Pikachu emote set'])('blocks a known character even with the box unticked: “%s”', (brief) => {
    expect(namesKnownCharacter(brief)).toBe(true);
    expect(checkIntake(input({ brief }), NOW)).toMatchObject({ ok: false, code: 'fan-art' });
  });
  it.each(['An original fox knight', 'My OC Linka, a goblin rogue', 'A dragon with a ball of fire'])('does not flag an original brief: “%s”', (brief) => {
    expect(namesKnownCharacter(brief)).toBe(false);
  });
  it('needs a designer to confirm “no existing character” before the route starts', () => {
    expect(checkIntake(input({ originalConfirmed: undefined }), NOW)).toMatchObject({ ok: false, code: 'not-confirmed' });
    expect(checkIntake(input({ originalConfirmed: { confirmed: true, by: ' ' } }), NOW)).toMatchObject({ ok: false, code: 'not-confirmed' });
    expect(checkIntake(input({ originalConfirmed: { confirmed: false, by: 'A' } }), NOW)).toMatchObject({ ok: false, code: 'not-confirmed' });
  });
  it('blocks when the client was not told at order time', () => {
    expect(checkIntake(input({ disclosure: { ...told, clientTold: false } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
    expect(checkIntake(input({ disclosure: undefined }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
  });
  it('blocks when the wording, date or the order-message reference is missing or wrong', () => {
    expect(checkIntake(input({ disclosure: { ...told, wording: 'we use some tools' } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
    expect(checkIntake(input({ disclosure: { ...told, toldAt: '' } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
    expect(checkIntake(input({ disclosure: { ...told, toldAt: '2027-01-01' } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
    expect(checkIntake(input({ disclosure: { ...told, reference: '' } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
  });
  it('sends a client who chose fully hand-made to the hand-made route', () => {
    expect(checkIntake(input({ disclosure: { ...told, clientChoice: 'hand-made' } }), NOW)).toMatchObject({ ok: false, code: 'client-chose-hand-made' });
  });
  it('keeps flat styles on the existing route', () => {
    expect(checkIntake(input({ style: 'flat-vector' }), NOW)).toMatchObject({ ok: false, code: 'style-not-route-b' });
    expect(checkIntake(input({ style: 'emote' }), NOW)).toMatchObject({ ok: false, code: 'style-not-route-b' });
  });
  it('rejects a missing order or brief', () => {
    expect(checkIntake(input({ order: ' ' }), NOW)).toMatchObject({ ok: false, code: 'bad-input' });
    expect(checkIntake(input({ brief: '' }), NOW)).toMatchObject({ ok: false, code: 'bad-input' });
  });
});

describe('Gate 2: line-art lock', () => {
  it('no render before the designer locks the line art', () => {
    const job = ok(recordLineArt(started(), { sha256: SHA, source: 'L1', width: 10, height: 10 }, NOW));
    expect(renderRefusal(job, SHA)).toMatch(/approve/i);
  });
  it('the lock must name the exact uploaded file', () => {
    const job = ok(recordLineArt(started(), { sha256: SHA, source: 'L1', width: 10, height: 10 }, NOW));
    expect(lockLineArt(job, { sha256: SHA2, by: 'Designer A' }, NOW).ok).toBe(false);
    expect(lockLineArt(job, { sha256: SHA, by: '' }, NOW).ok).toBe(false);
  });
  it('refuses to render when the line-art file changed after the lock', () => {
    const job = locked();
    expect(renderRefusal(job, SHA)).toBeNull();
    expect(renderRefusal(job, SHA2)).toMatch(/changed/i);
  });
  it('a locked line art cannot be replaced', () => {
    expect(recordLineArt(locked(), { sha256: SHA2, source: 'L1', width: 10, height: 10 }, NOW).ok).toBe(false);
  });
  it('L2 (agent redraw) is allowed for clean cel only', () => {
    expect(recordLineArt(started(), { sha256: SHA, source: 'L2', width: 10, height: 10 }, NOW).ok).toBe(true);
    expect(recordLineArt(started({ style: 'realistic-oil' }), { sha256: SHA, source: 'L2', width: 10, height: 10 }, NOW).ok).toBe(false);
    expect(recordLineArt(started({ style: 'painterly-semi-real-anime' }), { sha256: SHA, source: 'L2', width: 10, height: 10 }, NOW).ok).toBe(false);
    expect(recordLineArt(started({ style: 'realistic-oil' }), { sha256: SHA, source: 'L1', width: 10, height: 10 }, NOW).ok).toBe(true);
  });
});

describe('L4: designer rough + AI cleanup (owner, 2026-12-08)', () => {
  const ROUGH = '1'.repeat(64);
  const CLEAN = '2'.repeat(64);
  const FINAL = '3'.repeat(64);
  const roughed = (job = started()) => ok(recordRough(job, { sha256: ROUGH, width: 10, height: 10, matchesStored: null }, NOW));
  const cleaned = (mock = false) => ok(recordCleanup(roughed(), { sha256: CLEAN, engine: mock ? 'mock' : 'comfyui', mock, licences: mock ? MOCK_LICENCES : REAL_LICENCES }, NOW));
  const finalLine = (job: RouteJob, fixShare = 0.2, sha = FINAL) => recordLineArt(job, { sha256: sha, source: 'L4', width: 10, height: 10, fixShare }, NOW);

  it('blocks a rough that matches a stored AI render or concept file', () => {
    const r = recordRough(started(), { sha256: ROUGH, width: 10, height: 10, matchesStored: 'renders of order F-7000' }, NOW);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.error).toMatch(/AI picture/);
  });
  it('the final line needs a rough and an AI cleanup first', () => {
    expect(finalLine(started()).ok).toBe(false);
    expect(finalLine(roughed()).ok).toBe(false);
    expect(recordCleanup(started(), { sha256: CLEAN, engine: 'mock', mock: true, licences: MOCK_LICENCES }, NOW).ok).toBe(false);
  });
  it('the designer’s final line must differ measurably from the AI cleanup', () => {
    expect(finalLine(cleaned(), 0.2, CLEAN).ok).toBe(false); // the cleanup itself
    const tooLittle = finalLine(cleaned(), MIN_CLEANUP_FIX_SHARE / 2);
    expect(!tooLittle.ok && tooLittle.error).toMatch(/fixed/);
    expect(finalLine(cleaned(), Number.NaN).ok).toBe(false);
    expect(finalLine(cleaned(), MIN_CLEANUP_FIX_SHARE).ok).toBe(true);
  });
  it('the designer approves it with their name and the three fingerprints are kept on the job', () => {
    const job = ok(finalLine(cleaned()));
    expect(lockLineArt(job, { sha256: FINAL, by: '' }, NOW).ok).toBe(false);
    const lockedJob = ok(lockLineArt(job, { sha256: FINAL, by: 'Designer A' }, NOW));
    expect(lockedJob.stage).toBe('render');
    expect(lockedJob).toMatchObject({ rough: { sha256: ROUGH }, cleanup: { sha256: CLEAN }, lineArt: { sha256: FINAL, source: 'L4', fixShare: 0.2 }, lock: { sha256: FINAL, by: 'Designer A' } });
    expect(lockedJob.history.at(-1)?.event).toMatch(/rough.*cleanup.*final/i);
  });
  it('a new rough clears the old cleanup and final line; nothing changes after the lock', () => {
    const job = ok(finalLine(cleaned()));
    const again = roughed(job);
    expect(again.cleanup).toBeUndefined();
    expect(again.lineArt).toBeUndefined();
    const lockedJob = ok(lockLineArt(job, { sha256: FINAL, by: 'Designer A' }, NOW));
    expect(recordRough(lockedJob, { sha256: ROUGH, width: 10, height: 10, matchesStored: null }, NOW).ok).toBe(false);
    expect(recordCleanup(lockedJob, { sha256: CLEAN, engine: 'mock', mock: true, licences: MOCK_LICENCES }, NOW).ok).toBe(false);
  });
  it('delivery: a mock cleanup never goes to a client; a real one says so in the delivery note', () => {
    const walk = (mock: boolean) => {
      let job = ok(lockLineArt(ok(finalLine(cleaned(mock))), { sha256: FINAL, by: 'Designer A' }, NOW));
      job = round(job, false);
      job = ok(pickRender(job, { index: 1, by: 'Designer A' }, NOW));
      job = ok(recordContribution(job, GOOD_LOG, NOW));
      return ok(approveFinal(job, { by: 'Designer A' }, NOW));
    };
    expect(canDeliver(walk(true))).toMatchObject({ ok: false, code: 'mock-render' });
    const real = walk(false);
    expect(canDeliver(real)).toEqual({ ok: true });
    expect(deliveryNote(real)).toMatch(/rough sketch.*cleaned up with AI/);
    // the record of the three files must still be on the job
    expect(canDeliver({ ...real, cleanup: undefined })).toMatchObject({ ok: false, code: 'line-art' });
    expect(canDeliver({ ...real, lineArt: { ...real.lineArt!, fixShare: 0.001 } })).toMatchObject({ ok: false, code: 'line-art' });
    expect(canDeliver({ ...real, cleanup: { ...real.cleanup!, licences: { engine: 'x', mock: false, models: [{ ...SDXL, url: 'https://civitai.com/models/1' }] } } })).toMatchObject({ ok: false, code: 'licences' });
  });
});

describe('Gate 3: render pick', () => {
  it('needs 3 or 4 renders per round', () => {
    expect(recordRound(locked(), { engine: 'mock', mock: true, renders: [{ file: 'a.png', sha256: SHA }], licences: MOCK_LICENCES }, NOW).ok).toBe(false);
  });
  it('the designer picks one render', () => {
    const job = ok(pickRender(round(locked()), { index: 2, by: 'D' }, NOW));
    expect(job.stage).toBe('paint-over');
    expect(job.pick).toMatchObject({ round: 1, index: 2 });
    expect(pickRender(round(locked()), { index: 7, by: 'D' }, NOW).ok).toBe(false);
  });
  it('after two retries a reject-all sends the job to hand colouring', () => {
    let job = round(locked());
    for (let i = 1; i < MAX_RENDER_ROUNDS; i++) {
      job = ok(rejectRound(job, { feedback: 'too glossy', by: 'D' }, NOW));
      expect(job.stage).toBe('render');
      job = round(job);
    }
    job = ok(rejectRound(job, { feedback: 'still glossy', by: 'D' }, NOW));
    expect(job.stage).toBe('paint-over');
    expect(job.handColour).toBeTruthy();
    expect(renderRefusal(job, SHA)).toMatch(/hand/i);
  });
});

describe('Designer paint-over: human contribution log', () => {
  const picked = () => ok(pickRender(round(locked(), false), { index: 1, by: 'Designer A' }, NOW));
  const handColoured = (mock = false) => {
    let job = round(locked(), mock);
    for (let i = 1; i < MAX_RENDER_ROUNDS; i++) job = round(ok(rejectRound(job, { feedback: 'no', by: 'D' }, NOW)), mock);
    return ok(rejectRound(job, { feedback: 'no', by: 'D' }, NOW));
  };
  it('records who painted, how long, what, which layers, how much changed and the before/after fingerprints', () => {
    const job = ok(recordContribution(picked(), GOOD_LOG, NOW));
    expect(job.contribution).toMatchObject({ designer: 'Designer A', minutes: 95, beforeSha256: SHA3, afterSha256: AFTER, layers: ['PO face', 'PO hands'], changedShare: 0.12, lineSurvival: 0.99 });
    expect(job.stage).toBe('final');
  });
  it('refuses a log that skips the face, a hand or the hair edges', () => {
    const { 'right-hand': _r, ...missing } = ALL_PAINTED;
    expect(recordContribution(picked(), { ...GOOD_LOG, areas: missing as typeof ALL_PAINTED }, NOW).ok).toBe(false);
  });
  it('refuses no time, no layers, no designer or no notes', () => {
    expect(recordContribution(picked(), { ...GOOD_LOG, minutes: 0 }, NOW).ok).toBe(false);
    expect(recordContribution(picked(), { ...GOOD_LOG, layers: [] }, NOW).ok).toBe(false);
    expect(recordContribution(picked(), { ...GOOD_LOG, designer: '' }, NOW).ok).toBe(false);
    expect(recordContribution(picked(), { ...GOOD_LOG, notes: 'ok' }, NOW).ok).toBe(false);
  });
  it(`refuses a token change: under ${MIN_PAINTED_SHARE * 100}% of the pixels repainted`, () => {
    expect(recordContribution(picked(), { ...GOOD_LOG, changedShare: 1 / 10000 }, NOW)).toMatchObject({ ok: false, error: expect.stringMatching(/repainted/) });
    expect(recordContribution(picked(), { ...GOOD_LOG, changedShare: MIN_PAINTED_SHARE }, NOW).ok).toBe(true);
  });
  it('refuses a paint-over that dropped or painted out the locked line art', () => {
    expect(recordContribution(picked(), { ...GOOD_LOG, lineSurvival: MIN_LINE_SURVIVAL - 0.01 }, NOW)).toMatchObject({ ok: false, error: expect.stringMatching(/line art/) });
  });
  it('refuses any file that is one of the stored AI renders', () => {
    expect(recordContribution(picked(), { ...GOOD_LOG, afterSha256: SHA2 }, NOW).ok).toBe(false);
    expect(recordContribution(handColoured(), { ...GOOD_LOG, afterSha256: SHA3 }, NOW).ok).toBe(false);
  });
  it('a hand-coloured job refuses a picture that is close to a rejected AI render', () => {
    expect(recordContribution(handColoured(), { ...GOOD_LOG, closestRenderShare: HAND_COLOUR_MIN_DIFF_FROM_RENDER - 0.01 }, NOW).ok).toBe(false);
    expect(recordContribution(handColoured(), { ...GOOD_LOG, changedShare: 0.6, closestRenderShare: 0.5 }, NOW).ok).toBe(true);
  });
});

describe('Delivery blocks', () => {
  it('a fully gated job with a real engine and a clean licence list may be delivered', () => {
    expect(canDeliver(readyJob())).toEqual({ ok: true });
  });
  it('blocks delivery when the client was not told at order time (record missing, changed or without its reference)', () => {
    const job = readyJob();
    expect(canDeliver({ ...job, disclosure: undefined as unknown as RouteJob['disclosure'] })).toMatchObject({ ok: false, code: 'not-told' });
    expect(canDeliver({ ...job, disclosure: { ...job.disclosure, clientTold: false as unknown as true } })).toMatchObject({ ok: false, code: 'not-told' });
    expect(canDeliver({ ...job, disclosure: { ...job.disclosure, recordedAt: '2026-12-09T00:00:00.000Z' } })).toMatchObject({ ok: false, code: 'not-told' });
    expect(canDeliver({ ...job, disclosure: { ...job.disclosure, reference: '' } })).toMatchObject({ ok: false, code: 'not-told' });
  });
  it('blocks delivery of fan art, even if the order slipped through', () => {
    const job = readyJob();
    expect(canDeliver({ ...job, existingCharacter: true })).toMatchObject({ ok: false, code: 'fan-art' });
    expect(canDeliver({ ...job, brief: 'Pikachu emote set' })).toMatchObject({ ok: false, code: 'fan-art' });
  });
  it('blocks delivery when the designer’s “no existing character” confirmation record is missing or came after the render', () => {
    const job = readyJob();
    expect(canDeliver({ ...job, originalCheck: undefined as unknown as RouteJob['originalCheck'] })).toMatchObject({ ok: false, code: 'fan-art' });
    expect(canDeliver({ ...job, originalCheck: { by: '', at: NOW } })).toMatchObject({ ok: false, code: 'fan-art' });
    expect(canDeliver({ ...job, originalCheck: { by: 'A', at: '2026-12-09T00:00:00.000Z' } })).toMatchObject({ ok: false, code: 'fan-art' });
  });
  it('blocks delivery without final approval or without the human contribution log', () => {
    const job = readyJob();
    expect(canDeliver({ ...job, finalApproval: undefined })).toMatchObject({ ok: false, code: 'not-approved' });
    expect(canDeliver({ ...job, contribution: undefined })).toMatchObject({ ok: false, code: 'no-contribution' });
  });
  it('never delivers a mock render', () => {
    const job = readyJob();
    const rounds = job.rounds.map((r) => ({ ...r, mock: true, licences: MOCK_LICENCES }));
    expect(canDeliver({ ...job, rounds })).toMatchObject({ ok: false, code: 'mock-render' });
  });
  it('still checks every round’s licence list and mock flag after hand colouring', () => {
    const job = readyJob();
    const hand = { ...job, pick: undefined, handColour: { at: NOW, reason: 'no' } };
    expect(canDeliver({ ...hand, rounds: job.rounds.map((r) => ({ ...r, mock: true, licences: MOCK_LICENCES })) })).toMatchObject({ ok: false, code: 'mock-render' });
    expect(canDeliver({ ...hand, rounds: job.rounds.map((r) => ({ ...r, licences: { ...REAL_LICENCES, models: [{ ...SDXL, name: 'Pony Diffusion V6', url: 'https://civitai.com/models/257749' }] } })) })).toMatchObject({ ok: false, code: 'licences' });
  });
  it('blocks delivery when the licence list is incomplete or names a model not on the allow-list', () => {
    const job = readyJob();
    const withModels = (models: unknown[]) => ({ ...job, rounds: job.rounds.map((r) => ({ ...r, licences: { ...REAL_LICENCES, models } })) }) as RouteJob;
    expect(canDeliver(withModels([])).ok).toBe(false);
    expect(canDeliver(withModels([{ ...SDXL, url: '' }]))).toMatchObject({ ok: false, code: 'licences' });
    expect(canDeliver(withModels([{ ...SDXL, name: 'FLUX.1 dev' }]))).toMatchObject({ ok: false, code: 'licences' });
  });
});

describe('checkLicenceList: allow-list first, deny-list second', () => {
  const list = (m: Record<string, unknown>) => ({ ...REAL_LICENCES, models: [{ ...SDXL, ...m }] });
  it('accepts the mock list only as mock', () => {
    expect(checkLicenceList(MOCK_LICENCES)).toEqual({ ok: true, mock: true });
  });
  it('accepts the allowed models at their official pages', () => {
    expect(checkLicenceList(REAL_LICENCES)).toEqual({ ok: true, mock: false });
    expect(checkLicenceList(list({ name: 'FLUX.1 schnell', url: 'https://huggingface.co/black-forest-labs/FLUX.1-schnell', file: 'flux1-schnell.safetensors' })).ok).toBe(true);
    expect(checkLicenceList(list({ name: 'Qwen-Image', url: 'https://huggingface.co/Qwen/Qwen-Image', file: 'qwen_image.safetensors' })).ok).toBe(true);
    expect(checkLicenceList(list({ name: 'IP-Adapter SDXL', url: 'https://huggingface.co/h94/IP-Adapter', file: 'ip-adapter_sdxl.safetensors' })).ok).toBe(true);
  });
  it.each([
    ['FLUX.1 [dev]', 'https://huggingface.co/black-forest-labs/FLUX.1-dev', 'flux1-dev.safetensors'],
    ['flux1-dev.safetensors', 'https://huggingface.co/black-forest-labs/FLUX.1-dev', 'flux1-dev.safetensors'],
    ['FLUX.1 Kontext [dev]', 'https://huggingface.co/black-forest-labs/FLUX.1-Kontext-dev', 'flux1-kontext-dev.safetensors'],
    ['Pony Diffusion V6', 'https://civitai.com/models/257749', 'ponyDiffusionV6XL.safetensors'],
    ['animagine-xl merged', 'https://huggingface.co/cagliostrolab/animagine-xl-3.1', 'animagine-xl-3.1.safetensors'],
    ['IP-Adapter FaceID', 'https://huggingface.co/h94/IP-Adapter-FaceID', 'ip-adapter-faceid_sdxl.bin'],
  ])('refuses “%s” at its own page (not on the allow-list)', (name, url, file) => {
    expect(checkLicenceList(list({ name, url, file })).ok).toBe(false);
  });
  it.each(['FLUX.1 [dev]', 'flux1-dev.safetensors', 'FLUX.1 Kontext [dev]', 'Pony Diffusion V6', 'animagine-xl merged', 'IP-Adapter FaceID'])(
    'refuses “%s” even when it borrows an allowed page (deny-list layer)', (name) => {
      expect(checkLicenceList(list({ name })).ok).toBe(false);
      expect(checkLicenceList(list({ file: `${name.replace(/\W+/g, '_')}.safetensors` })).ok).toBe(false);
    },
  );
  it('ignores a self-reported “commercial use” and checks the file and link', () => {
    expect(checkLicenceList(list({ commercialUse: false })).ok).toBe(true); // the allow-list decides, not the report
    expect(checkLicenceList(list({ url: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0-merged' })).ok).toBe(false);
    expect(checkLicenceList(list({ url: 'http://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0' })).ok).toBe(false);
    expect(checkLicenceList(list({ file: 'sd_xl_base_1.0.ckpt' })).ok).toBe(false);
    expect(checkLicenceList(list({ file: 'ip-adapter-faceid_sdxl.safetensors', url: 'https://huggingface.co/h94/IP-Adapter' })).ok).toBe(false);
  });
});
