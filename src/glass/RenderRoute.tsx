/**
 * The AI-render route screen (plan docs/ai-render-route-plan-2026-12-08.md). Hand-drawn line art → AI colour under the
 * locked lines → designer paint-over with a contribution log → final approval → delivery pack. Rules:
 * src/state/render-route.ts; server: server/render-route.ts. Text from orders is shown, never obeyed.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  BLOCK_TEXT, CLIENT_LINE, L2_STYLES, LINE_ART_SOURCES, MIN_CLEANUP_FIX_SHARE, MIN_PAINTED_SHARE, MAX_RENDER_ROUNDS, REQUIRED_AREAS, ROUTE_B_STYLES,
  type AreaState, type LineArtSource, type RequiredArea, type RouteJob, type Stage,
} from '../state/render-route';
import { namesExistingCharacter } from '../state/orchestration';
import { namesKnownCharacter } from '../state/known-characters';

const BASE = '/api/production/route-b';
const NOT_ANSWERING = 'Lumora is not answering. Check that the Lumora window is still open, then try again.';
const NAME_KEY = 'lumora.routeB.designer';

interface PartInfo { name: string; file: string; pixels: number; colour: string }
interface JobReply { job: RouteJob; parts: PartInfo[] }
interface ListReply { jobs: RouteJob[]; engine: { name: string; mock: boolean } }

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error(NOT_ANSWERING);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null;
  if (!res.ok || body === null) {
    throw new Error(typeof body?.error === 'string' && body.error ? body.error : 'Something went wrong on this PC. Please try again.');
  }
  return body;
}
const postJson = <T,>(url: string, body: unknown = {}) => call<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const postFile = <T,>(url: string, file: Blob) => call<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
const fileUrl = (job: RouteJob, name: string, v = '') => `${BASE}/jobs/${job.id}/files/${name}${v ? `?v=${v.slice(0, 12)}` : ''}`;
const styleLabel = (id: string) => ROUTE_B_STYLES.find((s) => s.id === id)?.label ?? id;

export const STAGE_LABEL: Record<Stage, string> = {
  'line-art': 'Waiting for line art',
  render: 'Ready to colour',
  pick: 'Pick a colour version',
  'paint-over': 'Designer paint-over',
  final: 'Waiting for final approval',
  approved: 'Approved, ready to deliver',
  delivered: 'Delivered',
};
const STEPS: { title: string; stages: Stage[] }[] = [
  { title: 'Line art', stages: ['line-art'] },
  { title: 'AI colour', stages: ['render', 'pick'] },
  { title: 'Paint-over', stages: ['paint-over'] },
  { title: 'Final check', stages: ['final'] },
  { title: 'Delivery', stages: ['approved', 'delivered'] },
];

export function RenderRoutePage({ onBack }: { onBack: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [list, setList] = useState<ListReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [designer, setDesigner] = useState(() => {
    try { return localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; }
  });
  useEffect(() => { try { localStorage.setItem(NAME_KEY, designer); } catch { /* storage blocked */ } }, [designer]);

  const load = useCallback(async () => {
    try {
      setList(await call<ListReply>(`${BASE}/jobs`));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : NOT_ANSWERING);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return (
    <section className="stage">
      <div className="stage-head">
        <div>
          <h1 id="page-title" tabIndex={-1}>AI colour route</h1>
          <p className="stage-sub">A designer draws the lines. AI adds colour and shading under them. A designer paints over it. The client is told when they order. Fan art never comes here.</p>
        </div>
        <button type="button" className="btn" onClick={open ? () => { setOpen(null); void load(); } : onBack}><span aria-hidden>← </span>{open ? 'All orders' : 'Home'}</button>
      </div>
      {list?.engine.mock && (
        <p className="glass resume-bar" role="note"><span><strong>Test mode:</strong> the colour step uses a mock (no AI model). Its pictures are only for trying the route and can never be delivered.</span></p>
      )}
      <div className="glass panel mb-4">
        <label className="block">
          <span className="sub-label">Your name (recorded at every gate)</span>
          <input className="field mt-1" value={designer} onChange={(e) => setDesigner(e.target.value)} placeholder="e.g. Designer A" maxLength={60} />
        </label>
      </div>
      {error && <p role="alert" className="field-error">{error}</p>}
      {open
        ? <JobView id={open} designer={designer.trim()} />
        : <Overview list={list} designer={designer.trim()} onOpen={setOpen} onCreated={(id) => { setOpen(id); void load(); }} />}
    </section>
  );
}

/* ---------- list + new order ---------- */

function Overview({ list, designer, onOpen, onCreated }: { list: ListReply | null; designer: string; onOpen: (id: string) => void; onCreated: (id: string) => void }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 [&>*]:min-w-0">
      <NewOrder onCreated={onCreated} designer={designer} />
      <div className="glass panel">
        <p className="step-title">Orders on this route</p>
        {!list && <p className="help">Loading…</p>}
        {list && list.jobs.length === 0 && <p className="help">No orders yet.</p>}
        {list && list.jobs.length > 0 && (
          <ul aria-label="Orders on the AI colour route" className="grid gap-2">
            {list.jobs.map((j) => (
              <li key={j.id}>
                <button type="button" className="btn w-full flex-wrap justify-between gap-2 text-left" onClick={() => onOpen(j.id)}>
                  <span className="min-w-0 truncate"><strong>{j.order}</strong> · {styleLabel(j.style)}</span>
                  <span className="pill shrink-0">{STAGE_LABEL[j.stage]}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

function NewOrder({ onCreated, designer }: { onCreated: (id: string) => void; designer: string }) {
  const [order, setOrder] = useState('');
  const [brief, setBrief] = useState('');
  const [style, setStyle] = useState(ROUTE_B_STYLES[0].id);
  const [fanArt, setFanArt] = useState(false);
  const [original, setOriginal] = useState(false);
  const [reference, setReference] = useState('');
  const [told, setTold] = useState(false);
  const [toldAt, setToldAt] = useState(today);
  const [choice, setChoice] = useState<'ai-assist' | 'hand-made'>('ai-assist');
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const looksFanArt = namesExistingCharacter(brief) || namesKnownCharacter(brief);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setBlocked(null);
    try {
      const r = await postJson<{ job: RouteJob }>(`${BASE}/jobs`, { order, brief, style, existingCharacter: fanArt, originalConfirmed: { confirmed: original, by: designer }, disclosure: { clientTold: told, toldAt, wording: CLIENT_LINE, clientChoice: choice, reference } });
      onCreated(r.job.id);
    } catch (err) {
      setBlocked(err instanceof Error ? err.message : NOT_ANSWERING);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="glass panel grid min-w-0 gap-3" onSubmit={submit} aria-labelledby="new-order-title">
      <p id="new-order-title" className="step-title">New order</p>
      <label className="block"><span className="sub-label">Order number</span><input className="field mt-1" value={order} onChange={(e) => setOrder(e.target.value)} maxLength={40} required /></label>
      <label className="block"><span className="sub-label">Brief</span><textarea className="field mt-1 min-h-[90px]" value={brief} onChange={(e) => setBrief(e.target.value)} maxLength={4000} required /></label>
      <label className="block">
        <span className="sub-label">Style</span>
        <select className="field mt-1" value={style} onChange={(e) => setStyle(e.target.value)}>
          {ROUTE_B_STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}{s.wave > 1 ? ` (wave ${s.wave})` : ''}</option>)}
        </select>
      </label>
      <label className="flex items-start gap-2 text-[15px] font-semibold">
        <input type="checkbox" className="mt-1" checked={fanArt} onChange={(e) => setFanArt(e.target.checked)} />
        <span>Existing film, TV, game or anime character (fan art)</span>
      </label>
      {(fanArt || looksFanArt) && <p className="help" role="note">{BLOCK_TEXT['fan-art']}</p>}
      <label className="flex items-start gap-2 text-[15px]">
        <input type="checkbox" className="mt-1" checked={original} onChange={(e) => setOriginal(e.target.checked)} />
        <span>I checked the brief and the pictures: <strong>no existing film, TV, game or anime character</strong> (recorded with your name).</span>
      </label>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="sub-label">Told at order time</legend>
        <label className="flex items-start gap-2 text-[15px]">
          <input type="checkbox" className="mt-1" checked={told} onChange={(e) => setTold(e.target.checked)} />
          <span>The client was told: <strong>“{CLIENT_LINE}”</strong> and was offered fully hand-made.</span>
        </label>
        <label className="block"><span className="help">Order message or note id where they were told</span><input className="field mt-1" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} placeholder="e.g. portal message 4411" /></label>
        <label className="block"><span className="help">Date they were told</span><input type="date" className="field mt-1" value={toldAt} max={today()} onChange={(e) => setToldAt(e.target.value)} /></label>
        <div role="radiogroup" aria-label="The client’s choice" className="flex flex-wrap gap-4 text-[15px]">
          <label className="flex items-center gap-2"><input type="radio" name="choice" checked={choice === 'ai-assist'} onChange={() => setChoice('ai-assist')} /> AI-assisted colour</label>
          <label className="flex items-center gap-2"><input type="radio" name="choice" checked={choice === 'hand-made'} onChange={() => setChoice('hand-made')} /> Fully hand-made</label>
        </div>
      </fieldset>
      {blocked && <p role="alert" className="field-error">{blocked}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Checking…' : 'Start this order'}</button>
    </form>
  );
}

/* ---------- one job ---------- */

interface StepProps {
  job: RouteJob;
  url: string;
  busy: boolean;
  designer: string;
  /** runs one action; an error shows at the top, or goes to `onError` instead */
  run: (work: () => Promise<JobReply>, onError?: (message: string) => void) => Promise<boolean>;
  needName: (fn: () => Promise<JobReply>) => () => void;
}

function JobView({ id, designer }: { id: string; designer: string }) {
  const [data, setData] = useState<JobReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await call<JobReply>(`${BASE}/jobs/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : NOT_ANSWERING);
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<JobReply>, onError?: (message: string) => void): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      setData(await work());
      return true;
    } catch (e) {
      (onError ?? setError)(e instanceof Error ? e.message : NOT_ANSWERING);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const needName = (fn: () => Promise<JobReply>) => () => {
    if (designer) void run(fn);
    else setError('Add your name at the top first.');
  };

  if (!data) return error ? <p role="alert" className="field-error">{error}</p> : <p className="help">Loading…</p>;
  const { job, parts } = data;
  const current = STEPS.findIndex((s) => s.stages.includes(job.stage));
  const props: StepProps = { job, url: `${BASE}/jobs/${job.id}`, busy, designer, run, needName };

  return (
    <div className="grid grid-cols-1 gap-4 [&>*]:min-w-0">
      <div className="glass panel">
        <p className="step-title">{job.order} · {styleLabel(job.style)}</p>
        <p className="help whitespace-pre-wrap">{job.brief}</p>
        <p className="help mt-2">Client told on {job.disclosure?.toldAt ?? '—'} ({job.disclosure?.reference ?? 'no reference'}): “{job.disclosure?.wording ?? '—'}”</p>
        <p className="help">No existing character: confirmed by {job.originalCheck?.by ?? '—'}</p>
        <ol aria-label="Steps" className="pill-row mt-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="pill" aria-current={i === current ? 'step' : undefined} style={i === current ? { outline: '2px solid currentColor' } : i < current ? { opacity: 0.65 } : undefined}>
              {i < current || job.stage === 'delivered' ? '✓ ' : `${i + 1}. `}{s.title}
            </li>
          ))}
        </ol>
      </div>
      {error && <p role="alert" className="field-error">{error}</p>}

      <LineArtStep {...props} />
      {job.lock && <RenderStep {...props} parts={parts} />}
      {job.stage === 'paint-over' && <PaintOverStep {...props} />}
      {job.contribution && <FinalStep {...props} />}

      <details className="glass panel">
        <summary className="sub-label cursor-pointer">History ({job.history.length})</summary>
        <ul className="help mt-2 grid gap-1">{job.history.map((h, i) => <li key={i}>{new Date(h.at).toLocaleString()} · {h.event}</li>)}</ul>
      </details>
    </div>
  );
}

function Panel({ n, title, done, children }: { n: number; title: string; done: boolean; children: ReactNode }) {
  return (
    <div className="glass panel" role="group" aria-label={title}>
      <p className="step-title"><span className={`step-num ${done ? 'is-done' : ''}`} aria-hidden>{done ? '✓' : n}</span> {title}</p>
      {children}
    </div>
  );
}

function Picture({ src, alt, caption }: { src: string; alt: string; caption?: ReactNode }) {
  return (
    <figure className="m-0">
      <img src={src} alt={alt} className="w-full rounded-lg bg-white" style={{ aspectRatio: '1 / 1', objectFit: 'contain' }} />
      {caption && <figcaption className="help mt-1">{caption}</figcaption>}
    </figure>
  );
}

function PngInput({ label, disabled, onFile }: { label: string; disabled: boolean; onFile: (f: File) => void }) {
  return (
    <label className="block">
      <span className="sub-label">{label}</span>
      <input type="file" accept="image/png" className="mt-1 block max-w-full" disabled={disabled} onChange={(e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) onFile(f);
      }} />
    </label>
  );
}

function LineArtStep({ job, url, busy, run, needName, designer }: StepProps) {
  const [source, setSource] = useState<LineArtSource>(job.lineArt?.source ?? (job.rough ? 'L4' : 'L1'));
  const locked = !!job.lock;
  const l4 = source === 'L4';
  return (
    <Panel n={1} title="Line art (Gate 2: approve and lock)" done={locked}>
      {job.lineArt && (
        <div className="max-w-[320px]">
          <Picture
            src={fileUrl(job, 'line-art.png', job.lineArt.sha256)}
            alt="The line art"
            caption={<>
              {LINE_ART_SOURCES[job.lineArt.source]} · fingerprint {job.lineArt.sha256.slice(0, 12)}…
              {job.lineArt.fixShare !== undefined && <> · {(job.lineArt.fixShare * 100).toFixed(1)}% of the lines fixed by the designer</>}
              {locked && <> · <strong>locked by {job.lock!.by}</strong></>}
            </>}
          />
        </div>
      )}
      {(l4 || job.lineArt?.source === 'L4') && (job.rough || job.cleanup) && (
        <ul className="grid grid-cols-2 gap-3 mt-3 max-w-[660px]" aria-label="Rough and AI cleanup">
          {job.rough && <li className="min-w-0"><Picture src={fileUrl(job, 'rough.png', job.rough.sha256)} alt="The designer’s rough" caption={<>Rough · {job.rough.sha256.slice(0, 12)}…</>} /></li>}
          {job.cleanup && (
            <li className="min-w-0">
              <Picture src={fileUrl(job, 'cleanup.png', job.cleanup.sha256)} alt={`The AI cleanup${job.cleanup.mock ? ' (mock)' : ''}`} caption={<>AI cleanup{job.cleanup.mock ? ' (mock, test only)' : ''} · {job.cleanup.sha256.slice(0, 12)}…</>} />
            </li>
          )}
        </ul>
      )}
      {!locked && (
        <div className="grid gap-3 mt-3">
          <p className="help">Only a designer’s line art (or an approved sketch a designer cleaned up) goes here. Never an AI drawing. With “a designer’s rough, cleaned up by AI”, the rough must be the designer’s own sketch, and the designer fixes the AI cleanup before it is locked.</p>
          <label className="block">
            <span className="sub-label">Where the lines came from</span>
            <select className="field mt-1" value={source} onChange={(e) => setSource(e.target.value as LineArtSource)}>
              {(Object.keys(LINE_ART_SOURCES) as LineArtSource[]).filter((k) => k !== 'L2' || L2_STYLES.includes(job.style)).map((k) => <option key={k} value={k}>{LINE_ART_SOURCES[k]}</option>)}
            </select>
          </label>
          {l4 ? (
            <ol className="grid gap-3">
              <li><PngInput label="1. Upload the designer’s rough sketch (PNG)" disabled={busy} onFile={(f) => void run(() => postFile<JobReply>(`${url}/rough`, f))} /></li>
              <li>
                <button type="button" className="btn" disabled={busy || !job.rough} onClick={() => void run(() => postJson<JobReply>(`${url}/rough/cleanup`))}>Clean up the rough with AI</button>
                {!job.rough && <span className="help ml-2">Upload the rough first.</span>}
              </li>
              <li>
                <PngInput label="3. Upload the line after you fixed it (same size as the cleanup)" disabled={busy || !job.cleanup} onFile={(f) => void run(() => postFile<JobReply>(`${url}/line-art?source=L4`, f))} />
                <p className="help">Lumora measures your fix: at least {Math.round(MIN_CLEANUP_FIX_SHARE * 100)}% of the lines must differ from the AI cleanup.</p>
              </li>
            </ol>
          ) : (
            <PngInput label="Upload the line art (PNG, dark lines, closed shapes)" disabled={busy} onFile={(f) => void run(() => postFile<JobReply>(`${url}/line-art?source=${source}`, f))} />
          )}
          <div className="flex flex-wrap gap-2">
            {!l4 && <button type="button" className="btn" disabled={busy} onClick={() => void run(() => postJson<JobReply>(`${url}/line-art/sample`))}>Use the demo drawing (test mode)</button>}
            {job.lineArt && (job.lineArt.source === 'L4') === l4 && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={needName(() => postJson<JobReply>(`${url}/line-art/approve`, { sha256: job.lineArt!.sha256, by: designer }))}>
                Approve and lock this line art
              </button>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

function RenderStep({ job, parts, url, busy, run, needName, designer }: StepProps & { parts: PartInfo[] }) {
  const [palette, setPalette] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState('');
  const round = job.rounds.at(-1);
  const done = job.stage !== 'render' && job.stage !== 'pick';
  return (
    <Panel n={2} title="AI colour under the lines (Gate 3: pick one)" done={done}>
      {job.stage === 'render' && (
        <div className="grid gap-3">
          <p className="help">Round {job.rounds.length + 1} of {MAX_RENDER_ROUNDS}. Lumora found {parts.length} parts in the line art. Set each part’s flat colour, then make the versions.</p>
          <ul className="flex flex-wrap gap-3" aria-label="Part colours">
            {parts.map((p) => (
              <li key={p.name}>
                <label className="flex items-center gap-2 text-[14px]">
                  <input type="color" value={palette[p.name] ?? p.colour} onChange={(e) => setPalette({ ...palette, [p.name]: e.target.value })} aria-label={`Colour of ${p.name}`} />
                  {p.name}
                </label>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-primary w-fit" disabled={busy} onClick={() => void run(() => postJson<JobReply>(`${url}/render`, { palette }))}>{busy ? 'Making versions…' : 'Make the colour versions'}</button>
        </div>
      )}
      {job.stage === 'pick' && round && (
        <div className="grid gap-3">
          <p className="help">Round {round.n} of {MAX_RENDER_ROUNDS}{round.mock ? ' · mock pictures' : ''}. Pick the best one, or reject them all.</p>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Colour versions">
            {round.renders.map((r, i) => (
              <li key={r.file} className="grid gap-2">
                <Picture src={fileUrl(job, r.file, r.sha256)} alt={`Colour version ${i + 1}`} />
                <button type="button" className="btn btn-sm" disabled={busy} onClick={needName(() => postJson<JobReply>(`${url}/pick`, { index: i, by: designer }))}>Use version {i + 1}</button>
              </li>
            ))}
          </ul>
          <label className="block"><span className="sub-label">Or reject them all: what is wrong?</span><textarea className="field mt-1" value={feedback} onChange={(e) => setFeedback(e.target.value)} maxLength={500} /></label>
          <button type="button" className="btn w-fit" disabled={busy || !feedback.trim()} onClick={needName(() => postJson<JobReply>(`${url}/reject`, { feedback, by: designer }))}>Reject all</button>
          <p className="help"><a href={fileUrl(job, `licences-r${round.n}.json`)} target="_blank" rel="noreferrer">Licence list for this round</a></p>
        </div>
      )}
      {done && job.pick && <p className="help">Version {job.pick.index + 1} of round {job.pick.round} picked by {job.pick.by}.</p>}
      {job.handColour && <p className="help">All {MAX_RENDER_ROUNDS} rounds were rejected, so a designer colours this one by hand.</p>}
    </Panel>
  );
}

function PaintOverStep({ job, url, busy, run, needName, designer }: StepProps) {
  const [minutes, setMinutes] = useState('');
  const [layers, setLayers] = useState('');
  const [notes, setNotes] = useState('');
  const [areas, setAreas] = useState<Partial<Record<RequiredArea, AreaState>>>({});
  const picked = job.pick ? job.rounds.find((r) => r.n === job.pick!.round)?.renders[job.pick.index] : undefined;
  return (
    <Panel n={3} title="Designer paint-over (human contribution log)" done={false}>
      <div className="grid gap-3 sm:grid-cols-2">
        {picked
          ? <Picture src={fileUrl(job, picked.file, picked.sha256)} alt="The picked colour version (before)" caption="Before: the picked version" />
          : <Picture src={fileUrl(job, 'line-art.png')} alt="The line art (before)" caption="Before: the line art (hand colouring)" />}
        {job.paintOver
          ? <Picture src={fileUrl(job, 'paint-over.png', job.paintOver.sha256)} alt="The paint-over (after)" caption="After: the designer’s paint-over" />
          : <p className="help self-center">Repaint at least the face, both hands, the hair edges and anything glossy or “AI-looking” on new layers above the colour (at least {MIN_PAINTED_SHARE * 100}% of the picture). The lines are never replaced. Then upload the result.</p>}
      </div>
      <div className="mt-3"><PngInput label="Upload the painted-over picture (PNG, same size)" disabled={busy} onFile={(f) => void run(() => postFile<JobReply>(`${url}/paint-over`, f))} /></div>
      <fieldset className="grid min-w-0 gap-2 mt-3">
        <legend className="sub-label">What was repainted</legend>
        {(Object.keys(REQUIRED_AREAS) as RequiredArea[]).map((k) => (
          <div key={k} role="radiogroup" aria-label={REQUIRED_AREAS[k]} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px]">
            <span className="w-full font-semibold sm:w-28">{REQUIRED_AREAS[k]}</span>
            <label className="flex items-center gap-1"><input type="radio" name={`area-${k}`} checked={areas[k] === 'painted'} onChange={() => setAreas({ ...areas, [k]: 'painted' })} /> Repainted</label>
            <label className="flex items-center gap-1"><input type="radio" name={`area-${k}`} checked={areas[k] === 'not-shown'} onChange={() => setAreas({ ...areas, [k]: 'not-shown' })} /> Not in the picture</label>
          </div>
        ))}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2 mt-3">
        <label className="block"><span className="sub-label">Minutes spent</span><input type="number" min={1} className="field mt-1" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></label>
        <label className="block"><span className="sub-label">Layers painted (one per line)</span><textarea className="field mt-1" value={layers} onChange={(e) => setLayers(e.target.value)} placeholder={'PO face\nPO hands'} /></label>
      </div>
      <label className="block mt-3"><span className="sub-label">What you painted, in a sentence or two</span><textarea className="field mt-1" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></label>
      <button type="button" className="btn btn-primary mt-3" disabled={busy || !job.paintOver} onClick={needName(() => postJson<JobReply>(`${url}/paint-over/log`, { designer, minutes: Number(minutes), areas, layers: layers.split('\n'), notes }))}>
        Save the paint-over log
      </button>
    </Panel>
  );
}

function FinalStep({ job, url, busy, run, needName, designer }: StepProps) {
  const c = job.contribution!;
  const [blocked, setBlocked] = useState<string | null>(null);
  const deliver = () => {
    setBlocked(null);
    void run(() => postJson<JobReply>(`${url}/deliver`), setBlocked);
  };
  return (
    <>
      <Panel n={4} title="Final check (Gate 4)" done={!!job.finalApproval}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Picture src={fileUrl(job, 'paint-over.png', c.afterSha256)} alt="The final picture" caption="Final picture" />
          <div className="help grid content-start gap-1">
            <p><strong>Human contribution log</strong></p>
            <p>{c.designer}, {c.minutes} minutes</p>
            <p>{(Object.keys(REQUIRED_AREAS) as RequiredArea[]).map((k) => `${REQUIRED_AREAS[k]}: ${c.areas[k] === 'painted' ? 'repainted' : 'not in picture'}`).join(' · ')}</p>
            <p>Layers: {c.layers.join(', ')}</p>
            <p>{Math.round(c.changedShare * 100)}% of the picture repainted · {Math.round(c.lineSurvival * 100)}% of the locked lines kept</p>
            <p className="whitespace-pre-wrap">{c.notes}</p>
            <p><a href={fileUrl(job, 'human-contribution.json')} target="_blank" rel="noreferrer">Open the log file</a></p>
          </div>
        </div>
        {!job.finalApproval && <button type="button" className="btn btn-primary mt-3" disabled={busy} onClick={needName(() => postJson<JobReply>(`${url}/approve`, { by: designer }))}>Approve the final picture</button>}
        {job.finalApproval && <p className="help mt-2">Approved by {job.finalApproval.by}.</p>}
      </Panel>
      {job.finalApproval && (
        <Panel n={5} title="Delivery" done={job.stage === 'delivered'}>
          {job.stage === 'delivered'
            ? <p className="help">Delivery pack built: {job.delivery?.files.join(', ')}, with the AI-assist note.</p>
            : <button type="button" className="btn btn-primary" disabled={busy} onClick={deliver}>Build the delivery pack</button>}
          {blocked && <p role="alert" className="field-error mt-2">{blocked}</p>}
        </Panel>
      )}
    </>
  );
}
