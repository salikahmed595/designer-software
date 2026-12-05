import { useState, type CSSProperties } from 'react';
import type { BridgeHealth } from '../state/production';
import { getCategory, type ArtworkTemplate } from '../state/catalog';
import type { Page } from '../state/flow';
import { IconCheck } from '../components/icons';
import { Thumb } from './Thumb';

/** Stagger delay for the card entrance animation. */
export const rise = (i: number): CSSProperties => ({ animationDelay: `${Math.min(i, 10) * 40}ms` });

/* ---------- Header: two destinations, nothing else ---------- */

interface HeaderProps {
  page: Page;
  /** jobs waiting or being drawn right now */
  activeJobs: number;
  onHome: () => void;
  onJobs: () => void;
  onSkills: () => void;
  /** true once the local server has confirmed it has no pay-per-use path */
  subscriptionOnly?: boolean;
  /** slice A: a status light per Adobe app, and Reconnect */
  adobe?: BridgeHealth['adobe'];
  onReconnect?: () => Promise<void>;
  /** the studio is checking the apps in the background */
  reconnecting?: boolean;
}

const APP_NAME = { photoshop: 'Photoshop', illustrator: 'Illustrator' } as const;
function lightWord(light: string, reason: string): string {
  if (light === 'green') return 'connected';
  if (light === 'red') return 'not set up';
  return /not open|closed/i.test(reason) ? 'not open' : 'not answering';
}

/** Photoshop and Illustrator: green, amber or red, the reason on hover, and Reconnect. */
function AdobeLights({ adobe, onReconnect, checking }: { adobe: NonNullable<BridgeHealth['adobe']>; onReconnect?: () => Promise<void>; checking?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    if (!onReconnect) return;
    setBusy(true);
    setError(null);
    try {
      await onReconnect();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Reconnect failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="adobe-lights">
      {adobe.map((l) => (
        <span key={l.app} role="status" className="adobe-light" data-light={l.light} title={l.reason} aria-label={`${APP_NAME[l.app]}: ${lightWord(l.light, l.reason)}`}>
          <span className="adobe-dot" aria-hidden />
          {APP_NAME[l.app]}
        </span>
      ))}
      {onReconnect && (
        <button type="button" className="nav-btn" onClick={() => void go()} disabled={busy || checking} title="Check Photoshop and Illustrator again and open a closed one">
          {busy ? 'Reconnecting…' : checking ? 'Checking…' : 'Reconnect'}
        </button>
      )}
      {error && <span role="alert" className="text-xs">{error}</span>}
    </div>
  );
}

export function GlassHeader({ page, activeJobs, onHome, onJobs, onSkills, subscriptionOnly, adobe, onReconnect, reconnecting }: HeaderProps) {
  return (
    <header className="topbar">
      <button type="button" className="brand" onClick={onHome} aria-label="Lumora home">
        <span className="brand-mark" aria-hidden>Λ</span>
        <span className="brand-name">lumora<span className="text-[var(--accent)]">.</span></span>
      </button>
      {subscriptionOnly && (
        <span className="pill sub-pill" title="Runs on this computer’s Claude subscription only. Lumora never uses an API key or any pay-per-use service.">Subscription only</span>
      )}
      {adobe && adobe.length > 0 && <AdobeLights adobe={adobe} onReconnect={onReconnect} checking={reconnecting} />}
      <nav aria-label="Primary" className="flex items-center gap-1">
        <button type="button" className="nav-btn" aria-current={page === 'home' || page === 'brief' ? 'page' : undefined} onClick={onHome}>New artwork</button>
        <button type="button" className="nav-btn" aria-current={page === 'jobs' ? 'page' : undefined} onClick={onJobs}>
          Jobs
          {activeJobs > 0 && <span className="count-badge" aria-label={`${activeJobs} in progress`}>{activeJobs}</span>}
        </button>
        <button type="button" className="nav-btn" aria-current={page === 'skills' ? 'page' : undefined} onClick={onSkills}>Skills</button>
      </nav>
    </header>
  );
}

/* ---------- Stepper ---------- */

const STEPS = ['Choose artwork', 'Brief', 'Result'] as const;

export function GuidedStepper({ step, onJump }: { step: 1 | 2 | 3; onJump: (step: 1 | 2 | 3) => void }) {
  return (
    <div className="stepper-wrap">
      <p className="stepper-compact">Step {step} of 3 · <strong>{STEPS[step - 1]}</strong></p>
      <ol aria-label="Progress" className="stepper">
        {STEPS.map((label, i) => {
          const n = (i + 1) as 1 | 2 | 3;
          const state = n === step ? 'on' : n < step ? 'done' : 'todo';
          const inner = (
            <>
              <b aria-hidden>{state === 'done' ? '✓' : n}</b>
              <span>{label}</span>
            </>
          );
          return (
            <li key={label} className={`step step-${state}`} aria-current={state === 'on' ? 'step' : undefined}>
              {i > 0 && <span aria-hidden className="step-line" />}
              {state === 'done' ? (
                <button type="button" className="step-btn" onClick={() => onJump(n)} aria-label={`Go back to step ${n}: ${label}`}>{inner}</button>
              ) : (
                <span className="step-btn">{inner}</span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* ---------- Cards ---------- */

export function ArtworkCard({ template, index, onPick, showCategory }: { template: ArtworkTemplate; index: number; onPick: () => void; showCategory?: boolean }) {
  return (
    <button type="button" className="glass glass-hover artwork-card rise" style={rise(index)} onClick={onPick} data-template={template.id}>
      <Thumb id={template.id} className="artwork-thumb" />
      <span className="artwork-title">{template.title}</span>
      <span className="artwork-sub">{template.subtitle}</span>
      {showCategory && <span className="pill mt-2">{getCategory(template.categoryId).name}</span>}
    </button>
  );
}

export function ChoiceCheck() {
  return (
    <span aria-hidden className="choice-check">
      <IconCheck width={12} height={12} strokeWidth={3.5} />
    </span>
  );
}

/** Owner rule 2026-12-05: an existing film / TV / game / anime character (fan art) is drawn by the designer, not the AI. */
export const EXISTING_CHARACTER_LABEL = 'Existing film / TV / game / anime character: the designer draws this (hand-made route)';

/** The existing-character box on the new-job and intake confirm screens. Pre-ticked by the caller from the brief. */
export function ExistingCharacterCheck({ id, checked, onChange }: { id: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="mt-3">
      <label htmlFor={id} className="flex items-start gap-2 text-[15px] font-semibold">
        <input id={id} type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={`${id}-help`} />
        <span>{EXISTING_CHARACTER_LABEL}</span>
      </label>
      <p id={`${id}-help`} className="help mt-1">
        {checked
          ? 'Lumora will not draw this one. It keeps the brief, references and checks for your designer. Untick it if the client owns the character.'
          : 'Tick it for fan art of a character from a film, TV show, game or anime. Leave it unticked for original characters and characters the client owns.'}
      </p>
    </div>
  );
}
