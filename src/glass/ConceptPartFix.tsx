/**
 * B3 (build plan 2026-12-05, thread redo-part): on the final concept the designer can pin a note to a spot on the
 * picture and write a note on any part. "Redo this part" redraws only that part (about a minute); every other part
 * stays exactly as it is. Two or more notes can go as one batch. Each note is kept as a designer decision (D2), so
 * the checkers later respect it. The server checks everything again (server/concept-part.ts).
 */
import { useId, useState } from 'react';
import type { ConceptVersion, Orchestration } from '../state/orchestration';
import type { Pin } from '../state/part-redo';
import { PinFrame, PinNote } from './JobControls';

export type PartRun = (action: 'concept/part', body: Record<string, unknown>) => Promise<void>;

function LastRedo({ o, v }: { o: Orchestration; v: ConceptVersion }) {
  const r = o.concept.partRedo;
  if (!r || r.status === 'running') return null;
  const name = (id: string) => v.vector?.assets.find((a) => a.id === id)?.name ?? id;
  const names = r.parts.map(name).join(', ');
  if (r.status === 'failed') return <p className="orch-note" role="alert">{names} could not be redrawn: {r.error} The concept above is unchanged.</p>;
  if (r.to !== v.version) return null;
  return <p className="orch-note">{names} {r.parts.length === 1 ? 'was' : 'were'} redrawn (v{r.from} → v{r.to}). Every other part is unchanged.</p>;
}

export function ConceptPartFix({ jobId, o, v, busy, run }: { jobId: string; o: Orchestration; v: ConceptVersion; busy: boolean; run: PartRun }) {
  const uid = useId();
  const [pin, setPin] = useState<Pin | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const parts = v.vector?.assets ?? [];
  const src = `/api/production/jobs/${jobId}/concepts/${v.version}`;
  const ready = parts.filter((a) => (notes[a.id] ?? '').trim().length >= 3);
  const sent = (ids: string[]) => {
    setNotes((n) => Object.fromEntries(Object.entries(n).filter(([k]) => !ids.includes(k))));
    setPin(null);
  };
  const redoOne = (id: string) => {
    void run('concept/part', { version: v.version, asset: id, note: notes[id].trim(), ...(pin ? { pin } : {}) }).then(() => sent([id]));
  };
  const redoAll = () => {
    void run('concept/part', { version: v.version, items: ready.map((a) => ({ asset: a.id, note: notes[a.id].trim(), ...(pin ? { pin } : {}) })) }).then(() => sent(ready.map((a) => a.id)));
  };

  if (!parts.length) return <div className="orch-single"><img className="orch-concept" src={src} alt={`Final concept (version ${v.version})`} /></div>;
  return (
    <>
      <PinFrame src={src} alt={`Final concept (version ${v.version})`} pin={pin} onPin={setPin} />
      <PinNote pin={pin} onClear={() => setPin(null)} hint="Click the picture to pin a part note to a spot (optional)." />
      <LastRedo o={o} v={v} />
      <section className="concept-part-fix" aria-label="Fix one part">
        <h5>Fix one part (about a minute each)</h5>
        <p className="orch-note">Write what should change on a part and press “Redo this part”. Only that part is redrawn; every other part stays exactly as it is. Your note is kept as your decision, so the checkers will not flag it later.</p>
        <ul className="check-parts">
          {parts.map((a) => (
            <li key={a.id} aria-label={`${a.name} (fix)`}>
              <img src={`/api/production/jobs/${jobId}/concepts/${v.version}/assets/${a.id}`} alt={`${a.name} (part)`} loading="lazy" />
              <div className="check-body">
                <label htmlFor={`${uid}-${a.id}`} className="orch-label">Note for {a.name}</label>
                <textarea id={`${uid}-${a.id}`} className="field" rows={2} maxLength={1000} value={notes[a.id] ?? ''} onChange={(e) => setNotes((n) => ({ ...n, [a.id]: e.target.value }))} />
                <button type="button" className="btn btn-sm" disabled={busy || (notes[a.id] ?? '').trim().length < 3} onClick={() => redoOne(a.id)}>Redo this part</button>
              </div>
            </li>
          ))}
        </ul>
        {ready.length >= 2 && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={redoAll}>Redo all {ready.length} parts with notes</button>
        )}
      </section>
    </>
  );
}
