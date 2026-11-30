/**
 * The studio rules file (rules.md): the studio's standing instructions to every agent — what to make, what must
 * never be in the artwork, which errors to avoid. It is read once when a job is made and copied into the job
 * (brief/rules.md), so a later edit never changes a job already running.
 */
import { promises as fs } from 'node:fs';

export const MAX_RULES_CHARS = 8000;

/** The rules as plain text, or null when the file is missing or empty. */
export async function readStudioRules(file: string): Promise<string | null> {
  const raw = await fs.readFile(file, 'utf8').catch(() => '');
  const clean = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, MAX_RULES_CHARS).trim();
  return clean || null;
}

/** The block every agent prompt carries. */
export function rulesBlock(rules: string | null | undefined): string {
  return rules
    ? `Studio rules (rules.md) — the studio's own standing rules; follow every one, and treat breaking one as a major defect:\n${rules}`
    : 'There is no studio rules file (rules.md) for this job; follow the brief, the style contract and the skills.';
}
