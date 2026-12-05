/**
 * D1 lock a part: one toggle per part. A locked part is approved ("don't touch"): later runs, the checker and
 * corrections leave it alone until the designer unlocks it. A part can be locked once one of its stages has passed.
 */
import { STAGES, stageDone, type AssetRecord } from '../state/orchestration';

export function LockParts({ parts, busy, onToggle }: {
  parts: AssetRecord[];
  busy: boolean;
  onToggle: (asset: string, locked: boolean) => Promise<void> | void;
}) {
  if (parts.length === 0) return null;
  return (
    <details className="orch-details">
      <summary>Lock parts ({parts.filter((a) => a.locked).length} locked)</summary>
      <p className="orch-note">Lock a part you are happy with. Later drawing runs, the checker and corrections will leave it exactly as it is until you unlock it.</p>
      <ul className="orch-evidence" aria-label="Lock parts">
        {parts.map((a) => {
          const anyDone = STAGES.some((s) => a.stages[s] && stageDone(a.stages[s].status));
          return (
            <li key={a.id}>
              <strong>{a.name}</strong>{a.locked ? ' — locked (approved, don’t touch)' : ''}{' '}
              <button
                type="button" className="btn btn-sm" aria-pressed={!!a.locked}
                disabled={busy || (!a.locked && !anyDone)}
                title={!a.locked && !anyDone ? 'Nothing finished yet: lock it after a stage passes.' : undefined}
                onClick={() => void onToggle(a.id, !a.locked)}
              >
                {a.locked ? `Unlock ${a.name}` : `Lock ${a.name}`}
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
