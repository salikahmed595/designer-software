import { describe, expect, it } from 'vitest';
import { PICK_FIRST, THUMBNAILS, THUMBNAIL_HINT, approveConcept, newOrchestration, thumbnailChoices, type ConceptVersion, type Orchestration } from './orchestration';

/** Flow diagram step 2–3: three thumbnails (Claude SVG), the designer picks one. */
const v = (version: number, round: number, option: string, passed = true): ConceptVersion => ({
  version, round, option, file: `concepts/reference_only/concept-v${version}.png`, sha256: `sha${version}`, createdAt: version,
  attempt: 1, width: 100, height: 100, qa: { passed, problems: passed ? [] : ['bad'] }, feedback: null,
});
const inReview = (versions: ConceptVersion[]): Orchestration => {
  const o = newOrchestration(0);
  return { ...o, state: 'CONCEPT_REVIEW', concept: { ...o.concept, versions } };
};

describe('three thumbnails, the designer picks one', () => {
  it('makes three options per round, each with its own direction', () => {
    expect(THUMBNAILS).toBe(3);
    expect(Object.keys(THUMBNAIL_HINT)).toEqual(['A', 'B', 'C']);
    expect(new Set(Object.values(THUMBNAIL_HINT)).size).toBe(3);
  });

  it('the choices are the QA-passed thumbnails of the newest round only', () => {
    const o = inReview([v(1, 1, 'A'), v(2, 1, 'B'), v(3, 1, 'C'), v(4, 2, 'A'), v(5, 2, 'B', false), v(6, 2, 'C')]);
    expect(thumbnailChoices(o).map((x) => x.version)).toEqual([4, 6]);
  });

  // B1 (2026-12-05): a thumbnail is picked (server/concept-gate.ts pickThumbnail), never approved for production
  it('a thumbnail is never locked for production; the final concept drawn from the pick is, by hash', () => {
    const o = inReview([v(1, 1, 'A'), v(2, 1, 'B'), v(3, 1, 'C')]);
    expect(approveConcept(o, 2, 'sha2', 'designer', 9)).toEqual({ ok: false, error: PICK_FIRST });
    const f = inReview([v(1, 1, 'A'), v(2, 1, 'B'), { ...v(4, 2, 'Final'), kind: 'final' }]);
    const r = approveConcept(f, 4, 'sha4', 'designer', 9);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.orchestration.concept.locked).toMatchObject({ version: 4, sha256: 'sha4' });
  });

  it('refuses a final concept from an older round, one that failed QA, or a changed file', () => {
    const final = (n: number, round: number, passed = true): ConceptVersion => ({ ...v(n, round, 'Final', passed), kind: 'final' });
    const o = inReview([final(1, 1), final(2, 2), final(3, 2, false)]);
    expect(approveConcept(o, 1, 'sha1', 'designer', 9)).toMatchObject({ ok: false, error: expect.stringMatching(/newest round/) });
    expect(approveConcept(o, 3, 'sha3', 'designer', 9)).toMatchObject({ ok: false, error: expect.stringMatching(/automatic checks/) });
    expect(approveConcept(o, 2, 'other', 'designer', 9)).toMatchObject({ ok: false, error: expect.stringMatching(/changed/) });
  });

  it('old jobs without rounds still allow only the newest concept', () => {
    const old = inReview([{ ...v(1, 1, 'A'), round: undefined, option: undefined }, { ...v(2, 1, 'A'), round: undefined, option: undefined }]);
    expect(thumbnailChoices(old).map((x) => x.version)).toEqual([2]);
    expect(approveConcept(old, 1, 'sha1', 'designer', 9).ok).toBe(false);
  });
});
