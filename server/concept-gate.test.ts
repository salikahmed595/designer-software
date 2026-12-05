/**
 * B1 + C1 (build plan 2026-12-05, thread concept-gate): picking a thumbnail is not approving it. A pick starts one
 * detailed final concept; only "Approve final concept" locks it. A plan part that drew nothing fails the attempt.
 */
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { approveConcept, newOrchestration, type ConceptVersion, type Orchestration } from '../src/state/orchestration';
import { DEFAULT_MODELS } from './models';
import { backToThumbnails, conceptStep, drawnPixels, emptyPartsError, finalConceptRequest, pickThumbnail, PICK_FIRST } from './concept-gate';

const v = (version: number, round: number, option: string, over: Partial<ConceptVersion> = {}): ConceptVersion => ({
  version, round, option, file: `concepts/reference_only/concept-v${version}.png`, sha256: `sha${version}`, createdAt: version,
  attempt: 1, width: 100, height: 100, qa: { passed: true, problems: [] }, feedback: null, ...over,
});
const inReview = (versions: ConceptVersion[], concept: Partial<Orchestration['concept']> = {}): Orchestration => {
  const o = newOrchestration(0);
  return { ...o, state: 'CONCEPT_REVIEW', concept: { ...o.concept, versions, ...concept } };
};

describe('B1: a pick starts the final concept; it does not approve anything', () => {
  it('picking a thumbnail moves to making the final concept, remembers the pick and locks nothing', () => {
    const o = inReview([v(1, 1, 'A'), v(2, 1, 'B'), v(3, 1, 'C')]);
    expect(conceptStep(o)).toBe('thumbnails');
    const r = pickThumbnail(o, 2, 'sha2', 'designer', 9);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.orchestration.state).toBe('CONCEPT_GENERATING');
    expect(r.orchestration.concept).toMatchObject({ step: 'final', picked: 2, locked: null, attempts: 0 });
    expect(conceptStep(r.orchestration)).toBe('final');
    expect(r.orchestration.history.at(-1)).toMatchObject({ actor: 'designer', to: 'CONCEPT_GENERATING' });
    expect(r.orchestration.history.at(-1)!.reason).toMatch(/Thumbnail B .*picked.*final concept/);
  });

  it('refuses a pick from an older round, one that failed its checks, a changed file, or during the final step', () => {
    const o = inReview([v(1, 1, 'A'), v(2, 2, 'A'), v(3, 2, 'B', { qa: { passed: false, problems: ['bad'] } })]);
    expect(pickThumbnail(o, 1, 'sha1', 'designer', 9)).toMatchObject({ ok: false, error: expect.stringMatching(/newest round/) });
    expect(pickThumbnail(o, 3, 'sha3', 'designer', 9)).toMatchObject({ ok: false, error: expect.stringMatching(/automatic checks/) });
    expect(pickThumbnail(o, 2, 'other', 'designer', 9)).toMatchObject({ ok: false, error: expect.stringMatching(/changed/) });
    const final = inReview([v(1, 1, 'A'), v(2, 2, 'Final', { kind: 'final' })], { step: 'final', picked: 1 });
    expect(pickThumbnail(final, 2, 'sha2', 'designer', 9)).toMatchObject({ ok: false });
    expect(pickThumbnail({ ...o, state: 'PRODUCTION' }, 2, 'sha2', 'designer', 9)).toMatchObject({ ok: false });
  });

  it('a thumbnail can never be approved for production; only the final concept can', () => {
    const o = inReview([v(1, 1, 'A'), v(2, 1, 'B')]);
    expect(approveConcept(o, 1, 'sha1', 'designer', 9)).toEqual({ ok: false, error: PICK_FIRST });
    const final = inReview([v(1, 1, 'A'), v(2, 2, 'Final', { kind: 'final' })], { step: 'final', picked: 1 });
    const r = approveConcept(final, 2, 'sha2', 'designer', 9);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.orchestration.concept.locked).toMatchObject({ version: 2, sha256: 'sha2' });
  });

  it('"new thumbnails" leaves the final step and forgets the pick', () => {
    const final = inReview([v(1, 1, 'A'), v(2, 2, 'Final', { kind: 'final' })], { step: 'final', picked: 1 });
    expect(backToThumbnails(final).concept).toMatchObject({ step: 'thumbnails', picked: null });
  });

  it('the final concept run uses the stronger model role and starts from the picked thumbnail', () => {
    expect(DEFAULT_MODELS.concept.model).toBe('opus');
    expect(DEFAULT_MODELS.preview.model).toBe('sonnet');
    const picked = v(2, 1, 'B', { description: 'A fox on orange', vector: { final: 'concepts/reference_only/concept-v2/final.svg', assets: [] } });
    const o = inReview([v(1, 1, 'A'), picked], { step: 'final', picked: 2 });
    const r = finalConceptRequest(o, 'D:/jobs/x');
    expect(r).not.toBeNull();
    expect(r!.request.role).toBe('concept');
    expect(r!.request.startFrom).toEqual({ png: expect.stringMatching(/concept-v2\.png$/), svg: expect.stringMatching(/concept-v2[\\/]final\.svg$/), description: 'A fox on orange' });
    expect(r!.hint).toMatch(/FINAL concept/);
    expect(finalConceptRequest(inReview([v(1, 1, 'A')]), 'D:/jobs/x')).toBeNull();
  });
});

/* ---------- a tiny RGBA PNG writer for the tests ---------- */
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function png(width: number, height: number, drawn: Array<[number, number]>, filter = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const r = Buffer.alloc(width * 4);
    for (const [x, yy] of drawn) if (yy === y) r.set([200, 10, 10, 255], x * 4);
    raw.push(r);
  }
  // filter 2 ("Up"): every row after the first stores its difference from the row above
  const rows = raw.map((r, y) => {
    if (filter !== 2 || y === 0) return Buffer.concat([Buffer.from([0]), r]);
    return Buffer.concat([Buffer.from([2]), Buffer.from(r.map((b, i) => (b - raw[y - 1][i] + 256) & 0xff))]);
  });
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

describe('C1: a plan part that drew nothing fails the attempt', () => {
  it('counts the drawn (not see-through) pixels of a part PNG', () => {
    expect(drawnPixels(png(8, 8, []))).toBe(0);
    expect(drawnPixels(png(8, 8, [[3, 4]]))).toBe(1);
    expect(drawnPixels(png(8, 8, [[0, 0], [7, 7], [7, 6]], 2))).toBe(3);
  });

  it('names every empty part; none empty is fine', () => {
    const parts = [{ id: 'background', name: 'Background', png: png(4, 4, [[1, 1]]) }, { id: 'teeth', name: 'Teeth', png: png(4, 4, []) }, { id: 'eyes', name: 'Eyes', png: png(4, 4, []) }];
    expect(emptyPartsError(parts)).toBe('The preview could not be used: part "teeth" (Teeth) drew nothing; part "eyes" (Eyes) drew nothing.');
    expect(emptyPartsError(parts.slice(0, 1))).toBeNull();
  });

  it('a picture it cannot read counts as drawn (it never fails a part on a decoder gap)', () => {
    expect(drawnPixels(Buffer.from('not a png'))).toBeNull();
    expect(emptyPartsError([{ id: 'x', name: 'X', png: Buffer.from('not a png') }])).toBeNull();
  });
});
