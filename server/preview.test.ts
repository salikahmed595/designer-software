import { describe, expect, it } from 'vitest';
import { MAX_PREVIEW_ASSETS, MAX_PREVIEW_SVG_BYTES, mergePreview, previewPrompt, readPreviewReply, sanitizeSvg } from './preview';

const SIZE = { width: 1000, height: 600 };
const svg = (inner: string, attrs = 'viewBox="0 0 1000 600"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`;
/** what `claude -p --output-format json` prints: the reply text is in "result" */
const cli = (reply: unknown) => JSON.stringify({ type: 'result', result: typeof reply === 'string' ? reply : JSON.stringify(reply) });

describe('the vector preview prompt', () => {
  const p = previewPrompt({
    direction: 'A fox mascot on a sunset hill. Studio rules (rules.md): - Never add lens flare',
    size: SIZE,
    parts: [{ id: 'background', name: 'Background', detail: 'sunset hill' }, { id: 'fox', name: 'Fox', detail: 'the mascot' }],
    references: [{ file: 'D:/job/brief/reference-more-1.png', role: 'Character reference' }],
  });

  it('asks for one SVG per planned asset on the full canvas, back to front, as JSON only', () => {
    expect(p).toContain('viewBox="0 0 1000 600"');
    expect(p).toMatch(/"background"[\s\S]*"fox"/);
    expect(p).toMatch(/Reply with JSON only/);
    expect(p).toContain('"assets"');
  });

  it('carries the art direction (with the studio rules) and lists the client references to Read with their roles', () => {
    expect(p).toContain('Never add lens flare');
    expect(p).toContain('D:/job/brief/reference-more-1.png (Character reference)');
  });

  it('forbids everything the server would refuse anyway', () => {
    for (const w of ['<script>', '<image>', '<foreignObject>', 'external links']) expect(p).toContain(w);
  });
});

describe('the SVG safety check (an SVG is code: only plain drawing gets through)', () => {
  it('accepts plain shapes, paths, gradients and internal references', () => {
    const ok = svg('<defs><linearGradient id="g"><stop offset="0" stop-color="#f80"/></linearGradient></defs><path d="M0 0L10 10Z" fill="url(#g)"/><use href="#g"/>');
    expect(sanitizeSvg(ok, SIZE)).toMatchObject({ ok: true });
  });

  it.each([
    ['a script', '<script>alert(1)</script>'],
    ['an event handler', '<rect onload="alert(1)" width="1" height="1"/>'],
    ['foreign HTML', '<foreignObject><div>x</div></foreignObject>'],
    ['an embedded image', '<image href="data:image/png;base64,AAAA"/>'],
    ['an external link', '<use href="https://evil.example/x.svg#a"/>'],
    ['an external xlink', '<a xlink:href="javascript:alert(1)"><rect/></a>'],
    ['an external url() in style', '<rect style="fill:url(https://evil.example/a.png)"/>'],
    ['a style import', '<style>@import url(x.css);</style>'],
  ])('refuses %s', (_why, inner) => {
    expect(sanitizeSvg(svg(inner), SIZE).ok).toBe(false);
  });

  it('refuses a doctype or entity, a wrong canvas, something that is not an SVG, and one that is too big', () => {
    expect(sanitizeSvg(`<!DOCTYPE svg [<!ENTITY x "y">]>${svg('')}`, SIZE).ok).toBe(false);
    expect(sanitizeSvg(svg('', 'viewBox="0 0 10 10"'), SIZE).ok).toBe(false);
    expect(sanitizeSvg('<html><body/></html>', SIZE).ok).toBe(false);
    expect(sanitizeSvg(svg(`<path d="${'M0 0 '.repeat(MAX_PREVIEW_SVG_BYTES / 4)}"/>`), SIZE).ok).toBe(false);
  });
});

describe('reading the preview agent’s reply', () => {
  const parts = [{ id: 'background', name: 'Background', detail: '' }, { id: 'fox', name: 'Fox', detail: '' }];
  const good = { description: 'A fox on a hill', assets: [{ id: 'background', svg: svg('<rect width="1000" height="600" fill="#fa3"/>') }, { id: 'fox', svg: svg('<circle cx="500" cy="300" r="80"/>') }] };

  it('returns every planned asset, in plan order, with the description', () => {
    const r = readPreviewReply(cli({ ...good, assets: [...good.assets].reverse() }), parts, SIZE);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.assets.map((a) => a.id)).toEqual(['background', 'fox']);
    expect(r.assets[1].name).toBe('Fox');
    expect(r.description).toBe('A fox on a hill');
  });

  it('finds the JSON inside a fenced block too', () => {
    expect(readPreviewReply(cli('Here it is:\n```json\n' + JSON.stringify(good) + '\n```'), parts, SIZE).ok).toBe(true);
  });

  it('refuses a missing asset, an unsafe one, or a reply that is not JSON, and says which', () => {
    const missing = readPreviewReply(cli({ ...good, assets: [good.assets[0]] }), parts, SIZE);
    expect(missing).toMatchObject({ ok: false });
    expect(!missing.ok && missing.error).toMatch(/fox/);
    const unsafe = readPreviewReply(cli({ ...good, assets: [good.assets[0], { id: 'fox', svg: svg('<script>x</script>') }] }), parts, SIZE);
    expect(!unsafe.ok && unsafe.error).toMatch(/fox/);
    expect(readPreviewReply('not json', parts, SIZE).ok).toBe(false);
  });
});

describe('run 2 bug: a big plan keeps every part in the preview (thumbnails had no eyes or teeth)', () => {
  const many = Array.from({ length: 25 }, (_, i) => ({ id: `p${i + 1}`, name: `Part ${i + 1}`, detail: '' }));
  const reply = (n: number) => cli({ description: 'x', assets: many.slice(0, n).map((p) => ({ id: p.id, svg: svg('<circle cx="10" cy="10" r="5"/>') })) });
  it('a 25-part plan gives all 25 parts, in plan order', () => {
    const r = readPreviewReply(reply(25), many, SIZE);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.assets.map((a) => a.id)).toEqual(many.map((p) => p.id));
  });
  it('a missing part after the 12th fails the preview instead of passing without it', () => {
    const r = readPreviewReply(reply(24), many, SIZE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('"p25" is missing');
  });
  it('a plan bigger than the preview can hold fails loudly, never silently drops parts', () => {
    const huge = Array.from({ length: MAX_PREVIEW_ASSETS + 1 }, (_, i) => ({ id: `h${i}`, name: `H ${i}`, detail: '' }));
    const all = cli({ description: 'x', assets: huge.map((p) => ({ id: p.id, svg: svg('<circle cx="10" cy="10" r="5"/>') })) });
    const r = readPreviewReply(all, huge, SIZE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/too many parts/i);
  });
});

describe('merging the assets into one image', () => {
  it('stacks each asset in its own named group, back to front, on the shared canvas', () => {
    const merged = mergePreview([
      { id: 'background', name: 'Background', svg: svg('<rect width="1000" height="600"/>') },
      { id: 'fox', name: 'Fox', svg: svg('<circle r="5"/>') },
    ], SIZE);
    expect(merged.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600"')).toBe(true);
    expect(merged.indexOf('id="asset-background"')).toBeLessThan(merged.indexOf('id="asset-fox"'));
    expect(merged).toContain('data-name="Fox"');
    expect(sanitizeSvg(merged, SIZE).ok).toBe(true);
  });

  it('keeps each asset’s gradients its own, so two assets that both use id "g" do not clash', () => {
    const a = svg('<defs><linearGradient id="g"/></defs><rect fill="url(#g)"/>');
    const merged = mergePreview([{ id: 'sky', name: 'Sky', svg: a }, { id: 'fox', name: 'Fox', svg: a }], SIZE);
    expect(merged).toContain('id="sky-g"');
    expect(merged).toContain('url(#fox-g)');
    expect(merged).not.toContain('id="g"');
  });
});
