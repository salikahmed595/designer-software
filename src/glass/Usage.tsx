import { useCallback, useEffect, useState } from 'react';
import { EFFORTS, MODEL_ALIASES, ROLES, ROLE_LABEL, type Effort, type Models, type UsageSummary, type UsageTotals } from '../state/models';
import { api } from './Produce';

const fmt = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const mins = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);
const context = (t: UsageTotals) => t.input + t.cacheRead + t.cacheWrite;

/**
 * Usage and models (Jobs screen): what each kind of run used, from production/usage.jsonl, and the per-role
 * --model / --effort / --max-turns kept in production/models.json. Print mode reports no quota left, so these
 * numbers are the only measure of what a job costs on the plan.
 */
export function UsagePanel() {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [models, setModels] = useState<Models | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Models | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      setSummary((await api<{ summary: UsageSummary }>('usage')).summary);
      const m = await api<{ models: Models; error: string | null }>('models');
      setModels(m.models);
      setFileError(m.error);
    } catch {
      /* production is offline: the bridge note says so */
    }
  }, []);
  useEffect(() => void load(), [load]);

  const save = async () => {
    if (!draft) return;
    setError(null);
    try {
      const r = await api<{ models: Models; error: string | null }>('models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models: draft }) });
      setModels(r.models);
      setFileError(r.error);
      setDraft(null);
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const change = (role: keyof Models, patch: Partial<Models[keyof Models]>) => setDraft((d) => (d ? { ...d, [role]: { ...d[role], ...patch } } : d));

  return (
    <section aria-label="Usage and models" className="glass usage-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[17px] font-bold">Usage and models</h2>
        <button type="button" className="btn btn-sm" onClick={() => void load()}>Refresh</button>
      </div>
      {summary && (
        <p className="usage-line">
          {summary.runs} runs · {fmt(summary.total.output)} tokens written · {fmt(context(summary.total))} tokens read
          {summary.cacheHitRate !== null && <> · {Math.round(summary.cacheHitRate * 100)}% from cache</>}
          {summary.total.durationMs > 0 && <> · {mins(summary.total.durationMs)} of Claude time</>}
        </p>
      )}
      {summary && summary.runs > 0 && (
        <table aria-label="Usage per role" className="usage-table">
          <thead><tr><th scope="col">Role</th><th scope="col">Runs</th><th scope="col">Read</th><th scope="col">Written</th><th scope="col">Time</th></tr></thead>
          <tbody>
            {ROLES.filter((r) => summary.byRole[r]).map((r) => {
              const t = summary.byRole[r]!;
              return (
                <tr key={r}>
                  <th scope="row">{ROLE_LABEL[r]}</th>
                  <td>{t.runs}{t.failed > 0 && <span className="usage-failed"> · {t.failed} failed</span>}</td>
                  <td>{fmt(context(t))}</td>
                  <td>{fmt(t.output)}</td>
                  <td>{mins(t.durationMs)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {summary && summary.runs === 0 && <p className="usage-line">No runs recorded yet. Each Claude run adds a line to production/usage.jsonl.</p>}

      {fileError && <p className="job-message is-failed">{fileError}</p>}
      {models && !draft && (
        <div className="usage-models">
          <ul className="usage-model-list">
            {ROLES.filter((r) => models[r]).map((r) => <li key={r}><strong>{ROLE_LABEL[r]}</strong>: {models[r].model}, effort {models[r].effort}, up to {models[r].maxTurns} turns</li>)}
          </ul>
          {saved && <p className="usage-line">Saved. The next runs use these models.</p>}
          <button type="button" className="btn btn-sm" onClick={() => { setDraft(structuredClone(models)); setSaved(false); }}>Edit models</button>
        </div>
      )}
      {draft && (
        <form className="usage-models" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          {ROLES.filter((r) => draft[r]).map((r) => (
            <fieldset key={r} className="usage-role">
              <legend>{ROLE_LABEL[r]}</legend>
              <select aria-label={`${ROLE_LABEL[r]} model`} value={draft[r].model} onChange={(e) => change(r, { model: e.target.value })}>
                {[...new Set<string>([...MODEL_ALIASES, draft[r].model])].map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <select aria-label={`${ROLE_LABEL[r]} effort`} value={draft[r].effort} onChange={(e) => change(r, { effort: e.target.value as Effort })}>
                {EFFORTS.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
              <input aria-label={`${ROLE_LABEL[r]} max turns`} type="number" value={Number.isNaN(draft[r].maxTurns) ? '' : draft[r].maxTurns}
                onChange={(e) => change(r, { maxTurns: e.target.value === '' ? Number.NaN : Number(e.target.value) })} />
            </fieldset>
          ))}
          {error && <p role="alert" className="job-message is-failed">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" className="btn btn-sm btn-primary">Save models</button>
            <button type="button" className="btn btn-sm" onClick={() => { setDraft(null); setError(null); }}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
