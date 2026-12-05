/**
 * The appeal check of the final concept (build plan 2026-12-05, wave 3 addition `appeal`; research report 07).
 *
 * Reads the concept's per-part SVGs (plain drawing only: server/preview.ts sanitizeSvg) without a browser: every
 * shape is flattened to polygons (paths, rects, circles, ellipses, polygons, lines, <use>, transforms) and filled
 * into a coarse grid. Each shape gets a body-part role from its names: its own id, the <use> target, the comment
 * above it, the group it sits in, then the asset's own name ("Left arm", "Tail"). From those masks it measures the
 * eight code-checkable appeal items (src/state/appeal.ts): line of action, mirror score, limb twins, head ratio,
 * pear body, 3/4 view, face area at 28 px and spike size variety.
 *
 * ADVISORY ONLY: it never throws, never fails an attempt and never blocks "Approve final concept". Shapes it cannot
 * read are skipped; items whose parts are not found are "not checked".
 */
import { APPEAL_LIMITS, appealResult, type AppealMetrics, type AppealResult } from '../src/state/appeal';

/** The studio guide's pack (rules/anatomy/appeal-and-pose.md, synced by npm run anatomy:sync). */
export const APPEAL_PACK = 'appeal-and-pose';

export interface AppealAsset { id: string; name: string; svg: string }

/** The grid the shapes are filled into (cells on the longer side). */
export const APPEAL_GRID = 256;
const MAX_SVG_CHARS = 2_000_000;
const MAX_SHAPES = 5000;
const MAX_USE_DEPTH = 8;

/* ---------- a tiny XML reader (the SVG is already sanitised plain drawing) ---------- */

interface XNode { tag: string; attrs: Record<string, string>; children: XNode[]; comment: string | null }

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => ENT[e]);

function parseXml(text: string): XNode | null {
  const root: XNode = { tag: '#root', attrs: {}, children: [], comment: null };
  const stack: XNode[] = [root];
  const lastComment = new Map<XNode, string | null>();
  const re = /<!--([\s\S]*?)-->|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!\[CDATA\[[\s\S]*?\]\]>|<[!?][^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const parent = stack[stack.length - 1];
    if (m[1] !== undefined) { lastComment.set(parent, m[1].trim()); continue; }
    if (m[2] !== undefined) {
      const i = stack.map((n) => n.tag).lastIndexOf(m[2]);
      if (i > 0) stack.length = i;
      continue;
    }
    if (m[3] === undefined) continue;
    const attrs: Record<string, string> = {};
    const ar = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    while ((a = ar.exec(m[4] ?? ''))) attrs[a[1]] = decode(a[2] ?? a[3] ?? '');
    const node: XNode = { tag: m[3].replace(/^svg:/, ''), attrs, children: [], comment: lastComment.get(parent) ?? null };
    parent.children.push(node);
    if (!m[5]) stack.push(node);
  }
  return root.children.find((c) => c.tag === 'svg') ?? null;
}

/* ---------- transforms ---------- */

type Mat = [number, number, number, number, number, number]; // a b c d e f
const ID: Mat = [1, 0, 0, 1, 0, 0];
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const nums = (s: string): number[] => (s.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);

function parseTransform(s: string | undefined): Mat {
  if (!s) return ID;
  let out: Mat = ID;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const v = nums(m[2]);
    let t: Mat = ID;
    if (m[1] === 'matrix' && v.length >= 6) t = [v[0], v[1], v[2], v[3], v[4], v[5]];
    else if (m[1] === 'translate') t = [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0];
    else if (m[1] === 'scale') t = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    else if (m[1] === 'rotate') {
      const r = ((v[0] ?? 0) * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
      const rot: Mat = [c, sn, -sn, c, 0, 0];
      t = v.length >= 3 ? mul(mul([1, 0, 0, 1, v[1], v[2]], rot), [1, 0, 0, 1, -v[1], -v[2]]) : rot;
    } else if (m[1] === 'skewX') t = [1, 0, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 1, 0, 0];
    else if (m[1] === 'skewY') t = [1, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
    out = mul(out, t);
  }
  return out;
}

/* ---------- geometry: every shape as polygons (local coordinates) ---------- */

type Pt = [number, number];
type Poly = { pts: Pt[]; closed: boolean };

function pathPolys(d: string): Poly[] {
  const toks = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  const polys: Poly[] = [];
  let cur: Pt[] = [];
  let x = 0, y = 0, sx = 0, sy = 0, cmd = '', lcx = 0, lcy = 0, lqx = 0, lqy = 0, prev = '';
  let i = 0;
  const num = () => Number(toks[i++]);
  const has = () => i < toks.length && !/^[A-Za-z]$/.test(toks[i]);
  const flush = (closed: boolean) => { if (cur.length > 1) polys.push({ pts: cur, closed }); cur = []; };
  const cubic = (x1: number, y1: number, x2: number, y2: number, ex: number, ey: number) => {
    for (let k = 1; k <= 12; k++) {
      const t = k / 12, u = 1 - t;
      cur.push([u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex, u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey]);
    }
  };
  const quad = (x1: number, y1: number, ex: number, ey: number) => {
    for (let k = 1; k <= 10; k++) {
      const t = k / 10, u = 1 - t;
      cur.push([u * u * x + 2 * u * t * x1 + t * t * ex, u * u * y + 2 * u * t * y1 + t * t * ey]);
    }
  };
  const arc = (rx: number, ry: number, rotDeg: number, large: boolean, sweep: boolean, ex: number, ey: number) => {
    if (!rx || !ry) { cur.push([ex, ey]); return; }
    rx = Math.abs(rx); ry = Math.abs(ry);
    const phi = (rotDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi);
    const dx = (x - ex) / 2, dy = (y - ey) / 2;
    const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy;
    const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const num2 = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
    const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num2 / den));
    const cx1 = (co * rx * y1) / ry, cy1 = (-co * ry * x1) / rx;
    const cx = cp * cx1 - sp * cy1 + (x + ex) / 2, cy = sp * cx1 + cp * cy1 + (y + ey) / 2;
    const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
    let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    if (sweep && dt < 0) dt += 2 * Math.PI;
    for (let k = 1; k <= 16; k++) {
      const t = t1 + (dt * k) / 16;
      cur.push([cx + rx * Math.cos(t) * cp - ry * Math.sin(t) * sp, cy + rx * Math.cos(t) * sp + ry * Math.sin(t) * cp]);
    }
  };
  while (i < toks.length) {
    if (/^[A-Za-z]$/.test(toks[i])) cmd = toks[i++];
    else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    if (C === 'Z') { flush(true); x = sx; y = sy; prev = 'Z'; if (has()) cmd = ''; continue; }
    if (!has()) { if (C !== 'Z') { cmd = ''; } continue; }
    if (C === 'M') {
      flush(false); x = ox + num(); y = oy + num(); sx = x; sy = y; cur = [[x, y]];
      cmd = rel ? 'l' : 'L';
    } else if (C === 'L') { x = ox + num(); y = oy + num(); cur.push([x, y]); }
    else if (C === 'H') { x = (rel ? x : 0) + num(); cur.push([x, y]); }
    else if (C === 'V') { y = (rel ? y : 0) + num(); cur.push([x, y]); }
    else if (C === 'C') {
      const x1 = ox + num(), y1 = oy + num(), x2 = ox + num(), y2 = oy + num(), ex = ox + num(), ey = oy + num();
      cubic(x1, y1, x2, y2, ex, ey); lcx = x2; lcy = y2; x = ex; y = ey;
    } else if (C === 'S') {
      const x1 = prev === 'C' || prev === 'S' ? 2 * x - lcx : x, y1 = prev === 'C' || prev === 'S' ? 2 * y - lcy : y;
      const x2 = ox + num(), y2 = oy + num(), ex = ox + num(), ey = oy + num();
      cubic(x1, y1, x2, y2, ex, ey); lcx = x2; lcy = y2; x = ex; y = ey;
    } else if (C === 'Q') {
      const x1 = ox + num(), y1 = oy + num(), ex = ox + num(), ey = oy + num();
      quad(x1, y1, ex, ey); lqx = x1; lqy = y1; x = ex; y = ey;
    } else if (C === 'T') {
      const x1 = prev === 'Q' || prev === 'T' ? 2 * x - lqx : x, y1 = prev === 'Q' || prev === 'T' ? 2 * y - lqy : y;
      const ex = ox + num(), ey = oy + num();
      quad(x1, y1, ex, ey); lqx = x1; lqy = y1; x = ex; y = ey;
    } else if (C === 'A') {
      const rx = num(), ry = num(), rot = num(), large = num() !== 0, sweep = num() !== 0, ex = ox + num(), ey = oy + num();
      arc(rx, ry, rot, large, sweep, ex, ey); x = ex; y = ey;
    } else { i++; }
    if (Number.isNaN(x) || Number.isNaN(y)) return polys;
    prev = C;
  }
  flush(false);
  return polys;
}

function ellipsePoly(cx: number, cy: number, rx: number, ry: number): Poly[] {
  if (!(rx > 0) || !(ry > 0)) return [];
  const pts: Pt[] = [];
  for (let k = 0; k < 32; k++) pts.push([cx + rx * Math.cos((k / 32) * 2 * Math.PI), cy + ry * Math.sin((k / 32) * 2 * Math.PI)]);
  return [{ pts, closed: true }];
}

const num0 = (s: string | undefined, def = 0) => { const v = Number.parseFloat(s ?? ''); return Number.isFinite(v) ? v : def; };

function shapePolys(n: XNode): Poly[] {
  const a = n.attrs;
  switch (n.tag) {
    case 'path': return pathPolys(a.d ?? '');
    case 'rect': {
      const x = num0(a.x), y = num0(a.y), w = num0(a.width), h = num0(a.height);
      return w > 0 && h > 0 ? [{ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }] : [];
    }
    case 'circle': return ellipsePoly(num0(a.cx), num0(a.cy), num0(a.r), num0(a.r));
    case 'ellipse': return ellipsePoly(num0(a.cx), num0(a.cy), num0(a.rx), num0(a.ry));
    case 'line': return [{ pts: [[num0(a.x1), num0(a.y1)], [num0(a.x2), num0(a.y2)]], closed: false }];
    case 'polygon': case 'polyline': {
      const v = nums(a.points ?? '');
      const pts: Pt[] = [];
      for (let k = 0; k + 1 < v.length; k += 2) pts.push([v[k], v[k + 1]]);
      return pts.length > 1 ? [{ pts, closed: n.tag === 'polygon' }] : [];
    }
    default: return [];
  }
}

/* ---------- roles: which body part a shape is, from its names ---------- */

export type Role = 'head' | 'eye' | 'mouth' | 'snout' | 'torso' | 'arm' | 'leg' | 'tail' | 'spike' | 'effect';

const ROLE_WORDS: Array<[Role, string[]]> = [
  ['effect', ['puff', 'puffs', 'steam', 'smoke', 'fx', 'vfx', 'effect', 'effects', 'sparkle', 'sparkles', 'spark', 'sparks', 'star', 'stars', 'anger', 'vein', 'sweat', 'shadow', 'glow', 'speed', 'motion', 'impact', 'burst', 'background', 'bg', 'backdrop', 'text', 'title', 'label', 'sticker', 'border', 'halo', 'aura', 'symbol', 'icon', 'emoji', 'heart', 'hearts']],
  ['eye', ['eye', 'eyes', 'pupil', 'pupils', 'iris', 'eyeball', 'eyeballs', 'catchlight', 'catchlights', 'eyelid', 'eyelids', 'sclera']],
  ['mouth', ['mouth', 'jaw', 'jaws', 'teeth', 'tooth', 'tongue', 'fang', 'fangs', 'lip', 'lips', 'gum', 'gums']],
  ['snout', ['snout', 'muzzle', 'nose', 'nostril', 'nostrils', 'beak']],
  ['spike', ['spike', 'spikes', 'plate', 'plates', 'tplate', 'dorsal', 'scute', 'scutes', 'horn', 'horns', 'quill', 'quills', 'spine', 'spines']],
  ['tail', ['tail']],
  ['head', ['head', 'skull', 'face', 'cranium', 'cheek', 'cheeks', 'brow', 'brows', 'eyebrow', 'eyebrows', 'ear', 'ears', 'hair', 'crest', 'forehead']],
  ['arm', ['arm', 'arms', 'upper', 'fore', 'forearm', 'forearms', 'elbow', 'shoulder', 'hand', 'hands', 'palm', 'finger', 'fingers', 'thumb', 'fist', 'fists', 'wrist', 'claw', 'claws']],
  ['leg', ['leg', 'legs', 'thigh', 'thighs', 'shin', 'shins', 'knee', 'knees', 'foot', 'feet', 'toe', 'toes', 'ankle', 'calf', 'paw', 'paws']],
  ['torso', ['body', 'torso', 'belly', 'chest', 'trunk', 'tummy', 'abdomen', 'pelvis', 'hips', 'hip', 'waist', 'stomach']],
];
const WORD_ROLE = new Map<string, Role>(ROLE_WORDS.flatMap(([r, ws]) => ws.map((w) => [w, r] as const)));

/** Lower-case words of a name: "upperL" → upper l, "hL-claw0" → h l claw 0, "eye_left" → eye left. */
export function nameWords(s: string): string[] {
  return s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** The role a name says (the first role word in it), or null. "h l" (a hand id like "hL-palm") is an arm. */
export function roleOf(name: string | null | undefined): Role | null {
  if (!name) return null;
  const ws = nameWords(name);
  for (let k = 0; k < ws.length; k++) {
    const r = WORD_ROLE.get(ws[k]);
    if (r) return r;
    if (ws[k] === 'h' && (ws[k + 1] === 'l' || ws[k + 1] === 'r')) return 'arm';
  }
  return null;
}

/* ---------- styles ---------- */

interface Style { fill: string; stroke: string; strokeWidth: number; opacity: number; fillOpacity: number; strokeOpacity: number; hidden: boolean; fillRule: 'nonzero' | 'evenodd' }
const BASE: Style = { fill: '#000', stroke: 'none', strokeWidth: 1, opacity: 1, fillOpacity: 1, strokeOpacity: 1, hidden: false, fillRule: 'nonzero' };

function styleOf(n: XNode, parent: Style): Style {
  const decl: Record<string, string> = { ...n.attrs };
  for (const part of (n.attrs.style ?? '').split(';')) {
    const k = part.indexOf(':');
    if (k > 0) decl[part.slice(0, k).trim()] = part.slice(k + 1).trim();
  }
  const s: Style = { ...parent, opacity: parent.opacity };
  if (decl.fill) s.fill = decl.fill.trim();
  if (decl.stroke) s.stroke = decl.stroke.trim();
  if (decl['stroke-width']) s.strokeWidth = num0(decl['stroke-width'], 1);
  if (decl.opacity) s.opacity = parent.opacity * Math.min(1, Math.max(0, num0(decl.opacity, 1)));
  if (decl['fill-opacity']) s.fillOpacity = num0(decl['fill-opacity'], 1);
  if (decl['stroke-opacity']) s.strokeOpacity = num0(decl['stroke-opacity'], 1);
  if (decl['fill-rule']) s.fillRule = decl['fill-rule'].trim() === 'evenodd' ? 'evenodd' : 'nonzero';
  if (decl.display === 'none' || decl.visibility === 'hidden') s.hidden = true;
  return s;
}
const painted = (p: string) => p !== 'none' && p !== 'transparent' && !/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(p);

/* ---------- masks ---------- */

interface Grid { w: number; h: number; scale: number }
type Mask = Uint8Array;

function fillPolys(mask: Mask, g: Grid, polys: Pt[][], evenodd: boolean): void {
  let y0 = Infinity, y1 = -Infinity;
  for (const p of polys) for (const [, y] of p) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const top = Math.max(0, Math.floor(y0)), bottom = Math.min(g.h - 1, Math.ceil(y1));
  for (let row = top; row <= bottom; row++) {
    const yc = row + 0.5;
    const xs: Array<[number, number]> = [];
    for (const p of polys) {
      for (let k = 0; k < p.length; k++) {
        const [ax, ay] = p[k], [bx, by] = p[(k + 1) % p.length];
        if (ay === by) continue;
        if ((yc >= ay && yc < by) || (yc >= by && yc < ay)) xs.push([ax + ((yc - ay) * (bx - ax)) / (by - ay), by > ay ? 1 : -1]);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a[0] - b[0]);
    let wind = 0;
    for (let k = 0; k < xs.length - 1; k++) {
      wind = evenodd ? wind ^ 1 : wind + xs[k][1];
      if (!wind) continue;
      const from = Math.max(0, Math.ceil(xs[k][0] - 0.5)), to = Math.min(g.w - 1, Math.floor(xs[k + 1][0] - 0.5));
      for (let col = from; col <= to; col++) mask[row * g.w + col] = 1;
    }
  }
}

function strokePolys(mask: Mask, g: Grid, polys: Poly[], radius: number): void {
  const r = Math.max(0.5, radius);
  for (const p of polys) {
    const n = p.closed ? p.pts.length : p.pts.length - 1;
    for (let k = 0; k < n; k++) {
      const [ax, ay] = p.pts[k], [bx, by] = p.pts[(k + 1) % p.pts.length];
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r)), x1 = Math.min(g.w - 1, Math.ceil(Math.max(ax, bx) + r));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r)), y1 = Math.min(g.h - 1, Math.ceil(Math.max(ay, by) + r));
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
        const qx = ax + t * dx - px, qy = ay + t * dy - py;
        if (qx * qx + qy * qy <= r * r) mask[y * g.w + x] = 1;
      }
    }
  }
}

interface MaskStats { area: number; cx: number; cy: number; x0: number; x1: number; y0: number; y1: number }
function stats(m: Mask, g: Grid): MaskStats | null {
  let area = 0, sx = 0, sy = 0, x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
    if (!m[y * g.w + x]) continue;
    area++; sx += x + 0.5; sy += y + 0.5;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return area ? { area, cx: sx / area, cy: sy / area, x0, x1, y0, y1 } : null;
}
const union = (g: Grid, ...ms: Array<Mask | undefined>): Mask => {
  const out = new Uint8Array(g.w * g.h);
  for (const m of ms) if (m) for (let k = 0; k < out.length; k++) if (m[k]) out[k] = 1;
  return out;
};

/* ---------- reading the assets into role masks ---------- */

interface Scene {
  g: Grid;
  roles: Map<Role | 'other', Mask>;
  /** one mask per named arm or leg piece (for left / right pairing) */
  limbs: Array<{ role: 'arm' | 'leg'; mask: Mask }>;
  shapes: number;
}

interface Ctx { ctm: Mat; style: Style; labels: Array<string | null>; groupKey: string | null; depth: number; clip: Mask | null }

const SKIP = new Set(['defs', 'clipPath', 'mask', 'symbol', 'linearGradient', 'radialGradient', 'pattern', 'marker', 'title', 'desc', 'metadata', 'style', 'text', 'filter', 'script', 'foreignObject']);
const CONTAINERS = new Set(['g', 'svg', 'a', 'switch']);
const ownName = (n: XNode): string | null => n.attrs.id ?? n.attrs['data-name'] ?? n.attrs['inkscape:label'] ?? n.attrs['aria-label'] ?? null;
const hrefOf = (n: XNode): string => (n.attrs.href ?? n.attrs['xlink:href'] ?? '').replace(/^#/, '');
const refId = (v: string | undefined): string | null => /url\(\s*['"]?#([^)'"]+)['"]?\s*\)/.exec(v ?? '')?.[1] ?? null;
/** The label a later sibling inherits from this element (its own name, or the id its <use> shows). */
const siblingName = (n: XNode, last: string | null): string | null => ownName(n) ?? (n.tag === 'use' ? hrefOf(n) || last : last);

function readAssets(assets: AppealAsset[]): Scene | null {
  let canvas: { w: number; h: number } | null = null;
  const trees: Array<{ asset: AppealAsset; svg: XNode }> = [];
  for (const a of assets) {
    if (typeof a.svg !== 'string' || a.svg.length > MAX_SVG_CHARS) continue;
    const svg = parseXml(a.svg);
    if (!svg) continue;
    const vb = nums(svg.attrs.viewBox ?? '');
    const w = vb.length === 4 ? vb[2] : num0(svg.attrs.width), h = vb.length === 4 ? vb[3] : num0(svg.attrs.height);
    if (!(w > 0 && h > 0)) continue;
    canvas ??= { w, h };
    trees.push({ asset: a, svg });
  }
  if (!canvas || !trees.length) return null;
  const scale = APPEAL_GRID / Math.max(canvas.w, canvas.h);
  const g: Grid = { w: Math.max(1, Math.round(canvas.w * scale)), h: Math.max(1, Math.round(canvas.h * scale)), scale };
  const roles = new Map<Role | 'other', Mask>();
  const limbKeys = new Map<string, { role: 'arm' | 'leg'; mask: Mask }>();
  let shapes = 0;
  const maskFor = (r: Role | 'other') => { let m = roles.get(r); if (!m) roles.set(r, (m = new Uint8Array(g.w * g.h))); return m; };

  for (const { asset, svg } of trees) {
    const ids = new Map<string, XNode>();
    const index = (n: XNode) => { if (n.attrs.id && !ids.has(n.attrs.id)) ids.set(n.attrs.id, n); n.children.forEach(index); };
    index(svg);
    const vb = nums(svg.attrs.viewBox ?? '');
    const base: Mat = vb.length === 4 ? mul([scale, 0, 0, scale, 0, 0], [1, 0, 0, 1, -vb[0], -vb[1]]) : [scale, 0, 0, scale, 0, 0];

    /** The filled area of a clipPath in the referencing element's space (null = no such clip: draw unclipped). */
    const clipMask = (id: string | null, ctm: Mat, depth = 0): Mask | null => {
      const cp = id ? ids.get(id) : undefined;
      if (!cp || cp.tag !== 'clipPath' || depth > 4) return null;
      const out = new Uint8Array(g.w * g.h);
      const at = mul(ctm, parseTransform(cp.attrs.transform));
      const add = (n: XNode, m: Mat, d: number) => {
        if (d > MAX_USE_DEPTH) return;
        const t = mul(m, parseTransform(n.attrs.transform));
        if (n.tag === 'use') { const target = ids.get(hrefOf(n)); if (target) add(target, mul(t, [1, 0, 0, 1, num0(n.attrs.x), num0(n.attrs.y)]), d + 1); return; }
        if (CONTAINERS.has(n.tag)) { n.children.forEach((ch) => add(ch, t, d + 1)); return; }
        const polys = shapePolys(n);
        if (polys.length) fillPolys(out, g, polys.map((p) => p.pts.map(([x, y]) => apply(t, x, y))), false);
      };
      cp.children.forEach((ch) => add(ch, at, 0));
      return out;
    };
    const withClip = (n: XNode, c: Ctx, ctm: Mat): Mask | null => {
      const cm = clipMask(refId(n.attrs['clip-path']), ctm);
      if (!cm) return c.clip;
      if (c.clip) for (let k = 0; k < cm.length; k++) cm[k] &= c.clip[k];
      return cm;
    };

    const draw = (n: XNode, c: Ctx) => {
      if (shapes >= MAX_SHAPES) return;
      const s = c.style;
      if (s.hidden || s.opacity < 0.5) return;
      const polys = shapePolys(n);
      if (!polys.length) return;
      const role = c.labels.map(roleOf).find((r) => r !== null) ?? roleOf(asset.name) ?? roleOf(asset.id) ?? 'other';
      const world: Poly[] = polys.map((p) => ({ closed: p.closed, pts: p.pts.map(([x, y]) => apply(c.ctm, x, y)) }));
      const piece = new Uint8Array(g.w * g.h);
      if (painted(s.fill) && s.fillOpacity >= 0.5 && n.tag !== 'line' && n.tag !== 'polyline') fillPolys(piece, g, world.map((p) => p.pts), s.fillRule === 'evenodd');
      if (painted(s.stroke) && s.strokeOpacity >= 0.5 && s.strokeWidth > 0) {
        const k = Math.sqrt(Math.abs(c.ctm[0] * c.ctm[3] - c.ctm[1] * c.ctm[2]));
        strokePolys(piece, g, world, (s.strokeWidth * k) / 2);
      }
      // only the rows the shape can touch (its points plus the stroke) are visited
      let ylo = Infinity, yhi = -Infinity;
      for (const p of world) for (const [, y] of p.pts) { if (y < ylo) ylo = y; if (y > yhi) yhi = y; }
      const pad = Math.ceil(Math.sqrt(Math.abs(c.ctm[0] * c.ctm[3] - c.ctm[1] * c.ctm[2])) * s.strokeWidth) + 2;
      const from = Math.max(0, Math.floor(ylo) - pad) * g.w, to = Math.min(g.h, Math.ceil(yhi) + pad + 1) * g.w;
      if (c.clip) for (let k = from; k < to; k++) piece[k] &= c.clip[k];
      const targets = [maskFor(role)];
      if (role === 'arm' || role === 'leg') {
        const key = `${asset.id}:${c.groupKey ?? role}`;
        let e = limbKeys.get(key);
        if (!e) limbKeys.set(key, (e = { role, mask: new Uint8Array(g.w * g.h) }));
        targets.push(e.mask);
      }
      for (let k = from; k < to; k++) if (piece[k]) for (const t of targets) t[k] = 1;
      shapes++;
    };
    const children = (list: XNode[], c: Ctx) => {
      let last: string | null = null;
      for (const ch of list) { walk(ch, c, last); last = siblingName(ch, last); }
    };
    const walk = (n: XNode, c: Ctx, siblingLabel: string | null): void => {
      if (SKIP.has(n.tag) || c.depth > 64) return;
      const own = ownName(n);
      const style = styleOf(n, c.style);
      const ctm = mul(c.ctm, parseTransform(n.attrs.transform));
      const clip = withClip(n, c, ctm);
      const clipName = refId(n.attrs['clip-path']);
      if (n.tag === 'use') {
        const href = hrefOf(n);
        const target = ids.get(href);
        if (!target || c.depth > MAX_USE_DEPTH * 8) return;
        const at = mul(ctm, [1, 0, 0, 1, num0(n.attrs.x), num0(n.attrs.y)]);
        const inner: Ctx = { ctm: mul(at, parseTransform(target.attrs.transform)), style: styleOf(target, style), labels: [own, href, clipName, n.comment, siblingLabel, ...c.labels], groupKey: own ?? href ?? c.groupKey, depth: c.depth + 8, clip };
        if (CONTAINERS.has(target.tag) || target.tag === 'symbol') children(target.children, inner);
        else draw(target, inner);
        return;
      }
      if (CONTAINERS.has(n.tag)) {
        children(n.children, { ctm, style, labels: [own, clipName, n.comment, ...c.labels], groupKey: own ?? c.groupKey, depth: c.depth + 1, clip });
        return;
      }
      draw(n, { ctm, style, labels: [own, clipName, n.comment, siblingLabel, ...c.labels], groupKey: own ?? c.groupKey, depth: c.depth + 1, clip });
    };
    children(svg.children, { ctm: base, style: styleOf(svg, BASE), labels: [], groupKey: null, depth: 0, clip: null });
  }
  return { g, roles, limbs: [...limbKeys.values()], shapes };
}

/* ---------- the measurements ---------- */

const deg = (rad: number) => (rad * 180) / Math.PI;
/** Degrees from vertical of the line a → b. */
const tilt = (a: { cx: number; cy: number }, b: { cx: number; cy: number }) => deg(Math.atan2(Math.abs(b.cx - a.cx), Math.abs(b.cy - a.cy) || 1e-9));

function band(m: Mask, g: Grid, y0: number, y1: number): MaskStats | null {
  const b = new Uint8Array(g.w * g.h);
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(g.h - 1, Math.floor(y1)); y++) for (let x = 0; x < g.w; x++) b[y * g.w + x] = m[y * g.w + x];
  return stats(b, g);
}

/** The orientation of a mask's long axis, degrees in [0, 180). */
function axisDeg(m: Mask, g: Grid, s: MaskStats): number {
  let mxx = 0, myy = 0, mxy = 0;
  for (let y = s.y0; y <= s.y1; y++) for (let x = s.x0; x <= s.x1; x++) {
    if (!m[y * g.w + x]) continue;
    const dx = x + 0.5 - s.cx, dy = y + 0.5 - s.cy;
    mxx += dx * dx; myy += dy * dy; mxy += dx * dy;
  }
  const a = deg(0.5 * Math.atan2(2 * mxy, mxx - myy));
  return (a + 180) % 180;
}

function components(m: Mask, g: Grid): number[] {
  const seen = new Uint8Array(m.length);
  const areas: number[] = [];
  const stack: number[] = [];
  for (let k = 0; k < m.length; k++) {
    if (!m[k] || seen[k]) continue;
    let area = 0;
    stack.push(k); seen[k] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      area++;
      const x = p % g.w, y = (p - x) / g.w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
        const q = ny * g.w + nx;
        if (m[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    areas.push(area);
  }
  return areas;
}

/** The overlap (IoU) of mask a with mask b flipped about a vertical axis: the best axis within 5 % of the width of s.cx. */
function bestMirror(a: Mask, b: Mask, g: Grid, s: MaskStats): number | null {
  const span = Math.max(1, Math.round((s.x1 - s.x0 + 1) * 0.05));
  let best: number | null = null;
  for (let k = -2 * span; k <= 2 * span; k++) {
    const axis2 = Math.round(2 * s.cx) + k; // twice the axis position, in cell units
    let inter = 0, uni = 0;
    for (let y = s.y0; y <= s.y1; y++) for (let x = 0; x < g.w; x++) {
      const p = a[y * g.w + x];
      const mx = axis2 - x - 1;
      const q = mx >= 0 && mx < g.w ? b[y * g.w + mx] : 0;
      if (p && q) inter++;
      if (p || q) uni++;
    }
    if (uni && (best === null || inter / uni > best)) best = inter / uni;
  }
  return best;
}

/** The eight measurements from the concept's per-part SVGs (null where a part was not found). */
export function measureAppeal(assets: AppealAsset[]): AppealMetrics {
  const empty: AppealMetrics = { gestureDeg: null, mirrorIou: null, limbs: [], headRatio: null, widestAt: null, faceOffset: null, snoutPastEyes: null, faceArea: null, spikeCount: 0, spikeCv: null, found: [] };
  const sc = readAssets(assets);
  if (!sc) return empty;
  const { g, roles } = sc;
  const R = (r: Role | 'other') => roles.get(r);
  const has = (r: Role) => { const m = R(r); return m ? stats(m, g) !== null : false; };
  const core = union(g, R('head'), R('eye'), R('mouth'), R('snout'), R('torso'), R('arm'), R('leg'), R('other'));
  const coreS = stats(core, g);
  if (!coreS) return empty;
  const figure = union(g, core, R('tail'), R('spike'));
  const figS = stats(figure, g)!;
  const figH = figS.y1 - figS.y0 + 1;
  const found = (['head', 'eye', 'mouth', 'snout', 'torso', 'arm', 'leg', 'tail', 'spike'] as Role[]).filter(has);

  // 1. line of action: head, torso and hips centroids (by name; else bands of the body silhouette)
  const headAll = union(g, R('head'), R('eye'), R('mouth'), R('snout'));
  const headS = stats(headAll, g);
  const legS = R('leg') ? stats(R('leg')!, g) : null;
  const torsoS = R('torso') ? stats(R('torso')!, g) : null;
  const coreH = coreS.y1 - coreS.y0 + 1;
  const H = headS ?? band(core, g, coreS.y0, coreS.y0 + coreH * 0.25);
  const P = legS ?? band(core, g, coreS.y1 - coreH * 0.25, coreS.y1);
  const T = torsoS ?? band(core, g, (H ? H.y1 : coreS.y0 + coreH * 0.25) + 1, (P ? P.y0 : coreS.y1 - coreH * 0.25) - 1);
  const segs = [H && P ? tilt(H, P) : null, H && T ? tilt(H, T) : null, T && P ? tilt(T, P) : null].filter((v): v is number => v !== null);
  const gestureDeg = H && P && segs.length ? Math.max(...segs) : null;

  // 2. mirror score: the body (no tail, spikes or effects) against its flip about its centre line (the best
  // vertical axis within 5 % of the body width of its centre, so one raised hand does not hide a mirrored body)
  const mirrorIou = bestMirror(core, core, g, coreS);

  // 3. limbs: each named arm / leg piece is on the left or right of the body centre; compare the two sides
  const limbs: AppealMetrics['limbs'] = [];
  for (const role of ['arm', 'leg'] as const) {
    const left = new Uint8Array(g.w * g.h), right = new Uint8Array(g.w * g.h);
    let nl = 0, nr = 0;
    for (const l of sc.limbs.filter((x) => x.role === role)) {
      const s = stats(l.mask, g);
      if (!s) continue;
      const side = s.cx < coreS.cx ? left : right;
      if (side === left) nl++; else nr++;
      for (let k = 0; k < side.length; k++) if (l.mask[k]) side[k] = 1;
    }
    const ls = nl ? stats(left, g) : null, rs = nr ? stats(right, g) : null;
    if (!ls || !rs) continue;
    const aL = axisDeg(left, g, ls), aR = (180 - axisDeg(right, g, rs)) % 180;
    const d = Math.abs(aL - aR) % 180;
    const both = union(g, left, right);
    const overlap = bestMirror(left, right, g, { ...stats(both, g)!, cx: coreS.cx });
    limbs.push({ pair: role === 'arm' ? 'arms' : 'legs', angleDiff: Math.min(d, 180 - d), heightDiffPct: (Math.abs(ls.cy - rs.cy) / figH) * 100, overlap: overlap ?? 0 });
  }

  // 4. head ratio (by name only)
  const headRatio = headS ? (headS.y1 - headS.y0 + 1) / figH : null;

  // 5. pear: the row where the torso is widest
  let widestAt: number | null = null;
  if (torsoS && torsoS.y1 > torsoS.y0) {
    const t = R('torso')!;
    const widths: number[] = [];
    for (let y = torsoS.y0; y <= torsoS.y1; y++) {
      let a = -1, b = -1;
      for (let x = torsoS.x0; x <= torsoS.x1; x++) if (t[y * g.w + x]) { if (a < 0) a = x; b = x; }
      widths.push(a < 0 ? 0 : b - a + 1);
    }
    const max = Math.max(...widths);
    const rows = widths.map((w, i) => (w >= max * 0.97 ? i : -1)).filter((i) => i >= 0);
    widestAt = rows.reduce((s, i) => s + i, 0) / rows.length / (widths.length - 1);
  }

  // 7. 3/4 view: the face centre against the head centre; does the snout reach past the eyes?
  const face = union(g, R('eye'), R('mouth'), R('snout'));
  const faceS = stats(face, g);
  const skullS = R('head') ? stats(R('head')!, g) : null;
  const ref = skullS ?? headS;
  const faceOffset = faceS && ref ? Math.abs(faceS.cx - ref.cx) / (ref.x1 - ref.x0 + 1) : null;
  const eyeS = R('eye') ? stats(R('eye')!, g) : null, snoutS = R('snout') ? stats(R('snout')!, g) : null;
  const snoutPastEyes = eyeS && snoutS ? snoutS.x1 > eyeS.x1 + 1 || snoutS.x0 < eyeS.x0 - 1 : null;

  // 10. face area at 28 px: eyes + mouth against the whole head
  const em = union(g, R('eye'), R('mouth'));
  const emS = stats(em, g);
  const faceArea = emS && headS ? emS.area / headS.area : null;

  // 11. spike sizes: each separate spike blob (tiny specks ignored)
  const spikeM = R('spike');
  let spikeCount = 0, spikeCv: number | null = null;
  if (spikeM) {
    const areas = components(spikeM, g);
    const big = Math.max(0, ...areas);
    const kept = areas.filter((a) => a >= Math.max(3, big * 0.05));
    spikeCount = kept.length;
    if (kept.length >= 3) {
      const mean = kept.reduce((s, a) => s + a, 0) / kept.length;
      const sd = Math.sqrt(kept.reduce((s, a) => s + (a - mean) ** 2, 0) / kept.length);
      spikeCv = sd / mean;
    }
  }
  return { gestureDeg, mirrorIou, limbs, headRatio, widestAt, faceOffset, snoutPastEyes, faceArea, spikeCount, spikeCv, found };
}

/**
 * The advisory appeal result of a final concept, or null when the job is no character job (no part has the
 * appeal-and-pose pack) or there are no vector parts. Never throws.
 */
export function conceptAppeal(assets: AppealAsset[] | null | undefined, anatomy: Array<{ packs: Array<{ name: string }> }>, at: number): AppealResult | null {
  try {
    if (!assets?.length || !anatomy.some((a) => a.packs.some((p) => p.name === APPEAL_PACK))) return null;
    return appealResult(measureAppeal(assets), at);
  } catch (e) {
    return { advisory: true, at, passed: 0, checked: 0, items: [], note: `The appeal check could not read this concept: ${(e as Error).message.slice(0, 200)}` };
  }
}

/* ---------- the concept prompt block ---------- */

/** Added to the thumbnail and final-concept prompt of a character or creature job (server/preview.ts). */
export const APPEAL_PROMPT_BLOCK = [
  'Appeal and pose (studio rule, from the kaiju lesson; the full rules are the "appeal-and-pose" anatomy pack above):',
  '- Draw the gesture first: one C or S line of action at least 10 degrees off vertical; hang the head, torso and hips on it, and let the tail continue the same curve. Never stack the parts on a straight vertical line.',
  '- Creatures are drawn in a 3/4 view by default (head turned about 30-40 degrees, the snout toward the near side), unless the brief or a reference clearly asks for a front or side view.',
  '- Never mirror limbs or build one side and flip it: one action limb and one support limb, each pair different in angle and height.',
  '- Pear body: narrow shoulders, widest at the hips and thighs, big feet. Chibi head 1/3 to 1/2 of the figure height.',
  '- At least 3 overlaps (near arm over the belly, near leg over the far leg, jaw or head over the chest); no edges that just touch.',
  '- Keep the species head read: a reptile or dragon keeps a short snout past the eyes, the jaw hinge behind the eye and a brow ridge — never a round cat face. Eyes and mouth together at least 20 % of the head so it reads at 28 px. Spikes in varied sizes.',
  `- Emotes and stickers: a light sticker border around the whole figure so the outline survives dark backgrounds.`,
  '- Give every shape group an id that names its part (head, snout, eye-left, mouth, body, arm-left, leg-right, tail, spike-1 …): the studio measures the pose from those names.',
].join('\n');

/** The block when the art direction carries the appeal pack (a character or creature job), else ''. */
export function appealPromptBlock(direction: string): string {
  return direction.includes(`[${APPEAL_PACK}]`) ? APPEAL_PROMPT_BLOCK : '';
}

export { APPEAL_LIMITS };
