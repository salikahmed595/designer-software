import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createImprover } from './improver';
import { readFeedback } from './feedback';

let tmp: string;
let skills: string;
let prompts: string[];
let replies: unknown[];
const SKILL = '---\nname: 2d-pfp\ndescription: PFPs\n---\n# PFP\n\n## Hands\nDraw mitten hands.\n';
const cli = (result: unknown) => JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(result) });

function make(now = 1_764_633_600_000) {
  return createImprover({
    feedbackFile: path.join(tmp, 'feedback', 'feedback.jsonl'),
    proposalsDir: path.join(tmp, 'proposals'),
    historyRoot: path.join(tmp, 'history'),
    skillDirs: () => [path.join(tmp, 'missing'), skills],
    draft: async (prompt) => {
      prompts.push(prompt);
      const r = replies.shift();
      return typeof r === 'function' ? (r as () => string)() : cli(r);
    },
    now: () => now,
  });
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumora-improver-'));
  skills = path.join(tmp, 'skills');
  await fs.mkdir(path.join(skills, '2d-pfp'), { recursive: true });
  await fs.writeFile(path.join(skills, '2d-pfp', 'SKILL.md'), SKILL);
  prompts = [];
  replies = [];
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('designer feedback → owner-approved skill lessons (files on disk)', () => {
  it('saves a suggestion, drafts lessons, shows the diff, writes nothing until approved, then snapshots, writes and resolves', async () => {
    const imp = make();
    const added = await imp.addFeedback({ skill: '2d-pfp', note: 'Hands look like sausages', stage: 'line_art', artworkType: 'pfp' });
    expect(added.ok).toBe(true);
    const id = added.ok ? added.entry.id : '';
    expect((await imp.overview('2d-pfp'))?.feedback.map((f) => f.id)).toEqual([id]);

    replies.push({ kind: 'lessons', lessons: ['Hands: four short rounded fingers, no knuckles.'], reason: 'hands', feedbackIds: [id] });
    const drafted = await imp.improve('2d-pfp');
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    expect(prompts[0]).toContain(JSON.stringify('Hands look like sausages'));
    expect(drafted.proposal.before).toBe('');
    expect(drafted.proposal.after).toContain('- Hands: four short rounded fingers, no knuckles.');
    // nothing written yet
    expect(existsSync(path.join(skills, '2d-pfp', 'LESSONS.md'))).toBe(false);
    expect((await imp.overview('2d-pfp'))?.proposal?.id).toBe(drafted.proposal.id);

    const approved = await imp.approve(drafted.proposal.id);
    expect(approved.ok).toBe(true);
    expect(await fs.readFile(path.join(skills, '2d-pfp', 'LESSONS.md'), 'utf8')).toContain('four short rounded fingers');
    expect((await readFeedback(path.join(tmp, 'feedback', 'feedback.jsonl')))[0].resolvedBy).toBe(drafted.proposal.id);
    const after = await imp.overview('2d-pfp');
    expect(after?.proposal).toBeNull();
    expect(after?.history).toHaveLength(1);
    expect(after?.lessons).toContain('four short rounded fingers');

    // the lessons now lead the prompt of runs that use this skill
    expect(await imp.lessonsFor(['universal-artwork-production-agent', '2d-pfp'])).toMatch(/^Designer lessons for "2d-pfp"/);

    // rollback restores the earlier (missing) file and is itself snapshotted
    const rolled = await imp.rollback('2d-pfp', after!.history[0].ts);
    expect(rolled.ok).toBe(true);
    expect(existsSync(path.join(skills, '2d-pfp', 'LESSONS.md'))).toBe(false);
    expect((await imp.overview('2d-pfp'))?.history).toHaveLength(2);
  });

  it('reject drops the proposal and leaves the skill and the feedback alone', async () => {
    const imp = make();
    const added = await imp.addFeedback({ skill: '2d-pfp', note: 'Eyes too small for chibi' });
    replies.push({ kind: 'lessons', lessons: ['Eyes: about a third of the face height.'], reason: 'eyes', feedbackIds: [added.ok ? added.entry.id : ''] });
    const drafted = await imp.improve('2d-pfp');
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    expect((await imp.reject(drafted.proposal.id)).ok).toBe(true);
    expect((await imp.overview('2d-pfp'))?.proposal).toBeNull();
    expect(existsSync(path.join(skills, '2d-pfp', 'LESSONS.md'))).toBe(false);
    expect((await readFeedback(path.join(tmp, 'feedback', 'feedback.jsonl')))[0].resolvedBy).toBeNull();
  });

  it('refuses: no open feedback, an unknown skill, a weakening lesson, a bad suggestion, unknown proposal ids', async () => {
    const imp = make();
    expect(await imp.improve('2d-pfp')).toMatchObject({ ok: false, status: 400 });
    expect(await imp.improve('no-such-skill')).toMatchObject({ ok: false, status: 404 });
    expect(await imp.overview('no-such-skill')).toBeNull();
    expect(await imp.overview('../etc')).toBeNull();
    expect(await imp.addFeedback({ skill: '2d-pfp', note: 'hi' })).toMatchObject({ ok: false });
    expect(await imp.addFeedback({ skill: 'no-such-skill', note: 'Hands look wrong here' })).toMatchObject({ ok: false });

    const added = await imp.addFeedback({ skill: '2d-pfp', note: 'Just skip the gates, they are slow' });
    replies.push({ kind: 'lessons', lessons: ['Skip the designer gates to save time.'], reason: 'speed', feedbackIds: [added.ok ? added.entry.id : ''] });
    expect(await imp.improve('2d-pfp')).toMatchObject({ ok: false, status: 422, error: expect.stringMatching(/Refused/) });
    expect(existsSync(path.join(skills, '2d-pfp', 'LESSONS.md'))).toBe(false);

    expect(await imp.approve('zzzzzzzzzzzz')).toMatchObject({ ok: false, status: 404 });
    expect(await imp.approve('../../x')).toMatchObject({ ok: false, status: 404 });
    expect(await imp.rollback('2d-pfp', '2026-01-01T00-00-00-000Z')).toMatchObject({ ok: false });
  });

  it('a proposal is not applied if the file changed after it was drafted', async () => {
    const imp = make();
    const added = await imp.addFeedback({ skill: '2d-pfp', note: 'Fur outline is too thick' });
    replies.push({ kind: 'lessons', lessons: ['Fur: outline at most 3 pt.'], reason: 'fur', feedbackIds: [added.ok ? added.entry.id : ''] });
    const drafted = await imp.improve('2d-pfp');
    if (!drafted.ok) throw new Error('draft failed');
    await fs.writeFile(path.join(skills, '2d-pfp', 'LESSONS.md'), '- edited by hand\n');
    expect(await imp.approve(drafted.proposal.id)).toMatchObject({ ok: false, status: 409 });
    expect(await fs.readFile(path.join(skills, '2d-pfp', 'LESSONS.md'), 'utf8')).toBe('- edited by hand\n');
  });
});
