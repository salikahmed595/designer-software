/**
 * The concept gate (build plan 2026-12-05, thread concept-gate; ideas B1 + C1).
 *
 * B1: the owner's rule is that nothing is drawn in Photoshop or Illustrator until the designer has approved a concept
 * image of the FINAL artwork. A thumbnail is only a direction. So picking a thumbnail starts ONE detailed final
 * concept, drawn on the stronger model (role `concept`, Opus by default) from the picked thumbnail and the plan; it
 * stays agent-drawn vector shapes (no generated pixels). Production is enqueued only by "Approve final concept".
 * The designer can redraw the final concept with a note, or go back to new thumbnails.
 *
 * C1: a plan part whose rendered SVG has no drawn pixel at all fails the attempt with "part X drew nothing"
 * (run 2: a concept came back without eyes and teeth and nobody noticed until production).
 */
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  PICK_FIRST, thumbnailChoices, transition, type ConceptVersion, type Orchestration, type TransitionResult,
} from '../src/state/orchestration';

export { PICK_FIRST };

export type ConceptStep = 'thumbnails' | 'final';
/** The option label of a final concept version (thumbnails are A, B, C). */
export const FINAL_OPTION = 'Final';

/** 'final' only with a picked version on record (a job can never get stuck between the two steps). */
export const conceptStep = (o: Orchestration): ConceptStep =>
  (o.concept.step === 'final' && o.concept.versions.some((x) => x.version === o.concept.picked) ? 'final' : 'thumbnails');

const label = (v: ConceptVersion): string => (v.option ? `Thumbnail ${v.option} (v${v.version})` : `Concept v${v.version}`);

/**
 * The designer picks one thumbnail of the newest round that passed its checks. Nothing is locked and production is
 * not started: the job goes back to CONCEPT_GENERATING to draw the final concept from this pick.
 */
export function pickThumbnail(o: Orchestration, version: number, sha256OnDisk: string, by: string, at: number): TransitionResult {
  if (o.state !== 'CONCEPT_REVIEW') return { ok: false, error: 'There are no thumbnails waiting for a pick.' };
  if (conceptStep(o) === 'final') return { ok: false, error: 'The final concept is waiting for you: approve it, or say what to change.' };
  const picked = thumbnailChoices(o).find((x) => x.version === version);
  if (!picked) {
    const exists = o.concept.versions.find((x) => x.version === version);
    return { ok: false, error: exists && !exists.qa.passed ? 'This thumbnail did not pass the automatic checks.' : 'Only a thumbnail from the newest round can be picked.' };
  }
  if (picked.sha256 !== sha256OnDisk) return { ok: false, error: 'The thumbnail file changed after it was made, so it cannot be picked.' };
  const moved = transition(o, 'CONCEPT_GENERATING', {
    actor: 'designer', at, evidence: [picked.file],
    reason: `${label(picked)} picked by ${by} — drawing the final concept from it (nothing is drawn in the apps until the final concept is approved)`,
  });
  if (!moved.ok) return moved;
  return { ok: true, orchestration: { ...moved.orchestration, concept: { ...moved.orchestration.concept, step: 'final', picked: version, attempts: 0, locked: null } } };
}

/** "None of these directions": leave the final step; the next round makes new thumbnails. */
export const backToThumbnails = (o: Orchestration): Orchestration => ({ ...o, concept: { ...o.concept, step: 'thumbnails', picked: null } });

/** Added to the concept prompt of the final concept run. */
export const FINAL_CONCEPT_HINT = [
  'This is the FINAL concept, not a thumbnail. The designer picked one thumbnail as the direction; Read its picture (and its SVG, if listed) first.',
  'Keep its composition, pose, camera, palette and mood. Now draw the whole design at full, finished detail — every plan part complete (face, eyes, mouth, teeth, hands and fingers where the plan has them), clean closed shapes, final line weights and colours — exactly as the finished artwork should look.',
  'Production copies this concept faithfully, part by part, so anything missing or wrong here will be missing or wrong in the artwork.',
].join(' ');

export interface FinalConceptStart { png: string; svg: string | null; description: string | null }

/** In the final step: the prompt note and the request extras (stronger model, the picked thumbnail as the start). */
export function finalConceptRequest(o: Orchestration, jobRoot: string): { hint: string; request: { role: 'concept'; startFrom: FinalConceptStart } } | null {
  if (conceptStep(o) !== 'final') return null;
  const picked = o.concept.versions.find((x) => x.version === o.concept.picked);
  if (!picked) return null;
  return {
    hint: FINAL_CONCEPT_HINT,
    request: {
      role: 'concept',
      startFrom: { png: path.join(jobRoot, picked.file), svg: picked.vector ? path.join(jobRoot, picked.vector.final) : null, description: picked.description ?? null },
    },
  };
}

/** The view's status line in the final step (null = the usual one). */
export function finalConceptMessage(o: Orchestration, attempts: number, max: number): string | null {
  if (conceptStep(o) !== 'final') return null;
  if (o.state === 'CONCEPT_GENERATING') return `Drawing the final concept from your pick (attempt ${attempts} of ${max})… Nothing is drawn in the apps until you approve it.`;
  if (o.state === 'CONCEPT_REVIEW') return 'The final concept is ready. Approve it to start drawing, or say what to change. Nothing is drawn until you approve.';
  return null;
}

/* ---------- C1: a part that drew nothing ---------- */

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * How many pixels of a PNG are drawn (not fully see-through). Reads 8-bit, non-interlaced PNGs (what the browser
 * render makes); a picture without an alpha channel counts every pixel as drawn. null = it could not be read.
 */
export function drawnPixels(png: Buffer): number | null {
  try {
    if (png.length < 33 || !png.subarray(0, 8).equals(SIG)) return null;
    let pos = 8;
    let width = 0, height = 0, depth = 0, color = -1, interlace = 0;
    let trns: Buffer | null = null;
    const idat: Buffer[] = [];
    while (pos + 8 <= png.length) {
      const len = png.readUInt32BE(pos);
      const type = png.toString('latin1', pos + 4, pos + 8);
      const data = png.subarray(pos + 8, pos + 8 + len);
      if (type === 'IHDR') {
        width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; color = data[9]; interlace = data[12];
      } else if (type === 'tRNS') trns = data;
      else if (type === 'IDAT') idat.push(data);
      else if (type === 'IEND') break;
      pos += 12 + len;
    }
    const ch = CHANNELS[color];
    if (!width || !height || depth !== 8 || interlace !== 0 || !ch) return null;
    const hasAlpha = color === 4 || color === 6 || (color === 3 && trns !== null);
    if (!hasAlpha) return width * height;
    const raw = inflateSync(Buffer.concat(idat));
    const stride = width * ch;
    if (raw.length < height * (stride + 1)) return null;
    let prev = Buffer.alloc(stride);
    let drawn = 0;
    for (let y = 0; y < height; y++) {
      const f = raw[y * (stride + 1)];
      const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
      for (let i = 0; i < stride; i++) {
        const a = i >= ch ? line[i - ch] : 0;
        const b = prev[i];
        const c = i >= ch ? prev[i - ch] : 0;
        line[i] = (line[i] + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth(a, b, c) : 0)) & 0xff;
      }
      for (let x = 0; x < width; x++) {
        const alpha = color === 3 ? (trns && line[x] < trns.length ? trns[line[x]] : 255) : line[x * ch + ch - 1];
        if (alpha > 0) drawn++;
      }
      prev = line;
    }
    return drawn;
  } catch {
    return null;
  }
}

/** The attempt's error when any plan part drew nothing, else null. A picture it cannot read is never called empty. */
export function emptyPartsError(parts: Array<{ id: string; name: string; png: Buffer }>): string | null {
  const empty = parts.filter((p) => drawnPixels(p.png) === 0);
  if (!empty.length) return null;
  return `The preview could not be used: ${empty.map((p) => `part "${p.id}" (${p.name}) drew nothing`).join('; ')}.`;
}
