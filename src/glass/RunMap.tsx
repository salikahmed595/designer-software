/**
 * E6 run map in the live studio: the agent's step list for this pass with "now", the next stop and a rough time range;
 * "stop after this part" toggles; the steps not started yet can be changed (sent as "Tell the agent"); a "plan drifted"
 * warning; and the agent's unsure flags as pins (hints only, they never stop the run).
 */
import { useId, useState } from 'react';
import { STAGE_LABEL, type Stage } from '../state/orchestration';
import { editRemainingSteps, runMapSummary, stepKey, type RunMap, type RunStep } from '../state/studio-live';

type Run = (action: 'breakpoints' | 'guide', body: Record<string, unknown>) => Promise<void>;
interface Props {
  map: RunMap | undefined;
  /** part names by asset id */
  names: Record<string, string>;
  breakpoints: string[];
  run: Run;
  busy: boolean;
  /** the time now (ms) */
  at: number;
}

const stageName = (s: string) => STAGE_LABEL[s as Stage] ?? s;
const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
const STATUS: Record<RunStep['status'], string> = { done: 'Done', now: 'Now', planned: 'Not started' };

export function RunMapPanel({ map, names, breakpoints, run, busy, at }: Props) {
  const uid = useId();
  const part = (s: { asset: string; stage: string }) => `${names[s.asset] ?? s.asset} · ${stageName(s.stage)}`;
  const [draft, setDraft] = useState<Array<{ asset: string; stage: string; label: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!map || map.steps.length === 0) {
    return (
      <section className="live-runmap" aria-label="Run map">
        <h4 className="orch-gate">Run map</h4>
        {map?.drift && <p className="orch-warn" role="alert">{map.drift}</p>}
        <p className="orch-note">The agent has not posted its step plan for this pass yet.</p>
      </section>
    );
  }
  const sum = runMapSummary(map, breakpoints, at);
  const open = map.steps.filter((s) => s.status === 'planned');
  const toggle = (s: RunStep) => {
    const k = stepKey(s.asset, s.stage);
    void run('breakpoints', { breakpoints: breakpoints.includes(k) ? breakpoints.filter((x) => x !== k) : [...breakpoints, k] });
  };
  // the edit starts from the steps not started yet; nothing is sent until the designer presses Send
  const rows = draft ?? open.map((s) => ({ asset: s.asset, stage: s.stage, label: s.label }));
  const change = (f: (x: typeof rows) => typeof rows) => setDraft(f(rows));
  const send = () => {
    const r = editRemainingSteps(map, rows);
    if (!r.ok) return setError(r.error);
    setError(null);
    void run('guide', { text: r.text }).then(() => setDraft(null));
  };
  const move = (i: number, d: -1 | 1) => change((x) => {
    if (i + d < 0 || i + d >= x.length) return x;
    const y = [...x];
    [y[i], y[i + d]] = [y[i + d], y[i]];
    return y;
  });

  return (
    <section className="live-runmap" aria-label="Run map">
      <h4 className="orch-gate">Run map</h4>
      {map.drift && <p className="orch-warn" role="alert">{map.drift} You can pause, or tell the agent to post its plan again.</p>}
      <p className="orch-state">
        {sum.now ? <>Now: step {sum.now.n} of {sum.now.total} · <strong>{part(sum.now)}</strong></> : 'Now: between steps'}
      </p>
      <p className="orch-note">
        Next stop: {!sum.nextStop ? 'none (every step is done)' : sum.nextStop.kind === 'breakpoint'
          ? <>your stop after step {sum.nextStop.step.n} ({part(sum.nextStop.step)})</>
          : <>the gate at the end of this pass, after step {sum.nextStop.step.n}</>}
      </p>
      <p className="orch-note">
        {sum.estimate
          ? `About ${minutes(sum.estimate.minMs) === minutes(sum.estimate.maxMs) ? minutes(sum.estimate.minMs) : `${minutes(sum.estimate.minMs)}–${minutes(sum.estimate.maxMs)}`} min left (estimate from how long the finished steps took)`
          : 'Time left: not enough steps finished yet to estimate.'}
      </p>
      <ol className="live-steps" aria-label="Steps of this pass">
        {map.steps.map((s) => (
          <li key={s.n} className={`live-step live-step-${s.status}`}>
            <strong>{STATUS[s.status]}</strong> · {s.n}/{s.total} · {part(s)} — {s.label}
            {s.summary && <> · {s.summary}</>}
            {s.status !== 'done' && (
              <label className="live-check">
                <input type="checkbox" disabled={busy} checked={breakpoints.includes(stepKey(s.asset, s.stage))} onChange={() => toggle(s)} aria-label={`Stop after step ${s.n} (${part(s)})`} /> Stop after this part
              </label>
            )}
          </li>
        ))}
      </ol>
      <p className="orch-note">A stop parks the job after that part with its checkpoint saved. Only you continue it.</p>

      {map.flags.length > 0 && (
        <ul className="live-pins" aria-label="The agent is unsure about">
          {[...map.flags].reverse().map((f, i) => (
            <li key={`${f.at}-${i}`} className="live-pin">
              <span className="live-pin-mark" aria-hidden="true">●</span> <strong>{f.asset ? names[f.asset] ?? f.asset : 'Whole artwork'}</strong>
              {f.step !== null && <> (step {f.step})</>}: {f.worry} <span className="orch-note">({f.confidence === 'low' ? 'low' : 'medium'} confidence)</span>
            </li>
          ))}
        </ul>
      )}
      {map.flags.length > 0 && <p className="orch-note">Unsure pins are hints from the agent, not checks. Reply with “Tell the agent” if one matters.</p>}
      {(map.checks ?? []).length > 0 && <ul className="live-pins" aria-label="Part checks by code">{[...map.checks!].reverse().slice(0, 6).map((c, i) => <li key={`${c.at}-${i}`} className={`live-pin${c.status === 'fail' ? ' orch-warn' : ''}`}><strong>{c.status === 'fail' ? 'Check failed' : c.status === 'ok' ? 'Check OK' : 'Not checked'}</strong>: {c.text}</li>)}</ul>}

      {open.length > 0 && (
        <details className="orch-details">
          <summary>Change the steps not started yet</summary>
          <ol className="live-steps-edit">
            {rows.map((d, i) => {
              const n = map.steps.length - open.length + i + 1;
              return (
                <li key={i}>
                  <label className="orch-label" htmlFor={`${uid}-step-${i}`}>Step {n} name ({names[d.asset] ?? d.asset} · {stageName(d.stage)})</label>
                  <input id={`${uid}-step-${i}`} className="field" maxLength={80} value={d.label} onChange={(e) => change((x) => x.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} />
                  <select className="field" value={d.asset} aria-label={`Step ${n} part`} onChange={(e) => change((x) => x.map((y, j) => (j === i ? { ...y, asset: e.target.value } : y)))}>
                    {(map.parts.length ? map.parts : [d.asset]).map((a) => <option key={a} value={a}>{names[a] ?? a}</option>)}
                  </select>
                  {map.stages.length > 1 && (
                    <select className="field" value={d.stage} aria-label={`Step ${n} stage`} onChange={(e) => change((x) => x.map((y, j) => (j === i ? { ...y, stage: e.target.value } : y)))}>
                      {map.stages.map((s) => <option key={s} value={s}>{stageName(s)}</option>)}
                    </select>
                  )}
                  <button type="button" className="btn btn-sm" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move step ${n} up`}>Up</button>
                  <button type="button" className="btn btn-sm" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move step ${n} down`}>Down</button>
                  <button type="button" className="btn btn-sm" onClick={() => change((x) => x.filter((_, j) => j !== i))} aria-label={`Remove step ${n}`}>Remove</button>
                </li>
              );
            })}
          </ol>
          <button type="button" className="btn btn-sm" onClick={() => change((x) => [...x, { asset: map.parts[0] ?? open[0].asset, stage: map.stages[0] ?? open[0].stage, label: '' }])}>Add a step</button>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy || !draft} onClick={send}>Send the new steps to the agent</button>
          {error && <p className="orch-warn" role="alert">{error}</p>}
          <p className="orch-note">Steps already started or done stay as they are. The agent reads this after its current step.</p>
        </details>
      )}
    </section>
  );
}
