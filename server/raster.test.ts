import { describe, expect, it } from 'vitest';
import { pngSize } from '../src/state/orchestration';
import { rasterizeSvg } from './raster';

// A real browser render (the installed Chrome, as the E2E tests use): the preview PNG the designer sees.
describe('turning the vector preview into a PNG', () => {
  it('renders the SVG at its canvas size, with nothing loaded from outside', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#ff8800"/><circle cx="160" cy="100" r="40" fill="#202020"/></svg>';
    const png = await rasterizeSvg(svg, { width: 320, height: 200 });
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(pngSize(png.subarray(0, 33))).toEqual({ width: 320, height: 200 });
    expect(png.length).toBeGreaterThan(500);
  }, 60_000);
});
