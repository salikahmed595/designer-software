import { useCallback, useEffect, useId, useState } from 'react';
import { lineDiff } from '../state/diff';
import { FEEDBACK_STAGES, STAGE_LABEL, type SkillOverviewView } from '../state/feedback';
import { api } from './Produce';

const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const when = (ts: string) => ts.slice(0, 16).replace('T', ' ').replace(/-(\d\d)$/, ':$1');

/**
 * "Request change" on a job in progress or delivered. The server reuses the gate flow: at a gate it sends the work
 * back; while a run is drawing the note waits for the next run; a delivered job goes back to corrections and returns
 * for final review. Optionally the note is also saved as a suggestion for the job's skill.
 */
export function RequestChange({ jobId, skill, send }: { jobId: string; skill: string | null; send: (body: { note: string; stage: string | null; save: boolean }) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [stage, setStage] = useState('');
  const [save, setSave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const id = useId();

  if (!open) {
    return (
      <div className="suggest">
        <button type="button" className="btn btn-sm" onClick={() => { setOpen(true); setSent(false); }}>Request change</button>
        {sent && <span className="muted suggest-saved" role="status">Change request sent.</span>}
      </div>
    );
  }
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await send({ note, stage: stage || null, save });
      setNote('');
      setStage('');
      setSave(false);
      setOpen(false);
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="suggest suggest-open" aria-label={`Request a change to job ${jobId}`} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label htmlFor={`${id}-note`} className="suggest-label">What should change?</label>
      <textarea id={`${id}-note`} className="field" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: make the eyes a little bigger" />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-stage`} className="muted">Change at stage</label>
        <select id={`${id}-stage`} className="field suggest-stage" value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">Wherever it is needed</option>
          {FEEDBACK_STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
        </select>
        {skill && (
          <label className="muted suggest-check">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Save as suggestion for {skill}
          </label>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>Send change request</button>
        <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {error && <p className="job-message is-failed" role="alert">{error}</p>}
    </form>
  );
}

/**
 * A suggestion for one skill (job cards and the Skills screen). It is only saved to production/feedback; it changes
 * nothing until the owner runs "Improve this skill" and approves the result.
 */
export function SuggestionBox({ skill, jobId, onSaved }: { skill: string; jobId?: string; onSaved?: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [stage, setStage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const id = useId();

  if (!open) {
    return (
      <div className="suggest">
        <button type="button" className="btn btn-sm" onClick={() => { setOpen(true); setSaved(false); }}>Suggest an improvement</button>
        {saved && <span className="muted suggest-saved" role="status">Saved for {skill}. It is used when you improve the skill.</span>}
      </div>
    );
  }
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await post('feedback', { skill, note, ...(stage ? { stage } : {}), ...(jobId ? { jobId } : {}), source: 'suggestion' });
      setNote('');
      setStage('');
      setOpen(false);
      setSaved(true);
      onSaved?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="suggest suggest-open" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label htmlFor={`${id}-note`} className="suggest-label">Suggestion for {skill}</label>
      <textarea id={`${id}-note`} className="field" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What should this skill do better next time?" />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-stage`} className="muted">Stage</label>
        <select id={`${id}-stage`} className="field suggest-stage" value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="">Any stage</option>
          {FEEDBACK_STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
        </select>
        <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>Save suggestion</button>
        <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {error && <p className="job-message is-failed" role="alert">{error}</p>}
    </form>
  );
}

/** Skills screen: a skill's feedback, "Improve this skill" (a drafted proposal shown as a diff), approve/reject, and rollback. */
export function SkillImprove({ installed }: { installed: string[] }) {
  const [skill, setSkill] = useState('');
  const [view, setView] = useState<SkillOverviewView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async (name: string) => {
    if (!name) return setView(null);
    try {
      setView(await api<SkillOverviewView>(`skills/${name}/feedback`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    setError(null);
    setNote(null);
    void load(skill);
  }, [skill, load]);

  const run = async (key: string, work: () => Promise<unknown>, done: string | null) => {
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      await work();
      if (done) setNote(done);
      await load(skill);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const open = view?.feedback.filter((f) => !f.resolvedBy) ?? [];
  const p = view?.proposal ?? null;
  return (
    <section aria-label="Improve a skill" className="glass panel improve-panel">
      <h2 className="skills-h2">Improve a skill from designer feedback</h2>
      <p className="muted">
        Suggestions from jobs, from here and from rejected gates collect per skill. “Improve this skill” asks Claude (read-only) to turn them into
        short lessons; you see the exact change and nothing is written until you approve. Every approved change can be rolled back.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="improve-skill" className="muted">Skill to improve</label>
        <select id="improve-skill" className="field skill-select" value={skill} onChange={(e) => setSkill(e.target.value)}>
          <option value="">Pick a skill…</option>
          {installed.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>

      {view && (
        <>
          <SuggestionBox skill={view.skill} onSaved={() => void load(view.skill)} />
          {view.feedback.length > 0 ? (
            <ul aria-label={`Suggestions for ${view.skill}`} className="feedback-list">
              {view.feedback.map((f) => (
                <li key={f.id} className={f.resolvedBy ? 'is-resolved' : ''}>
                  <span>{f.note}</span>
                  <span className="muted feedback-meta">
                    {f.source === 'gate' ? 'gate note' : f.source === 'change' ? 'change request' : 'suggestion'}
                    {f.stage && ` · ${STAGE_LABEL[f.stage as keyof typeof STAGE_LABEL] ?? f.stage}`}
                    {f.jobId && ` · job ${f.jobId}`}
                    {f.resolvedBy && ' · answered'}
                  </span>
                </li>
              ))}
            </ul>
          ) : <p className="muted">No suggestions for {view.skill} yet.</p>}

          {!p && (
            <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void run('improve', () => post(`skills/${view.skill}/improve`, {}), null)}>
              {busy === 'improve' ? 'Claude is drafting…' : `Improve this skill${open.length ? ` (${open.length} open)` : ''}`}
            </button>
          )}

          {p && (
            <section aria-label="Proposed change" className="proposal">
              <p><strong>Proposed change to {p.file}</strong>{p.reason && <> — {p.reason}</>}</p>
              {p.dropped > 0 && <p className="muted">To stay under the size cap, the {p.dropped} oldest lesson{p.dropped === 1 ? ' is' : 's are'} dropped.</p>}
              <div className="diff" aria-label="Before and after">
                {lineDiff(p.before, p.after).filter((l, _i, all) => l.op !== 'same' || all.length < 40).map((l, i) => (
                  <div key={i} data-op={l.op} className={`diff-line is-${l.op}`}>
                    <span aria-hidden className="diff-mark">{l.op === 'add' ? '+' : l.op === 'del' ? '−' : ' '}</span>
                    <span>{l.text}</span>
                  </div>
                ))}
              </div>
              <p className="muted">Nothing is written until you approve. The current version is saved first, so you can roll it back.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => void run('approve', () => post(`proposals/${p.id}/approve`, {}), 'Applied. The old version is saved below.')}>Approve</button>
                <button type="button" className="btn" disabled={busy !== null} onClick={() => void run('reject', () => post(`proposals/${p.id}/reject`, {}), 'Rejected. Nothing was changed.')}>Reject</button>
              </div>
            </section>
          )}

          {view.history.length > 0 && (
            <>
              <h3 className="improve-h3">Earlier versions</h3>
              <ul aria-label="Earlier versions" className="history-list">
                {view.history.map((h) => (
                  <li key={h.ts}>
                    <span>{when(h.ts)} · {h.file}{h.reason && ` · ${h.reason}`}</span>
                    <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => void run(`rb-${h.ts}`, () => post(`skills/${view.skill}/rollback`, { ts: h.ts }), `Rolled back ${h.file} to ${when(h.ts)}.`)}>
                      Roll back
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {note && <p className="muted" role="status">{note}</p>}
      {error && <p className="job-message is-failed" role="alert">{error}</p>}
    </section>
  );
}
