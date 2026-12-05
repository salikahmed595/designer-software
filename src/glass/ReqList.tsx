/**
 * The brief requirement list (build plan 2026-12-05, E2 + E5).
 *  - ReqScore: one line under a thumbnail, "11/12 met · missing R07", before the designer picks. Advisory only.
 *  - ReqList: the final review's answer per requirement, "n of n met", with the misses listed first.
 */
import { reqScoreLine, type ReqCheck } from '../state/requirements';

export function ReqScore({ check }: { check: ReqCheck | null | undefined }) {
  if (!check || check.total === 0) return null;
  const missed = check.items.filter((r) => r.answer === 'not_met');
  return (
    <p className="orch-note" role="status" aria-label="Brief requirements score">
      <strong>{reqScoreLine(check)}</strong>
      {missed.length > 0 && <> — {missed.map((r) => `${r.id} ${r.text}`).join('; ')}</>}
      <br /><small>Automatic check of a rough sketch: a guide, not a rule. You can still pick any thumbnail.</small>
    </p>
  );
}

const LABEL = { met: 'met', not_met: 'not met', unclear: 'unclear', unanswered: 'not answered' } as const;

export function ReqList({ check }: { check: ReqCheck | null | undefined }) {
  if (!check || check.total === 0) return null;
  const order = { not_met: 0, unanswered: 1, unclear: 2, met: 3 } as const;
  const rows = [...check.items].sort((a, b) => order[a.answer] - order[b.answer]);
  return (
    <section className="orch-note" aria-label="Brief requirements">
      <strong>{check.met} of {check.total} brief requirements met</strong>
      {check.missing.length > 0 && <> · missing {check.missing.join(', ')}</>}
      <ul>
        {rows.map((r) => (
          <li key={r.id} data-answer={r.answer}>
            <code>{r.id}</code> {r.answer === 'met' ? '✓' : '✗'} {LABEL[r.answer]}: {r.section}: {r.text}
            {r.source === 'assumed' ? ' (assumed, not confirmed by the client)' : ''}
            {r.where ? ` — ${r.where}` : ''}
          </li>
        ))}
      </ul>
    </section>
  );
}
