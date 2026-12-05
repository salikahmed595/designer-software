import { useCallback, useEffect, useId, useState } from 'react';
import { clientMessage, fieldsToText, textToFields, type BriefPresets, type BriefQuestion } from '../state/brief-refine';
import { MAX_ANSWER, refineStatus, type FlowAction, type FlowState } from '../state/flow';
import { api } from './Produce';
import { CharacterCard } from './CharacterCard';
import { cardNeeded, hasConfirmedCard } from '../state/traits';

const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** The brief checklists (production/brief-presets.json); null until loaded. A failed load is treated as "refine is optional". */
export function useBriefPresets() {
  const [presets, setPresets] = useState<BriefPresets | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ presets?: BriefPresets; error?: string | null }>('brief-presets').then(
      (r) => {
        if (!alive) return;
        if (r.presets && Array.isArray(r.presets.presets)) setPresets(r.presets);
        setError(r.error ?? null);
      },
      () => alive && setError('The brief checklists could not be loaded.'),
    );
    return () => {
      alive = false;
    };
  }, []);
  const save = useCallback(async (next: BriefPresets) => {
    const r = await post<{ presets: BriefPresets }>('brief-presets', { presets: next });
    setPresets(r.presets);
    setError(null);
  }, []);
  return { presets, error, save };
}

interface RefineProps {
  state: FlowState;
  dispatch: (a: FlowAction) => void;
  /** the job request as it would be sent now (the server checks it like a plan request) */
  request: () => Record<string, unknown>;
  busy: boolean;
  setBusy: (b: boolean) => void;
  /** "Plan without refining" (only while refining is required) */
  onSkip: (() => void) | null;
  error: string | null;
  setError: (e: string | null) => void;
}

/** Analyse the brief now (also called by the main button when "Always refine" is on). */
export async function analyseBrief(request: Record<string, unknown>, dispatch: (a: FlowAction) => void) {
  const r = await post<{ understood: string; questions: BriefQuestion[] }>('brief/analyse', request);
  dispatch({ type: 'refineQuestions', understood: r.understood, questions: r.questions });
}

/**
 * The brief refiner on the brief step: Claude reads the client's brief and references and asks only what is unclear;
 * the designer answers (or leaves it to the assumption), Claude writes the brief with every detail tagged by source,
 * the designer edits it and clicks "Use this brief". The client's own brief is never changed.
 */
export function RefinePanel({ state, dispatch, request, busy, setBusy, onSkip, error, setError }: RefineProps) {
  const r = state.refine;
  const status = refineStatus(state);
  const [warn, setWarn] = useState(false);
  const [copied, setCopied] = useState(false);
  const titleId = useId();
  // E3: a character or emote brief is used only after the designer confirmed the character card
  const { presets } = useBriefPresets();
  const needsCard = presets !== null && cardNeeded(state.brief.templateId, presets);
  const cardMissing = needsCard && !!r?.refined && !hasConfirmedCard(r.refined);

  const run = async (what: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await what();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Claude could not read the brief. The original brief is kept; try again.');
    } finally {
      setBusy(false);
    }
  };
  const analyse = () => run(() => analyseBrief(request(), dispatch));
  const write = (force: boolean) => {
    if (!r) return;
    if (!force && status.unansweredBlocking.length > 0) return setWarn(true);
    setWarn(false);
    void run(async () => {
      const w = await post<{ text: string }>('brief/write', { ...request(), refine: { understood: r.understood, questions: r.questions, answers: r.answers, skipped: r.skipped } });
      dispatch({ type: 'refineWritten', text: w.text });
    });
  };
  const copy = async () => {
    if (!r) return;
    try {
      await navigator.clipboard.writeText(clientMessage(r.questions));
      setCopied(true);
    } catch {
      setError('The questions could not be copied. Select them and copy by hand.');
    }
  };

  return (
    <section className="glass panel refine-panel" aria-labelledby={titleId}>
      <p className="step-title" id={titleId}>Refine the brief with Claude <span className="optional">(reads it and asks only what is unclear)</span></p>
      {error && <p role="alert" className="field-error">{error}</p>}
      {!r && (
        <div className="refine-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void analyse()}>Refine brief</button>
          {onSkip && <button type="button" className="btn" disabled={busy} onClick={onSkip}>Plan without refining</button>}
        </div>
      )}
      {r && (
        <>
          {status.outdated && <p className="field-error" role="status">The brief changed since Claude read it. Your answers are kept: refine again or write the brief again.</p>}
          <section className="refine-questions" aria-label="Clarifying questions">
            <p className="muted"><strong>Claude understood:</strong> {r.understood}</p>
            {r.questions.length === 0 && <p>No questions: the brief already answers everything on the checklist.</p>}
            <ol className="refine-list">
              {r.questions.map((q) => <Question key={q.id} q={q} answer={r.answers[q.id] ?? ''} skipped={r.skipped.includes(q.id)} dispatch={dispatch} />)}
            </ol>
            {warn && status.unansweredBlocking.length > 0 && (
              <div role="alert" className="field-error">
                {status.unansweredBlocking.length} blocking question{status.unansweredBlocking.length > 1 ? 's are' : ' is'} not answered. Claude will use the assumptions and tag them [ASSUMED].
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => write(true)}>Continue with assumptions</button>
              </div>
            )}
            <div className="refine-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => write(false)}>{r.refined ? 'Write the brief again' : 'Write the brief'}</button>
              {r.questions.some((q) => q.blocking) && <button type="button" className="btn" onClick={() => void copy()}>Copy questions for the client</button>}
              {copied && <span className="muted" role="status">Copied.</span>}
              <button type="button" className="btn" disabled={busy} onClick={() => void analyse()}>Ask again</button>
              {onSkip && <button type="button" className="btn" disabled={busy} onClick={onSkip}>Plan without refining</button>}
            </div>
          </section>
          {r.refined !== null && (
            <div className="refine-result">
              <label htmlFor={`${titleId}-refined`} className="step-title">Refined brief <span className="optional">(edit anything; [ASSUMED] means the client did not say)</span></label>
              <textarea id={`${titleId}-refined`} className="field refine-text" rows={12} value={r.refined} onChange={(e) => dispatch({ type: 'editRefined', text: e.target.value })} />
              {needsCard && <CharacterCard refined={r.refined} request={request} busy={busy} onConfirm={(text) => dispatch({ type: 'editRefined', text })} />}
              {cardMissing && <p className="muted" role="status">Confirm the character card before using this brief: the plan is made from it.</p>}
              <div className="refine-actions">
                {status.refinedForJob
                  ? <span className="muted" role="status">Using this brief. The client’s original is kept with the job.</span>
                  : <button type="button" className="btn btn-primary" disabled={busy || status.outdated || !r.refined.trim() || cardMissing} onClick={() => dispatch({ type: 'useRefined' })}>Use this brief</button>}
                <button type="button" className="btn" disabled={busy} onClick={() => dispatch({ type: 'discardRefine' })}>Discard</button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Question({ q, answer, skipped, dispatch }: { q: BriefQuestion; answer: string; skipped: boolean; dispatch: (a: FlowAction) => void }) {
  const id = useId();
  return (
    <li className={`refine-q ${q.blocking ? 'is-blocking' : ''}`}>
      <p className="refine-q-text">{q.question} {q.blocking ? <span className="badge">Needed</span> : <span className="badge is-quiet">Nice to know</span>}</p>
      {q.why && <p className="muted refine-why">{q.why}</p>}
      <div className="refine-suggestions" role="group" aria-label={`Suggested answers to: ${q.question}`}>
        {q.suggestions.map((s) => (
          <button key={s} type="button" className={`chip ${answer === s ? 'is-on' : ''}`} aria-pressed={answer === s} onClick={() => dispatch({ type: 'setAnswer', id: q.id, text: s })}>{s}</button>
        ))}
      </div>
      <label htmlFor={id} className="sr-only">Your answer to: {q.question}</label>
      <input id={id} className="field" maxLength={MAX_ANSWER} placeholder="Or type the answer" value={answer} onChange={(e) => dispatch({ type: 'setAnswer', id: q.id, text: e.target.value })} />
      <button type="button" className={`btn btn-sm ${skipped ? 'is-on' : ''}`} aria-pressed={skipped} onClick={() => dispatch({ type: 'skipQuestion', id: q.id })}>
        Skip: use “{q.assumption}”
      </button>
    </li>
  );
}

/** Skills screen: the "always refine" switch and each category's checklist ("Label — hint", one per line). */
export function BriefChecklists() {
  const { presets, error, save } = useBriefPresets();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const titleId = useId();
  if (!presets) return null;
  const store = async (next: BriefPresets, done: string) => {
    setFail(null);
    setMsg(null);
    try {
      await save(next);
      setMsg(done);
    } catch (e) {
      setFail(e instanceof Error ? e.message : 'The checklists could not be saved.');
    }
  };
  return (
    <section className="glass panel brief-checklists" aria-labelledby={titleId}>
      <h2 id={titleId} className="skills-h2">Brief checklists</h2>
      <p className="muted">What a good brief must answer, per kind of artwork. Claude asks the client’s missing answers from these.</p>
      {error && <p className="field-error">{error}</p>}
      <label className="refine-toggle">
        <input type="checkbox" checked={presets.alwaysRefine} onChange={(e) => void store({ ...presets, alwaysRefine: e.target.checked }, e.target.checked ? 'Claude refines every brief before planning.' : 'Refining is optional now.')} />
        {' '}Always refine before planning
      </label>
      {presets.presets.map((p) => {
        const text = drafts[p.id] ?? fieldsToText(p.fields);
        const fid = `${titleId}-${p.id}`;
        return (
          <details key={p.id} className="brief-checklist">
            <summary>{p.label} <span className="muted">({p.fields.length} fields)</span></summary>
            <label htmlFor={fid} className="sr-only">Fields for {p.label}</label>
            <textarea id={fid} className="field" rows={Math.min(14, p.fields.length + 2)} value={text} onChange={(e) => setDrafts({ ...drafts, [p.id]: e.target.value })} />
            <p className="muted">One field per line: <code>Label — what it should say</code>.</p>
            <button
              type="button"
              className="btn btn-sm"
              aria-label={`Save ${p.label}`}
              onClick={() => void store({ ...presets, presets: presets.presets.map((x) => (x.id === p.id ? { ...x, fields: textToFields(text, p.fields) } : x)) }, `${p.label}: saved.`).then(() => setDrafts(({ [p.id]: _d, ...rest }) => rest))}
            >Save</button>
          </details>
        );
      })}
      {msg && <p className="muted" role="status">{msg}</p>}
      {fail && <p className="field-error" role="alert">{fail}</p>}
    </section>
  );
}
