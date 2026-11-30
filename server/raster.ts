/**
 * Renders a checked SVG to PNG in a real browser (the installed Chrome by default, as the E2E tests use;
 * LUMORA_BROWSER_CHANNEL="" uses Playwright's own Chromium). JavaScript is off and every network request is
 * refused, so the render can only draw what is in the SVG itself.
 */
import { chromium, type Browser } from '@playwright/test';

export interface RasterSize { width: number; height: number }

async function launch(): Promise<Browser> {
  const channel = process.env.LUMORA_BROWSER_CHANNEL ?? 'chrome';
  try {
    return await chromium.launch(channel ? { channel } : {});
  } catch (e) {
    if (!channel) throw e;
    return chromium.launch();
  }
}

/** One PNG per SVG, in order; `transparent` keeps empty canvas see-through (for single assets). */
export async function rasterizeSvgs(items: Array<{ svg: string; transparent?: boolean }>, size: RasterSize): Promise<Buffer[]> {
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: size, javaScriptEnabled: false, deviceScaleFactor: 1 });
    await context.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
    const page = await context.newPage();
    const out: Buffer[] = [];
    for (const item of items) {
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent}svg{display:block;width:${size.width}px;height:${size.height}px}</style></head><body>${item.svg}</body></html>`;
      await page.setContent(html, { waitUntil: 'load' });
      out.push(await page.screenshot({ type: 'png', omitBackground: item.transparent === true, clip: { x: 0, y: 0, ...size } }));
    }
    return out;
  } finally {
    await browser.close();
  }
}

export async function rasterizeSvg(svg: string, size: RasterSize, transparent = false): Promise<Buffer> {
  return (await rasterizeSvgs([{ svg, transparent }], size))[0];
}
