/**
 * Slice S4 "From the portal": the packets a portal reader saved on this PC, and a confirm screen per packet.
 * The screen only proposes; nothing starts until the designer presses Confirm.
 * Routes and shapes: src/state/intake-api.ts. Packet text is client data: it is shown, never obeyed.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ART_STYLES } from '../state/styles';
import { DEFAULT_ENGINE, ENGINES, ENGINE_IDS, type EngineId } from '../state/engines';
import { RATIOS, type Ratio, type RefRole } from '../state/flow';
import { MAX_JOB_REFS, type BriefField } from '../state/intake';
import { FROM_BRIEF, SUGGESTED } from '../state/intake-pick';
import { getTemplate } from '../state/catalog';
import { intakeReferenceWarning } from '../state/see-everything';
import type { IntakeConfirmBody, IntakeConfirmReply, IntakeDetailReply, IntakeListItem, IntakeListReply } from '../state/intake-api';
import { ExistingCharacterCheck, rise } from './ui';
import { namesExistingCharacter } from '../state/orchestration';

const BASE = '/api/production/intake';
const NOT_ANSWERING = 'Lumora is not answering. Check that the Lumora window is still open, then try again.';
const MIN_SIDE = 16;
const MAX_SIDE = 16_384;

/** fetch + the plain error sentence the server sends (IntakeErrorReply), or a friendly fallback. */
async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error(NOT_ANSWERING);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null;
  if (!res.ok || body === null) {
    throw new Error(typeof body?.error === 'string' && body.error.trim() ? body.error : 'Something went wrong on this PC. Please try again.');
  }
  return body;
}

const orderUrl = (order: string) => `${BASE}/${encodeURIComponent(order)}`;
const SOURCE_LABEL: Record<IntakeListItem['by'], string> = { 'portal-browser': 'From the portal', testset: 'From the test set' };

function readWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

interface Props {
  /** called with the new job's id once the server made it */
  onConfirmed: (jobId: string) => void;
}

export function IntakePage({ onConfirmed }: Props) {
  const [open, setOpen] = useState<string | null>(null);
  return open
    ? <ConfirmScreen order={open} onBack={() => setOpen(null)} onConfirmed={onConfirmed} />
    : <PacketList onOpen={setOpen} />;
}

/* ---------- 1. the list ---------- */

function PacketList({ onOpen }: { onOpen: (order: string) => void }) {
  const [packets, setPackets] = useState<IntakeListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await call<IntakeListReply>(BASE);
      setPackets(Array.isArray(r.packets) ? r.packets : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : NOT_ANSWERING);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <section className="stage">
      <div className="stage-head">
        <div>
          <h1 id="page-title" tabIndex={-1}>From the portal</h1>
          <p className="stage-sub">Orders read from the portal. Open one, check what Lumora proposes, then confirm to start the job.</p>
        </div>
        <button type="button" className="btn" onClick={() => void load()} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>

      {error && (
        <div className="glass panel mt-4">
          <p role="alert" className="field-error mt-0">{error}</p>
          <button type="button" className="btn btn-sm mt-3" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {!error && packets && packets.length === 0 && (
        <div className="glass empty-box">
          <p className="text-[17px] font-bold">No packets yet</p>
          <p>When an order is read from the portal (or the test set), it shows up here.</p>
        </div>
      )}

      {!error && packets && packets.length > 0 && (
        <ul aria-label="Packets" className="job-list">
          {packets.map((p, i) => {
            const inner = (
              <>
                <span className="flex flex-wrap items-center gap-2">
                  <strong className="text-[17px]">{p.order}</strong>
                  <span className="pill">{SOURCE_LABEL[p.by] ?? p.by}</span>
                </span>
                <span className="mt-1 block text-[15px]">{p.item.portalName} × {p.item.quantity}</span>
                <span className="mt-1 block text-[13px] text-[var(--text-secondary)]">Read {readWhen(p.readAt)} · {p.clientAlias}</span>
              </>
            );
            return (
              <li key={p.order} className="rise" style={rise(i)}>
                {p.valid ? (
                  <button type="button" className="glass glass-hover job-card w-full text-left" onClick={() => onOpen(p.order)} data-order={p.order}>
                    <span className="job-main block">{inner}</span>
                  </button>
                ) : (
                  <div className="glass job-card" aria-disabled="true" data-order={p.order}>
                    <div className="job-main">
                      {inner}
                      <p className="field-error">{p.error ?? 'This packet is not valid.'} It can’t be opened until the order is read again.</p>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ---------- 2. the confirm screen ---------- */

const BRIEF_SHOWN: Array<[BriefField, string]> = [
  ['idea', 'Idea'], ['platform', 'Platform'], ['characterAndPose', 'Character and pose'], ['background', 'Background'],
  ['colourTheme', 'Colour theme'], ['description', 'Description'], ['voiceNoteText', 'Voice note'],
];

type Ref = { file: string; role: RefRole };
const nameOf = (file: string) => file.replace(/^refs\//, '');

function ConfirmScreen({ order, onBack, onConfirmed }: { order: string; onBack: () => void; onConfirmed: (jobId: string) => void }) {
  const [data, setData] = useState<IntakeDetailReply | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    call<IntakeDetailReply>(orderUrl(order)).then(
      (d) => alive && setData(d),
      (e: unknown) => alive && setLoadError(e instanceof Error ? e.message : NOT_ANSWERING),
    );
    return () => { alive = false; };
  }, [order]);

  return (
    <section className="stage">
      <div className="stage-head">
        <div>
          <h1 id="page-title" tabIndex={-1}>Confirm order {order}</h1>
          <p className="stage-sub">Lumora proposes; you decide. Nothing starts until you press Confirm.</p>
        </div>
        <button type="button" className="btn" onClick={onBack}><span aria-hidden>←</span> Back to the list</button>
      </div>
      {loadError && <p role="alert" className="glass panel field-error">{loadError}</p>}
      {!data && !loadError && <p className="muted mt-4" role="status">Opening the packet…</p>}
      {data && <ConfirmForm order={order} data={data} onConfirmed={onConfirmed} />}
    </section>
  );
}

function ConfirmForm({ order, data, onConfirmed }: { order: string; data: IntakeDetailReply; onConfirmed: (jobId: string) => void }) {
  const { packet, mapping, proposal, images } = data;
  const [styleId, setStyleId] = useState<string>(proposal.style.styleId ?? '');
  // The canvas the agent draws on: an item with a bigger working canvas (emotes: 1120, exported down to 112/56/28)
  // starts at that size, never at the tiny upload size.
  const startW = proposal.size.workingCanvas ?? proposal.size.width;
  const startH = proposal.size.workingCanvas ?? proposal.size.height;
  const [width, setWidth] = useState(startW ? String(startW) : '');
  const [height, setHeight] = useState(startH ? String(startH) : '');
  const [engine, setEngine] = useState<EngineId>(mapping.request.engine ?? DEFAULT_ENGINE);
  const [ratio, setRatio] = useState<Ratio>(mapping.request.ratio);
  const [used, setUsed] = useState<Ref[]>(mapping.references);
  const [left, setLeft] = useState<Ref[]>(mapping.leftOutReferences);
  const [problem, setProblem] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [subset, setSubset] = useState('');
  /** the designer's own tick; null = follow the brief (and the chosen part) */
  const [existingTick, setExistingTick] = useState<boolean | null>(null);
  const existingCharacter = existingTick ?? (namesExistingCharacter(Object.values(packet.brief).join(' \n ')) || namesExistingCharacter(subset));

  const sizeChanged = width !== (startW ? String(startW) : '') || height !== (startH ? String(startH) : '');
  const sizeLabel = sizeChanged ? 'changed by you' : proposal.size.source === FROM_BRIEF ? FROM_BRIEF : proposal.size.source === SUGGESTED ? SUGGESTED : 'not in the brief: please type a size';
  const template = getTemplate(mapping.item.templateId);
  const full = used.length >= MAX_JOB_REFS;
  const kit = packet.brandKit;
  const kitEmpty = kit.palette.length === 0 && kit.fonts.length === 0 && !kit.exactText && !kit.logoFile;

  const leaveOut = (file: string) => {
    const r = used.find((x) => x.file === file);
    if (!r) return;
    setUsed(used.filter((x) => x.file !== file));
    setLeft([...left, r]);
  };
  const useIt = (file: string) => {
    const r = left.find((x) => x.file === file);
    if (!r || full) return;
    setLeft(left.filter((x) => x.file !== file));
    setUsed([...used, r]);
  };

  const canvas = (): { ok: true; value: IntakeConfirmBody['canvas'] } | { ok: false } => {
    if (width.trim() === '' && height.trim() === '') return { ok: true, value: null };
    const w = Number(width);
    const h = Number(height);
    const good = (n: number) => Number.isInteger(n) && n >= MIN_SIDE && n <= MAX_SIDE;
    return good(w) && good(h) ? { ok: true, value: { width: w, height: h } } : { ok: false };
  };

  const confirm = async () => {
    setSendError(null);
    if (!styleId) return setProblem('Choose an art style.');
    const c = canvas();
    if (!c.ok) return setProblem(`Width and height must be whole numbers from ${MIN_SIDE} to ${MAX_SIDE}, or both left empty.`);
    const part = subset.trim();
    if (part && (part.length < 3 || part.length > 500)) return setProblem('Say which part of the order this job makes in 3 to 500 characters, or leave it empty.');
    setProblem(null);
    const body: IntakeConfirmBody = { styleId, ratio, engine, canvas: c.value, references: used, ...(part ? { subset: part } : {}), existingCharacter };
    setBusy(true);
    try {
      const r = await call<IntakeConfirmReply>(`${orderUrl(order)}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      onConfirmed(r.jobId);
    } catch (e) {
      setSendError(e instanceof Error ? e.message : NOT_ANSWERING);
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 grid gap-4">
      <div className="glass panel">
        <p className="flex flex-wrap items-center gap-2">
          <strong className="text-[17px]">{packet.item.portalName} × {packet.item.quantity}</strong>
          <span className="pill">{packet.saleKind === 'upsell' ? 'Upsell' : 'New sale'}</span>
          <span className="pill">{packet.clientAlias}</span>
        </p>
        <p className="mt-2 text-[14px] text-[var(--text-secondary)]">
          {template ? <>Artwork: <strong>{template.title}</strong></> : 'This item has no matching Lumora artwork yet.'}
        </p>
      </div>

      <section className="glass panel" aria-labelledby="intake-brief-h">
        <h2 id="intake-brief-h" className="step-title">The client’s brief</h2>
        <p className="mt-1 text-[13px] text-[var(--text-secondary)]">The client’s own words, as read from the order.</p>
        <dl className="mt-3 grid gap-3">
          {BRIEF_SHOWN.filter(([k]) => packet.brief[k].trim() !== '').map(([k, label]) => (
            <div key={k}>
              <dt className="text-[13px] font-bold text-[var(--text-secondary)]">{label}</dt>
              <dd className="whitespace-pre-wrap break-words text-[15px]">{packet.brief[k]}</dd>
            </div>
          ))}
        </dl>
        {mapping.briefSplit && <p className="mt-3 text-[13px] muted">The brief is long: the job gets the full text as its refined brief.</p>}
        <label htmlFor="intake-subset" className="sub-label">Make only part of this order (optional)</label>
        <textarea id="intake-subset" className="field" rows={2} maxLength={500} placeholder="For example: only the 3 hype emotes" value={subset} onChange={(e) => { setSubset(e.target.value); setProblem(null); }} />
        <p className="mt-1 text-[13px] muted">Leave empty to make the whole order. The rest of the order stays with the job as context only.</p>
        <ExistingCharacterCheck id="intake-existing-character" checked={existingCharacter} onChange={setExistingTick} />
      </section>

      <fieldset className="glass panel" aria-labelledby="intake-style-h">
        <h2 id="intake-style-h" className="step-title">Art style</h2>
        <p className="mt-2 text-[15px]" data-testid="style-reason">{proposal.style.reason}</p>
        {proposal.style.confidence === 'low' && <p className="mt-1 text-[13px] font-semibold text-[var(--danger)]">Lumora is not sure about this one. Please check.</p>}
        <label htmlFor="intake-style" className="sub-label">Style for this job</label>
        <select id="intake-style" className="field" value={styleId} onChange={(e) => { setStyleId(e.target.value); setProblem(null); }}>
          <option value="">Choose a style…</option>
          {ART_STYLES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </fieldset>

      <fieldset className="glass panel" aria-labelledby="intake-size-h">
        <h2 id="intake-size-h" className="step-title">Size</h2>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-[15px]">
          <span className={`pill text-[13px] font-bold ${proposal.size.source === FROM_BRIEF && !sizeChanged ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-dashed text-[var(--text-primary)]'}`} data-testid="size-source" data-source={sizeChanged ? 'designer' : proposal.size.source}>{sizeLabel}</span>
          <span>{proposal.size.reason}</span>
        </p>
        <div className="mt-2 grid grid-cols-2 gap-3 sm:max-w-sm">
          <label className="block">
            <span className="sub-label mt-2">Width (px)</span>
            <input className="field" type="number" inputMode="numeric" min={MIN_SIDE} max={MAX_SIDE} value={width} onChange={(e) => { setWidth(e.target.value); setProblem(null); }} />
          </label>
          <label className="block">
            <span className="sub-label mt-2">Height (px)</span>
            <input className="field" type="number" inputMode="numeric" min={MIN_SIDE} max={MAX_SIDE} value={height} onChange={(e) => { setHeight(e.target.value); setProblem(null); }} />
          </label>
        </div>
        <p className="sub-label">Shape</p>
        <div role="radiogroup" aria-label="Shape" className="pill-row">
          {RATIOS.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={ratio === r} className={`choice-pill ${ratio === r ? 'is-on' : ''}`} onClick={() => setRatio(r)}>{r}</button>
          ))}
        </div>
      </fieldset>

      <fieldset className="glass panel" aria-labelledby="intake-kit-h">
        <h2 id="intake-kit-h" className="step-title">Brand kit</h2>
        {kitEmpty ? <p className="mt-2 muted">No brand kit given.</p> : (
          <dl className="mt-3 grid gap-2 text-[15px]">
            {kit.palette.length > 0 && (
              <div><dt className="text-[13px] font-bold text-[var(--text-secondary)]">Colours</dt>
                <dd className="flex flex-wrap gap-2">{kit.palette.map((h) => (
                  <span key={h} className="pill"><span aria-hidden className="dot" style={{ background: h }} />{h}</span>
                ))}</dd></div>
            )}
            {kit.fonts.length > 0 && <div><dt className="text-[13px] font-bold text-[var(--text-secondary)]">Fonts</dt><dd>{kit.fonts.join(', ')}</dd></div>}
            {kit.exactText && <div><dt className="text-[13px] font-bold text-[var(--text-secondary)]">Exact text</dt><dd className="break-words">“{kit.exactText}”</dd></div>}
            {kit.logoFile && <div><dt className="text-[13px] font-bold text-[var(--text-secondary)]">Logo</dt><dd>{nameOf(kit.logoFile)}</dd></div>}
          </dl>
        )}
      </fieldset>

      <section className="glass panel" aria-labelledby="intake-refs-h">
        <h2 id="intake-refs-h" className="step-title">Reference pictures</h2>
        <p className="mt-1 text-[13px] text-[var(--text-secondary)]">The job uses up to {MAX_JOB_REFS} pictures; the first is the main reference. {used.length} of {MAX_JOB_REFS} used.</p>
        {used.length === 0 && <p className="mt-3 muted">No pictures: the job starts from the brief alone.</p>}
        <ul aria-label="Pictures the job uses" className="mt-3 grid gap-2">
          {used.map((r, i) => (
            <RefRow key={r.file} r={r} src={images[r.file]} note={i === 0 ? 'Main reference' : undefined}
              action={<button type="button" className="btn btn-sm" aria-label={`Leave out ${r.file}`} onClick={() => leaveOut(r.file)}>Leave out</button>} />
          ))}
        </ul>
        {left.length > 0 && (
          <>
            <h3 className="sub-label">Left out</h3>
            <p role="status" className="text-[13px]">{intakeReferenceWarning(left.length, MAX_JOB_REFS)}</p>
            {full && <p className="text-[13px] muted">The job is full ({MAX_JOB_REFS} pictures). Leave one out to swap another in.</p>}
            <ul aria-label="Left out pictures" className="mt-2 grid gap-2">
              {left.map((r) => (
                <RefRow key={r.file} r={r} src={images[r.file]}
                  action={<button type="button" className="btn btn-sm" aria-label={`Use this picture ${r.file}`} disabled={full} onClick={() => useIt(r.file)}>Use this picture</button>} />
              ))}
            </ul>
          </>
        )}
      </section>

      <fieldset className="glass panel" aria-labelledby="intake-engine-h">
        <h2 id="intake-engine-h" className="step-title">Drawing apps</h2>
        <div role="radiogroup" aria-label="Drawing apps" className="pill-row mt-3">
          {ENGINE_IDS.map((id) => (
            <button key={id} type="button" role="radio" aria-checked={engine === id} className={`choice-pill ${engine === id ? 'is-on' : ''}`} onClick={() => setEngine(id)}>{ENGINES[id].label}</button>
          ))}
        </div>
      </fieldset>

      <div className="glass panel flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary btn-big" onClick={() => void confirm()} disabled={busy}>{busy ? 'Starting the job…' : 'Confirm and start the job'}</button>
        {problem && <p role="alert" className="field-error mt-0">{problem}</p>}
        {sendError && <p role="alert" className="field-error mt-0">{sendError}</p>}
      </div>
    </div>
  );
}

function RefRow({ r, src, note, action }: { r: Ref; src?: string; note?: string; action: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-2xl bg-white/5 p-2">
      <span className="reference-thumb">{src ? <img src={src} alt="" /> : <span className="text-[11px] p-1 text-center">No preview</span>}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-semibold">{nameOf(r.file)}</span>
        <span className="block text-[13px] text-[var(--text-secondary)]">{r.role}{note ? ` · ${note}` : ''}</span>
      </span>
      {action}
    </li>
  );
}
