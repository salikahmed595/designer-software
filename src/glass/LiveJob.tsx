/**
 * Live studio of one orchestrated job (slice C): the drawing app's window as it is now, what the agent is doing,
 * Pause / Stop, "Tell the agent", the agent's question, the end-goal card, the checkpoint timeline and redo one part.
 * Everything shown comes from the server (the agent's own output, the job record, the files on disk).
 */
import { useCallback, useEffect, useId, useState } from 'react';
import { STAGES, STAGE_LABEL, type Orchestration, type Stage } from '../state/orchestration';
import { MAX_QUESTIONS_PER_PASS, type CheckpointRef, type GoalCard, type Guidance, type LiveState } from '../state/studio-live';
import { RunMapPanel } from './RunMap';

export type LiveAction = 'pause' | 'guide' | 'answer' | 'goal' | 'rewind' | 'redo' | 'cancel' | 'breakpoints' | 'lock';
type Run = (action: LiveAction, body?: Record<string, unknown>) => Promise<void>;

interface CaptureStatus { state: 'starting' | 'ok' | 'minimized' | 'not-open' | 'error'; app: string | null; title: string | null; at: number; error?: string }
export interface LiveView { app: string; live: LiveState | null; capture: CaptureStatus | null; checkpoints: CheckpointRef[] }

const RUNNING = new Set(['PRODUCTION', 'STAGE_VERIFYING', 'STAGE_CORRECTING', 'ASSEMBLY', 'FINAL_QA', 'EXPORTING']);
const POLL_MS = 1500;

const GUIDANCE_LABEL: Record<Guidance['status'], string> = {
  sent: 'Sent — waiting for the agent to read it',
  read: 'Read by the agent',
  answered: 'Read and answered',
  queued: 'Waiting for the next run',
};

const lines = (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean);

function CaptureNote({ c, app }: { c: CaptureStatus | null; app: string }) {
  if (!c || c.state === 'starting') return <p className="orch-note">Connecting to the {app} window…</p>;
  if (c.state === 'minimized') return <p className="orch-note" role="status">{app} is minimized, so the live view is paused. Restore the window to see it again.</p>;
  if (c.state === 'not-open') return <p className="orch-note" role="status">{app} is not open on this PC, so there is nothing to show.</p>;
  if (c.state === 'error') return <p className="orch-note" role="status">The live view could not read the {app} window{c.error ? `: ${c.error}` : ''}.</p>;
  return null;
}

function GoalList({ title, items }: { title: string; items: string[] }) {
  return <div><strong>{title}</strong>{items.length ? <ul>{items.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="orch-note">—</p>}</div>;
}

function GoalEditor({ goal, run, busy }: { goal: GoalCard; run: Run; busy: boolean }) {
  const uid = useId();
  const [edit, setEdit] = useState(false);
  const [have, setHave] = useState(goal.mustHave.join('\n'));
  const [avoid, setAvoid] = useState(goal.mustAvoid.join('\n'));
  const [locks, setLocks] = useState(goal.locks.join('\n'));
  return (
    <section className="live-goal" aria-label="End goal">
      <h4 className="orch-gate">End goal</h4>
      <p className="orch-note">The agent reads this card first on every run. Edits apply from the next stage. The job's rules (native tools, no clipping masks, no AI image generation) still win.</p>
      {!edit ? (
        <>
          <GoalList title="Must have" items={goal.mustHave} />
          <GoalList title="Must avoid" items={goal.mustAvoid} />
          <GoalList title="Locked (do not change)" items={goal.locks} />
          {goal.answers.length > 0 && <div><strong>Your answers</strong><ul>{goal.answers.map((a) => <li key={a.question}>{a.question} → {a.answer}</li>)}</ul></div>}
          <button type="button" className="btn btn-sm" onClick={() => setEdit(true)}>Edit the goal</button>
        </>
      ) : (
        <form onSubmit={(e) => {
          e.preventDefault();
          void run('goal', { goal: { mustHave: lines(have), mustAvoid: lines(avoid), locks: lines(locks), answers: goal.answers } }).then(() => setEdit(false));
        }}>
          <label className="orch-label" htmlFor={`${uid}-goal-have`}>Must have (one per line)</label>
          <textarea id={`${uid}-goal-have`} className="field" rows={3} value={have} onChange={(e) => setHave(e.target.value)} />
          <label className="orch-label" htmlFor={`${uid}-goal-avoid`}>Must avoid (one per line)</label>
          <textarea id={`${uid}-goal-avoid`} className="field" rows={3} value={avoid} onChange={(e) => setAvoid(e.target.value)} />
          <label className="orch-label" htmlFor={`${uid}-goal-locks`}>Locked — do not change (one per line)</label>
          <textarea id={`${uid}-goal-locks`} className="field" rows={2} value={locks} onChange={(e) => setLocks(e.target.value)} />
          <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>Save the goal</button>
          <button type="button" className="btn btn-sm" onClick={() => setEdit(false)}>Cancel</button>
        </form>
      )}
    </section>
  );
}

function QuestionPanel({ o, run, busy, skill }: { o: Orchestration; run: Run; busy: boolean; skill: string | null }) {
  const uid = useId();
  const q = o.question!;
  const [text, setText] = useState('');
  const [save, setSave] = useState(false);
  const send = (answer: string) => run('answer', { answer, saveForSkill: save });
  return (
    <section className="live-question" aria-label="The agent asks">
      <h4 className="orch-gate">The agent asks <span className="orch-note">(question {o.questionsThisPass ?? 1} of {MAX_QUESTIONS_PER_PASS} this pass)</span></h4>
      <p role="alert"><strong>{q.question}</strong>{q.asset && <> — {q.asset}</>}</p>
      {q.why && <p className="orch-note">Why: {q.why}</p>}
      <div className="live-options">
        {q.options.map((opt) => <button key={opt} type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void send(opt)}>{opt}</button>)}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim()) void send(text.trim()); }}>
        <label className="orch-label" htmlFor={`${uid}-q-free`}>Or answer in your own words</label>
        <input id={`${uid}-q-free`} className="field" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn btn-sm" disabled={busy || !text.trim()}>Answer</button>
      </form>
      {skill && (
        <label className="live-check"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Save as a suggestion for {skill}</label>
      )}
      <p className="orch-note">Your answer is saved on the end-goal card, so the agent never asks it again. The run continues in the same session.</p>
    </section>
  );
}

export function LiveStudio({ jobId, o, act, busy, skill }: { jobId: string; o: Orchestration; act: Run; busy: boolean; skill: string | null }) {
  const uid = useId();
  const [view, setView] = useState<LiveView | null>(null);
  const [tick, setTick] = useState(0);
  const [guide, setGuide] = useState('');
  const [rewindNote, setRewindNote] = useState('');
  const [redo, setRedo] = useState<{ asset: string; stage: Stage; note: string }>({ asset: o.registry[0]?.id ?? '', stage: 'line_art', note: '' });
  const running = RUNNING.has(o.state);
  const canRewind = ['PASS_REVIEW', 'FINAL_REVIEW', 'DELIVERED'].includes(o.state) || (o.state === 'HUMAN_INTERVENTION_REQUIRED' && o.resumeTo === 'STAGE_CORRECTING');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/production/jobs/${jobId}/live`);
      if (res.ok) {
        const v = (await res.json()) as Partial<LiveView> | null;
        if (!v || typeof v.app !== 'string') return;
        setView({ app: v.app, live: v.live ?? null, capture: v.capture ?? null, checkpoints: Array.isArray(v.checkpoints) ? v.checkpoints : [] });
        setTick((t) => t + 1);
      }
    } catch {
      /* the next poll tries again */
    }
  }, [jobId]);

  useEffect(() => {
    void load();
    if (!running) return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load, running, o.state]);

  const run: Run = async (action, body) => {
    await act(action, body);
    await load();
  };
  const app = view?.app ?? 'the drawing app';
  const live = view?.live;
  const now = o.registry.flatMap((a) => {
    const s = STAGES.find((x) => ['executing', 'correcting'].includes(a.stages[x]?.status));
    return s ? [`${a.name}: ${STAGE_LABEL[s]}`] : [];
  });

  return (
    <section className="live" aria-label="Live studio">
      <h4 className="orch-gate">Live — {app}</h4>
      {view?.capture?.state === 'ok'
        ? <img className="live-frame" src={`/api/production/jobs/${jobId}/live.jpg?t=${tick}`} alt={`${app} window, live`} />
        : <CaptureNote c={view?.capture ?? null} app={app} />}
      <p className="orch-note">You can also work in the real {app} window yourself; the agent sees your changes on its next step.</p>
      <p className="orch-state">{running ? 'Drawing now' : 'Not drawing'} · pass <strong>{o.pass ?? 'comp'}</strong>{now.map((t) => <span key={t}> · {t}</span>)}</p>
      {live && live.actions.length > 0 && (
        <ol className="live-actions" aria-label="What the agent did last">
          {live.actions.map((a, i) => <li key={`${a.at}-${i}`}><time dateTime={new Date(a.at).toISOString()}>{new Date(a.at).toLocaleTimeString()}</time> {a.text}</li>)}
        </ol>
      )}
      <RunMapPanel map={live?.runMap} names={Object.fromEntries(o.registry.map((a) => [a.id, a.name]))} breakpoints={o.breakpoints ?? []} run={run} busy={busy} at={Date.now()} />
      {running && (
        <div className="live-controls">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run('pause')}>Pause</button>
          <button type="button" className="btn btn-sm orch-cancel" disabled={busy} onClick={() => { if (window.confirm('Stop this job? The agent and everything it started are stopped.')) void run('cancel'); }}>Stop</button>
        </div>
      )}

      <form className="live-guide" onSubmit={(e) => { e.preventDefault(); if (guide.trim().length >= 3) void run('guide', { text: guide.trim() }).then(() => setGuide('')); }}>
        <label className="orch-label" htmlFor={`${uid}-live-guide`}>Tell the agent</label>
        <textarea id={`${uid}-live-guide`} className="field" rows={2} maxLength={1000} value={guide} onChange={(e) => setGuide(e.target.value)} placeholder="e.g. Make the eyes a little bigger on the fox" />
        <button type="submit" className="btn btn-sm" disabled={busy || guide.trim().length < 3}>Send</button>
        <p className="orch-note">{running ? 'It goes into the running session; the agent reads it after its current step.' : 'Nothing is drawing, so it is used on the next run.'}</p>
      </form>
      {live && live.guidance.length > 0 && (
        <ul className="live-guidance" aria-label="Your messages">
          {live.guidance.map((g) => (
            <li key={g.id}>“{g.text}” — <strong>{GUIDANCE_LABEL[g.status]}</strong>{g.reply && <> · the agent: {g.reply}</>}</li>
          ))}
        </ul>
      )}

      {o.question && <QuestionPanel o={o} run={run} busy={busy} skill={skill} />}
      {o.goal && <GoalEditor key={JSON.stringify(o.goal)} goal={o.goal} run={run} busy={busy} />}

      <details className="orch-details">
        <summary>Rewind ({view?.checkpoints.length ?? 0} checkpoints)</summary>
        {!canRewind && <p className="orch-note">Pause, or wait for the next gate, to rewind.</p>}
        <label className="orch-label" htmlFor={`${uid}-rewind-note`}>What went wrong after this point? (optional)</label>
        <input id={`${uid}-rewind-note`} className="field" maxLength={500} value={rewindNote} onChange={(e) => setRewindNote(e.target.value)} />
        <ol className="live-timeline" aria-label="Checkpoints">
          {(view?.checkpoints ?? []).map((c) => (
            <li key={c.file}>
              <strong>{o.registry.find((a) => a.id === c.asset)?.name ?? c.asset} · {STAGE_LABEL[c.stage]}</strong> · run {c.run} · <code>{c.file.split('/').pop()}</code>{' '}
              <button type="button" className="btn btn-sm" disabled={busy || !canRewind} onClick={() => void run('rewind', { checkpoint: c, note: rewindNote })}>Restore and redo from here</button>
            </li>
          ))}
        </ol>
      </details>

      <details className="orch-details">
        <summary>Redo one part</summary>
        <form className="live-redo" onSubmit={(e) => { e.preventDefault(); void run('redo', redo).then(() => setRedo({ ...redo, note: '' })); }}>
          <label className="orch-label" htmlFor={`${uid}-redo-asset`}>Asset</label>
          <select id={`${uid}-redo-asset`} className="field" value={redo.asset} onChange={(e) => setRedo({ ...redo, asset: e.target.value })}>
            {o.registry.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <label className="orch-label" htmlFor={`${uid}-redo-stage`}>Stage</label>
          <select id={`${uid}-redo-stage`} className="field" value={redo.stage} onChange={(e) => setRedo({ ...redo, stage: e.target.value as Stage })}>
            {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
          </select>
          <label className="orch-label" htmlFor={`${uid}-redo-note`}>What to change</label>
          <textarea id={`${uid}-redo-note`} className="field" rows={2} maxLength={1000} value={redo.note} onChange={(e) => setRedo({ ...redo, note: e.target.value })} />
          <button type="submit" className="btn btn-sm" disabled={busy || !canRewind || redo.note.trim().length < 3}>Redo this part</button>
          <p className="orch-note">Only this asset and stage are redone; every other asset stays locked.</p>
        </form>
      </details>
    </section>
  );
}
