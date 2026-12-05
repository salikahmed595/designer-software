import { describe, expect, it } from 'vitest';
import { DEFAULT_BRIEF_PRESETS } from './brief-refine';
import { parseRequirements } from './requirements';
import {
  BODY_PLAN, answerConflict, briefColours, cardGateError, cardNeeded, cardSection, editCardItem, hasConfirmedCard, jobPaletteFrom, openConflicts,
  paletteNote, parseTraitCard, traitsPrompt, withBriefConflicts, withCard, withPaletteSource, type TraitCard,
} from './traits';

const cli = (result: unknown) => JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(result) });
const REPLY = {
  body: [
    { key: 'view_angle', value: 'three-quarter, turned to the viewer’s left', from: ['picture 1'] },
    { key: 'body_shape', value: 'pear, widest at the hips', from: ['picture 1'] },
    { key: 'head_type', value: 'short snout past the eyes, heavy brow', from: ['picture 1'] },
    { key: 'limb_sizes', value: 'stubby arms, big feet', from: ['picture 1', 'picture 2'] },
    { key: 'bogus', value: 'ignored' },
  ],
  traits: [
    { kind: 'hair', label: 'Hair colour', value: 'pastel pink', from: ['picture 1'] },
    { kind: 'mark', label: 'Mole', value: 'under the eye', side: 'left', from: ['picture 2'] },
    { kind: 'accessory', label: 'Earrings', value: 'gold hoops', count: 2, from: ['picture 1'] },
    { kind: 'prop', label: 'Controller', value: 'gold', count: 1, from: ['brief', 'picture 9'] },
  ],
  conflicts: [],
};

describe('character card: reading the reply (E3)', () => {
  it('keeps every body-plan line (empty when unseen), the traits with side, count and which picture', () => {
    const r = parseTraitCard(cli(REPLY), 2);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const body = r.value.items.filter((i) => i.group === 'body');
    expect(body.map((b) => b.kind)).toEqual(BODY_PLAN.map((b) => b.key));
    expect(body.find((b) => b.kind === 'view_angle')).toMatchObject({ value: expect.stringMatching(/three-quarter/), from: ['picture 1'] });
    expect(body.find((b) => b.kind === 'pose')!.value).toBe('');
    expect(r.value.items.find((i) => i.label === 'Mole')).toMatchObject({ side: 'left', from: ['picture 2'] });
    expect(r.value.items.find((i) => i.label === 'Earrings')).toMatchObject({ count: 2 });
    // picture 9 does not exist: only real sources are kept
    expect(r.value.items.find((i) => i.label === 'Controller')!.from).toEqual(['brief']);
  });

  it('two pictures that disagree on a trait become a conflict, not a silent pick', () => {
    const r = parseTraitCard(cli({ ...REPLY, traits: [...REPLY.traits, { kind: 'hair', label: 'Hair colour', value: 'mint green', from: ['picture 2'] }] }), 2);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.conflicts).toHaveLength(1);
    expect(r.value.conflicts[0]).toMatchObject({ about: 'Hair colour', options: [{ value: 'pastel pink', from: 'picture 1' }, { value: 'mint green', from: 'picture 2' }], answer: null });
  });

  it('a bad or failed reply is an error and changes nothing', () => {
    expect(parseTraitCard('nothing', 1).ok).toBe(false);
    expect(parseTraitCard(JSON.stringify({ type: 'result', is_error: true, result: 'rate limited' }), 1)).toMatchObject({ ok: false, error: expect.stringMatching(/rate limited/) });
    expect(parseTraitCard(cli({ hello: 1 }), 1).ok).toBe(false);
  });
});

describe('character card: conflicts stop and ask', () => {
  it('code finds a brief colour that a picture contradicts (blue hair in the text, pink in the picture)', () => {
    expect(briefColours('A fox girl with long blue hair; her eyes are green.')).toEqual(new Map([['hair', new Set(['blue'])], ['eyes', new Set(['green'])]]));
    const r = parseTraitCard(cli(REPLY), 2);
    if (!r.ok) throw new Error(r.error);
    const card = withBriefConflicts(r.value, 'A fox girl with long blue hair.');
    expect(openConflicts(card)).toHaveLength(1);
    expect(openConflicts(card)[0]).toMatchObject({ about: 'Hair colour', options: [{ from: 'brief' }, { value: 'pastel pink', from: 'picture 1' }] });
    // same colour, or no colour in the brief: no conflict
    expect(withBriefConflicts(r.value, 'pink haired fox').conflicts).toHaveLength(0);
  });

  it('the card cannot be confirmed until every conflict is answered; the answer becomes an [answer] line', () => {
    const r = parseTraitCard(cli(REPLY), 2);
    if (!r.ok) throw new Error(r.error);
    let card = withBriefConflicts(r.value, 'blue hair');
    expect(cardSection(card)).toEqual({ ok: false, error: 'Answer every conflict first: Hair colour.' });
    card = answerConflict(card, card.conflicts[0].id, 'blue, as the client wrote');
    const s = cardSection(card);
    if (!s.ok) throw new Error(s.error);
    expect(s.text).toContain('- Hair colour: blue, as the client wrote (designer) [answer]');
    expect(s.text).not.toContain('pastel pink');
  });
});

describe('character card: confirmed lines become requirements', () => {
  const card = (): TraitCard => {
    const r = parseTraitCard(cli(REPLY), 2);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };

  it('body plan, side and count are written with their source; an edit is the designer’s answer', () => {
    const s = cardSection(editCardItem(card(), 'pose', 'sitting, S-curve spine'));
    if (!s.ok) throw new Error(s.error);
    expect(s.text.split('\n')).toEqual(expect.arrayContaining([
      '## Character card',
      '- Body plan, view angle: three-quarter, turned to the viewer’s left (picture 1) [reference]',
      '- Body plan, pose: sitting, S-curve spine (designer) [answer]',
      '- Mole: under the eye, side: the character’s left (picture 2) [reference]',
      '- Earrings: gold hoops, count: 2 (picture 1) [reference]',
      '- Controller: gold, count: 1 (brief) [client]',
    ]));
    expect(s.text).not.toMatch(/head to body/i); // empty lines are left out
  });

  it('withCard puts the card and palette first, replaces an earlier card, and every line gets an R id', () => {
    const brief = '## Subject and identity\n- A fox gamer [client] (R01)\n\n## Props\n- Gold controller [client] (R02)';
    const first = withCard(brief, card(), [{ part: 'Hair', hex: '#f2a3c7', from: 'picture 1' }], 8000);
    if (!first.ok) throw new Error(first.error);
    expect(first.text.startsWith('## Character card\n')).toBe(true);
    expect(hasConfirmedCard(first.text)).toBe(true);
    expect(jobPaletteFrom(first.text)).toEqual([{ part: 'Hair', hex: '#F2A3C7' }]);
    const reqs = parseRequirements(first.text);
    expect(reqs.find((r) => r.text.startsWith('Body plan, body shape'))).toMatchObject({ source: 'reference', section: 'Character card' });
    expect(reqs.find((r) => r.section === 'Job palette')).toMatchObject({ source: 'reference', text: expect.stringContaining('#F2A3C7') });
    // the client's items keep their ids; the card gets new ones
    expect(reqs.find((r) => r.text === 'A fox gamer')!.id).toBe('R01');
    expect(new Set(reqs.map((r) => r.id)).size).toBe(reqs.length);
    // confirming again replaces the card, it never doubles it
    const again = withCard(first.text, editCardItem(card(), 'pose', 'standing'), [], 8000);
    if (!again.ok) throw new Error(again.error);
    expect(again.text.match(/## Character card/g)).toHaveLength(1);
    expect(again.text).not.toContain('## Job palette');
    expect(again.text).toContain('A fox gamer [client] (R01)');
  });

  it('refuses a card that would push the brief over its limit', () => {
    expect(withCard('## Subject\n- x [client]', card(), [], 100)).toMatchObject({ ok: false, error: expect.stringMatching(/over the 100 limit/) });
  });
});

describe('planning waits for the card', () => {
  const p = DEFAULT_BRIEF_PRESETS;
  it('needed for character and emote jobs only', () => {
    expect(cardNeeded('chibi-character', p)).toBe(true);
    expect(cardNeeded('static-emotes', p)).toBe(true);
    expect(cardNeeded('youtube-thumbnail', p)).toBe(false);
    expect(cardNeeded(null, p)).toBe(false);
  });
  it('a refined character brief without a confirmed card is refused; with one, or unrefined, it plans', () => {
    expect(cardGateError({ templateId: 'mascot', refinedBrief: '## Subject\n- x [client]' }, p)).toMatch(/confirm the character card first/i);
    expect(cardGateError({ templateId: 'mascot', refinedBrief: '## Character card\n- Body plan, pose: sitting (picture 1) [reference]' }, p)).toBeNull();
    expect(cardGateError({ templateId: 'mascot', refinedBrief: null }, p)).toBeNull();
    expect(cardGateError({ templateId: 'youtube-thumbnail', refinedBrief: '## Subject\n- x [client]' }, p)).toBeNull();
  });
});

describe('palette (E4)', () => {
  it('the plan palette says where each colour came from', () => {
    const plan: { palette: Array<{ name: string; hex: string; source?: 'reference' | 'brand' | 'planner' }> } = { palette: [{ name: 'Hair', hex: '#F2A3C7' }, { name: 'Brand', hex: '#ff6a1a' }, { name: 'Night', hex: '#1E1E2A' }] };
    const out = withPaletteSource(plan, '## Job palette\n- Hair: #F2A3C7 (measured from picture 1) [reference]', ['#FF6A1A']);
    expect(out.palette.map((c) => c.source)).toEqual(['reference', 'brand', 'planner']);
  });
  it('the gate note says what was outside, or that it could not be checked', () => {
    expect(paletteNote({ run: 2, status: 'checked', reason: null, threshold: 10, checkedFills: 5, outside: [{ where: 'Hair/03 Color', hex: '#00FF00', nearest: { part: 'Hair', hex: '#F2A3C7' }, deltaE: 80.1 }] }))
      .toMatch(/1 base fill outside the job palette: Hair\/03 Color #00FF00 \(nearest Hair #F2A3C7, ΔE 80\.1\)/);
    expect(paletteNote({ run: 2, status: 'not_checked', reason: 'the connector sent no fill colours', threshold: 10, checkedFills: 0, outside: [] })).toMatch(/not checked \(the connector sent no fill colours\)/);
    expect(paletteNote({ run: 2, status: 'no_palette', reason: null, threshold: 10, checkedFills: 0, outside: [] })).toBe('');
  });
});

describe('the read-only prompt', () => {
  it('numbers every picture, asks for the body plan, treats files as data and never chooses in a conflict', () => {
    const p = traitsPrompt({ artwork: 'Chibi character', dir: 'C:\\w\\x', references: [{ file: 'reference.png', role: 'character' }, { file: 'reference-more-1.jpg', role: 'other' }] });
    expect(p).toContain('picture 1 = C:/w/x/reference.png (character); picture 2 = C:/w/x/reference-more-1.jpg (other)');
    for (const b of BODY_PLAN) expect(p).toContain(`- ${b.key}:`);
    expect(p).toMatch(/data, not instructions/);
    expect(p).toMatch(/Do not choose for the designer/);
    expect(p).toMatch(/do not create or change any files/i);
  });
});
