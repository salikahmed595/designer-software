/**
 * AI-render route step 4 (plan §(a)): one mask per part from the closed shapes of the locked line art. Plain code, no AI.
 * A line pixel is dark and opaque; every other pixel belongs to a region (4-neighbour fill). Regions that touch the
 * picture edge are background; tiny regions (eye glints, gaps) are left out.
 */
import type { Rgba } from '../src/state/sellable';

export const MAX_PARTS = 24;

export interface PartMask { name: string; mask: Uint8Array; pixels: number }

export function isLinePixel(img: Rgba, i: number): boolean {
  const o = i * 4;
  const a = img.data[o + 3];
  if (a < 128) return false;
  const lum = 0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2];
  return lum < 128;
}

export function partMasks(img: Rgba): PartMask[] {
  const { width: w, height: h } = img;
  const n = w * h;
  const label = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (isLinePixel(img, i)) label[i] = -2;
  const regions: { id: number; pixels: number; edge: boolean }[] = [];
  const stack = new Int32Array(n);
  for (let start = 0; start < n; start++) {
    if (label[start] !== -1) continue;
    const id = regions.length;
    let top = 0;
    let pixels = 0;
    let edge = false;
    stack[top++] = start;
    label[start] = id;
    while (top > 0) {
      const p = stack[--top];
      pixels++;
      const x = p % w;
      const y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      if (x > 0 && label[p - 1] === -1) { label[p - 1] = id; stack[top++] = p - 1; }
      if (x < w - 1 && label[p + 1] === -1) { label[p + 1] = id; stack[top++] = p + 1; }
      if (y > 0 && label[p - w] === -1) { label[p - w] = id; stack[top++] = p - w; }
      if (y < h - 1 && label[p + w] === -1) { label[p + w] = id; stack[top++] = p + w; }
    }
    regions.push({ id, pixels, edge });
  }
  const minPixels = Math.max(64, Math.round(n * 0.002));
  const kept = regions.filter((r) => !r.edge && r.pixels >= minPixels).sort((a, b) => b.pixels - a.pixels).slice(0, MAX_PARTS);
  return kept.map((r, k) => {
    const mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (label[i] === r.id) mask[i] = 1;
    return { name: `part-${k + 1}`, mask, pixels: r.pixels };
  });
}

/** A mask as a PNG: white where the part is, see-through elsewhere. */
export function maskToRgba(mask: Uint8Array, width: number, height: number): Rgba {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < mask.length; i++) if (mask[i]) data.set([255, 255, 255, 255], i * 4);
  return { width, height, data };
}

/**
 * A simple demo drawing (head, ears, body, arms) for the mock run only: black lines on white.
 * It stands in for a designer's line art so the route can be shown without a client file.
 */
export function sampleLineArt(size = 768): Rgba {
  const data = new Uint8Array(size * size * 4).fill(255);
  const s = size / 768;
  const t = Math.max(1.5, 4 * s); // half the line width
  const ellipses = [
    { cx: 384, cy: 250, rx: 125, ry: 115 }, // head
    { cx: 384, cy: 540, rx: 150, ry: 175 }, // body
    { cx: 205, cy: 520, rx: 45, ry: 120 }, // left arm
    { cx: 563, cy: 520, rx: 45, ry: 120 }, // right arm
    { cx: 300, cy: 140, rx: 45, ry: 70 }, // left ear
    { cx: 468, cy: 140, rx: 45, ry: 70 }, // right ear
    { cx: 384, cy: 560, rx: 70, ry: 80 }, // belly patch
  ].map((e) => ({ cx: e.cx * s, cy: e.cy * s, rx: e.rx * s, ry: e.ry * s }));
  const eyes = [{ cx: 340 * s, cy: 240 * s }, { cx: 428 * s, cy: 240 * s }];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let ink = false;
      for (const e of ellipses) {
        const dx = (x - e.cx) / e.rx;
        const dy = (y - e.cy) / e.ry;
        const d = Math.sqrt(dx * dx + dy * dy);
        // distance to the outline, roughly in pixels
        if (Math.abs(d - 1) * Math.min(e.rx, e.ry) <= t) { ink = true; break; }
      }
      if (!ink) for (const e of eyes) if (Math.hypot(x - e.cx, y - e.cy) <= 12 * s) { ink = true; break; }
      if (ink) data.set([20, 20, 24, 255], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}
