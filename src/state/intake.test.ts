import { describe, expect, it } from 'vitest';
import shipped from '../../production/skills.json';
import { normalizeSkillMap, validateJobRequest } from './production';
import { MAX_REFINED } from './brief-refine';
import { getTemplate } from './catalog';
import realUp502 from './__fixtures__/intake-UP-502.json';
import {
  ITEM_TEMPLATES,
  attachReferenceImages,
  composeBrief,
  mapIntakePacket,
  templateForItem,
  validateIntakePacket,
  type IntakePacket,
} from './intake';

const MAP = normalizeSkillMap(shipped)!;
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** A packet shaped like the real UP-502 order (3 static emotes, one brief, one strip reference). */
const up502 = (): IntakePacket => ({
  version: 1,
  order: 'UP-502',
  clientAlias: 'client-UP502',
  item: { portalName: 'Emote Static', quantity: 3 },
  saleKind: 'upsell',
  brief: {
    idea: 'Make the three emotes feel like a little collection, each character showing a different personality.',
    platform: 'Twitch',
    characterAndPose: 'Rias Gremory: Cheeky Blush. Godzilla: Tiny Angry Rage. Natsu Dragneel: Overexcited Hype.',
    background: '',
    colourTheme: '',
    description: 'Fun and useful in everyday chat.',
    voiceNoteText: '',
  },
  brandKit: { palette: [], fonts: [], exactText: '', logoFile: null },
  references: [{ file: 'refs/style-1.png', role: 'style' }],
  source: { readAt: '2026-12-03T10:00:00Z', by: 'testset' },
});

const bad = (patch: (p: Record<string, any>) => void) => {
  const p = JSON.parse(JSON.stringify(up502())) as Record<string, any>;
  patch(p);
  return validateIntakePacket(p);
};

describe('validateIntakePacket: a valid packet', () => {
  it('accepts the UP-502 sample', () => {
    const r = validateIntakePacket(up502());
    expect(r).toMatchObject({ ok: true });
  });

  it('fills missing optional brief fields with empty text', () => {
    const r = bad((p) => { delete p.brief.background; delete p.brief.voiceNoteText; });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.packet.brief.background).toBe('');
  });
});

describe('validateIntakePacket: each bad field is refused with a friendly message', () => {
  const cases: Array<[string, (p: Record<string, any>) => void, RegExp]> = [
    ['not an object', () => undefined, /./],
    ['wrong version', (p) => { p.version = 2; }, /version 1/i],
    ['client alias not matching the order', (p) => { p.clientAlias = 'client-UP999'; }, /client-UP502/],
    ['missing item', (p) => { delete p.item; }, /item/i],
    ['empty item name', (p) => { p.item.portalName = '  '; }, /item/i],
    ['quantity zero', (p) => { p.item.quantity = 0; }, /quantity/i],
    ['quantity not whole', (p) => { p.item.quantity = 1.5; }, /quantity/i],
    ['unknown sale kind', (p) => { p.saleKind = 'refund'; }, /sale/i],
    ['brief field not text', (p) => { p.brief.idea = 42; }, /idea/i],
    ['empty brief', (p) => { for (const k of Object.keys(p.brief)) p.brief[k] = ''; }, /brief is empty/i],
    ['brief too long for the refined brief', (p) => { p.brief.description = 'x'.repeat(MAX_REFINED + 10); }, /too long/i],
    ['bad palette colour', (p) => { p.brandKit.palette = ['red']; }, /hex/i],
    ['fonts not a list', (p) => { p.brandKit.fonts = 'Arial'; }, /fonts/i],
    ['exact text too long', (p) => { p.brandKit.exactText = 'x'.repeat(201); }, /200/],
    ['logo outside refs', (p) => { p.brandKit.logoFile = '../secret.png'; }, /logo/i],
    ['reference path escaping the folder', (p) => { p.references[0].file = 'refs/../../x.png'; }, /reference/i],
    ['reference not a picture', (p) => { p.references[0].file = 'refs/run.exe'; }, /reference/i],
    ['reference with an unknown role', (p) => { p.references[0].role = 'face'; }, /role/i],
    ['too many references', (p) => { p.references = Array.from({ length: 21 }, (_, i) => ({ file: `refs/r${i}.png`, role: 'other' })); }, /at most/i],
    ['a brief field over 20,000 characters', (p) => { p.brief.idea = 'x'.repeat(20_001); }, /idea.*too long/i],
    ['bad read time', (p) => { p.source.readAt = 'yesterday'; }, /read/i],
    ['unknown source', (p) => { p.source.by = 'api'; }, /source/i],
    ['unknown top-level field', (p) => { p.extra = 1; }, /extra/],
  ];
  for (const [name, patch, msg] of cases) {
    it(`refuses: ${name}`, () => {
      const r = name === 'not an object' ? validateIntakePacket('nope') : bad(patch);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join(' ')).toMatch(msg);
    });
  }
});

describe('order id pattern', () => {
  for (const order of ['UP-502', 'F-7018', 'GW-119', 'UP-1']) {
    it(`accepts ${order}`, () => {
      const r = bad((p) => { p.order = order; p.clientAlias = `client-${order.replace('-', '')}`; });
      expect(r.ok).toBe(true);
    });
  }
  for (const order of ['up-502', 'UP502', 'UP-', '../UP-502', 'UP-502/x', 'UP-1234567', 'ABCDE-1', '', 502]) {
    it(`refuses ${JSON.stringify(order)}`, () => {
      const r = bad((p) => { p.order = order; });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join(' ')).toMatch(/order number/i);
    });
  }
});

describe('personal details are refused', () => {
  const fields: Array<[string, (p: Record<string, any>) => void]> = [
    ['realName at the top', (p) => { p.realName = 'Jane Doe'; }],
    ['email at the top', (p) => { p.email = 'a@b.com'; }],
    ['phone in the brief', (p) => { p.brief.phone = '+1 555 0100'; }],
    ['payment state', (p) => { p.paymentStatus = 'paid'; }],
    ['sales rep in the source', (p) => { p.source.salesRep = 'Ali'; }],
    ['client name in the item', (p) => { p.item.clientName = 'Jane'; }],
  ];
  for (const [name, patch] of fields) {
    it(`refuses ${name}`, () => {
      const r = bad(patch);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.join(' ')).toMatch(/personal detail/i);
    });
  }

  it('refuses an email address written inside the brief text', () => {
    const r = bad((p) => { p.brief.description = 'mail me at jane.doe@example.com please'; });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/email address/i);
  });
});

describe('composeBrief: the client words, kept as written', () => {
  it('joins the labelled fields; platform stays out of the brief', () => {
    const { brief, refinedBrief, split } = composeBrief(up502().brief);
    expect(brief).toContain('Idea: Make the three emotes feel like a little collection');
    expect(brief).toContain('Character and pose: Rias Gremory: Cheeky Blush.');
    expect(brief).toContain('Description: Fun and useful in everyday chat.');
    expect(brief).not.toMatch(/Background:|Colour theme:|Twitch/);
    expect(refinedBrief).toBeNull();
    expect(split).toBe(false);
  });

  it('a long brief: up to 2000 characters in brief, the full text in refinedBrief', () => {
    const long = { ...up502().brief, description: 'word '.repeat(700).trim() };
    const { brief, refinedBrief, split } = composeBrief(long);
    expect(split).toBe(true);
    expect(brief.length).toBeLessThanOrEqual(2000);
    expect(brief.endsWith('…')).toBe(true);
    expect(refinedBrief).not.toBeNull();
    expect(refinedBrief!).toContain(long.description);
    expect(refinedBrief!.length).toBeLessThanOrEqual(MAX_REFINED);
  });

  it('the voice note is appended under "Production voice note"', () => {
    const { brief, refinedBrief } = composeBrief({ ...up502().brief, voiceNoteText: 'Make Godzilla tiny and angry.' });
    expect(brief).not.toContain('Godzilla tiny');
    expect(refinedBrief).toMatch(/Idea: Make the three emotes[\s\S]*## Production voice note\nMake Godzilla tiny and angry\.$/);
  });
});

describe('item table: portal item name → artwork template', () => {
  it('every template in the table exists in the catalog', () => {
    for (const id of Object.values(ITEM_TEMPLATES)) expect(getTemplate(id), id).toBeDefined();
  });
  it.each([
    ['Emote Static', 'static-emotes'],
    ['Static Emotes', 'static-emotes'],
    ['PFP Static', 'profile-art'],
    ['Banner Static', 'youtube-banner'],
    ['Overlay', 'stream-overlay'],
    ['Screens Static', 'starting-soon'],
    ['Panels', 'stream-panels'],
    ['Avatar Static', 'pngtuber'],
    ['  emote   static ', 'static-emotes'],
  ])('%s → %s', (name, id) => {
    expect(templateForItem(name)).toBe(id);
  });
  it.each(['Emote Animated', '3D VTuber Model', 'Gift Card', 'Something new'])('%s → none (the designer picks)', (name) => {
    expect(templateForItem(name)).toBeNull();
  });
});

describe('mapIntakePacket: packet → job request + job settings', () => {
  const ok = (p: unknown) => {
    const r = validateIntakePacket(p);
    if (!r.ok) throw new Error(r.errors.join(' '));
    return r.packet;
  };

  it('maps the order details, item and references with their roles', () => {
    const m = mapIntakePacket(ok(up502()));
    expect(m.order).toBe('UP-502');
    expect(m.clientAlias).toBe('client-UP502');
    expect(m.quantity).toBe(3);
    expect(m.platform).toBe('Twitch');
    expect(m.item).toEqual({ portalName: 'Emote Static', templateId: 'static-emotes' });
    expect(m.request.templateId).toBe('static-emotes');
    expect(m.request.styleId).toBeNull();
    expect(m.request.ratio).toBe('Auto');
    expect(m.references).toEqual([{ file: 'refs/style-1.png', role: 'Style reference' }]);
  });

  it('unknown item → no template; the designer picks', () => {
    const p = up502();
    p.item.portalName = 'Gift Card';
    expect(mapIntakePacket(ok(p)).request.templateId).toBeNull();
  });

  it('brand kit → settings palette, fonts, exact text; logo → a reference with role "other"', () => {
    const p = up502();
    p.brandKit = { palette: ['#ff6a1a', '#112233'], fonts: ['Bebas Neue'], exactText: 'HYPE', logoFile: 'refs/logo.png' };
    const m = mapIntakePacket(ok(p));
    expect(m.settings.palette).toEqual(['#FF6A1A', '#112233']);
    expect(m.settings.fonts).toEqual(['Bebas Neue']);
    expect(m.settings.exactText).toBe('HYPE');
    expect(m.settings.canvas).toBeNull();
    expect(m.references).toContainEqual({ file: 'refs/logo.png', role: 'Other reference' });
  });

  it('the designer choice of style and size is passed through', () => {
    const m = mapIntakePacket(ok(up502()), { styleId: 'chibi', ratio: 'Square' });
    expect(m.request.styleId).toBe('chibi');
    expect(m.request.ratio).toBe('Square');
  });

  it('a UP-502-style packet maps to a request that validateJobRequest accepts', () => {
    const m = mapIntakePacket(ok(up502()), { styleId: 'chibi' });
    const request = attachReferenceImages(m.request, m.references, { 'refs/style-1.png': PNG_1PX });
    const r = validateJobRequest(MAP, request);
    if (!r.ok) throw new Error(r.errors.join(' '));
    expect(r.job.templateId).toBe('static-emotes');
    expect(r.job.reference?.role).toBe('Style reference');
    expect(r.job.brief).toContain('Rias Gremory');
  });

  it('a long brief with a voice note still passes validateJobRequest', () => {
    const p = up502();
    p.brief.description = 'detail '.repeat(500).trim();
    p.brief.voiceNoteText = 'Keep the line art hand drawn.';
    const m = mapIntakePacket(ok(p), { styleId: 'chibi' });
    const r = validateJobRequest(MAP, m.request);
    if (!r.ok) throw new Error(r.errors.join(' '));
    expect(r.job.brief.length).toBeLessThanOrEqual(2000);
    expect(r.job.refinedBrief).toContain('## Production voice note');
  });
});

describe('attachReferenceImages', () => {
  it('first picture is the main reference, the rest are extra references with their roles', () => {
    const refs = [
      { file: 'refs/character-1.png', role: 'Character reference' as const },
      { file: 'refs/background-1.png', role: 'Background reference' as const },
    ];
    const req = attachReferenceImages({ templateId: null, styleId: 'chibi', ratio: 'Auto', brief: 'b', refinedBrief: null, text: '', reference: null, moreReferences: [] }, refs, {
      'refs/character-1.png': PNG_1PX, 'refs/background-1.png': PNG_1PX,
    });
    expect(req.reference).toEqual({ dataUrl: PNG_1PX, role: 'Character reference' });
    expect(req.moreReferences).toEqual([{ dataUrl: PNG_1PX, role: 'Background reference' }]);
  });

  it('skips pictures that were not loaded', () => {
    const req = attachReferenceImages({ templateId: null, styleId: 'chibi', ratio: 'Auto', brief: 'b', refinedBrief: null, text: '', reference: null, moreReferences: [] }, [{ file: 'refs/a.png', role: 'Style reference' }], {});
    expect(req.reference).toBeNull();
    expect(req.moreReferences).toEqual([]);
  });
});

describe('the real UP-502 packet from the testset converter (S5)', () => {
  it('is accepted as-is', () => {
    const r = validateIntakePacket(realUp502);
    if (!r.ok) throw new Error(r.errors.join(' '));
    expect(r.packet.references).toHaveLength(8);
  });

  it('only the roles character, style, background, other are allowed', () => {
    for (const role of ['Character reference', 'logo', 'CHARACTER', '']) {
      const p = JSON.parse(JSON.stringify(realUp502));
      p.references[0].role = role;
      expect(validateIntakePacket(p).ok, role).toBe(false);
    }
  });

  it('the job gets at most 6 pictures (main + 5 extra); the rest are listed as left out', () => {
    const r = validateIntakePacket(realUp502);
    if (!r.ok) throw new Error('x');
    const m = mapIntakePacket(r.packet, { styleId: 'chibi' });
    expect(m.references).toHaveLength(6);
    expect(m.references[0]).toEqual({ file: 'refs/style-1.png', role: 'Style reference' });
    expect(m.leftOutReferences.map((x) => x.file)).toEqual(['refs/character-3.jpg', 'refs/other-4.jpg']);
    const urls = Object.fromEntries(m.references.map((x) => [x.file, PNG_1PX]));
    const v = validateJobRequest(MAP, attachReferenceImages(m.request, m.references, urls));
    if (!v.ok) throw new Error(v.errors.join(' '));
    expect(v.job.moreReferences).toHaveLength(5);
    expect(v.job.templateId).toBe('static-emotes');
  });

  it('a logo is always kept in the job, even when the packet has many pictures', () => {
    const p = JSON.parse(JSON.stringify(realUp502));
    p.brandKit.logoFile = 'refs/logo.png';
    const r = validateIntakePacket(p);
    if (!r.ok) throw new Error(r.errors.join(' '));
    const m = mapIntakePacket(r.packet);
    expect(m.references).toHaveLength(6);
    expect(m.references[5]).toEqual({ file: 'refs/logo.png', role: 'Other reference' });
    expect(m.leftOutReferences).toHaveLength(3);
  });
});
