/**
 * The Skills screen's "Improve this skill" flow, over files on disk (plan slice 3):
 * feedback (production/feedback/feedback.jsonl) → a read-only drafter run → a proposal (production/proposals/<id>.json)
 * the owner sees as a before/after → approve (snapshot, write, resolve the feedback) or reject → rollback any time.
 * Nothing touches a skill file without the owner's approve.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { appendFeedback, cleanFeedback, markResolved, readFeedback, type FeedbackEntry } from './feedback';
import {
  applyProposal, buildProposal, draftPrompt, lessonsBlock, listHistory, readDraftReply, readLessons, rollback as rollbackFile,
  type HistoryItem, type Proposal,
} from './skill-improve';

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PROPOSAL_ID = /^[a-f0-9]{12}$/;
const MAX_SHOWN = 50;

export interface SkillOverview { skill: string; feedback: FeedbackEntry[]; proposal: Proposal | null; history: HistoryItem[]; lessons: string }
type Fail = { ok: false; status: number; error: string };

export interface ImproverOptions {
  feedbackFile: string;
  proposalsDir: string;
  historyRoot: string;
  skillDirs: () => string[];
  /** one read-only drafter run: the prompt in, the CLI's JSON output out */
  draft: (prompt: string, workDir: string) => Promise<string>;
  now?: () => number;
}

export function createImprover(o: ImproverOptions) {
  const now = o.now ?? Date.now;

  /** The folder that holds the skill's SKILL.md (first place that has it), or null. */
  async function skillDir(name: string): Promise<string | null> {
    if (!SKILL_NAME.test(name)) return null;
    for (const d of o.skillDirs()) {
      const dir = path.join(path.resolve(d), name);
      if (await fs.stat(path.join(dir, 'SKILL.md')).then((s) => s.isFile(), () => false)) return dir;
    }
    return null;
  }

  async function readProposal(id: string): Promise<Proposal | null> {
    if (!PROPOSAL_ID.test(id)) return null;
    try {
      return JSON.parse(await fs.readFile(path.join(o.proposalsDir, `${id}.json`), 'utf8')) as Proposal;
    } catch {
      return null;
    }
  }
  async function proposalsFor(skill: string): Promise<Proposal[]> {
    const names = await fs.readdir(o.proposalsDir).catch(() => [] as string[]);
    const all = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => readProposal(n.slice(0, -5))));
    return all.filter((p): p is Proposal => p !== null && p.skill === skill).sort((a, b) => b.at - a.at);
  }
  const dropProposal = (id: string) => fs.rm(path.join(o.proposalsDir, `${id}.json`), { force: true });

  return {
    async addFeedback(raw: unknown): Promise<{ ok: true; entry: FeedbackEntry } | Fail> {
      const c = cleanFeedback(raw);
      if (!c.ok) return { ok: false, status: 400, error: c.error };
      if (!(await skillDir(c.entry.skill))) return { ok: false, status: 404, error: `The skill “${c.entry.skill}” is not installed.` };
      return { ok: true, entry: await appendFeedback(o.feedbackFile, c.entry, now()) };
    },

    async overview(skill: string): Promise<SkillOverview | null> {
      const dir = await skillDir(skill);
      if (!dir) return null;
      const feedback = (await readFeedback(o.feedbackFile)).filter((f) => f.skill === skill).sort((a, b) => b.at - a.at).slice(0, MAX_SHOWN);
      return { skill, feedback, proposal: (await proposalsFor(skill))[0] ?? null, history: await listHistory(o.historyRoot, skill), lessons: await readLessons(dir) };
    },

    /** Draft a proposal from the skill's open feedback. Replaces an earlier pending proposal for the same skill. */
    async improve(skill: string): Promise<{ ok: true; proposal: Proposal } | Fail> {
      const dir = await skillDir(skill);
      if (!dir) return { ok: false, status: 404, error: `The skill “${skill}” is not installed.` };
      const open = (await readFeedback(o.feedbackFile)).filter((f) => f.skill === skill && !f.resolvedBy).slice(-30);
      if (open.length === 0) return { ok: false, status: 400, error: 'There are no open suggestions for this skill yet.' };
      const skillText = await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8');
      const lessons = await fs.readFile(path.join(dir, 'LESSONS.md'), 'utf8').catch(() => '');
      const id = randomBytes(6).toString('hex');
      const work = path.join(o.proposalsDir, '.runs', id);
      await fs.mkdir(work, { recursive: true });
      let output: string;
      try {
        output = await o.draft(draftPrompt({ skill, skillText, lessons, feedback: open }), work);
      } finally {
        await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
      }
      const reply = readDraftReply(output, new Set(open.map((f) => f.id)));
      if (!reply.ok) return { ok: false, status: 502, error: reply.error };
      const built = buildProposal({ id, at: now(), skill, skillText, lessons, reply: reply.reply });
      if (!built.ok) return { ok: false, status: 422, error: built.error };
      for (const old of await proposalsFor(skill)) await dropProposal(old.id);
      await fs.mkdir(o.proposalsDir, { recursive: true });
      await fs.writeFile(path.join(o.proposalsDir, `${id}.json`), JSON.stringify(built.proposal, null, 2));
      return { ok: true, proposal: built.proposal };
    },

    async approve(id: string): Promise<{ ok: true; snapshot: string } | Fail> {
      const p = await readProposal(id);
      if (!p) return { ok: false, status: 404, error: 'That proposal is not there (it may have been replaced).' };
      const dir = await skillDir(p.skill);
      if (!dir) return { ok: false, status: 404, error: `The skill “${p.skill}” is not installed.` };
      const applied = await applyProposal(dir, o.historyRoot, p, now());
      await dropProposal(id);
      if (!applied.ok) return { ok: false, status: 409, error: applied.error };
      await markResolved(o.feedbackFile, p.feedbackIds, id);
      return applied;
    },

    async reject(id: string): Promise<{ ok: true } | Fail> {
      if (!(await readProposal(id))) return { ok: false, status: 404, error: 'That proposal is not there.' };
      await dropProposal(id);
      return { ok: true };
    },

    async rollback(skill: string, ts: string): Promise<{ ok: true; snapshot: string } | Fail> {
      const dir = await skillDir(skill);
      if (!dir) return { ok: false, status: 404, error: `The skill “${skill}” is not installed.` };
      const r = await rollbackFile(dir, o.historyRoot, skill, ts, now());
      return r.ok ? r : { ok: false, status: 404, error: r.error };
    },

    /** The approved lessons of these skills, as the block that leads a drawing prompt ('' when none). */
    async lessonsFor(names: string[]): Promise<string> {
      const entries: Array<{ skill: string; text: string }> = [];
      for (const skill of names) {
        const dir = await skillDir(skill);
        if (dir) entries.push({ skill, text: await readLessons(dir) });
      }
      return lessonsBlock(entries);
    },
  };
}

export type Improver = ReturnType<typeof createImprover>;
