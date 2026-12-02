import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFeedback, cleanFeedback, markResolved, readFeedback } from './feedback';

let tmp: string;
let file: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-feedback-'));
  file = path.join(tmp, 'feedback', 'feedback.jsonl');
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('cleanFeedback: what a designer note may contain', () => {
  it('keeps skill, artwork type, stage, note, job id and source; strips control characters', () => {
    const r = cleanFeedback({ skill: 'artstyle-chibi-sd', artworkType: 'pfp', stage: 'line_art', note: '  Hands\u0007 have six fingers  ', jobId: 'abcdefabcdef', source: 'suggestion' });
    expect(r).toEqual({ ok: true, entry: { skill: 'artstyle-chibi-sd', artworkType: 'pfp', stage: 'line_art', note: 'Hands  have six fingers', jobId: 'abcdefabcdef', source: 'suggestion' } });
  });

  it('refuses a missing or too-short note, a bad skill name, an unknown stage or source', () => {
    expect(cleanFeedback({ skill: 'x-skill', note: 'ok' })).toMatchObject({ ok: false });
    expect(cleanFeedback({ skill: '../evil', note: 'a real note' })).toMatchObject({ ok: false, error: expect.stringMatching(/skill/i) });
    expect(cleanFeedback({ skill: 'x-skill', note: 'a real note', stage: 'drop table' })).toMatchObject({ ok: false });
    expect(cleanFeedback({ skill: 'x-skill', note: 'a real note', source: 'admin' })).toMatchObject({ ok: false });
    expect(cleanFeedback(null)).toMatchObject({ ok: false });
  });

  it('caps a long note and ignores a malformed job id', () => {
    const r = cleanFeedback({ skill: 'x-skill', note: 'a'.repeat(5000), jobId: 'not-an-id' });
    expect(r.ok && r.entry.note.length).toBe(1000);
    expect(r.ok && r.entry.jobId).toBeNull();
  });
});

describe('the feedback store (production/feedback/feedback.jsonl)', () => {
  it('appends entries with an id and time, reads them back, and marks some resolved by a proposal', async () => {
    const a = await appendFeedback(file, { skill: 's-one', artworkType: null, stage: null, note: 'first note', jobId: null, source: 'suggestion' }, 1000);
    const b = await appendFeedback(file, { skill: 's-one', artworkType: null, stage: 'color', note: 'second note', jobId: null, source: 'gate' }, 2000);
    expect(a.id).toMatch(/^[a-f0-9]{12}$/);
    expect((await readFeedback(file)).map((e) => [e.note, e.at, e.resolvedBy])).toEqual([['first note', 1000, null], ['second note', 2000, null]]);
    await markResolved(file, [a.id], 'prop1');
    const after = await readFeedback(file);
    expect(after.find((e) => e.id === a.id)?.resolvedBy).toBe('prop1');
    expect(after.find((e) => e.id === b.id)?.resolvedBy).toBeNull();
  });

  it('an empty or missing store reads as no feedback; broken lines are skipped', async () => {
    expect(await readFeedback(file)).toEqual([]);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'garbage\n');
    expect(await readFeedback(file)).toEqual([]);
  });
});
