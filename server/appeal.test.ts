import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPEAL_PACK, APPEAL_PROMPT_BLOCK, appealPromptBlock, conceptAppeal, measureAppeal, nameWords, roleOf, type AppealAsset } from './appeal';
import { APPEAL_LIMITS, appealResult, appealSummary } from '../src/state/appeal';
import { previewPrompt } from './preview';

/* ---------- fixtures: per-part SVGs on one 400 x 400 canvas, the way the concept preview draws them ---------- */

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">${body}</svg>`;
const poly = (id: string, pts: Array<[number, number]>) => `<polygon id="${id}" points="${pts.map((p) => p.join(',')).join(' ')}" fill="#4a5"/>`;
const tri = (id: string, x: number, y: number, s: number) => poly(id, [[x - s / 2, y], [x + s / 2, y], [x, y - s]]);

/** The stiff kaiju in miniature: front view, straight stack, mirrored arms and legs, a box body, a centred face, equal spikes. */
const STIFF: AppealAsset[] = [
  { id: 'spikes', name: 'Back spikes', svg: svg(['spike-1', 'spike-2', 'spike-3'].map((id, i) => tri(id, 160 + i * 40, 45, 26)).join('')) },
  { id: 'body', name: 'Body', svg: svg('<rect id="body" x="150" y="175" width="100" height="120" fill="#4a5"/>') },
  { id: 'arms', name: 'Arms', svg: svg('<rect id="arm-left" x="112" y="185" width="38" height="80" fill="#4a5"/><rect id="arm-right" x="250" y="185" width="38" height="80" fill="#4a5"/>') },
  { id: 'legs', name: 'Legs', svg: svg('<rect id="leg-left" x="158" y="295" width="36" height="60" fill="#4a5"/><rect id="leg-right" x="206" y="295" width="36" height="60" fill="#4a5"/>') },
  { id: 'head', name: 'Head', svg: svg('<circle id="head" cx="200" cy="110" r="70" fill="#4a5"/><circle id="eye-left" cx="172" cy="105" r="12" fill="#fff"/><circle id="eye-right" cx="228" cy="105" r="12" fill="#fff"/><ellipse id="mouth" cx="200" cy="142" rx="24" ry="11" fill="#a22"/>') },
];

/** The same creature drawn with appeal: 3/4 view, a leaning line of action, one raised arm, a pear body, a snout, varied spikes. */
const APPEALING: AppealAsset[] = [
  { id: 'tail', name: 'Tail', svg: svg('<path id="tail" d="M175 280 C140 300 100 300 70 270 L80 260 C110 285 140 280 170 265 Z" fill="#4a5"/>') },
  { id: 'spikes', name: 'Dorsal spikes', svg: svg(tri('spike-1', 175, 55, 40) + tri('spike-2', 150, 120, 26) + tri('spike-3', 140, 180, 16) + tri('spike-4', 135, 225, 10)) },
  { id: 'legs', name: 'Legs', svg: svg(poly('leg-far', [[150, 280], [180, 280], [168, 345], [138, 345]]) + poly('leg-near', [[185, 285], [225, 285], [235, 355], [195, 355]])) },
  { id: 'body', name: 'Body', svg: svg(poly('body', [[190, 180], [235, 180], [255, 240], [250, 300], [150, 300], [150, 240]])) },
  { id: 'arms', name: 'Arms', svg: svg(poly('arm-far', [[155, 215], [175, 215], [178, 265], [158, 265]]) + poly('arm-near', [[240, 205], [262, 195], [305, 150], [290, 138], [245, 180]])) },
  { id: 'head', name: 'Head', svg: svg('<circle id="head" cx="230" cy="110" r="70" fill="#4a5"/><ellipse id="snout" cx="298" cy="128" rx="40" ry="24" fill="#4a5"/><circle id="eye-near" cx="262" cy="98" r="22" fill="#fff"/><circle id="eye-far" cx="300" cy="92" r="15" fill="#fff"/><ellipse id="mouth" cx="286" cy="148" rx="36" ry="16" fill="#a22"/>') },
];

const byId = (r: ReturnType<typeof appealResult>) => Object.fromEntries(r.items.map((i) => [i.id, i]));

describe('appeal: the eight code-checkable items (report 07)', () => {
  const stiff = byId(appealResult(measureAppeal(STIFF), 1));
  const good = byId(appealResult(measureAppeal(APPEALING), 1));

  it('1. line of action: a straight vertical stack fails, a leaning head-torso-hips line passes (>= 10°)', () => {
    expect(stiff.gesture.status).toBe('fail');
    expect(stiff.gesture.value!).toBeLessThan(APPEAL_LIMITS.gestureDeg);
    expect(good.gesture.status).toBe('pass');
    expect(good.gesture.value!).toBeGreaterThanOrEqual(APPEAL_LIMITS.gestureDeg);
  });
  it('2. mirror score: a mirrored body overlaps its flip >= 0.85 and fails; a 3/4 body passes', () => {
    expect(stiff.mirror.value!).toBeGreaterThanOrEqual(0.85);
    expect(stiff.mirror.status).toBe('fail');
    expect(good.mirror.value!).toBeLessThan(0.85);
    expect(good.mirror.status).toBe('pass');
  });
  it('3. limb asymmetry: mirrored arms and legs are twins; one raised arm and one turned leg are not', () => {
    expect(stiff.limbs.status).toBe('fail');
    expect(stiff.limbs.detail).toMatch(/arms: .*legs: /);
    expect(good.limbs.status).toBe('pass');
  });
  it('4. head ratio: the head is 1/3 to 1/2 of the figure height', () => {
    expect(stiff.head.status).toBe('pass');
    expect(good.head.status).toBe('pass');
    const bigHead = measureAppeal([{ id: 'head', name: 'Head', svg: svg('<circle id="head" cx="200" cy="150" r="140" fill="#000"/>') }, { id: 'body', name: 'Body', svg: svg('<rect x="170" y="290" width="60" height="40"/>') }]);
    expect(appealResult(bigHead, 1).items.find((i) => i.id === 'head')!.status).toBe('fail');
  });
  it('5. pear body: a box torso is widest high (fails), a pear is widest low (passes)', () => {
    expect(stiff.pear.status).toBe('fail');
    expect(good.pear.status).toBe('pass');
    expect(good.pear.value!).toBeGreaterThan(APPEAL_LIMITS.pearLow);
  });
  it('7. 3/4 view: a centred face fails; a face and snout off the head centre pass, and the snout reaches past the eyes', () => {
    expect(stiff.view.status).toBe('fail');
    expect(good.view.status).toBe('pass');
    expect(good.view.detail).toMatch(/snout reaches past the eyes/);
  });
  it('10. face at 28 px: small eyes and mouth fail (< 20 % of the head), big ones pass', () => {
    expect(stiff.face28.status).toBe('fail');
    expect(good.face28.status).toBe('pass');
  });
  it('11. spike variety: equal spikes fail, big-to-small spikes pass (CV > 0.3)', () => {
    expect(stiff.spikes.status).toBe('fail');
    expect(good.spikes.status).toBe('pass');
  });
  it('scores: the stiff creature fails most items, the appealing one passes all eight', () => {
    const s = appealResult(measureAppeal(STIFF), 1);
    const g = appealResult(measureAppeal(APPEALING), 1);
    expect(s.checked).toBe(8);
    expect(s.passed).toBe(1);
    expect(g.passed).toBe(8);
    expect(appealSummary(g)).toBe('8 of 8 appeal checks pass');
    for (const i of s.items.filter((x) => x.status === 'fail')) expect(i.fix).toBeTruthy();
    for (const i of g.items) expect(i.fix).toBeNull();
  });
});

describe('appeal: the real stiff kaiju concept (jobs/kaiju-redraw-2026-12-05/concept.svg) scores badly', () => {
  const kaiju = readFileSync(path.join(__dirname, '__fixtures__', 'appeal', 'kaiju-concept-2026-12-05.svg'), 'utf8');
  const r = appealResult(measureAppeal([{ id: 'main-subject', name: 'Main subject', svg: kaiju }]), 1);
  const it8 = byId(r);
  it('fails the line of action, mirror, limb twins, pear body and 3/4 view; passes the head ratio (report 07 §4)', () => {
    expect(r.checked).toBe(8);
    for (const id of ['gesture', 'mirror', 'limbs', 'pear', 'view'] as const) expect(it8[id].status).toBe('fail');
    expect(it8.head.status).toBe('pass');
    expect(r.passed).toBeLessThanOrEqual(3);
    expect(it8.view.detail).toMatch(/does not reach past the eyes/);
  });
});

describe('appeal: reading the SVGs', () => {
  it('names give roles: ids, camelCase sides, hand ids and asset names', () => {
    expect(nameWords('hL-claw0')).toEqual(['h', 'l', 'claw', '0']);
    expect(roleOf('upperL')).toBe('arm');
    expect(roleOf('hR-palm')).toBe('arm');
    expect(roleOf('thighL')).toBe('leg');
    expect(roleOf('tplate8')).toBe('spike');
    expect(roleOf('puffL')).toBe('effect');
    expect(roleOf('eyes under the brow ridge')).toBe('eye');
    expect(roleOf('Main subject')).toBeNull();
  });
  it('a part with no names takes its role from the asset name; <use>, transforms and comments are followed', () => {
    const parts: AppealAsset[] = [
      { id: 'left-arm', name: 'Left arm', svg: svg('<defs><rect id="limb" x="-15" y="-40" width="30" height="80"/></defs><use href="#limb" transform="translate(120 200) rotate(-50)" fill="#000"/>') },
      { id: 'right-arm', name: 'Right arm', svg: svg('<rect x="265" y="190" width="30" height="80" fill="#000"/>') },
      { id: 'body', name: 'Body', svg: svg('<rect x="150" y="160" width="100" height="140" fill="#000"/>') },
      { id: 'face', name: 'Character', svg: svg('<!-- head --><circle cx="200" cy="100" r="60" fill="#000"/><!-- eyes --><circle cx="185" cy="95" r="12" fill="#fff"/><circle cx="215" cy="95" r="12" fill="#fff"/>') },
    ];
    const m = measureAppeal(parts);
    expect(m.found).toEqual(expect.arrayContaining(['head', 'eye', 'torso', 'arm']));
    expect(m.limbs[0].pair).toBe('arms');
    expect(m.limbs[0].angleDiff).toBeGreaterThan(30);
    expect(m.headRatio).not.toBeNull();
  });
  it('effects, faint shadows and hidden shapes are not body', () => {
    const base = [{ id: 'body', name: 'Body', svg: svg('<rect x="150" y="150" width="100" height="150" fill="#000"/>') }];
    const withFx = [...base, { id: 'fx', name: 'Steam puffs', svg: svg('<circle cx="40" cy="40" r="30"/>') },
      { id: 'shadow', name: 'Ground', svg: svg('<ellipse cx="300" cy="380" rx="90" ry="10" opacity="0.14"/><rect x="350" y="0" width="40" height="40" style="display:none"/>') }];
    expect(measureAppeal(withFx).mirrorIou).toBeCloseTo(measureAppeal(base).mirrorIou!, 5);
  });
  it('nothing named and nothing readable: items are "not checked", with a plain note; it never throws', () => {
    const none = appealResult(measureAppeal([{ id: 'x', name: 'Main subject', svg: svg('<rect x="100" y="100" width="200" height="200"/>') }]), 1);
    expect(none.items.find((i) => i.id === 'head')!.status).toBe('not_checked');
    expect(none.items.find((i) => i.id === 'pear')!.status).toBe('not_checked');
    expect(none.note).toMatch(/could not be measured/);
    const junk = appealResult(measureAppeal([{ id: 'x', name: 'x', svg: '<svg><path d="M 1 nonsense L"/>' }, { id: 'y', name: 'y', svg: 'not svg at all' }]), 1);
    expect(junk.checked).toBe(0);
    expect(junk.note).toMatch(/name the shape groups/);
  });
});

describe('appeal: advisory, only for character jobs', () => {
  const appeal = [{ packs: [{ name: 'kaiju-godzilla' }, { name: APPEAL_PACK }] }];
  it('runs only when a part carries the appeal-and-pose pack and there are vector parts', () => {
    expect(conceptAppeal(STIFF, [{ packs: [{ name: 'mouth-teeth-tongue' }] }], 1)).toBeNull();
    expect(conceptAppeal(null, appeal, 1)).toBeNull();
    expect(conceptAppeal([], appeal, 1)).toBeNull();
    const r = conceptAppeal(STIFF, appeal, 7)!;
    expect(r.advisory).toBe(true);
    expect(r.at).toBe(7);
    expect(r.passed).toBe(1);
  });
  it('never throws on bad input', () => {
    expect(() => conceptAppeal([{ id: 'a', name: 'b', svg: undefined as unknown as string }], appeal, 1)).not.toThrow();
  });
});

describe('appeal: the concept prompt block (thumbnails and the final concept)', () => {
  const parts = [{ id: 'main-subject', name: 'Main subject', detail: '' }];
  const size = { width: 1024, height: 1024 };
  it('a character job (the appeal pack is in the art direction) gets the gesture-first block', () => {
    const p = previewPrompt({ direction: `brief\n\n[${APPEAL_PACK}]\n- Draw the line of action first`, size, parts, references: [] });
    expect(p).toContain(APPEAL_PROMPT_BLOCK);
    for (const s of [/gesture first/i, /3\/4 view by default/i, /Never mirror limbs/i, /Pear body/i, /3 overlaps/i, /species head read/i, /sticker border/i]) expect(p).toMatch(s);
  });
  it('a job without the pack (a logo, a background) does not', () => {
    expect(appealPromptBlock('a logo for a cafe')).toBe('');
    expect(previewPrompt({ direction: 'a logo for a cafe', size, parts, references: [] })).not.toContain('Appeal and pose');
  });
});
