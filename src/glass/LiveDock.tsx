/**
 * Live dock: on the right of every page, a small live view of Photoshop and of Illustrator, the one the agent works in
 * marked. One click on a view brings that real app window to the front (server: POST apps/<app>/focus); while the
 * agent draws, Lumora's own jump does not count as the designer working in the app.
 * Frames come from the read-only window capture (server/capture.ps1); polling stops while folded or hidden.
 */
import { useCallback, useEffect, useState } from 'react';

type AppName = 'Photoshop' | 'Illustrator';
interface AppLive {
  app: AppName;
  capture: { state: 'starting' | 'ok' | 'minimized' | 'not-open' | 'error'; title: string | null; error?: string } | null;
  agent: { jobId: string; title: string } | null;
}
type FocusReply = { state: 'focused' | 'not-open' | 'error'; error?: string };

const POLL_MS = 1500;
const FOLD_KEY = 'lumora.liveDock.folded';
const slug = (a: AppName) => a.toLowerCase();

function readFolded(): boolean {
  try {
    return window.localStorage.getItem(FOLD_KEY) === '1';
  } catch {
    return false;
  }
}

function captureNote(a: AppLive): string {
  const c = a.capture;
  if (!c || c.state === 'starting') return `Connecting to ${a.app}…`;
  if (c.state === 'not-open') return `${a.app} is not open.`;
  if (c.state === 'minimized') return `${a.app} is minimized. Click to bring it back.`;
  if (c.state === 'error') return `Could not read the ${a.app} window.`;
  return '';
}

export function LiveDock() {
  const [apps, setApps] = useState<AppLive[] | null>(null);
  const [tick, setTick] = useState(0);
  const [folded, setFolded] = useState(readFolded);
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/production/apps/live');
      const body = (await res.json().catch(() => null)) as { apps?: unknown } | null;
      if (!res.ok || !Array.isArray(body?.apps)) return;
      setApps((body.apps as AppLive[]).filter((a) => a && (a.app === 'Photoshop' || a.app === 'Illustrator')));
      setTick((t) => t + 1);
    } catch {
      /* the next poll tries again */
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(FOLD_KEY, folded ? '1' : '0');
    } catch {
      /* per-viewer convenience only */
    }
    document.body.classList.toggle('dock-open', !folded);
    if (folded) return () => document.body.classList.remove('dock-open');
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, POLL_MS);
    return () => {
      clearInterval(t);
      document.body.classList.remove('dock-open');
    };
  }, [folded, load]);

  const open = async (app: AppName) => {
    setStatus(`Bringing ${app} to the front…`);
    try {
      const res = await fetch(`/api/production/apps/${slug(app)}/focus`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const r = (await res.json().catch(() => null)) as FocusReply | null;
      if (r?.state === 'focused') setStatus(`${app} is in front. Pause the agent before you change anything it is drawing.`);
      else if (r?.state === 'not-open') setStatus(`${app} is not open. Open it, or press Reconnect at the top.`);
      else setStatus(r?.error ?? `${app} could not be brought forward.`);
    } catch {
      setStatus('Lumora is not answering.');
    }
  };

  if (folded) {
    return (
      <aside className="live-dock live-dock-folded" aria-label="Live apps">
        <button type="button" className="btn btn-sm" onClick={() => setFolded(false)}>Show live apps</button>
      </aside>
    );
  }

  return (
    <aside className="live-dock" aria-label="Live apps">
      <div className="live-dock-head">
        <strong>Live apps</strong>
        <button type="button" className="link-btn" onClick={() => setFolded(true)}>Hide live apps</button>
      </div>
      {(apps ?? []).map((a) => (
        <button key={a.app} type="button" className={`live-tile${a.agent ? ' live-tile-agent' : ''}`} aria-label={`Open the live ${a.app}${a.agent ? `, agent working here on ${a.agent.title}` : ''}`} onClick={() => void open(a.app)}>
          <span className="live-tile-head">
            <span className="live-tile-name">{a.app}</span>
            {a.agent && <span className="live-tile-badge">Agent working here</span>}
          </span>
          {a.capture?.state === 'ok'
            ? <img src={`/api/production/apps/${slug(a.app)}/live.jpg?t=${tick}`} alt={`${a.app}, live`} />
            : <span className="live-tile-note">{captureNote(a)}</span>}
          {a.agent && <span className="live-tile-job">{a.agent.title}</span>}
        </button>
      ))}
      {!apps && <p className="live-tile-note">Connecting…</p>}
      {status && <p className="live-dock-status" role="status">{status}</p>}
      <p className="live-tile-note">Click a view to jump to the real app.</p>
    </aside>
  );
}
