/**
 * Agent screen (docs/agent-screen-brief.md).
 * - AgentScreen: the panel at /?screen=agent for the agent's monitor. It follows the job that is drawing, shows the
 *   app, the agent's last steps and the live window image, and has a big Pause so the designer can fix things in the
 *   real Photoshop / Illustrator window, then Resume.
 * - AgentScreenSetup (Jobs page): choose the agent's monitor, put Photoshop and Illustrator there, open the panel there.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { focusJob, noticeFor, popupFeatures, type Focus } from '../state/agent-screen';
import type { JobView } from '../state/production';
import { api } from './Produce';

const POLL_MS = 1500;
const post = <T,>(p: string, body: unknown) => api<T>(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

interface Rect { x: number; y: number; w: number; h: number }
interface ScreenInfo { index: number; name: string; primary: boolean; bounds: Rect; work: Rect }
interface ScreensView { screens: ScreenInfo[]; setting: { screen: number | null; layout: 'split' | 'full'; handsOff?: boolean }; layout: { panel: Rect } | null }
interface LiveView { app: string; live: { actions: Array<{ at: number; text: string }> } | null; capture: { state: string } | null }
type PlaceResult = { state: 'placed' | 'not-open' | 'error'; error?: string };

const BADGE_CLASS: Record<Focus['badge'], string> = { drawing: 'agent-badge-drawing', 'needs-you': 'agent-badge-alert', paused: 'agent-badge-alert', idle: 'agent-badge-idle' };

const SHORT = 260;
/** Short enough to read from the other monitor; the full text is on the job page ("Open in Lumora"). */
function whatItNeeds(j: JobView): string {
  const o = j.orchestration!;
  const t = o.question ? `The agent asks: ${o.question.question}` : o.state === 'HUMAN_INTERVENTION_REQUIRED' ? (o.blocker ?? 'The job is waiting for you.') : (j.message ?? 'A gate is waiting for your approval in Lumora.');
  return t.length > SHORT ? `${t.slice(0, SHORT).replace(/\s+\S*$/, '')}… (full text in Lumora)` : t;
}

export function AgentScreen() {
  const uid = useId();
  const [focus, setFocus] = useState<Focus>({ badge: 'idle', job: null, label: 'Connecting to Lumora…' });
  const [view, setView] = useState<LiveView | null>(null);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [alerts, setAlerts] = useState(() => (typeof Notification !== 'undefined' ? Notification.permission : 'denied'));
  const prev = useRef<Focus | null>(null);

  const load = useCallback(async () => {
    try {
      const { jobs } = await api<{ jobs: JobView[] }>('jobs');
      const f = focusJob(jobs);
      const n = noticeFor(prev.current, f);
      // Only a notice, never a window brought to the front: the designer stays in what they are doing.
      if (n && prev.current && typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(n.title, { body: n.body, tag: n.tag });
      prev.current = f;
      setFocus(f);
      setError(null);
      if (f.job) {
        const v = await api<LiveView>(`jobs/${f.job.id}/live`);
        setView(v);
        setTick((t) => t + 1);
      } else setView(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lumora is not answering.');
    }
  }, []);

  useEffect(() => {
    document.title = 'Lumora — Agent screen';
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const act = async (path: string, body: unknown = {}) => {
    if (!focus.job) return;
    setBusy(true);
    try {
      await post(`jobs/${focus.job.id}/${path}`, body);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };

  const j = focus.job;
  const o = j?.orchestration;
  const app = view?.app ?? null;
  const steps = (view?.live?.actions ?? []).slice(-8).reverse();

  return (
    <main className="agent-screen" aria-label="Agent screen">
      <header className="agent-head">
        <p className={`agent-badge ${BADGE_CLASS[focus.badge]}`} role="status" aria-live="polite">{focus.label}</p>
        {j && <h1 className="agent-title">{j.templateTitle ?? j.styleName}</h1>}
        {o && <p className="agent-sub">{app ? `${app} · ` : ''}pass {o.pass ?? 'comp'} · {o.state.replace(/_/g, ' ').toLowerCase()}</p>}
      </header>
      {error && <p role="alert" className="agent-error">{error}</p>}

      {j && (focus.badge === 'needs-you' || focus.badge === 'paused') && <p className="agent-needs" role="alert">{whatItNeeds(j)}</p>}

      {j && focus.badge === 'drawing' && (
        <button type="button" className="agent-big agent-pause" disabled={busy || o?.state !== 'PRODUCTION'} onClick={() => void act('pause')}>
          Pause — I'll fix it
        </button>
      )}
      {j && focus.badge === 'drawing' && o?.state !== 'PRODUCTION' && <p className="agent-hint">Pause works while the agent draws in the app; this step ({o?.state.replace(/_/g, ' ').toLowerCase()}) finishes on its own.</p>}
      {j && focus.badge === 'paused' && (
        <>
          <p className="agent-hint">Fix it in the {app ?? 'drawing app'} window and save, then press Resume. The agent carries on in the same session from your fixed file.</p>
          <button type="button" className="agent-big agent-resume" disabled={busy} onClick={() => void act('resume', note.trim() ? { feedback: note.trim() } : {})}>Resume</button>
        </>
      )}

      {j && (
        <form className="agent-tell" onSubmit={(e) => { e.preventDefault(); if (note.trim().length >= 3 && focus.badge !== 'paused') void act('guide', { text: note.trim() }).then(() => setNote('')); }}>
          <label htmlFor={`${uid}-tell`}>{focus.badge === 'paused' ? 'What you fixed (sent with Resume)' : 'Tell the agent'}</label>
          <input id={`${uid}-tell`} className="field" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Keep the ears as I fixed them" />
          {focus.badge !== 'paused' && <button type="submit" className="btn btn-sm" disabled={busy || note.trim().length < 3}>Send</button>}
        </form>
      )}

      {j && (view?.capture?.state === 'ok'
        ? <img className="agent-frame" src={`/api/production/jobs/${j.id}/live.jpg?t=${tick}`} alt={`${app ?? 'Drawing app'} window, live`} />
        : <p className="agent-hint">{app ? `No live image of ${app} right now (closed or minimized).` : 'Waiting for the agent to open its app.'}</p>)}

      {steps.length > 0 && (
        <section aria-label="The agent's last steps">
          <h2 className="agent-h2">Last steps</h2>
          <ol className="agent-steps">
            {steps.map((s, i) => <li key={`${s.at}-${i}`}><time dateTime={new Date(s.at).toISOString()}>{new Date(s.at).toLocaleTimeString()}</time> {s.text}</li>)}
          </ol>
        </section>
      )}

      {!j && <p className="agent-hint">When a job starts drawing, it shows here. Photoshop and Illustrator on this monitor are the agent's while it draws. If you type or click in them, the agent pauses for you (switch on the Jobs page).</p>}

      <footer className="agent-foot">
        {j && <button type="button" className="btn btn-sm" onClick={() => window.open('/', 'lumora-main')?.focus()}>Open in Lumora</button>}
        {alerts !== 'granted' && typeof Notification !== 'undefined' && (
          <button type="button" className="btn btn-sm" onClick={() => void Notification.requestPermission().then(setAlerts)}>Turn on desktop alerts</button>
        )}
      </footer>
    </main>
  );
}

/** Jobs page: the agent's monitor, putting the Adobe windows there, and opening the panel there. */
export function AgentScreenSetup() {
  const uid = useId();
  const [s, setS] = useState<ScreensView | null>(null);
  const [screen, setScreen] = useState<number | ''>('');
  const [layout, setLayout] = useState<'split' | 'full'>('split');
  const [handsOff, setHandsOff] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const saveHandsOff = async (on: boolean) => {
    if (screen === '') return;
    setHandsOff(on);
    try {
      await post('screens', { screen, layout, handsOff: on });
      setMsg(on ? 'Auto-pause is on.' : 'Auto-pause is off: press Pause yourself before you touch the agent\'s apps.');
    } catch (e) {
      setHandsOff(!on);
      setMsg(e instanceof Error ? e.message : 'The switch was not saved.');
    }
  };

  const load = useCallback(async () => {
    try {
      const v = await api<ScreensView>('screens');
      // An older or odd reply hides the setup instead of breaking the Jobs page.
      if (!Array.isArray(v?.screens) || !v.screens.length || !v.setting) return;
      setS(v);
      const fallback = v.screens.find((x) => !x.primary)?.index ?? v.screens[0]?.index ?? '';
      setScreen(v.setting.screen ?? fallback);
      setLayout(v.setting.layout);
      setHandsOff(v.setting.handsOff !== false);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not read the monitors.');
    }
  }, []);
  useEffect(() => void load(), [load]);

  const place = async () => {
    if (screen === '') return;
    setBusy(true);
    try {
      const r = await post<{ results: Record<string, PlaceResult> }>('screens', { screen, layout, place: true });
      setMsg(Object.entries(r.results).map(([app, x]) => `${app}: ${x.state === 'placed' ? 'placed' : x.state === 'not-open' ? 'not open' : `not moved (${x.error})`}`).join(' · '));
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'The windows were not moved.');
    } finally {
      setBusy(false);
    }
  };

  const open = async () => {
    if (screen === '') return;
    await post('screens', { screen, layout }).catch(() => undefined);
    const v = await api<ScreensView>('screens').catch(() => null);
    window.name = 'lumora-main';
    let features = 'popup,width=420,height=900';
    if (v?.layout) {
      // Windows reports real pixels; the browser places windows in CSS pixels.
      const k = window.devicePixelRatio || 1;
      const p = v.layout.panel;
      features = popupFeatures({ x: Math.round(p.x / k), y: Math.round(p.y / k), w: Math.round(p.w / k), h: Math.round(p.h / k) });
      // Chrome / Edge only place a window on another monitor after the designer allows "window management" once.
      const w = window as unknown as { getScreenDetails?: () => Promise<unknown> };
      if (w.getScreenDetails) await w.getScreenDetails().catch(() => undefined);
    }
    const popup = window.open('/?screen=agent', 'lumora-agent', features);
    setMsg(popup ? 'Agent screen opened. If it opened on this monitor, drag it to the agent monitor once.' : 'The browser blocked the window. Allow pop-ups for Lumora, then try again.');
  };

  if (!s) return msg ? <p className="orch-note">{msg}</p> : null;
  return (
    <section className="glass agent-setup" aria-label="Agent screen setup">
      <h2 className="orch-gate">Agent screen</h2>
      <p className="orch-note">One monitor for the agent, one for you. Lumora puts Photoshop and Illustrator on the agent's monitor without taking your keyboard, and a panel there shows what the agent is doing, with a big Pause.</p>
      <div className="agent-setup-row">
        <label className="orch-label" htmlFor={`${uid}-screen`}>Agent's monitor</label>
        <select id={`${uid}-screen`} className="field" value={screen} onChange={(e) => setScreen(Number(e.target.value))}>
          {s.screens.map((x) => <option key={x.index} value={x.index}>Monitor {x.index} — {x.bounds.w}×{x.bounds.h}{x.primary ? ' (main)' : ''}</option>)}
        </select>
        <label className="orch-label" htmlFor={`${uid}-layout`}>Layout</label>
        <select id={`${uid}-layout`} className="field" value={layout} onChange={(e) => setLayout(e.target.value === 'full' ? 'full' : 'split')}>
          <option value="split">Illustrator and Photoshop side by side</option>
          <option value="full">Each app full size (small monitor)</option>
        </select>
      </div>
      <label className="live-check">
        <input type="checkbox" checked={handsOff} disabled={screen === ''} onChange={(e) => void saveHandsOff(e.target.checked)} />{' '}
        Pause the agent when I type or click in Photoshop or Illustrator while it draws
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" disabled={busy || screen === ''} onClick={() => void place()}>Put Photoshop &amp; Illustrator there</button>
        <button type="button" className="btn btn-primary" disabled={screen === ''} onClick={() => void open()}>Open agent screen</button>
      </div>
      {msg && <p className="orch-note" role="status">{msg}</p>}
    </section>
  );
}
