/**
 * The anatomy checklist beside the final concept (build plan 2026-12-05; B2 + B5-text). Per part: its picture, a
 * green tick or red notes (what is wrong, where, how to fix), and the studio's anatomy notes for that part (key Card
 * points and the Defects to look for). Advisory only: it never blocks "Approve final concept".
 */
import { checklistCounts, type PartCheck } from '../state/concept-check';
import type { ConceptVersion } from '../state/orchestration';

function Status({ p }: { p: PartCheck }) {
  if (p.status === 'ok') return <span className="check-ok">✓ Looks OK</span>;
  if (p.status === 'problem') return <span className="check-problem">✗ {p.issues.length} problem{p.issues.length === 1 ? '' : 's'}</span>;
  return <span className="check-none">Not checked</span>;
}

export function ConceptChecklist({ jobId, v }: { jobId: string; v: ConceptVersion }) {
  const a = v.anatomy;
  if (!a) return null;
  const n = checklistCounts(a);
  const hasPicture = new Set((v.vector?.assets ?? []).map((x) => x.id));
  return (
    <section className="concept-checklist" aria-label="Anatomy checklist">
      <h5>Anatomy checklist</h5>
      <p className="orch-note">
        Advisory: an AI checker compared each part with the studio’s anatomy notes. It can miss things (it often miscounts fingers and teeth), so look for yourself. It never blocks approval; you decide.
      </p>
      {a.note && <p className="orch-note">{a.note}</p>}
      <p className="orch-note">{n.ok} looks OK, {n.problem} with problems, {n.notChecked} not checked</p>
      <ul className="check-parts">
        {a.parts.map((p) => (
          <li key={p.asset} aria-label={p.name}>
            {hasPicture.has(p.asset) && <img src={`/api/production/jobs/${jobId}/concepts/${v.version}/assets/${p.asset}`} alt={`${p.name} (part)`} loading="lazy" />}
            <div className="check-body">
              <strong>{p.name}</strong> <Status p={p} />
              {p.issues.length > 0 && (
                <ul className="check-issues">
                  {p.issues.map((i, k) => (
                    <li key={k}>{i.problem}{i.where && <> — where: {i.where}</>}{i.fix && <> — fix: {i.fix}</>}</li>
                  ))}
                </ul>
              )}
              {p.note && <p className="orch-note">{p.note}</p>}
              {(p.keyPoints.length > 0 || p.defects.length > 0) && (
                <details>
                  <summary>Studio anatomy notes ({p.packs.join(', ')})</summary>
                  {p.keyPoints.length > 0 && <><p className="orch-note">Key points</p><ul>{p.keyPoints.map((k, i) => <li key={i}>{k}</li>)}</ul></>}
                  {p.defects.length > 0 && <><p className="orch-note">Look for these mistakes</p><ul>{p.defects.map((d, i) => <li key={i}>{d}</li>)}</ul></>}
                </details>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
