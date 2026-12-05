/**
 * C4 mouth-first: the drawing prompt orders the riskiest part first (mouth/teeth, then hands/paws, then eyes), read
 * from the plan's part names and details and from each part's anatomy packs.
 */
import { describe, expect, it } from 'vitest';
import { buildOrchestratedPrompt, partRisk, riskOrder, riskiestPart, type ProductionJob } from './production';

const parts = (names: string[]) => names.map((name) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, detail: '' }));

describe('riskiest part first (C4)', () => {
  it('ranks mouth/teeth first, then hands/paws, then eyes; other parts are not risky', () => {
    expect(partRisk({ name: 'Fox mouth' })?.tier).toBe('mouth');
    expect(partRisk({ name: 'Teeth and tongue' })?.tier).toBe('mouth');
    expect(partRisk({ name: 'Left paw' })?.tier).toBe('hands');
    expect(partRisk({ name: 'Hands' })?.tier).toBe('hands');
    expect(partRisk({ name: 'Eyes' })?.tier).toBe('eyes');
    expect(partRisk({ name: 'Background' })).toBeNull();
    expect(partRisk({ name: 'Title' })).toBeNull();
    // the detail text counts too
    expect(partRisk({ name: 'Head', detail: 'open mouth with fangs' })?.tier).toBe('mouth');
  });

  it('reads the anatomy packs: a whole character with the mouth pack is a mouth part', () => {
    expect(partRisk({ name: 'Dragon' }, ['dragons', 'mouth-teeth-tongue'])?.tier).toBe('mouth');
    expect(partRisk({ name: 'Arm' }, ['hands'])?.tier).toBe('hands');
    expect(partRisk({ name: 'Head' }, ['head-face-eyes'])?.tier).toBe('eyes');
    expect(partRisk({ name: 'Dragon' }, ['dragons'])).toBeNull();
  });

  it('orders risky parts first (mouth, hands, eyes), the rest keep the plan order', () => {
    const list = parts(['Background', 'Fox body', 'Fox eyes', 'Fox paws', 'Fox mouth', 'Title']);
    expect(riskOrder(list).map((p) => p.id)).toEqual(['fox-mouth', 'fox-paws', 'fox-eyes', 'background', 'fox-body', 'title']);
    expect(riskiestPart(list)?.id).toBe('fox-mouth');
  });

  it('a part named for the mouth beats a part that only carries the mouth pack', () => {
    const list = parts(['Character', 'Mouth']);
    const anatomy = { character: ['head-face-eyes', 'mouth-teeth-tongue'] };
    expect(riskOrder(list, anatomy).map((p) => p.id)).toEqual(['mouth', 'character']);
  });

  it('no risky part: no riskiest part, the order is unchanged', () => {
    const list = parts(['Background', 'Logo', 'Title']);
    expect(riskiestPart(list)).toBeNull();
    expect(riskOrder(list).map((p) => p.id)).toEqual(['background', 'logo', 'title']);
  });

  it('the drawing prompt tells the agent to draw the riskiest part first, in that order', () => {
    const job: ProductionJob = {
      styleId: 'anime-cel', styleName: 'Anime cel', handmade: null, skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', canvas: { width: 2000, height: 2000 },
      brief: 'A fox', templateId: 'pfp', templateTitle: 'PFP', madeIn: 'Illustrator + Photoshop', text: '', reference: null,
      plan: {
        understood: 'fox', concept: 'fox', composition: 'centred', palette: [{ name: 'A', hex: '#111111' }], typography: 'none',
        parts: [
          { name: 'Background', app: 'Photoshop', detail: '' }, { name: 'Fox body', app: 'Illustrator', detail: '' }, { name: 'Fox eyes', app: 'Illustrator', detail: '' },
          { name: 'Fox paws', app: 'Illustrator', detail: '' }, { name: 'Fox head', app: 'Illustrator', detail: '' },
        ],
        assets: [], assumptions: [], styleNote: null,
      },
    };
    const p = buildOrchestratedPrompt(job, 'C:/x/production', { run: 1, referenceFile: null, pass: 'comp', anatomy: { 'fox-head': ['canines', 'mouth-teeth-tongue'] } });
    expect(p).toMatch(/RISKIEST PART FIRST/);
    const line = p.split('\n').find((l) => l.includes('Draw the parts in this order'))!;
    expect(line).toBeTruthy();
    const at = (id: string) => line.indexOf(`"${id}"`);
    expect(at('fox-head')).toBeGreaterThan(-1);
    expect(at('fox-head')).toBeLessThan(at('fox-paws'));
    expect(at('fox-paws')).toBeLessThan(at('fox-eyes'));
    expect(at('fox-eyes')).toBeLessThan(at('background'));
    expect(at('background')).toBeLessThan(at('fox-body'));
  });
});
