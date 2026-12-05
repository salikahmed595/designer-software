/**
 * The anatomy checklist beside the final concept (build plan 2026-12-05, thread concept-check; ideas B2 + B5-text).
 *
 * B5-text: beside each part the designer sees its anatomy packs' key Card points and the Defects to look for.
 * B2: a separate read-only critic answers each Defect as a yes/no question for each part. It is ADVISORY: vision
 * reviewers miss counts (research 03), so it never fails a concept attempt and never blocks "Approve final concept".
 * The designer decides. The problem text always comes from the studio's own Defects list, never from the critic.
 */
import { jsonObjectIn, readCliResult } from './quality';

export interface PartIssue { problem: string; where: string; fix: string }
export type PartCheckStatus = 'ok' | 'problem' | 'not_checked';
export interface PartCheck {
  asset: string;
  name: string;
  /** the anatomy packs frozen for this part (names only) */
  packs: string[];
  /** B5-text: the packs' first Card points, and every Defect as a plain check */
  keyPoints: string[];
  defects: string[];
  status: PartCheckStatus;
  issues: PartIssue[];
  note: string | null;
}
export interface ConceptAnatomy {
  /** always true: shown to the designer, never used to fail or block anything */
  advisory: true;
  at: number;
  /** the critic ran and answered */
  ran: boolean;
  /** why it did not run, or what went wrong (plain words) */
  note: string | null;
  parts: PartCheck[];
}
export interface CritiqueAnswer { n: number; defect: boolean; where: string; fix: string }

export const MAX_KEY_POINTS = 5;
export const MAX_DEFECTS_PER_PART = 20;
const KEY_POINT_CHARS = 180;
const ANSWER_CHARS = 240;

const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/** Bullet lines ("- ", "* ", "1. ") of a Card or Defects text, without the markers. Headings and prose are skipped. */
export function bulletLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(l)?.[1]).filter((l): l is string => Boolean(l)).map(clean).filter(Boolean);
}

/** Cut at a word, with an ellipsis. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  const space = head.lastIndexOf(' ');
  return `${(space > max * 0.6 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** The first Card bullets, each cut short (the card itself is the drawing agent's full rule set). */
export function cardKeyPoints(card: string, max = MAX_KEY_POINTS): string[] {
  return bulletLines(card).slice(0, max).map((l) => cut(l, KEY_POINT_CHARS));
}

/** Every Defect as a plain check, without the "(yes = defect)" tag. */
export function defectQuestions(defects: string): string[] {
  return bulletLines(defects).map((l) => l.replace(/\s*\((?:yes\s*=\s*defect)\)\s*$/i, '').trim()).filter(Boolean);
}

/** The critic's reply: {"parts":[{"asset","answers":[{"n","defect","where","fix"}]}]}. Unreadable = not ok. */
export function readCritiqueReply(cliOutput: string): { ok: true; answers: Record<string, CritiqueAnswer[]> } | { ok: false; error: string } {
  const result = readCliResult(cliOutput);
  if (result === null) return { ok: false, error: 'The anatomy checker did not answer.' };
  const raw = jsonObjectIn(result.replace(/```(?:json)?/g, ''));
  if (!raw || !Array.isArray(raw.parts)) return { ok: false, error: 'The anatomy checker’s reply had no parts list.' };
  const answers: Record<string, CritiqueAnswer[]> = {};
  for (const item of raw.parts as unknown[]) {
    const p = (item ?? {}) as Record<string, unknown>;
    if (typeof p.asset !== 'string' || !Array.isArray(p.answers)) continue;
    answers[p.asset] = (p.answers as unknown[]).flatMap((x) => {
      const a = (x ?? {}) as Record<string, unknown>;
      if (typeof a.n !== 'number' || !Number.isInteger(a.n) || typeof a.defect !== 'boolean') return [];
      const text = (v: unknown) => (typeof v === 'string' ? cut(clean(v), ANSWER_CHARS) : '');
      return [{ n: a.n, defect: a.defect, where: text(a.where), fix: text(a.fix) }];
    });
  }
  return { ok: true, answers };
}

/** Each checked part gets OK / problem from its answers. Answers to checks that do not exist are ignored. */
export function applyCritique(parts: PartCheck[], answers: Record<string, CritiqueAnswer[]>): PartCheck[] {
  return parts.map((p) => {
    if (!p.defects.length) return p;
    const mine = answers[p.asset];
    if (!mine) return { ...p, status: 'not_checked', issues: [], note: 'The anatomy checker gave no answer for this part.' };
    const seen = new Map<number, CritiqueAnswer>();
    for (const a of mine) if (a.n >= 1 && a.n <= p.defects.length && !seen.has(a.n)) seen.set(a.n, a);
    if (!seen.size) return { ...p, status: 'not_checked', issues: [], note: 'The anatomy checker gave no usable answer for this part.' };
    const issues = [...seen.values()].filter((a) => a.defect).sort((a, b) => a.n - b.n).map((a) => ({ problem: p.defects[a.n - 1], where: a.where, fix: a.fix }));
    const note = seen.size < p.defects.length ? `The checker answered ${seen.size} of ${p.defects.length} checks.` : null;
    return { ...p, status: issues.length ? 'problem' : 'ok', issues, note };
  });
}

export function checklistCounts(a: ConceptAnatomy): { ok: number; problem: number; notChecked: number } {
  return {
    ok: a.parts.filter((p) => p.status === 'ok').length,
    problem: a.parts.filter((p) => p.status === 'problem').length,
    notChecked: a.parts.filter((p) => p.status === 'not_checked').length,
  };
}
