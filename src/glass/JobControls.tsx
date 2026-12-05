/**
 * Slice B: designer controls on a job card.
 * - GateFeedback: "Request changes" at a gate, for the whole pass or one asset, optionally pinned to a spot on the preview.
 * - JobSettingsPanel: per-job settings (skill override, canvas, DPI, colour mode, locked palette, fonts, exact text,
 *   deliverables, redo cap, C4 "pause for a quick look after" a part) and an Advanced section that shows each role's model
 *   and effort from models.json.
 * - PartLookPanel (C4 mouth-first): the capture of the part the job stopped after, while it waits for the designer.
 * The server checks every value again (src/state/job-settings.ts); these forms only collect them.
 */
import { useId, useState, type MouseEvent } from 'react';
import { pauseTarget, type JobSettings } from '../state/job-settings';
import type { Orchestration } from '../state/orchestration';
import { riskiestPart, type RiskPart } from '../state/production';
import { ROLES, ROLE_LABEL, type Models } from '../state/models';
import { api } from './Produce';

type Pin = { x: number; y: number };
const pct = (n: number) => Math.round(n * 100);

/** The picture the designer clicks to pin a note to a spot (x, y from 0 to 1). Used at Gates 1-3 and on the final concept (B3). */
export function PinFrame({ src, alt, pin, onPin }: { src: string; alt: string; pin: Pin | null; onPin: (p: Pin) => void }) {
  const place = (e: MouseEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    onPin({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 });
  };
  return (
    <div className="pin-frame">
      <img className="orch-concept pin-target" src={src} alt={alt} onClick={place} title="Click to pin your note to a spot" />
      {pin && <span className="pin-mark" style={{ left: `${pct(pin.x)}%`, top: `${pct(pin.y)}%` }} aria-hidden />}
    </div>
  );
}

/** Where the pin is, in words, with a button to remove it. */
export function PinNote({ pin, onClear, hint }: { pin: Pin | null; onClear: () => void; hint: string }) {
  return (
    <p className="orch-note">
      {pin ? <>Pinned at {pct(pin.x)}% from the left, {pct(pin.y)}% from the top. <button type="button" className="btn btn-sm" onClick={onClear}>Remove pin</button></> : hint}
    </p>
  );
}

export function GateFeedback({ src, alt, assets, onSend }: {
  src: string; alt: string; assets: Array<{ id: string; name: string }>;
  onSend: (body: { feedback: string; asset?: string; pin?: Pin }) => Promise<void>;
}) {
  const uid = useId();
  const [text, setText] = useState('');
  const [asset, setAsset] = useState('');
  const [pin, setPin] = useState<Pin | null>(null);
  const send = () => {
    if (text.trim().length < 3) return;
    void onSend({ feedback: text.trim(), ...(asset ? { asset } : {}), ...(pin ? { pin } : {}) }).then(() => {
      setText('');
      setPin(null);
    });
  };
  return (
    <>
      <PinFrame src={src} alt={alt} pin={pin} onPin={setPin} />
      <form className="orch-feedback" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <PinNote pin={pin} onClear={() => setPin(null)} hint="Click the preview to pin your note to a spot (optional)." />
        <label htmlFor={`${uid}-asset`} className="orch-label">Which asset?</label>
        <select id={`${uid}-asset`} className="field" value={asset} onChange={(e) => setAsset(e.target.value)}>
          <option value="">All assets</option>
          {assets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <label htmlFor={`${uid}-text`} className="orch-label">What should change in this pass?</label>
        <textarea id={`${uid}-text`} className="field" rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="btn btn-sm" disabled={text.trim().length < 3}>Request changes</button>
      </form>
    </>
  );
}

const list = (t: string) => t.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
const num = (t: string) => (t.trim() === '' ? null : Number(t));

export function JobSettingsPanel({ settings, parts = [], onSave }: { settings?: JobSettings; parts?: readonly RiskPart[]; onSave: (s: Record<string, unknown>) => Promise<void> }) {
  const uid = useId();
  const s = settings;
  const [skill, setSkill] = useState(s?.skill ?? '');
  const [width, setWidth] = useState(s?.canvas ? String(s.canvas.width) : '');
  const [height, setHeight] = useState(s?.canvas ? String(s.canvas.height) : '');
  const [dpi, setDpi] = useState(s?.dpi ? String(s.dpi) : '');
  const [mode, setMode] = useState(s?.colourMode ?? '');
  const [palette, setPalette] = useState((s?.palette ?? []).join(', '));
  const [fonts, setFonts] = useState((s?.fonts ?? []).join(', '));
  const [text, setText] = useState(s?.exactText ?? '');
  const [files, setFiles] = useState({ psd: s?.deliverables.psd ?? true, ai: s?.deliverables.ai ?? true, eps: s?.deliverables.eps ?? true, png: s?.deliverables.png ?? true });
  const [sizes, setSizes] = useState((s?.deliverables.pngSizes ?? []).join(', '));
  const [redos, setRedos] = useState(s?.maxRedos ? String(s.maxRedos) : '');
  const [pauseAfter, setPauseAfter] = useState(pauseTarget(s));
  const riskiest = riskiestPart(parts);
  const [saved, setSaved] = useState(false);
  const [models, setModels] = useState<Models | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const save = () => {
    const body: Record<string, unknown> = {
      palette: list(palette), fonts: list(fonts), deliverables: { ...files, pngSizes: list(sizes).map(Number) },
      ...(skill.trim() ? { skill: skill.trim() } : {}),
      ...(width && height ? { canvas: { width: Number(width), height: Number(height) } } : {}),
      ...(num(dpi) !== null ? { dpi: num(dpi) } : {}),
      ...(mode ? { colourMode: mode } : {}),
      ...(text.trim() ? { exactText: text.trim() } : {}),
      ...(num(redos) !== null ? { maxRedos: num(redos) } : {}),
      pauseAfter,
    };
    setSaved(false);
    void onSave(body).then(() => setSaved(true));
  };
  const loadModels = () => {
    if (models) return;
    api<{ models: Models }>('models').then((r) => setModels(r.models), (e: unknown) => setModelsError(e instanceof Error ? e.message : 'Could not read models.json.'));
  };
  const field = (id: string, label: string, value: string, set: (v: string) => void, extra: Record<string, unknown> = {}) => (
    <>
      <label htmlFor={`${uid}-${id}`} className="orch-label">{label}</label>
      <input id={`${uid}-${id}`} className="field" value={value} onChange={(e) => set(e.target.value)} {...extra} />
    </>
  );

  return (
    <fieldset className="job-settings" aria-label="Job settings">
      <details>
        <summary>Job settings</summary>
        <p className="orch-note">Left empty, each one follows the brief. Saved settings apply from the next drawing run.</p>
        {field('skill', 'Art-style skill (installed name, replaces the job’s style skill)', skill, setSkill)}
        {field('w', 'Canvas width (px)', width, setWidth, { inputMode: 'numeric' })}
        {field('h', 'Canvas height (px)', height, setHeight, { inputMode: 'numeric' })}
        {field('dpi', 'DPI', dpi, setDpi, { inputMode: 'numeric' })}
        <label htmlFor={`${uid}-mode`} className="orch-label">Colour mode</label>
        <select id={`${uid}-mode`} className="field" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="">As the brief</option>
          <option value="RGB">RGB</option>
          <option value="CMYK">CMYK</option>
        </select>
        {field('palette', 'Locked palette (hex, comma separated: the agent uses only these)', palette, setPalette)}
        {field('fonts', 'Fonts (comma separated)', fonts, setFonts)}
        {field('text', 'Exact text / lettering (drawn letter for letter)', text, setText, { maxLength: 200 })}
        <div role="group" aria-label="Deliverables" className="job-settings-files">
          {(['psd', 'ai', 'eps', 'png'] as const).map((k) => (
            <label key={k}><input type="checkbox" checked={files[k]} onChange={(e) => setFiles({ ...files, [k]: e.target.checked })} />{k.toUpperCase()}</label>
          ))}
        </div>
        {field('sizes', 'Extra PNG sizes (px, comma separated)', sizes, setSizes)}
        {field('redos', 'Redo cap (production runs per pass before you are asked)', redos, setRedos, { inputMode: 'numeric' })}
        <label htmlFor={`${uid}-look`} className="orch-label">Pause for a quick look after</label>
        <select id={`${uid}-look`} className="field" value={pauseAfter} onChange={(e) => setPauseAfter(e.target.value)}>
          <option value="auto">Riskiest part ({riskiest ? `now: ${riskiest.name}` : 'mouth, then hands, then eyes'})</option>
          {parts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          {pauseAfter !== 'auto' && pauseAfter !== 'off' && !parts.some((p) => p.id === pauseAfter) && <option value={pauseAfter}>{pauseAfter}</option>}
          <option value="off">Off: no quick look</option>
        </select>
        <p className="orch-note">The run stops after this part and shows it to you. It waits until you press Resume.</p>
        <button type="button" className="btn btn-sm" onClick={save}>Save settings</button>
        {saved && <span className="orch-note" role="status"> Saved. They apply from the next run.</span>}
        <details onToggle={(e) => (e.currentTarget.open ? loadModels() : undefined)}>
          <summary>Advanced: model and effort per role</summary>
          {modelsError && <p role="alert">{modelsError}</p>}
          {models && (
            <ul>
              {ROLES.filter((r) => models[r]).map((r) => <li key={r}><strong>{ROLE_LABEL[r]}</strong>: {models[r].model}, effort {models[r].effort}, up to {models[r].maxTurns} turns</li>)}
            </ul>
          )}
          <p className="orch-note">These are studio-wide (production/models.json). Change them under Usage and models.</p>
        </details>
      </details>
    </fieldset>
  );
}

/** C4: the capture of the part the job stopped after, shown while the job waits on that look. */
export function PartLookPanel({ jobId, o }: { jobId: string; o: Orchestration }) {
  const look = o.mouthFirst?.look;
  if (!look || o.state !== 'HUMAN_INTERVENTION_REQUIRED' || look.run !== o.productionRuns) return null;
  return (
    <figure className="part-look" aria-label="Quick look">
      {look.capture
        ? <img className="orch-concept" src={`/api/production/jobs/${jobId}/part-look?v=${look.at}`} alt={`Quick look: ${look.name}`} />
        : <p className="orch-note">The agent saved no capture for {look.name}. Open its checkpoint in Rewind to look at it.</p>}
      <figcaption className="orch-note">{look.name}{look.label ? ` (${look.label})` : ''} · run {look.run}</figcaption>
    </figure>
  );
}
