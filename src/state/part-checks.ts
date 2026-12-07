/**
 * C3 + C5 part checks (pure rules, shared by the server and the live view). Build plan 2026-12-05, thread part-checks;
 * evidence: docs/research-2026-12-05/03 (code counts on the agent's own shapes; a vision reviewer gets zoomed crops on a
 * plain background, numbered items and one yes/no question each, never the subject's name).
 *
 * C3: when a risky part's stage report lands, its named shapes (the optional "shapes" field the connectors' item list
 * gives, e.g. "hand-L/finger-2" with bounds) are counted and measured here: fingers and toes per hand/foot against the
 * plan, fingers not fused, teeth mirrored about the mouth's middle, eye sizes matched, legs counted. No shape data, or
 * no recognisable shape, is "not checked" — never "ok". The server side is server/part-checks.ts.
 */
import type { PlanPartCounts } from './plan-counts';
import { partRisk } from './production';

/** One named shape as the connector lists it. bounds = [x, y, width, height] in document units (y down). */
export interface ShapeBox { name: string; bounds: [number, number, number, number] }
export type PartCheckStatus = 'ok' | 'fail' | 'not_checked';
/** compared: at least one counted item was held against a plan number ('ok' needs it; counted alone is 'not_checked'). */
export interface ShapeCheck { status: PartCheckStatus; problems: string[]; counted: string[]; compared?: boolean }
/** One result line in the live view (RunMap.checks), newest last. */
export interface PartCheckLine { at: number; asset: string; stage: string; status: PartCheckStatus; text: string }

const MAX_SHAPES = 2000;
const MAX_NAME = 200;
export const MAX_CHECK_LINES = 20;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The stage report's "shapes" (tool output: untrusted). Anything malformed drops the whole field (null). */
export function parseShapes(raw: unknown): ShapeBox[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ShapeBox[] = [];
  for (const s of raw.slice(0, MAX_SHAPES)) {
    const r = (s ?? {}) as Record<string, unknown>;
    const b = r.bounds;
    if (typeof r.name !== 'string' || !Array.isArray(b) || b.length !== 4 || !b.every(finite) || (b[2] as number) < 0 || (b[3] as number) < 0) return null;
    out.push({ name: r.name.slice(0, MAX_NAME), bounds: [b[0], b[1], b[2], b[3]] as [number, number, number, number] });
  }
  return out;
}

/* ---------- items: the named parts inside the shape list ---------- */

type Kind = 'finger' | 'toe' | 'tooth' | 'eye' | 'leg';
const KIND_RE: Record<Kind, RegExp> = {
  // singular names only: a "fingers" or "teeth-upper" container is not an item
  finger: /^(finger|thumb)($|[-_ \d])/,
  toe: /^toe($|[-_ \d])/,
  tooth: /^(tooth|fang|tusk)($|[-_ \d])/,
  eye: /^eye($|[-_ ](l|r|left|right|\d{1,2})$)/,
  leg: /^leg($|[-_ \d])/,
};
interface Item { key: string; owner: string; label: string; box: [number, number, number, number] }

const union = (a: Item['box'], b: Item['box']): Item['box'] => {
  const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]);
  return [x0, y0, Math.max(a[0] + a[2], b[0] + b[2]) - x0, Math.max(a[1] + a[3], b[1] + b[3]) - y0];
};

/** The items of one kind: a shape belongs to the first path segment that names the kind ("hand-L/finger-2/nail" → hand-L/finger-2). */
function items(shapes: readonly ShapeBox[], kind: Kind): Item[] {
  const byKey = new Map<string, Item>();
  for (const s of shapes) {
    const segs = s.name.split('/').map((x) => x.trim());
    const i = segs.findIndex((x) => KIND_RE[kind].test(x.toLowerCase()));
    if (i < 0) continue;
    const key = segs.slice(0, i + 1).join('/').toLowerCase();
    const have = byKey.get(key);
    if (have) have.box = union(have.box, s.bounds);
    else byKey.set(key, { key, owner: segs.slice(0, i).join('/'), label: segs.slice(0, i + 1).join('/'), box: [...s.bounds] });
  }
  return [...byKey.values()];
}

const groupBy = (xs: Item[]): Map<string, Item[]> => {
  const m = new Map<string, Item[]>();
  for (const x of xs) m.set(x.owner.toLowerCase(), [...(m.get(x.owner.toLowerCase()) ?? []), x]);
  return m;
};
const area = (b: Item['box']) => b[2] * b[3];
const overlap = (a: Item['box'], b: Item['box']) =>
  Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
const cx = (b: Item['box']) => b[0] + b[2] / 2;
const ownerName = (o: string, fallback: string) => o || fallback;
const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Fingers (or toes) that overlap this much of the smaller one are drawn on top of each other: fused. */
export const FUSED_OVERLAP = 0.6;
/** Eye heights must match this closely (a 3/4 turn narrows the far eye but keeps its height). */
export const EYE_HEIGHT_RATIO = 0.8;

function digits(shapes: readonly ShapeBox[], kind: 'finger' | 'toe', plan: number | undefined, out: ShapeCheck) {
  const found = items(shapes, kind);
  if (!found.length) return;
  const word = kind === 'finger' ? ['finger', 'fingers'] : ['toe', 'toes'];
  for (const [, group] of groupBy(found)) {
    const where = ownerName(group[0].owner, kind === 'finger' ? 'hand' : 'foot');
    out.counted.push(`${where}: ${s(group.length, word[0], word[1])}`);
    if (typeof plan === 'number') out.compared = true;
    if (typeof plan === 'number' && group.length !== plan) out.problems.push(`${where} has ${s(group.length, word[0], word[1])}; the plan says ${plan}.`);
    for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
      const a = group[i], b = group[j];
      const small = Math.min(area(a.box), area(b.box));
      if (small > 0 && overlap(a.box, b.box) / small > FUSED_OVERLAP) {
        out.problems.push(`${a.label} and ${b.label} look fused (their shapes overlap ${Math.round((overlap(a.box, b.box) / small) * 100)}%); draw each ${word[0]} as its own shape with a gap or line.`);
      }
    }
  }
}

const rowOf = (owner: string): 'upper' | 'lower' | null => (/upper|top/i.test(owner) ? 'upper' : /lower|bottom/i.test(owner) ? 'lower' : null);

function teeth(shapes: readonly ShapeBox[], counts: PlanPartCounts | null, out: ShapeCheck) {
  const found = items(shapes, 'tooth');
  if (!found.length) return;
  const mouth = shapes.find((x) => /^mouth\b/i.test(x.name.split('/').pop() ?? ''));
  const all = found.reduce<Item['box']>((b, t) => union(b, t.box), found[0].box);
  const mid = cx(mouth?.bounds ?? all);
  const rows = new Map<string, Item[]>();
  for (const t of found) rows.set(rowOf(t.owner) ?? 'all', [...(rows.get(rowOf(t.owner) ?? 'all') ?? []), t]);
  for (const [row, ts] of rows) {
    const name = row === 'all' ? 'teeth' : `${row} teeth`;
    out.counted.push(`${s(ts.length, row === 'all' ? 'tooth' : `${row} tooth`, name)}`);
    const plan = row === 'upper' ? counts?.upperTeeth : row === 'lower' ? counts?.lowerTeeth : undefined;
    if (typeof plan === 'number') out.compared = true;
    if (typeof plan === 'number' && ts.length !== plan) out.problems.push(`${s(ts.length, `${row} tooth`, name)} drawn; the plan says ${plan}.`);
    // mirror: every tooth needs a partner of similar width on the other side of the middle (or sits on the middle)
    const left = new Set(ts);
    for (const t of ts) {
      if (!left.has(t)) continue;
      const tol = Math.max(1, t.box[2] * 0.35);
      if (Math.abs(cx(t.box) - mid) <= tol) { left.delete(t); continue; }
      const want = 2 * mid - cx(t.box);
      const partner = ts.find((u) => u !== t && left.has(u) && Math.abs(cx(u.box) - want) <= tol && u.box[2] >= t.box[2] * 0.7 && u.box[2] <= t.box[2] / 0.7);
      if (partner) { left.delete(t); left.delete(partner); }
    }
    if (left.size) out.problems.push(`The ${name} are not mirrored: ${[...left].map((t) => t.label).slice(0, 4).join(', ')} ${left.size === 1 ? 'has' : 'have'} no matching tooth on the other side of the mouth's middle.`);
  }
}

function eyes(shapes: readonly ShapeBox[], plan: number | undefined, out: ShapeCheck) {
  const found = items(shapes, 'eye');
  if (!found.length) return;
  out.counted.push(s(found.length, 'eye', 'eyes'));
  if (typeof plan === 'number') out.compared = true;
  if (typeof plan === 'number' && found.length !== plan) out.problems.push(`${s(found.length, 'eye', 'eyes')} drawn; the plan says ${plan}.`);
  const sorted = [...found].sort((a, b) => b.box[3] - a.box[3]);
  if (sorted.length >= 2 && sorted[0].box[3] > 0 && sorted[sorted.length - 1].box[3] / sorted[0].box[3] < EYE_HEIGHT_RATIO) {
    const a = sorted[0], b = sorted[sorted.length - 1];
    out.problems.push(`The eye sizes do not match: ${b.label} is ${Math.round((1 - b.box[3] / a.box[3]) * 100)}% shorter than ${a.label}.`);
  }
}

function legs(shapes: readonly ShapeBox[], plan: number | undefined, out: ShapeCheck) {
  const found = items(shapes, 'leg');
  if (!found.length) return;
  out.counted.push(s(found.length, 'leg', 'legs'));
  if (typeof plan === 'number') out.compared = true;
  if (typeof plan === 'number' && found.length !== plan) out.problems.push(`${s(found.length, 'leg', 'legs')} drawn; the plan says ${plan}.`);
}

/** Counts and measures one part's named shapes against the plan's counts for that part (null = no counts stated). */
export function checkPartShapes(shapes: readonly ShapeBox[], counts: PlanPartCounts | null): ShapeCheck {
  const out: ShapeCheck = { status: 'not_checked', problems: [], counted: [], compared: false };
  digits(shapes, 'finger', counts?.fingersPerHand, out);
  digits(shapes, 'toe', counts?.toesPerFoot, out);
  teeth(shapes, counts, out);
  eyes(shapes, counts?.eyes, out);
  legs(shapes, counts?.legs, out);
  // 'ok' only when something was really compared with a plan number; counted alone stays 'not checked'
  out.status = out.problems.length ? 'fail' : out.counted.length && out.compared ? 'ok' : 'not_checked';
  return out;
}

/* ---------- C5: the reviewer's crop questions ---------- */

export type CropKind = 'mouth' | 'hands' | 'eyes';
/**
 * Per risky kind: a plain noun (never the subject's name) and one yes/no question per check, phrased so "yes" means
 * the defect is there. The reviewer is not asked to count: code does that (research 03).
 */
export const CROP_QUESTIONS: Record<CropKind, { noun: string; questions: string[] }> = {
  mouth: {
    noun: 'a mouth with teeth',
    questions: [
      'Are any two teeth merged into one shape with no line between them?',
      'Does any tooth on one side lack a matching tooth in the mirrored place on the other side?',
      'Is any tooth floating away from the gum line instead of growing out of it?',
      'Is the tongue wider than most of the mouth opening?',
    ],
  },
  hands: {
    noun: 'a hand or paw',
    questions: [
      'Are any two fingers joined into one shape with no gap or line between them?',
      'Does any finger bend in a direction a real finger cannot bend?',
      'Does any finger grow out of the wrong place on the hand?',
      'Is the thumb on the wrong side of the hand for the way the hand faces?',
    ],
  },
  eyes: {
    noun: 'a pair of eyes',
    questions: [
      'Is one eye clearly taller or shorter than the other (more than the head turn explains)?',
      'Do the two pupils look in different directions?',
      'Is one eye clearly higher than the other (more than the head tilt explains)?',
    ],
  },
};

/** Which crop questions a part gets (its risk tier), or null for a part that is not risky. */
export function cropKind(part: { name: string; detail?: string | null }, packs: readonly string[] = []): CropKind | null {
  return partRisk(part, packs)?.tier ?? null;
}

/** The live view's line for one checked part stage. */
export function checkLineText(name: string, stageLabel: string, r: ShapeCheck, why?: string): string {
  if (r.status === 'fail') return `${name} · ${stageLabel}: ${r.problems.slice(0, 3).join(' ')}`;
  if (r.status === 'ok') return `${name} · ${stageLabel}: counts OK (${r.counted.slice(0, 4).join('; ')}).`;
  if (!why && r.counted.length) return `${name} · ${stageLabel}: not checked — ${r.counted.slice(0, 4).join('; ')} counted; the plan gives no number to compare.`;
  return `${name} · ${stageLabel}: not checked — ${why ?? 'no finger, toe, tooth, eye or leg shapes were named in the stage report.'}`;
}
