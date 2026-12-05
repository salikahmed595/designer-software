import { describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HygienePath } from '../src/state/sellable';
import type { Rgba } from '../src/state/sellable';
import { baseFills, deltaE2000, dominantColours, hexToLab, measureReferencePalette, paletteFindings, runPaletteCheck } from './palette';
import { encodePng } from './raster';
import { structureChecker } from './structure';

/** A w×h image: each [hex, share] fills that share of the pixels, row by row; the rest is see-through. */
function image(parts: Array<[string, number]>, w = 40, h = 40): Rgba {
  const data = new Uint8Array(w * h * 4);
  let p = 0;
  for (const [hex, share] of parts) {
    const n = Math.round(share * w * h);
    const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (let k = 0; k < n && p < w * h; k++, p++) data.set([...v, 255], p * 4);
  }
  return { width: w, height: h, data };
}
const png = (img: Rgba) => encodePng(img).toString('base64');

describe('colour maths', () => {
  it('CIEDE2000 matches the published test pairs (Sharma, Wu & Dalal 2005)', () => {
    expect(deltaE2000([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 3);
    expect(deltaE2000([50, 0, 0], [50, -1, 2])).toBeCloseTo(2.3669, 3);
    expect(deltaE2000([50, 2.5, 0], [73, 25, -18])).toBeCloseTo(27.1492, 3);
  });
  it('hex to Lab: white, black and a mid red', () => {
    expect(hexToLab('#FFFFFF')[0]).toBeCloseTo(100, 1);
    expect(hexToLab('#000000')[0]).toBeCloseTo(0, 1);
    const red = hexToLab('#FF0000');
    expect(red[0]).toBeCloseTo(53.24, 1);
    expect(red[1]).toBeCloseTo(80.09, 0);
  });
});

describe('dominant colours (code, not a model’s eye)', () => {
  it('finds each flat colour with its share of the opaque pixels, biggest first; see-through pixels are ignored', () => {
    const sw = dominantColours(image([['#F2A3C7', 0.45], ['#22314F', 0.3], ['#FFE066', 0.15]]));
    expect(sw.map((s) => s.hex)).toEqual(['#F2A3C7', '#22314F', '#FFE066']);
    expect(sw[0].share).toBeCloseTo(0.5, 2);
    expect(sw[2].share).toBeCloseTo(0.167, 2);
  });
  it('is deterministic and merges near-identical shades', () => {
    const img = image([['#F2A3C7', 0.5], ['#F3A4C8', 0.2], ['#22314F', 0.3]]);
    expect(dominantColours(img)).toEqual(dominantColours(img));
    expect(dominantColours(img)).toHaveLength(2);
  });
});

describe('measuring the reference pictures', () => {
  const job = (refs: Array<{ ext: string; base64: string; role: string }>) => ({
    reference: { mime: `image/${refs[0].ext}`, ...refs[0] },
    moreReferences: refs.slice(1).map((r) => ({ mime: `image/${r.ext}`, ...r })),
  });

  it('uses the character pictures only (a style picture would mislead), naming the picture each swatch came from', async () => {
    const r = await measureReferencePalette(job([
      { ext: 'png', base64: png(image([['#123456', 1]])), role: 'Style reference' },
      { ext: 'png', base64: png(image([['#F2A3C7', 0.7], ['#22314F', 0.3]])), role: 'Character reference' },
    ]));
    expect(r.swatches.map((s) => [s.hex, s.from])).toEqual([['#F2A3C7', 'picture 2'], ['#22314F', 'picture 2']]);
    expect(r.notes).toEqual([]);
  });

  it('a JPEG or WebP goes through the renderer; a picture that cannot be read is a note, never a crash', async () => {
    const seen: string[] = [];
    const r = await measureReferencePalette(job([
      { ext: 'jpg', base64: 'AAAA', role: 'Character reference' },
      { ext: 'webp', base64: 'BBBB', role: 'Character reference' },
    ]), { toPng: async (mime) => { seen.push(mime); if (mime === 'image/webp') throw new Error('broken'); return encodePng(image([['#00AA55', 1]])); } });
    expect(seen).toEqual(['image/jpg', 'image/webp']);
    expect(r.swatches).toEqual([{ hex: '#00AA55', share: 1, from: 'picture 1' }]);
    expect(r.notes).toEqual([expect.stringMatching(/picture 2 could not be read: broken/)]);
  });

  it('no character picture: falls back to every picture that is not a style or background', async () => {
    const r = await measureReferencePalette(job([{ ext: 'png', base64: png(image([['#AA0000', 1]])), role: 'Other reference' }]));
    expect(r.swatches[0]).toMatchObject({ hex: '#AA0000', from: 'picture 1' });
  });
});

describe('the palette check after the colour pass (base fills only)', () => {
  const path_ = (p: Partial<HygienePath>): HygienePath => ({ layer: 'Artwork', points: 8, closed: true, filled: true, stroked: false, strokeWidth: 0, hidden: false, locked: false, area: 100, ...p });
  const palette = [{ part: 'Hair', hex: '#F2A3C7' }, { part: 'Jacket', hex: '#22314F' }];

  it('only visible, filled, closed base fills count: no shading, highlights, line art or sketch', () => {
    const fills = baseFills([
      path_({ group: 'Hair/03 Color', fill: '#F2A3C7' }),
      path_({ group: 'Hair/03 Color/Shadow', fill: '#A05070' }),
      path_({ group: 'Hair/03 Color', name: 'highlight', fill: '#FFFFFF' }),
      path_({ group: 'Hair/02 Line Art', fill: '#111111' }),
      path_({ group: 'Hair/01 Sketch', fill: '#888888' }),
      path_({ group: 'Jacket/03 Color', fill: '#22314F', hidden: true }),
      path_({ group: 'Jacket/03 Color', filled: false, stroked: true }),
      path_({ group: 'Jacket/03 Color' }), // no fill colour sent
    ]);
    expect(fills).toEqual([{ where: 'Hair/03 Color', hex: '#F2A3C7' }]);
  });

  it('reports a base fill far from every job colour, with the nearest one; close shades pass', () => {
    const out = paletteFindings([{ where: 'Hair/03 Color', hex: '#F0A0C5' }, { where: 'Jacket/03 Color', hex: '#00FF00' }], palette, 10);
    expect(out).toEqual([{ where: 'Jacket/03 Color', hex: '#00FF00', nearest: { part: expect.any(String), hex: expect.stringMatching(/^#(F2A3C7|22314F)$/) }, deltaE: expect.any(Number) }]);
    expect(out[0].deltaE).toBeGreaterThan(10);
  });

  const dirs = async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'palette-'));
    return { out: path.join(root, 'output'), logs: path.join(root, 'logs') };
  };
  const REFINED = '## Job palette\n- Hair: #F2A3C7 (measured from picture 1) [reference] (R01)\n- Jacket: #22314F (measured from picture 1) [reference] (R02)';

  it('no job palette: nothing to check', async () => {
    const d = await dirs();
    expect(await runPaletteCheck({ refinedBrief: '## Subject\n- x [client]', settingsPalette: [], ...d, run: 3, check: null })).toMatchObject({ status: 'no_palette', outside: [] });
  });

  it('no fill data is "not checked", never "clean"', async () => {
    const d = await dirs();
    expect(await runPaletteCheck({ refinedBrief: REFINED, settingsPalette: [], ...d, run: 3, check: null })).toMatchObject({ status: 'not_checked', reason: expect.stringMatching(/Illustrator/) });
    const noFills = await runPaletteCheck({ refinedBrief: REFINED, settingsPalette: [], ...d, run: 3, check: async () => ({ ok: true, report: { compoundPaths: 0, clipping: 0, layers: [], groups: [], generic: [], hygiene: { artboard: null, paths: [path_({ group: 'Hair/03 Color' })], emptyGroups: [], emptyLayers: [] } } }) });
    expect(noFills).toMatchObject({ status: 'not_checked', reason: expect.stringMatching(/no fill colours/) });
    const failed = await runPaletteCheck({ refinedBrief: REFINED, settingsPalette: [], ...d, run: 3, check: async () => ({ ok: false, error: 'Illustrator is closed' }) });
    expect(failed).toMatchObject({ status: 'not_checked', reason: expect.stringMatching(/Illustrator is closed/) });
  });

  it('with fills: reports what is outside (brand colours count as allowed) and writes the log', async () => {
    const d = await dirs();
    const r = await runPaletteCheck({
      refinedBrief: REFINED, settingsPalette: ['#FF6A1A'], ...d, run: 4,
      check: async (file) => {
        expect(file).toBe(path.join(d.out, 'artwork.ai'));
        return { ok: true, report: { compoundPaths: 0, clipping: 0, layers: [], groups: [], generic: [], hygiene: { artboard: null, paths: [
          path_({ group: 'Hair/03 Color', fill: '#F2A3C7' }), path_({ group: 'Badge/03 Color', fill: '#FF6A1A' }), path_({ group: 'Jacket/03 Color', fill: '#00FF00' }),
        ], emptyGroups: [], emptyLayers: [] } } };
      },
    });
    expect(r).toMatchObject({ run: 4, status: 'checked', checkedFills: 3, outside: [{ where: 'Jacket/03 Color', hex: '#00FF00' }] });
    expect(JSON.parse(await fs.readFile(path.join(d.logs, 'palette-run-4.json'), 'utf8'))).toMatchObject({ status: 'checked', outside: [{ hex: '#00FF00' }] });
  });
});

describe('the structure checker passes on each path’s fill colour (optional)', () => {
  const node = (script: string) => ({ command: process.execPath, args: ['-e', script, '--'] });
  it('keeps a valid #RRGGBB fill and drops a malformed one', async () => {
    const p = { layer: 'Artwork', points: 4, closed: true, filled: true, stroked: false, strokeWidth: 0, hidden: false, locked: false, area: 10 };
    const hygiene = { artboard: null, paths: [{ ...p, fill: '#f2a3c7' }, { ...p, fill: 'pink' }], emptyGroups: [], emptyLayers: [] };
    const r = await structureChecker(node(`console.log(JSON.stringify({ ok: true, result: ${JSON.stringify({ compoundPaths: 0, clipping: 0, layers: [], groups: [], generic: [], hygiene })} }))`))({ file: 'a.ai', jobId: 'x' });
    expect(r.ok && r.report.hygiene?.paths.map((x) => x.fill)).toEqual(['#F2A3C7', undefined]);
  });
});

describe('the default picture reader (a real browser draws the picture)', () => {
  it('reads a picture sent with a non-PNG name through the browser and measures it', async () => {
    const base64 = png(image([['#F2A3C7', 0.6], ['#22314F', 0.4]]));
    const r = await measureReferencePalette({ reference: { mime: 'image/png', ext: 'jpg', base64, role: 'Character reference' } });
    expect(r.notes).toEqual([]);
    expect(r.swatches.map((s) => s.hex)).toEqual(['#F2A3C7', '#22314F']);
  }, 60_000);
});
