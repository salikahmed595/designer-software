import { describe, expect, it } from 'vitest';
import {
  BACKGROUNDS, EMOTE_SIZES, PLATFORM_LIMITS, detailCount, fileSizeItems, hygieneItems, isEmoteSize, layerNamingItem, lineWeightItem,
  readabilityItem, silhouetteContrast, thinnestLineItem, type HygienePath, type Rgba, type StructureHygiene,
} from './sellable';

const path = (p: Partial<HygienePath>): HygienePath => ({
  layer: 'fox', points: 4, closed: true, filled: true, stroked: false, strokeWidth: 0, hidden: false, locked: false, area: 400, ...p,
});
const hygiene = (paths: HygienePath[], extra: Partial<StructureHygiene> = {}): StructureHygiene => ({
  artboard: { width: 1120, height: 1120 }, paths, emptyGroups: [], emptyLayers: [], ...extra,
});

/** A size×size image: transparent, with an opaque square of colour `rgb` covering [from, to). */
function square(size: number, rgb: [number, number, number], from: number, to: number): Rgba {
  const data = new Uint8Array(size * size * 4);
  for (let y = from; y < to; y++) for (let x = from; x < to; x++) data.set([...rgb, 255], (y * size + x) * 4);
  return { width: size, height: size, data };
}

describe('the sellable-file check (pure rules)', () => {
  it('uses the platform emote sizes and labels the third-party Twitch limits unverified', () => {
    expect(EMOTE_SIZES).toEqual([28, 56, 112, 128]);
    const twitch = PLATFORM_LIMITS.find((l) => l.platform.startsWith('Twitch'));
    const discord = PLATFORM_LIMITS.find((l) => l.platform.startsWith('Discord'));
    expect(twitch).toMatchObject({ verified: false, sizes: [28, 56, 112] });
    expect(twitch?.label).toMatch(/unverified/i);
    expect(discord).toMatchObject({ maxBytes: 256 * 1024, sizes: [128], verified: true });
    expect(discord?.source).toMatch(/support\.discord\.com/);
  });

  it('knows which artwork types are judged at emote size', () => {
    expect(isEmoteSize('static-emotes')).toBe(true);
    expect(isEmoteSize('sub-badges')).toBe(true);
    expect(isEmoteSize('stream-overlay')).toBe(false);
    expect(isEmoteSize(null)).toBe(false);
  });

  it('measures silhouette contrast against light and dark chat backgrounds', () => {
    const black = square(28, [10, 10, 10], 4, 24);
    const white = square(28, [250, 250, 250], 4, 24);
    expect(silhouetteContrast(black, BACKGROUNDS.light.rgb)).toBe(1);
    expect(silhouetteContrast(black, BACKGROUNDS.dark.rgb)).toBe(0);
    expect(silhouetteContrast(white, BACKGROUNDS.dark.rgb)).toBe(1);
    expect(silhouetteContrast(white, BACKGROUNDS.light.rgb)).toBe(0);
    // an empty image has no silhouette at all
    expect(silhouetteContrast(square(28, [0, 0, 0], 0, 0), BACKGROUNDS.light.rgb)).toBe(0);
  });

  it('warns when the art fades into one chat background at 28 px (emote jobs), and only informs otherwise', () => {
    const rows = [
      { size: 28, background: 'light' as const, contrast: 1, details: 3 },
      { size: 28, background: 'dark' as const, contrast: 0.1, details: 3 },
      { size: 112, background: 'dark' as const, contrast: 0.1, details: 9 },
    ];
    const emote = readabilityItem(rows, true);
    expect(emote.status).toBe('warn');
    expect(emote.detail).toMatch(/28 px.*dark/);
    expect(readabilityItem(rows, false).status).toBe('info');
    expect(readabilityItem(rows.map((r) => ({ ...r, contrast: 0.9 })), true).status).toBe('ok');
    expect(readabilityItem([], true).status).toBe('not checked');
  });

  it('counts the separate shapes that survive at a size', () => {
    const img = square(28, [200, 30, 30], 2, 10);
    const second = square(28, [30, 30, 200], 14, 20);
    for (let i = 0; i < img.data.length; i += 4) if (second.data[i + 3]) img.data.set(second.data.subarray(i, i + 4), i);
    // a one-pixel speck does not count as a detail
    img.data.set([0, 200, 0, 255], (25 * 28 + 25) * 4);
    expect(detailCount(img)).toBe(2);
  });

  it('checks the thinnest line at 28 px from strokeWidth and the artboard size', () => {
    // 1120 pt artboard → 28 px means 1/40 scale: 40 pt is 1 px
    expect(thinnestLineItem(hygiene([path({ stroked: true, strokeWidth: 48 })])).status).toBe('ok');
    const thin = thinnestLineItem(hygiene([path({ stroked: true, strokeWidth: 48 }), path({ name: 'whisker', stroked: true, strokeWidth: 8 })]));
    expect(thin.status).toBe('warn');
    expect(thin.detail).toMatch(/0\.2 px/);
    expect(thin.detail).toMatch(/whisker/);
    // hidden paths do not count
    expect(thinnestLineItem(hygiene([path({ stroked: true, strokeWidth: 48 }), path({ stroked: true, strokeWidth: 2, hidden: true })])).status).toBe('ok');
    expect(thinnestLineItem(null).status).toBe('not checked');
    expect(thinnestLineItem(hygiene([path({})])).status).toBe('not checked');
    expect(thinnestLineItem(hygiene([path({ stroked: true, strokeWidth: 4 })], { artboard: null })).status).toBe('not checked');
  });

  it('checks line-weight levels: outer lines thicker than inner ones, never one uniform weight', () => {
    const tiered = (outer: number, inner: number, detail?: number) => hygiene([
      path({ layer: 'fox', group: 'line/outer', stroked: true, strokeWidth: outer }),
      path({ layer: 'fox', group: 'line/inner', stroked: true, strokeWidth: inner }),
      ...(detail === undefined ? [] : [path({ layer: 'fox', group: 'line/detail', stroked: true, strokeWidth: detail })]),
    ]);
    expect(lineWeightItem(tiered(6, 3.5, 2)).status).toBe('ok');
    const flipped = lineWeightItem(tiered(3, 4));
    expect(flipped.status).toBe('warn');
    expect(flipped.detail).toMatch(/outer.*not thicker than.*inner/i);
    expect(lineWeightItem(tiered(6, 3, 4)).status).toBe('warn');
    // no tier names: at least two weights are needed
    const uniform = lineWeightItem(hygiene([path({ stroked: true, strokeWidth: 3 }), path({ stroked: true, strokeWidth: 3 }), path({ stroked: true, strokeWidth: 3 })]));
    expect(uniform.status).toBe('warn');
    expect(uniform.detail).toMatch(/one uniform/i);
    expect(lineWeightItem(hygiene([path({ stroked: true, strokeWidth: 3 }), path({ stroked: true, strokeWidth: 1.5 })])).status).toBe('ok');
    expect(lineWeightItem(hygiene([path({})])).status).toBe('not checked');
    expect(lineWeightItem(null).status).toBe('not checked');
  });

  it('finds stray points, open paths with a fill, tiny paths, empty groups/layers and hidden items', () => {
    const items = hygieneItems(hygiene([
      path({ name: 'ok' }),
      path({ name: 'stray', points: 1, area: 0 }),
      path({ name: 'open', closed: false, filled: true }),
      path({ name: 'open line', closed: false, filled: false, stroked: true, strokeWidth: 2, area: 0 }),
      path({ name: 'speck', area: 0.2 }),
      path({ name: 'ghost', hidden: true }),
    ], { emptyGroups: ['fox/<Group>'], emptyLayers: ['Layer 3'] }));
    const by = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(by.stray_points).toMatchObject({ status: 'warn' });
    expect(by.stray_points.detail).toMatch(/1 stray/);
    expect(by.open_filled).toMatchObject({ status: 'warn' });
    expect(by.open_filled.detail).toMatch(/open/);
    expect(by.open_filled.detail).not.toMatch(/open line/);
    expect(by.tiny_paths.detail).toMatch(/speck/);
    expect(by.empty).toMatchObject({ status: 'warn' });
    expect(by.empty.detail).toMatch(/Layer 3/);
    expect(by.hidden.detail).toMatch(/ghost/);
    const clean = hygieneItems(hygiene([path({})]));
    expect(clean.every((i) => i.status === 'ok')).toBe(true);
    // without the connector data nothing is called clean
    const none = hygieneItems(null);
    expect(none.length).toBeGreaterThan(0);
    expect(none.every((i) => i.status === 'not checked')).toBe(true);
  });

  it('checks layer names against the character/part/stage pattern', () => {
    expect(layerNamingItem(['fox/mouth/lineart', 'fox/body/color', 'fox/body/sketch']).status).toBe('ok');
    const bad = layerNamingItem(['fox/mouth/lineart', 'Layer 12', 'fox/tail']);
    expect(bad.status).toBe('warn');
    expect(bad.detail).toMatch(/Layer 12/);
    expect(bad.detail).toMatch(/fox\/tail/);
    expect(layerNamingItem(null).status).toBe('not checked');
    expect(layerNamingItem([]).status).toBe('not checked');
  });

  it('checks file sizes against each platform limit and says which limits are unverified', () => {
    const items = fileSizeItems([
      { size: 28, bytes: 2_000 }, { size: 56, bytes: 6_000 }, { size: 112, bytes: 1_200_000 }, { size: 128, bytes: 300 * 1024 },
    ]);
    const twitch = items.find((i) => i.id === 'file_size_twitch');
    const discord = items.find((i) => i.id === 'file_size_discord');
    expect(twitch).toMatchObject({ status: 'warn' });
    expect(twitch?.label).toMatch(/unverified/i);
    expect(twitch?.detail).toMatch(/112 px/);
    expect(discord).toMatchObject({ status: 'warn' });
    expect(discord?.label).not.toMatch(/unverified/i);
    const fine = fileSizeItems([{ size: 28, bytes: 900 }, { size: 56, bytes: 2000 }, { size: 112, bytes: 8000 }, { size: 128, bytes: 9000 }]);
    expect(fine.every((i) => i.status === 'ok')).toBe(true);
    expect(fileSizeItems([]).every((i) => i.status === 'not checked')).toBe(true);
  });
});
