/**
 * The appeal check beside the final concept (build plan 2026-12-05, wave 3 addition `appeal`; research report 07).
 * One block under the anatomy checklist: the score, then each measured item with a tick or a cross, what was
 * measured and the fix. Advisory only: it never blocks "Approve final concept"; the designer judges charm.
 */
import { appealSummary, type AppealItem } from '../state/appeal';
import type { ConceptVersion } from '../state/orchestration';

function Mark({ i }: { i: AppealItem }) {
  if (i.status === 'pass') return <span className="check-ok">✓</span>;
  if (i.status === 'fail') return <span className="check-problem">✗</span>;
  return <span className="check-none">Not checked</span>;
}

export function AppealChecklist({ v }: { v: ConceptVersion }) {
  const a = v.appeal;
  if (!a) return null;
  return (
    <section className="concept-checklist" aria-label="Appeal check">
      <h5>Appeal check: {appealSummary(a)}</h5>
      <p className="orch-note">
        Advisory: code measured the pose and shapes of the concept parts (line of action, mirror image, twin limbs, head size, pear body, 3/4 view, face at 28 px, spike sizes). It never blocks approval; whether it feels alive is your call.
      </p>
      {a.note && <p className="orch-note">{a.note}</p>}
      <ul className="appeal-items">
        {a.items.map((i) => (
          <li key={i.id} aria-label={i.label}>
            <Mark i={i} /> <strong>{i.label}</strong> — {i.detail}
            {i.fix && <> <em>Fix: {i.fix}</em></>}
          </li>
        ))}
      </ul>
    </section>
  );
}
