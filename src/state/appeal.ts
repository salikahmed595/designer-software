/**
 * The appeal check of the final concept (build plan 2026-12-05, wave 3 addition `appeal`; research report 07).
 *
 * A concept can have every count right and still look stiff: front view, straight spine, mirrored arms, a box body,
 * no overlaps, a cat face on a reptile. Eight of the twelve appeal rules (studio guide rules/anatomy/appeal-and-pose.md)
 * can be measured from the concept's shapes; server/appeal.ts measures them, this file turns the numbers into
 * plain pass / fail lines with the fix.
 *
 * ADVISORY ONLY: shown with the concept checklist; it never fails an attempt and never blocks "Approve final concept".
 * Thresholds marked (est.) are studio estimates from report 07, not published values.
 */

export type AppealItemId = 'gesture' | 'mirror' | 'limbs' | 'head' | 'pear' | 'view' | 'face28' | 'spikes';
export type AppealStatus = 'pass' | 'fail' | 'not_checked';

export interface AppealItem {
  id: AppealItemId;
  /** the rule number in the studio guide (rules/anatomy/appeal-and-pose.md) */
  rule: number;
  label: string;
  status: AppealStatus;
  /** the measured value, rounded (degrees, a 0-1 ratio, …); null when not measured */
  value: number | null;
  /** what was measured, in plain words */
  detail: string;
  /** the smallest fix, when it failed */
  fix: string | null;
}

export interface AppealResult {
  /** always true: shown to the designer, never used to fail or block anything */
  advisory: true;
  at: number;
  /** passed of checked (the "appeal score") */
  passed: number;
  checked: number;
  items: AppealItem[];
  /** why nothing or little could be measured (plain words), or null */
  note: string | null;
}

/** The thresholds (report 07 §4). */
export const APPEAL_LIMITS = {
  /** line of action: at least this many degrees off vertical (est.) */
  gestureDeg: 10,
  /** the body silhouette and its flip overlap less than this (IoU, est.) */
  mirrorIou: 0.85,
  /** limbs are twins when both their angle and their height differ by no more than these (report 07) … */
  limbDeg: 15,
  limbHeightPct: 5,
  /** … or when one limb, flipped onto the other side, covers it this much (IoU, est.: blob-shaped chibi limbs have no clear angle) */
  limbOverlap: 0.6,
  /** chibi: the head is 1/3 to 1/2 of the figure height (a little slack for the outline) */
  headMin: 0.3,
  headMax: 0.53,
  /** pear: the torso's widest row is lower than this share of the torso height */
  pearLow: 0.55,
  /** 3/4 view: face centre off the head centre by more than this share of the head width */
  viewOffset: 0.1,
  /** 28 px: eyes + mouth cover at least this share of the head area (est.) */
  faceArea: 0.2,
  /** spike sizes: coefficient of variation above this (est.) */
  spikeCv: 0.3,
} as const;

/** The raw measurements; null = could not be measured (the part was not found). */
export interface AppealMetrics {
  gestureDeg: number | null;
  mirrorIou: number | null;
  /** per limb pair found: the angle difference (degrees) and the height difference (% of the figure height) */
  limbs: Array<{ pair: 'arms' | 'legs'; angleDiff: number; heightDiffPct: number; overlap: number }>;
  headRatio: number | null;
  /** where the torso is widest, 0 = top, 1 = bottom */
  widestAt: number | null;
  /** face centre off the head centre, as a share of the head width */
  faceOffset: number | null;
  /** the snout reaches past the eyes (null = no snout or no eyes found) */
  snoutPastEyes: boolean | null;
  faceArea: number | null;
  spikeCount: number;
  spikeCv: number | null;
  /** how the parts were found, for the notes */
  found: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const r1 = (n: number) => Math.round(n * 10) / 10;
const pct = (n: number) => `${Math.round(n * 100)} %`;

const item = (id: AppealItemId, rule: number, label: string, status: AppealStatus, value: number | null, detail: string, fix: string | null): AppealItem =>
  ({ id, rule, label, status, value, detail, fix: status === 'fail' ? fix : null });

/** The eight code-checkable items from the measurements. */
export function appealItems(m: AppealMetrics): AppealItem[] {
  const L = APPEAL_LIMITS;
  const out: AppealItem[] = [];
  out.push(m.gestureDeg === null
    ? item('gesture', 1, 'Line of action curves', 'not_checked', null, 'The head and body could not be found.', null)
    : item('gesture', 1, 'Line of action curves', m.gestureDeg >= L.gestureDeg ? 'pass' : 'fail', r1(m.gestureDeg),
      `The head-torso-hips line leans or bends ${r1(m.gestureDeg)}° from vertical (needs ${L.gestureDeg}° or more).`,
      'Draw the line of action first as a C or S curve and hang the head, torso and hips on it; the tail continues the curve.'));
  out.push(m.mirrorIou === null
    ? item('mirror', 2, 'Not a mirror image', 'not_checked', null, 'The body silhouette could not be found.', null)
    : item('mirror', 2, 'Not a mirror image', m.mirrorIou < L.mirrorIou ? 'pass' : 'fail', r2(m.mirrorIou),
      `The body and its left-right flip overlap ${pct(m.mirrorIou)} (must be under ${pct(L.mirrorIou)}).`,
      'Turn the body to a 3/4 view and give each side its own shape; never build one side and flip it.'));
  if (!m.limbs.length) out.push(item('limbs', 3, 'Limbs not twinned', 'not_checked', null, 'No left and right arms or legs were found.', null));
  else {
    const twins = m.limbs.filter((l) => (l.angleDiff <= L.limbDeg && l.heightDiffPct <= L.limbHeightPct) || l.overlap >= L.limbOverlap);
    const worst = twins[0] ?? m.limbs[0];
    out.push(item('limbs', 3, 'Limbs not twinned', twins.length ? 'fail' : 'pass', r2(worst.overlap),
      m.limbs.map((l) => `${l.pair}: ${r1(l.angleDiff)}° apart, ${r1(l.heightDiffPct)} % height apart, ${pct(l.overlap)} alike when flipped`).join('; ') + ` (twins when within ${L.limbDeg}° and ${L.limbHeightPct} %, or ${pct(L.limbOverlap)} alike or more).`,
      `Redraw the ${twins.map((t) => t.pair).join(' and the ') || 'limbs'}: one action limb (raised, turned) and one support limb (tucked or low), never a flipped copy.`));
  }
  out.push(m.headRatio === null
    ? item('head', 4, 'Head 1/3 to 1/2 of the figure', 'not_checked', null, 'The head could not be found.', null)
    : item('head', 4, 'Head 1/3 to 1/2 of the figure', m.headRatio >= L.headMin && m.headRatio <= L.headMax ? 'pass' : 'fail', r2(m.headRatio),
      `The head is ${pct(m.headRatio)} of the figure height (chibi: 33-50 %).`,
      m.headRatio < L.headMin ? 'Make the head bigger (2 to 3 heads tall).' : 'Make the body taller or the head smaller (2 to 3 heads tall), unless a 1.5-head emote was asked for.'));
  out.push(m.widestAt === null
    ? item('pear', 5, 'Pear body, widest low', 'not_checked', null, 'The torso could not be found.', null)
    : item('pear', 5, 'Pear body, widest low', m.widestAt > L.pearLow ? 'pass' : 'fail', r2(m.widestAt),
      `The torso is widest ${pct(m.widestAt)} of the way down (must be lower than ${pct(L.pearLow)}).`,
      'Narrow the shoulders and widen the hips and thighs: a pear, not a box.'));
  out.push(m.faceOffset === null
    ? item('view', 7, '3/4 view: face off centre', 'not_checked', null, 'The head or the face (eyes, mouth, snout) could not be found.', null)
    : item('view', 7, '3/4 view: face off centre', m.faceOffset > L.viewOffset ? 'pass' : 'fail', r2(m.faceOffset),
      `The face centre is ${pct(m.faceOffset)} of the head width off the head centre (3/4 view needs more than ${pct(L.viewOffset)})${m.snoutPastEyes === null ? '' : m.snoutPastEyes ? '; the snout reaches past the eyes' : '; the snout does not reach past the eyes'}.`,
      'Turn the head 30-40° to a 3/4 view (default for creatures unless the brief asks for front); the snout points to the near side, past the eyes.'));
  out.push(m.faceArea === null
    ? item('face28', 10, 'Face reads at 28 px', 'not_checked', null, 'The eyes, mouth or head could not be found.', null)
    : item('face28', 10, 'Face reads at 28 px', m.faceArea >= L.faceArea ? 'pass' : 'fail', r2(m.faceArea),
      `Eyes and mouth cover ${pct(m.faceArea)} of the head (needs ${pct(L.faceArea)} or more to read at 28 px).`,
      'Make the eyes and mouth bigger and bolder; merge small teeth into 3-5 bold ones.'));
  out.push(m.spikeCv === null
    ? item('spikes', 11, 'Spike sizes vary', 'not_checked', null, m.spikeCount ? `Only ${m.spikeCount} spike${m.spikeCount === 1 ? '' : 's'} found (needs 3 or more to compare).` : 'No spikes or plates found.', null)
    : item('spikes', 11, 'Spike sizes vary', m.spikeCv > L.spikeCv ? 'pass' : 'fail', r2(m.spikeCv),
      `${m.spikeCount} spikes; their sizes vary by ${r2(m.spikeCv)} (coefficient of variation; needs more than ${L.spikeCv}).`,
      'Use a few big spikes and many small ones, shrinking toward the tail tip.'));
  return out;
}

/** The whole result: the items, the score (passed of checked) and a note when little could be measured. */
export function appealResult(m: AppealMetrics, at: number): AppealResult {
  const items = appealItems(m);
  const checked = items.filter((i) => i.status !== 'not_checked').length;
  const passed = items.filter((i) => i.status === 'pass').length;
  const note = checked === 0
    ? 'Nothing could be measured: name the shape groups by part (head, eye, mouth, snout, body, arm, leg, tail, spike) so the check can find them.'
    : checked < items.length ? `${items.length - checked} of ${items.length} items could not be measured (parts not found by name).` : null;
  return { advisory: true, at, passed, checked, items, note };
}

/** "5 of 8 appeal checks pass" (or "not measured"). */
export function appealSummary(r: AppealResult): string {
  return r.checked ? `${r.passed} of ${r.checked} appeal checks pass` : 'Appeal not measured';
}
