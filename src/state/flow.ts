/**
 * The whole app is three screens:
 *   home  — choose the artwork
 *   brief — art style, client brief, reference, size → send
 *   jobs  — what the agent is drawing, and the finished artwork
 * plus "skills" — add skills, choose the default skill and which skill draws each style and artwork
 */
import { getTemplate } from './catalog';
import type { DesignPlan } from './plan';
import { DEFAULT_ENGINE, ENGINE_IDS, type EngineId } from './engines';

export type Page = 'home' | 'brief' | 'jobs' | 'skills';

/** 'Original to redraw' is used only by hand-made jobs (set automatically, never picked). */
export const REF_ROLES = ['Style reference', 'Character reference', 'Background reference', 'Other reference', 'Edit this image', 'Original to redraw'] as const;
export const PICKABLE_REF_ROLES = REF_ROLES.filter((r) => r !== 'Original to redraw');
/** Extra references beside the main one: what each one is for. */
export const MORE_REF_ROLES = ['Character reference', 'Background reference', 'Style reference', 'Other reference'] as const;
export const MAX_MORE_REFS = 5;
/** Hand-made: what the designer says to add or remove compared with the client's original. */
export const MAX_CHANGES = 30;
export const MAX_CHANGE_CHARS = 200;
export interface Changes { add: string[]; remove: string[] }
export type RefRole = (typeof REF_ROLES)[number];
export const RATIOS = ['Auto', 'Square', 'Wide', 'Portrait'] as const;
export type Ratio = (typeof RATIOS)[number];
export const MAX_TEXT = 60;
export const MAX_BRIEF_CHARS = 2000;

export interface Brief {
  templateId: string | null;
  /** id from production/skills.json */
  artStyleId: string | null;
  /** what the client asked for */
  prompt: string;
  /** optional name or text to put on the artwork */
  displayName: string;
  referenceName: string | null;
  referenceRole: RefRole | null;
  ratio: Ratio;
  /** hand-made only: approved differences from the original (empty = exact copy) */
  changes: Changes;
  /** the drawing apps the designer picked for this job */
  engine: EngineId;
}

export interface FlowState {
  page: Page;
  brief: Brief;
  /** in-memory copy of the uploaded reference; never saved to the device */
  referencePreview: string | null;
  /** extra references (character, background, style, other), in memory only; never saved to the device */
  moreRefs: Array<{ name: string; preview: string; role: RefRole | null }>;
  showErrors: boolean;
  notice: string | null;
  /** Claude's design plan and the brief it was made for (never saved on the device) */
  plan: { plan: DesignPlan; forBrief: string } | null;
  /** the real length of a pasted brief that did not fit (its end was cut off); null when it fits */
  briefOverflow: number | null;
}

export type FlowAction =
  | { type: 'goHome' }
  | { type: 'openJobs' }
  | { type: 'openSkills' }
  | { type: 'back' }
  | { type: 'pickTemplate'; templateId: string }
  | { type: 'setArtStyle'; artStyleId: string }
  | { type: 'setPrompt'; prompt: string }
  | { type: 'setDisplayName'; name: string }
  | { type: 'setReference'; name: string; preview: string }
  | { type: 'clearReference' }
  | { type: 'setReferenceRole'; role: RefRole }
  | { type: 'addMoreRef'; name: string; preview: string }
  | { type: 'setMoreRefRole'; index: number; role: RefRole }
  | { type: 'removeMoreRef'; index: number }
  | { type: 'setRatio'; ratio: Ratio }
  | { type: 'setEngine'; engine: EngineId }
  | { type: 'addChange'; list: keyof Changes; text: string }
  | { type: 'removeChange'; list: keyof Changes; index: number }
  | { type: 'showErrors' }
  | { type: 'jobSent' }
  | { type: 'notify'; message: string }
  | { type: 'dismissNotice' }
  | { type: 'planReady'; plan: DesignPlan }
  | { type: 'editPlan'; plan: DesignPlan }
  | { type: 'discardPlan' };

const emptyBrief = (): Brief => ({
  templateId: null, artStyleId: null, prompt: '', displayName: '', referenceName: null, referenceRole: null, ratio: 'Auto',
  changes: { add: [], remove: [] }, engine: DEFAULT_ENGINE,
});

/** A clean change list from anything (typed text or stored data): trimmed, capped, no blanks. */
export function cleanChanges(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim().slice(0, MAX_CHANGE_CHARS))
    .filter(Boolean)
    .slice(0, MAX_CHANGES);
}

export const initialFlow = (): FlowState => ({ page: 'home', brief: emptyBrief(), referencePreview: null, moreRefs: [], showErrors: false, notice: null, plan: null, briefOverflow: null });

/** Everything Claude planned from: if any of it changes, the plan is out of date. */
export const briefSignature = (b: Brief, more: FlowState['moreRefs'] = []): string =>
  JSON.stringify([b.templateId, b.artStyleId, b.prompt.trim(), b.displayName.trim(), b.ratio, b.referenceName, b.referenceRole, b.engine, more.map((r) => [r.name, r.role])]);

export type PlanStatus = 'none' | 'current' | 'outdated';
export const planStatus = (state: FlowState): PlanStatus =>
  !state.plan ? 'none' : state.plan.forBrief === briefSignature(state.brief, state.moreRefs) ? 'current' : 'outdated';

const patch = (state: FlowState, brief: Partial<Brief>): FlowState => ({ ...state, brief: { ...state.brief, ...brief } });

export function flowReducer(state: FlowState, action: FlowAction): FlowState {
  switch (action.type) {
    case 'goHome':
    case 'back':
      return { ...state, page: 'home', showErrors: false, notice: null };
    case 'openJobs':
      return { ...state, page: 'jobs', showErrors: false, notice: null };
    case 'openSkills':
      return { ...state, page: 'skills', showErrors: false, notice: null };
    case 'pickTemplate':
      return getTemplate(action.templateId) ? { ...patch(state, { templateId: action.templateId }), page: 'brief', showErrors: false, notice: null } : state;
    case 'setArtStyle':
      return patch(state, { artStyleId: action.artStyleId });
    case 'setPrompt':
      return { ...patch(state, { prompt: action.prompt.slice(0, MAX_BRIEF_CHARS) }), briefOverflow: action.prompt.length > MAX_BRIEF_CHARS ? action.prompt.length : null };
    case 'setDisplayName':
      return patch(state, { displayName: action.name.slice(0, MAX_TEXT) });
    case 'setReference':
      return { ...patch(state, { referenceName: action.name, referenceRole: null }), referencePreview: action.preview };
    case 'clearReference':
      return { ...patch(state, { referenceName: null, referenceRole: null }), referencePreview: null };
    case 'setReferenceRole':
      return patch(state, { referenceRole: action.role });
    case 'addMoreRef':
      return state.moreRefs.length >= MAX_MORE_REFS ? state : { ...state, moreRefs: [...state.moreRefs, { name: action.name, preview: action.preview, role: null }] };
    case 'setMoreRefRole':
      return { ...state, moreRefs: state.moreRefs.map((r, i) => (i === action.index ? { ...r, role: action.role } : r)) };
    case 'removeMoreRef':
      return { ...state, moreRefs: state.moreRefs.filter((_, i) => i !== action.index) };
    case 'setRatio':
      return patch(state, { ratio: action.ratio });
    case 'setEngine':
      return patch(state, { engine: action.engine });
    case 'addChange': {
      const next = cleanChanges([...state.brief.changes[action.list], action.text]);
      return patch(state, { changes: { ...state.brief.changes, [action.list]: next } });
    }
    case 'removeChange':
      return patch(state, { changes: { ...state.brief.changes, [action.list]: state.brief.changes[action.list].filter((_, i) => i !== action.index) } });
    case 'showErrors':
      return { ...state, showErrors: true };
    case 'jobSent':
      return { ...initialFlow(), page: 'jobs', notice: 'Sent. You can start the next artwork while this one is being drawn.' };
    case 'notify':
      return { ...state, notice: action.message };
    case 'dismissNotice':
      return { ...state, notice: null };
    case 'planReady':
      return { ...state, plan: { plan: action.plan, forBrief: briefSignature(state.brief, state.moreRefs) } };
    case 'editPlan':
      return state.plan ? { ...state, plan: { ...state.plan, plan: action.plan } } : state;
    case 'discardPlan':
      return { ...state, plan: null };
  }
}

/* ---------- saved on this device (the uploaded reference image is never stored) ---------- */

export const STORAGE_KEY = 'lumora_brief_v2';

export const serialize = (state: FlowState): string => JSON.stringify({ brief: { ...state.brief, referenceName: null, referenceRole: null } });

/** Rebuilds a safe state from untrusted stored JSON. Always opens on the first screen. */
export function hydrate(raw: unknown): FlowState {
  const state = initialFlow();
  const r = raw && typeof raw === 'object' ? (raw as { brief?: unknown }).brief : null;
  if (!r || typeof r !== 'object') return state;
  const b = r as Record<string, unknown>;
  return {
    ...state,
    brief: {
      ...state.brief,
      templateId: getTemplate(typeof b.templateId === 'string' ? b.templateId : null)?.id ?? null,
      artStyleId: typeof b.artStyleId === 'string' && /^[a-z0-9-]{1,40}$/.test(b.artStyleId) ? b.artStyleId : null,
      prompt: typeof b.prompt === 'string' ? b.prompt.slice(0, MAX_BRIEF_CHARS) : '',
      displayName: typeof b.displayName === 'string' ? b.displayName.slice(0, MAX_TEXT) : '',
      ratio: RATIOS.find((x) => x === b.ratio) ?? 'Auto',
      engine: ENGINE_IDS.find((x) => x === b.engine) ?? DEFAULT_ENGINE,
      changes: {
        add: cleanChanges((b.changes as Record<string, unknown> | undefined)?.add),
        remove: cleanChanges((b.changes as Record<string, unknown> | undefined)?.remove),
      },
    },
  };
}

export function loadFlow(storage: Pick<Storage, 'getItem'> | undefined): FlowState {
  try {
    return hydrate(JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return initialFlow();
  }
}
