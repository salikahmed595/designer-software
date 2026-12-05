/**
 * The concept gate on the Jobs screen (build plan 2026-12-05, B1). Two steps, never one click:
 *   1. Thumbnails: the designer PICKS a direction. That only draws the final concept; nothing is drawn in the apps.
 *   2. Final concept: one large, detailed picture with every part shown. "Approve final concept" is the only button
 *      that starts drawing. The designer can also redraw it with a note, or ask for new thumbnails.
 */
import { thumbnailChoices, type ConceptVersion, type Orchestration } from '../state/orchestration';
import { ReqScore } from './ReqList';
import { ConceptChecklist } from './ConceptChecklist';
import { ConceptPartFix } from './ConceptPartFix';
import { AppealChecklist } from './AppealChecklist';

type Run = (action: 'concept/pick' | 'concept/approve' | 'concept/reject' | 'concept/part', body?: Record<string, unknown>) => Promise<void>;
export type FeedbackBox = (p: { label: string; button: string; onSend: (text: string) => Promise<void> }) => JSX.Element;

/** The headline for the job's state while the concept gate waits (null = the usual label). */
export function conceptStateLabel(o: Orchestration): string | null {
  if (o.state !== 'CONCEPT_REVIEW') return null;
  return o.concept.step === 'final' ? 'Final concept ready — approve it to start drawing' : 'Thumbnails ready — pick one';
}

function PartTiles({ jobId, v }: { jobId: string; v: ConceptVersion }) {
  if (!v.vector || v.vector.assets.length === 0) return null;
  return (
    <ul className="orch-assets" aria-label="Concept parts">
      {v.vector.assets.map((a) => (
        <li key={a.id}>
          <img src={`/api/production/jobs/${jobId}/concepts/${v.version}/assets/${a.id}`} alt={`${a.name} (part)`} loading="lazy" />
          <span>{a.name}</span>
        </li>
      ))}
    </ul>
  );
}

export function ConceptGate({ jobId, o, busy, apps, run, Feedback }: { jobId: string; o: Orchestration; busy: boolean; apps: string; run: Run; Feedback: FeedbackBox }) {
  const choices = thumbnailChoices(o);
  if (o.state !== 'CONCEPT_REVIEW' || choices.length === 0) return null;
  const img = (v: ConceptVersion, alt: string) => <img className="orch-concept" src={`/api/production/jobs/${jobId}/concepts/${v.version}`} alt={alt} />;

  if (o.concept.step === 'final') {
    const final = choices[choices.length - 1];
    const picked = o.concept.versions.find((x) => x.version === o.concept.picked);
    return (
      <section className="orch-review" aria-label="Final concept review">
        <h4 className="orch-gate">Step 2 of 2: approve the final concept</h4>
        <p className="orch-note">
          Drawn in detail from {picked?.option ? `thumbnail ${picked.option}` : 'your pick'}. This is what the finished artwork will look like.
          {' '}<strong>Nothing is drawn in {apps} until you approve it.</strong> Production then copies it part by part.
        </p>
        <ConceptPartFix jobId={jobId} o={o} v={final} busy={busy} run={run} />
        {final.description && <p className="orch-note">{final.description}</p>}
        {final.anatomy ? <ConceptChecklist jobId={jobId} v={final} /> : <PartTiles jobId={jobId} v={final} />}
        <AppealChecklist v={final} />
        <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run('concept/approve', { version: final.version })}>
          Approve final concept (start drawing)
        </button>
        <Feedback label="What should change in the final concept?" button="Redraw the final concept" onSend={(feedback) => run('concept/reject', { feedback })} />
        <Feedback label="Wrong direction? Say what you want instead" button="Make new thumbnails" onSend={(feedback) => run('concept/reject', { feedback, thumbnails: true })} />
      </section>
    );
  }

  const several = choices.length > 1;
  return (
    <section className="orch-review" aria-label="Thumbnail pick">
      <h4 className="orch-gate">Step 1 of 2: pick a thumbnail</h4>
      <p className="orch-note">
        {several ? 'Each thumbnail is a different direction for the whole design.' : 'This thumbnail is a direction for the whole design.'}
        {' '}Picking one does <strong>not</strong> start drawing: Lumora first draws one detailed final concept from it for you to approve.
      </p>
      <ul className={several ? 'orch-thumbs' : 'orch-single'} aria-label="Thumbnails">
        {choices.map((v) => (
          <li key={v.version}>
            {img(v, v.option ? `Thumbnail ${v.option} (version ${v.version})` : `Thumbnail version ${v.version}`)}
            {v.description && <p className="orch-note">{v.description}</p>}
            <ReqScore check={v.reqs} />
            <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run('concept/pick', { version: v.version })}>
              {v.option ? `Pick option ${v.option}` : 'Pick this thumbnail'}
            </button>
          </li>
        ))}
      </ul>
      {!several && <PartTiles jobId={jobId} v={choices[0]} />}
      <Feedback label={several ? 'None of them? Say what should change' : 'What should change in the thumbnail?'} button="Make new thumbnails" onSend={(feedback) => run('concept/reject', { feedback })} />
    </section>
  );
}
