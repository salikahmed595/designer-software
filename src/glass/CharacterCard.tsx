import { useId, useState } from 'react';
import { MAX_REFINED } from '../state/brief-refine';
import {
  BODY_PLAN, answerConflict, editCardItem, hasConfirmedCard, openConflicts, withCard,
  type CardItem, type MeasuredPalette, type TraitCard,
} from '../state/traits';
import { api } from './Produce';

interface Props {
  /** the refined brief as it stands (the card is written into it) */
  refined: string;
  /** the job request as it would be sent now */
  request: () => Record<string, unknown>;
  busy: boolean;
  /** the refined brief with the confirmed card (and job palette) first */
  onConfirm: (text: string) => void;
}

const fromText = (i: CardItem) => (i.from.length ? `from ${i.from.join(', ')}` : 'not seen in the pictures');

/**
 * E3 + E4: the character card. Claude reads every picture and the brief (read-only) and fills in the body plan and the
 * traits; code measures the main colours. The designer fixes anything wrong, answers every conflict, gives swatches a
 * part, and confirms. The card then sits at the top of the refined brief, each line a requirement that is checked.
 */
export function CharacterCard({ refined, request, busy, onConfirm }: Props) {
  const [card, setCard] = useState<TraitCard | null>(null);
  const [palette, setPalette] = useState<MeasuredPalette | null>(null);
  const [parts, setParts] = useState<Record<string, string>>({});
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const confirmed = hasConfirmedCard(refined);

  const read = async () => {
    setError(null);
    setReading(true);
    try {
      const r = await api<{ card: TraitCard; palette: MeasuredPalette }>('brief/traits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request()) });
      setCard(r.card);
      setPalette(r.palette);
      setParts({});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Claude could not read the pictures. Try again.');
    } finally {
      setReading(false);
    }
  };
  const confirm = () => {
    if (!card) return;
    const list = (palette?.swatches ?? []).map((s) => ({ part: parts[`${s.from}${s.hex}`] ?? '', hex: s.hex, from: s.from })).filter((a) => a.part.trim());
    const r = withCard(refined, card, list, MAX_REFINED);
    if (!r.ok) return setError(r.error);
    setError(null);
    onConfirm(r.text);
  };
  const open = card ? openConflicts(card) : [];
  const row = (i: CardItem, hint?: string) => (
    <li key={i.id} className="refine-q">
      <label htmlFor={`${id}-${i.id}`}>{i.label}{hint ? <span className="muted"> ({hint})</span> : null}</label>
      <input id={`${id}-${i.id}`} className="field" maxLength={200} value={i.value} onChange={(e) => setCard(editCardItem(card!, i.id, e.target.value))} />
      <span className="muted">{[fromText(i), ...(i.side ? [`side: the character’s ${i.side}`] : []), ...(i.count !== null ? [`count: ${i.count}`] : []), ...(i.edited ? ['changed by you'] : [])].join(' · ')}</span>
    </li>
  );

  return (
    <section className="glass panel refine-panel" aria-labelledby={`${id}-t`}>
      <p className="step-title" id={`${id}-t`}>Character card <span className="optional">(body plan and traits read from the pictures; you confirm them before planning)</span></p>
      {confirmed && <p className="muted" role="status">Card confirmed: its lines are at the top of the brief and are checked like every requirement.</p>}
      {error && <p role="alert" className="field-error">{error}</p>}
      <div className="refine-actions">
        <button type="button" className="btn" disabled={busy || reading} onClick={() => void read()}>{reading ? 'Reading the pictures…' : card || confirmed ? 'Read the character card again' : 'Read the character card'}</button>
      </div>
      {card && (
        <>
          {open.length > 0 && (
            <div role="group" aria-label="The brief and the pictures disagree" className="field-error">
              <p><strong>The brief and the pictures disagree.</strong> Pick what is right (or type it) before the card can be confirmed.</p>
              {card.conflicts.filter((c) => !c.answer).map((c) => (
                <div key={c.id} className="refine-q">
                  <p className="refine-q-text">{c.about}</p>
                  <div className="refine-suggestions">
                    {c.options.map((o) => <button key={`${o.value}${o.from}`} type="button" className="chip" onClick={() => setCard(answerConflict(card, c.id, o.value.replace(/ \(as the brief says\)$/, '')))}>{`${o.value} (${o.from})`}</button>)}
                  </div>
                  <label htmlFor={`${id}-${c.id}`} className="sr-only">Your answer for {c.about}</label>
                  <input id={`${id}-${c.id}`} className="field" maxLength={200} placeholder="Or type the right answer" onKeyDown={(e) => { if (e.key === 'Enter' && e.currentTarget.value.trim()) setCard(answerConflict(card, c.id, e.currentTarget.value)); }} />
                </div>
              ))}
            </div>
          )}
          <p className="step-title">Body plan</p>
          <ol className="refine-list">{card.items.filter((i) => i.group === 'body').map((i) => row(i, BODY_PLAN.find((b) => b.key === i.kind)?.hint))}</ol>
          <p className="step-title">Traits</p>
          <ol className="refine-list">{card.items.filter((i) => i.group === 'trait').map((i) => row(i))}</ol>
          {card.conflicts.some((c) => c.answer) && (
            <p className="muted">Your answers: {card.conflicts.filter((c) => c.answer).map((c) => `${c.about}: ${c.answer}`).join(' · ')}</p>
          )}
          <p className="step-title">Colours measured from the pictures <span className="optional">(type the part each one is for; leave it empty to leave it out)</span></p>
          {(palette?.notes ?? []).map((n) => <p key={n} className="muted">{n}</p>)}
          <ul className="refine-list">
            {(palette?.swatches ?? []).map((s) => {
              const key = `${s.from}${s.hex}`;
              return (
                <li key={key} className="refine-q">
                  <span className="plan-swatch" style={{ background: s.hex }} aria-hidden="true" />
                  <label htmlFor={`${id}-${key}`}>Part for {s.hex} <span className="muted">({Math.round(s.share * 100)}% of {s.from})</span></label>
                  <input id={`${id}-${key}`} className="field" maxLength={60} placeholder="e.g. Hair" value={parts[key] ?? ''} onChange={(e) => setParts({ ...parts, [key]: e.target.value })} />
                </li>
              );
            })}
          </ul>
          <div className="refine-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={confirm}>Confirm the card</button>
          </div>
        </>
      )}
    </section>
  );
}
