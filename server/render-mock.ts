/**
 * The MOCK render engine for the AI-render route. No AI model runs: each part is filled with its flat colour and
 * given a simple two-tone shade from a different light direction per version, and the line art is put back on top
 * untouched. It proves the route (inputs, 3–4 outputs, licence list, gates) until ComfyUI is installed (thread R4).
 * Mock pictures are marked mock everywhere and can never be delivered (canDeliver in src/state/render-route.ts).
 */
import type { Rgba } from '../src/state/sellable';
import type { LicenceList } from '../src/state/render-route';
import { isLinePixel } from './render-masks';

export interface RenderPart { name: string; mask: Uint8Array; colour: string }
export interface RenderInput { lineArt: Rgba; parts: RenderPart[]; style: string; count: number }
export interface RenderOutput { renders: Rgba[]; licences: LicenceList }
export interface CleanupOutput { image: Rgba; licences: LicenceList }
export interface RenderEngine {
  name: string;
  /** true for the mock: its pictures are for testing the route only */
  mock: boolean;
  render(input: RenderInput): Promise<RenderOutput>;
  /** L4: clean a designer's rough sketch into line art (same size; the designer fixes it afterwards) */
  cleanup(rough: Rgba): Promise<CleanupOutput>;
}

/** Brightness of pixel i as seen on white paper (0 dark … 255 white). */
function inkOnWhite(img: Rgba, i: number): number {
  const o = i * 4;
  const a = img.data[o + 3] / 255;
  const l = 0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2];
  return l * a + 255 * (1 - a);
}

/**
 * The MOCK cleanup: plain thresholding, no AI. Pencil marks darker than the cut become solid black line, the rest
 * white paper, and lone dark dots (no dark neighbour) are dropped as specks.
 */
export function mockCleanup(rough: Rgba): Rgba {
  const { width: w, height: h } = rough;
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) dark[i] = inkOnWhite(rough, i) < 170 ? 1 : 0;
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i - x) / w;
    let near = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if ((dx || dy) && x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) near += dark[i + dy * w + dx];
    }
    out.set(dark[i] && near > 0 ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4);
  }
  return { width: w, height: h, data: out };
}

/** Light directions, one per version (x right, y down). */
const LIGHTS: Array<[number, number]> = [[-0.7, -0.7], [0.7, -0.7], [0, -1], [-1, 0.2]];
const BACKGROUNDS: Array<[number, number, number]> = [[246, 244, 240], [240, 244, 248], [248, 242, 236], [242, 246, 242]];

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [200, 200, 200];
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function shadeOne(input: RenderInput, light: [number, number], bg: [number, number, number]): Rgba {
  const { width: w, height: h } = input.lineArt;
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) out.set([bg[0], bg[1], bg[2], 255], i * 4);
  for (const part of input.parts) {
    // the part's box: shade by where a pixel sits in it, seen from the light
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (let i = 0; i < part.mask.length; i++) {
      if (!part.mask[i]) continue;
      const x = i % w, y = (i - x) / w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const rx = Math.max(1, (x1 - x0) / 2), ry = Math.max(1, (y1 - y0) / 2);
    const [r, g, b] = hexToRgb(part.colour);
    for (let i = 0; i < part.mask.length; i++) {
      if (!part.mask[i]) continue;
      const x = i % w, y = (i - x) / w;
      const facing = ((x - cx) / rx) * light[0] + ((y - cy) / ry) * light[1]; // >0 faces the light
      // house soft cel: a lit tone, a shadow tone and a short soft blend between them
      const k = facing > 0.15 ? 1.08 : facing < -0.15 ? 0.72 : 0.72 + ((facing + 0.15) / 0.3) * 0.36;
      out.set([Math.min(255, Math.round(r * k)), Math.min(255, Math.round(g * k)), Math.min(255, Math.round(b * k)), 255], i * 4);
    }
  }
  // the human line art goes back on top, pixel for pixel
  for (let i = 0; i < w * h; i++) {
    if (isLinePixel(input.lineArt, i)) out.set(input.lineArt.data.subarray(i * 4, i * 4 + 4), i * 4);
  }
  return { width: w, height: h, data: out };
}

export const mockEngine: RenderEngine = {
  name: 'mock',
  mock: true,
  async render(input) {
    const count = Math.min(4, Math.max(3, input.count));
    const renders = Array.from({ length: count }, (_, v) => shadeOne(input, LIGHTS[v], BACKGROUNDS[v]));
    return { renders, licences: { engine: 'mock', mock: true, models: [], note: 'Mock render: no AI model was used. Test pictures only; never delivered.' } };
  },
  async cleanup(rough) {
    return { image: mockCleanup(rough), licences: { engine: 'mock', mock: true, models: [], note: 'Mock cleanup: no AI model was used. Test pictures only; never delivered.' } };
  },
};

/** Placeholder until thread R4 installs ComfyUI on this PC: it refuses with a plain message. */
export const comfyUiNotInstalled: RenderEngine = {
  name: 'comfyui',
  mock: false,
  async render() {
    throw new Error('The AI colour engine (ComfyUI) is not installed on this PC yet. Use the mock engine (LUMORA_RENDER_ENGINE=mock) for now.');
  },
  async cleanup() {
    throw new Error('The AI line cleanup (ComfyUI) is not installed on this PC yet. Use the mock engine (LUMORA_RENDER_ENGINE=mock) for now.');
  },
};

export function renderEngineFromEnv(value: string | undefined): RenderEngine {
  return value?.trim() === 'comfyui' ? comfyUiNotInstalled : mockEngine;
}
