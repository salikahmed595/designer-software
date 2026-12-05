/**
 * One orchestrated job on the Jobs screen: Brief → Concept → Production → Review → Delivery.
 * The designer approves or rejects the concept and the final version here; nothing else needs a click.
 * Every status shown comes from the server's record (files and verdicts), never from a simulated progress bar.
 */
import { useState } from 'react';
import {
  PASSES, STAGES, STAGE_LABEL, passInfo, thumbnailChoices, type JobState, type Orchestration, type StageStatus,
} from '../state/orchestration';
import { ORCHESTRATION_SKILL, type JobView } from '../state/production';
import { LiveStudio, type LiveAction } from './LiveJob';
import { appFor, engineOf } from '../state/engines';
import { GateFeedback, JobSettingsPanel } from './JobControls';
import { CutWarnings } from './CutWarnings';

export type JobAction = 'concept/approve' | 'concept/reject' | 'pass/approve' | 'pass/reject' | 'final/approve' | 'final/reject' | 'resume' | 'pass/override' | 'cancel' | 'change' | 'settings' | LiveAction;
export type Act = (id: string, action: JobAction, body?: Record<string, unknown>) => Promise<void>;

const PHASES = ['Brief', 'Concept', 'Production', 'Review', 'Delivery'] as const;
const PHASE_OF: Record<JobState, number> = {
  BRIEF_PENDING: 0, ART_DIRECTION_READY: 0, CONCEPT_GENERATING: 1, CONCEPT_QA: 1, CONCEPT_REVIEW: 1, CONCEPT_APPROVED: 2, ASSET_PLANNING: 2,
  PRODUCTION: 2, STAGE_VERIFYING: 2, STAGE_CORRECTING: 2, HUMAN_INTERVENTION_REQUIRED: -1, ASSEMBLY: 3, FINAL_QA: 3, FINAL_REVIEW: 3,
  EXPORTING: 4, DELIVERED: 4, CANCELLED: -1, PASS_REVIEW: 2, PASS_APPROVED: 2,
};
export const STATE_LABEL: Record<JobState, string> = {
  BRIEF_PENDING: 'Brief received', ART_DIRECTION_READY: 'Art direction ready', CONCEPT_GENERATING: 'Making the concept', CONCEPT_QA: 'Checking the concept',
  CONCEPT_REVIEW: 'Thumbnails ready — pick one', CONCEPT_APPROVED: 'Concept approved', ASSET_PLANNING: 'Planning assets', PRODUCTION: 'Drawing',
  STAGE_VERIFYING: 'Verifying stages', STAGE_CORRECTING: 'Correcting', HUMAN_INTERVENTION_REQUIRED: 'Needs you', ASSEMBLY: 'Assembling',
  FINAL_QA: 'Final checks', FINAL_REVIEW: 'Final artwork ready for your review', EXPORTING: 'Exporting', DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
  PASS_REVIEW: 'Waiting for your feedback', PASS_APPROVED: 'Pass approved',
};
const STAGE_STATUS_LABEL: Record<StageStatus, string> = {
  pending: 'Pending', executing: 'Drawing', verifying: 'Verifying', correcting: 'Correcting', passed: 'Passed',
  not_applicable_verified: 'Not needed (verified)', blocked: 'Blocked', invalidated: 'Redo',
};

function Feedback({ label, button, onSend }: { label: string; button: string; onSend: (text: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const id = `fb-${label.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <form className="orch-feedback" onSubmit={(e) => { e.preventDefault(); if (text.trim().length >= 3) void onSend(text.trim()).then(() => setText('')); }}>
      <label htmlFor={id} className="orch-label">{label}</label>
      <textarea id={id} className="field" rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="btn btn-sm" disabled={text.trim().length < 3}>{button}</button>
    </form>
  );
}

export function OrchestratedJob({ job, act }: { job: JobView & { orchestration: Orchestration }; act: Act }) {
  const o = job.orchestration;
  const engine = engineOf(job.engine);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: JobAction, body?: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await act(job.id, action, body);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  const choices = thumbnailChoices(o);
  const picking = choices.some((v) => v.option) && choices.length > 1;
  const locked = o.concept.locked ? o.concept.versions.find((v) => v.version === o.concept.locked?.version) : undefined;
  const phase = PHASE_OF[o.state];
  const finished = o.state === 'DELIVERED' || o.state === 'CANCELLED';

  return (
    <div className="orch" aria-busy={busy}>
      <ol className="orch-phases" aria-label="Progress">
        {PHASES.map((p, i) => (
          <li key={p} className={phase > i || o.state === 'DELIVERED' ? 'is-done' : phase === i ? 'is-now' : ''} aria-current={phase === i ? 'step' : undefined}>{p}</li>
        ))}
      </ol>
      <p className="orch-state"><strong>{STATE_LABEL[o.state]}</strong>{o.productionRuns > 0 && <> · production run {o.productionRuns}</>}</p>
      {o.concept.locked && (
        <ol className="orch-passes" aria-label="Passes">
          {PASSES.map((p) => {
            const approved = (o.passApprovals ?? []).some((a) => a.pass === p.id);
            const now = !approved && (o.pass ?? 'comp') === p.id;
            return <li key={p.id} className={approved ? 'is-done' : now ? 'is-now' : ''} aria-current={now ? 'step' : undefined}>{p.label} → {p.gate}{approved ? ' ✓' : ''}</li>;
          })}
          <li className={o.state === 'FINAL_REVIEW' || o.state === 'EXPORTING' ? 'is-now' : o.state === 'DELIVERED' ? 'is-done' : ''}>Structure check → Gate 4: final approval</li>
        </ol>
      )}

      {o.state === 'CONCEPT_REVIEW' && choices.length > 0 && (
        <section className="orch-review" aria-label="Preview review">
          {picking && <h4 className="orch-gate">Pick one thumbnail</h4>}
          <ul className={picking ? 'orch-thumbs' : 'orch-single'} aria-label={picking ? 'Thumbnails' : 'Preview'}>
            {choices.map((v) => (
              <li key={v.version}>
                <img className="orch-concept" src={`/api/production/jobs/${job.id}/concepts/${v.version}`} alt={v.option ? `Thumbnail ${v.option} (version ${v.version})` : `Preview version ${v.version}`} />
                {v.description && <p className="orch-note">{v.description}</p>}
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run('concept/approve', { version: v.version })}>
                  {v.option ? `Pick option ${v.option}` : `Approve preview v${v.version}`}
                </button>
              </li>
            ))}
          </ul>
          <p className="orch-note">{picking ? 'Each thumbnail is a different direction for the whole design, so you choose the result before anything is drawn.' : `Preview v${choices[0].version} — the whole design first, so you see the result before anything is drawn.`} {choices[0].vector ? <>Claude drew it as vectors, one asset at a time; once you choose, every asset is rebuilt as editable, named layers in {engine.apps.Illustrator} / {engine.apps.Photoshop}.</> : <>It is a <strong>reference only</strong>: the artwork is drawn from scratch in {engine.apps.Illustrator} / {engine.apps.Photoshop} after you choose.</>}</p>
          {!picking && choices[0].vector && choices[0].vector.assets.length > 0 && (
            <ul className="orch-assets" aria-label="Preview assets">
              {choices[0].vector.assets.map((a) => (
                <li key={a.id}>
                  <img src={`/api/production/jobs/${job.id}/concepts/${choices[0].version}/assets/${a.id}`} alt={`${a.name} (asset)`} loading="lazy" />
                  <span>{a.name}</span>
                </li>
              ))}
            </ul>
          )}
          <Feedback label={picking ? 'None of them? Say what should change' : 'What should change in the preview?'} button={picking ? 'Make new thumbnails' : 'Make a new preview'} onSend={(feedback) => run('concept/reject', { feedback })} />
        </section>
      )}

      {o.state === 'PASS_REVIEW' && o.passCandidate && (
        <section className="orch-review" aria-label={passInfo(o.passCandidate.pass).gate}>
          <h4 className="orch-gate">{passInfo(o.passCandidate.pass).gate}</h4>
          <p className="orch-note">{passInfo(o.passCandidate.pass).label} — native, editable {engine.apps.Illustrator} / {engine.apps.Photoshop} file, every asset checked by the verifier. Approve it to go on, or say what to change and this pass is redone.</p>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run('pass/approve', { sha256: o.passCandidate?.sha256 })}>Approve and continue</button>
          <GateFeedback
            src={`/api/production/jobs/${job.id}/preview?v=${o.passCandidate.sha256.slice(0, 12)}`} alt={`${passInfo(o.passCandidate.pass).label} preview`}
            assets={o.registry.map((a) => ({ id: a.id, name: a.name }))} onSend={(body) => run('pass/reject', body)}
          />
        </section>
      )}

      {o.concept.locked && !finished && (
        <LiveStudio jobId={job.id} o={o} busy={busy} act={(action, body) => run(action, body)} skill={job.skills.find((s) => s.name !== ORCHESTRATION_SKILL)?.name ?? null} />
      )}

      <CutWarnings warnings={o.cutWarnings} />
      {!finished && <JobSettingsPanel settings={o.settings} onSave={(settings) => run('settings', { settings })} />}

      {o.state === 'HUMAN_INTERVENTION_REQUIRED' && !o.question && (
        <section className="orch-blocker" aria-label="Needs you">
          <p role="alert">{o.blocker}</p>
          <Feedback label="Note for the next attempt (optional)" button="Resume" onSend={(feedback) => run('resume', { feedback })} />
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run('resume', {})}>Resume without a note</button>
          {o.resumeTo === 'STAGE_CORRECTING' && !o.limitPaused && o.concept.locked && (
            // The designer has the final say over the verifier: approve the pass with the open parts and a required note.
            <Feedback label="Why you approve this pass anyway (required)" button="Approve this pass anyway (designer decision)" onSend={(note) => run('pass/override', { note })} />
          )}
        </section>
      )}

      {(o.state === 'FINAL_REVIEW' || o.state === 'DELIVERED') && o.finalCandidate?.files.some((f) => f.name.startsWith('breakdown-')) && (
        <section aria-label="Client breakdown">
          <p className="orch-note">For the client, in order: the sketch, the line art, then the coloured artwork.</p>
          <ol className="orch-assets">
            {['Sketch', 'Line art', 'Colour'].map((label, i) => (
              <li key={label}>
                <a href={`/api/production/jobs/${job.id}/breakdown/${i + 1}?v=${o.finalCandidate?.version.slice(0, 12)}`} download={`${job.id}-${i + 1}-${label.toLowerCase().replace(' ', '-')}.png`}>
                  <img src={`/api/production/jobs/${job.id}/breakdown/${i + 1}?v=${o.finalCandidate?.version.slice(0, 12)}`} alt={`${i + 1}. ${label}`} loading="lazy" />
                </a>
                <span>{i + 1}. {label}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {o.state === 'FINAL_REVIEW' && o.finalCandidate && (
        <section className="orch-review" aria-label="Final review">
          <img className="orch-concept" src={`/api/production/jobs/${job.id}/preview?v=${o.finalCandidate.version.slice(0, 12)}`} alt="Finished artwork preview" />
          <p className="orch-note">Version <code>{o.finalCandidate.version.slice(0, 12)}</code> — files: {o.finalCandidate.files.map((f) => f.name).join(', ')}. Only this exact version is exported.</p>
          <p className="orch-note" aria-label="Structure check">
            {o.structure
              ? <>Structure check of artwork.ai: {o.structure.report.compoundPaths} compound paths, {o.structure.report.clipping} clipping masks, {o.structure.report.groups.length} groups{o.structure.problems.length ? ` — ${o.structure.problems.length} problem(s)` : ' — passed'}.</>
              : <>Structure check: not run (no Illustrator file, or no checker connected).</>}
          </p>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void run('final/approve', { version: o.finalCandidate?.version })}>Approve this version</button>
          <Feedback label="What should change?" button="Send back for correction" onSend={(feedback) => run('final/reject', { feedback })} />
        </section>
      )}

      {error && <p className="field-error" role="alert">{error}</p>}

      {locked && <p className="orch-note">Approved concept: v{locked.version} · <code>{locked.sha256.slice(0, 12)}</code></p>}

      {o.registry.length > 0 && (
        <details className="orch-details" open={!finished}>
          <summary>Assets and stages ({o.registry.length})</summary>
          <div className="orch-table-wrap">
            <table className="orch-table">
              <thead>
                <tr><th scope="col">Asset</th>{STAGES.map((s) => <th key={s} scope="col">{STAGE_LABEL[s]}</th>)}</tr>
              </thead>
              <tbody>
                {o.registry.map((a) => (
                  <tr key={a.id}>
                    <th scope="row">{a.name}<span className="orch-app">{appFor(engine.id, a.app)}</span></th>
                    {STAGES.map((s) => {
                      const st = a.stages[s];
                      if (!st) return <td key={s} className="stage">—</td>;
                      const where = [st.checkpoint ? `checkpoint ${st.checkpoint.file}` : null, ...st.evidence.map((e) => `evidence ${e}`), st.reason, ...st.defects].filter(Boolean).join('\n');
                      return (
                        <td key={s} className={`stage is-${st.status}`} title={where || undefined}>
                          {STAGE_STATUS_LABEL[st.status]}{st.attempt > 0 && <span className="orch-attempt"> · try {st.attempt + 1}</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="orch-evidence" aria-label="Checkpoints and evidence">
            {o.registry.flatMap((a) => STAGES.filter((s) => a.stages[s] && (a.stages[s].checkpoint || a.stages[s].evidence.length || a.stages[s].defects.length)).map((s) => {
              const st = a.stages[s];
              return (
                <li key={`${a.id}-${s}`}>
                  <strong>{a.name} · {STAGE_LABEL[s]}</strong>
                  {st.checkpoint && <> — checkpoint <code>{st.checkpoint.file}</code></>}
                  {st.evidence.map((e) => <span key={e}> — evidence <code>{e}</code></span>)}
                  {st.defects.length > 0 && <> — findings: {st.defects.join('; ')}</>}
                </li>
              );
            }))}
          </ul>
        </details>
      )}

      <details className="orch-details">
        <summary>History ({o.history.length})</summary>
        <ol className="orch-history">
          {o.history.map((t, i) => (
            <li key={i}><time dateTime={new Date(t.at).toISOString()}>{new Date(t.at).toLocaleTimeString()}</time> {STATE_LABEL[t.to]} <span className="orch-actor">({t.actor})</span> — {t.reason}</li>
          ))}
        </ol>
      </details>

      {!finished && (
        <button type="button" className="btn btn-sm orch-cancel" disabled={busy} onClick={() => { if (window.confirm('Cancel this job? The agent is stopped and nothing more is drawn.')) void run('cancel'); }}>Cancel job</button>
      )}
    </div>
  );
}
