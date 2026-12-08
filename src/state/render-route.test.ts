import { describe, expect, it } from 'vitest';
import {
  CLIENT_LINE, MAX_RENDER_ROUNDS, approveFinal, canDeliver, checkIntake, checkLicenceList, lockLineArt, newRouteJob, pickRender,
  recordContribution, recordLineArt, recordRound, rejectRound, renderRefusal, type IntakeInput, type RouteJob,
} from './render-route';

const NOW = '2026-12-08T10:00:00.000Z';
const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);
const SHA3 = 'c'.repeat(64);

const told = { clientTold: true, toldAt: '2026-12-08', wording: CLIENT_LINE, clientChoice: 'ai-assist' } as const;
const input = (over: Partial<IntakeInput> = {}): IntakeInput => ({ order: 'F-7100', brief: 'An original fox knight, full body, standing.', style: 'clean-anime-cel', existingCharacter: false, disclosure: told, ...over });

const REAL_LICENCES = { engine: 'comfyui', mock: false, models: [{ name: 'SDXL base 1.0', licence: 'CreativeML Open RAIL++-M', url: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0', checked: '2026-12-08', commercialUse: true }] };

function started(): RouteJob {
  const checked = checkIntake(input(), NOW);
  if (!checked.ok) throw new Error(checked.error);
  return newRouteJob('rb-1', checked.value, NOW);
}
const ok = <T>(r: { ok: true; job: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r.job;
};

/** A job walked through every gate with a real (non-mock) engine, ready for delivery. */
function readyJob(): RouteJob {
  let job = started();
  job = ok(recordLineArt(job, { sha256: SHA, source: 'L1', width: 800, height: 800 }, NOW));
  job = ok(lockLineArt(job, { sha256: SHA, by: 'Designer A' }, NOW));
  job = ok(recordRound(job, { engine: 'comfyui', mock: false, renders: [SHA2, SHA3, SHA2, SHA3].map((s, i) => ({ file: `r${i}.png`, sha256: s })), licences: REAL_LICENCES }, '2026-12-08T11:00:00.000Z'));
  job = ok(pickRender(job, { index: 1, by: 'Designer A' }, NOW));
  job = ok(recordContribution(job, { designer: 'Designer A', minutes: 95, areas: { face: 'painted', 'left-hand': 'painted', 'right-hand': 'painted', 'hair-edges': 'painted' }, layers: ['PO face', 'PO hands'], afterSha256: 'd'.repeat(64) }, NOW));
  return ok(approveFinal(job, { by: 'Designer A' }, NOW));
}

describe('Gate 0: intake blocks', () => {
  it('accepts an original painted-style order whose client was told at order time', () => {
    const r = checkIntake(input(), NOW);
    expect(r.ok).toBe(true);
  });
  it('blocks an order the designer marked as fan art', () => {
    const r = checkIntake(input({ existingCharacter: true }), NOW);
    expect(r).toMatchObject({ ok: false, code: 'fan-art' });
  });
  it('blocks fan art found in the brief even when the box was not ticked', () => {
    const r = checkIntake(input({ brief: 'Fan art of Goku from Dragon Ball in our style' }), NOW);
    expect(r).toMatchObject({ ok: false, code: 'fan-art' });
  });
  it('blocks when the client was not told at order time', () => {
    expect(checkIntake(input({ disclosure: { ...told, clientTold: false } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
    expect(checkIntake(input({ disclosure: undefined }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
  });
  it('blocks when the told line is not the agreed wording or the date is missing or in the future', () => {
    expect(checkIntake(input({ disclosure: { ...told, wording: 'we use some tools' } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
    expect(checkIntake(input({ disclosure: { ...told, toldAt: '' } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
    expect(checkIntake(input({ disclosure: { ...told, toldAt: '2027-01-01' } }), NOW)).toMatchObject({ ok: false, code: 'not-told' });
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
    let job = ok(recordLineArt(started(), { sha256: SHA, source: 'L2', width: 10, height: 10 }, NOW));
    job = ok(lockLineArt(job, { sha256: SHA, by: 'Designer A' }, NOW));
    expect(renderRefusal(job, SHA)).toBeNull();
    expect(renderRefusal(job, SHA2)).toMatch(/changed/i);
  });
  it('a locked line art cannot be replaced', () => {
    let job = ok(recordLineArt(started(), { sha256: SHA, source: 'L1', width: 10, height: 10 }, NOW));
    job = ok(lockLineArt(job, { sha256: SHA, by: 'Designer A' }, NOW));
    expect(recordLineArt(job, { sha256: SHA2, source: 'L1', width: 10, height: 10 }, NOW).ok).toBe(false);
  });
});

describe('Gate 3: render pick', () => {
  const locked = () => ok(lockLineArt(ok(recordLineArt(started(), { sha256: SHA, source: 'L1', width: 10, height: 10 }, NOW)), { sha256: SHA, by: 'D' }, NOW));
  const round = (job: RouteJob) => ok(recordRound(job, { engine: 'mock', mock: true, renders: [0, 1, 2].map((i) => ({ file: `r${i}.png`, sha256: SHA2 })), licences: { engine: 'mock', mock: true, models: [] } }, NOW));
  it('needs 3 or 4 renders per round', () => {
    expect(recordRound(locked(), { engine: 'mock', mock: true, renders: [{ file: 'a.png', sha256: SHA }], licences: { engine: 'mock', mock: true, models: [] } }, NOW).ok).toBe(false);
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
  const picked = () => {
    const j = readyJob();
    return { ...j, stage: 'paint-over' as const, contribution: undefined, finalApproval: undefined };
  };
  const areas = { face: 'painted', 'left-hand': 'painted', 'right-hand': 'not-shown', 'hair-edges': 'painted' } as const;
  it('records who painted, for how long, which layers and the before/after fingerprints', () => {
    const job = ok(recordContribution(picked(), { designer: 'Designer A', minutes: 40, areas, layers: ['PO face'], afterSha256: 'e'.repeat(64) }, NOW));
    expect(job.contribution).toMatchObject({ designer: 'Designer A', minutes: 40, beforeSha256: SHA3, afterSha256: 'e'.repeat(64), layers: ['PO face'] });
    expect(job.stage).toBe('final');
  });
  it('refuses a log that skips the face, a hand or the hair edges', () => {
    const missing = { face: 'painted', 'left-hand': 'painted', 'hair-edges': 'painted' } as unknown as typeof areas;
    expect(recordContribution(picked(), { designer: 'A', minutes: 40, areas: missing, layers: ['x'], afterSha256: 'e'.repeat(64) }, NOW).ok).toBe(false);
  });
  it('refuses a paint-over that is the untouched render, no time, or no human layers', () => {
    expect(recordContribution(picked(), { designer: 'A', minutes: 40, areas, layers: ['x'], afterSha256: SHA3 }, NOW).ok).toBe(false);
    expect(recordContribution(picked(), { designer: 'A', minutes: 0, areas, layers: ['x'], afterSha256: 'e'.repeat(64) }, NOW).ok).toBe(false);
    expect(recordContribution(picked(), { designer: 'A', minutes: 40, areas, layers: [], afterSha256: 'e'.repeat(64) }, NOW).ok).toBe(false);
    expect(recordContribution(picked(), { designer: '', minutes: 40, areas, layers: ['x'], afterSha256: 'e'.repeat(64) }, NOW).ok).toBe(false);
  });
});

describe('Delivery blocks', () => {
  it('a fully gated job with a real engine and a clean licence list may be delivered', () => {
    expect(canDeliver(readyJob())).toEqual({ ok: true });
  });
  it('blocks delivery when the client was not told at order time (record missing or changed)', () => {
    const job = readyJob();
    expect(canDeliver({ ...job, disclosure: undefined as unknown as RouteJob['disclosure'] })).toMatchObject({ ok: false, code: 'not-told' });
    expect(canDeliver({ ...job, disclosure: { ...job.disclosure, clientTold: false as unknown as true } })).toMatchObject({ ok: false, code: 'not-told' });
    // told only after the colour was rendered: not "at order time"
    expect(canDeliver({ ...job, disclosure: { ...job.disclosure, recordedAt: '2026-12-09T00:00:00.000Z' } })).toMatchObject({ ok: false, code: 'not-told' });
  });
  it('blocks delivery of fan art, even if the order slipped through', () => {
    const job = readyJob();
    expect(canDeliver({ ...job, existingCharacter: true })).toMatchObject({ ok: false, code: 'fan-art' });
    expect(canDeliver({ ...job, brief: 'Two characters from Naruto, full body' })).toMatchObject({ ok: false, code: 'fan-art' });
  });
  it('blocks delivery without final approval or without the human contribution log', () => {
    const job = readyJob();
    expect(canDeliver({ ...job, finalApproval: undefined })).toMatchObject({ ok: false, code: 'not-approved' });
    expect(canDeliver({ ...job, contribution: undefined })).toMatchObject({ ok: false, code: 'no-contribution' });
  });
  it('never delivers a mock render', () => {
    const job = readyJob();
    const rounds = job.rounds.map((r) => ({ ...r, mock: true, licences: { engine: 'mock', mock: true, models: [] } }));
    expect(canDeliver({ ...job, rounds })).toMatchObject({ ok: false, code: 'mock-render' });
  });
  it('blocks delivery when the licence list is incomplete or names a banned model', () => {
    const job = readyJob();
    const withModels = (models: unknown[]) => ({ ...job, rounds: job.rounds.map((r) => ({ ...r, licences: { ...REAL_LICENCES, models } })) }) as RouteJob;
    expect(canDeliver(withModels([])).ok).toBe(false);
    expect(canDeliver(withModels([{ ...REAL_LICENCES.models[0], url: '' }]))).toMatchObject({ ok: false, code: 'licences' });
    expect(canDeliver(withModels([{ ...REAL_LICENCES.models[0], name: 'FLUX.1 dev' }]))).toMatchObject({ ok: false, code: 'licences' });
  });
});

describe('checkLicenceList', () => {
  it('accepts the mock list only as mock', () => {
    expect(checkLicenceList({ engine: 'mock', mock: true, models: [] })).toEqual({ ok: true, mock: true });
  });
  it('flags community merges and face-copy add-ons', () => {
    expect(checkLicenceList({ ...REAL_LICENCES, models: [{ ...REAL_LICENCES.models[0], name: 'Illustrious XL' }] }).ok).toBe(false);
    expect(checkLicenceList({ ...REAL_LICENCES, models: [{ ...REAL_LICENCES.models[0], name: 'InstantID (InsightFace)' }] }).ok).toBe(false);
    expect(checkLicenceList({ ...REAL_LICENCES, models: [{ ...REAL_LICENCES.models[0], commercialUse: false }] }).ok).toBe(false);
  });
});
