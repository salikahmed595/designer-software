import { describe, expect, it } from 'vitest';
import shipped from '../../production/skills.json';
import { ART_STYLES } from './styles';
import { FROM_BRIEF, SUGGESTED, proposeIntake, proposeSize, proposeStyle } from './intake-pick';

const styleIds = new Set(ART_STYLES.map((s) => s.id));
const routed = Object.entries(shipped.styles as Record<string, string | null>)
  .filter(([, skill]) => skill !== null)
  .map(([id]) => id);

describe('style proposal (slice S2)', () => {
  const cases: Array<[string, string, string]> = [
    ['chibi', 'Three chibi emotes of my cat, cute and happy', 'chibi'],
    ['semi-real', 'A semi-realistic portrait of my character with dramatic shadows', 'semi-realistic'],
    ['pixel-art', 'Pixel art sprite of a knight for my stream', 'pixel art'],
    ['anime-cel', 'Anime style emote, clean lines, waving', 'anime'],
    ['manga', 'Manga panel style with screentone, black and white', 'manga'],
    ['pastel-anime', 'Semi-realistic pastel anime girl with soft lighting', 'semi-realistic pastel anime'],
    ['cartoon', 'A goofy cartoon fox mascot laughing', 'cartoon'],
    ['flat-vector', 'Clean flat vector logo of a wolf head', 'flat vector'],
    ['digital-painting', 'A painterly fantasy landscape for my starting soon screen', 'painterly'],
    ['viking', 'Norse warrior with a round shield and runes', 'norse'],
    ['vtuber-model', 'Full VTuber model ready for Live2D rigging', 'vtuber model'],
    ['pfp-cinematic', 'A cinematic PFP with rim light and glow', 'cinematic pfp'],
  ];

  it('has one case for every style that skills.json routes to a skill', () => {
    expect(cases.map(([id]) => id).sort()).toEqual([...routed].sort());
  });

  it.each(cases)('picks %s from the brief words', (id, brief, trigger) => {
    const p = proposeStyle(brief);
    expect(p.styleId).toBe(id);
    expect(p.confidence).toBe('high');
    expect(p.candidates).toEqual([id]);
    expect(p.triggers.map((t) => t.toLowerCase())).toContain(trigger);
    expect(p.reason.toLowerCase()).toContain(`'${trigger}`);
  });

  it('explains the pick in plain words, quoting the brief', () => {
    const p = proposeStyle('I need chibi emotes for my channel');
    expect(p.reason).toBe("Chibi / Super Deformed, because the brief says 'chibi emotes'");
  });

  it('makes no pick when nothing in the brief names a style', () => {
    const p = proposeStyle('Please make me something cool for my channel, red and black');
    expect(p).toMatchObject({ styleId: null, confidence: 'none', candidates: [], triggers: [] });
    expect(p.reason).toMatch(/no style/i);
  });

  it('two styles in one brief: lower confidence and both listed', () => {
    const p = proposeStyle('Chibi version of my character, but in pixel art');
    expect(p.confidence).toBe('low');
    expect(p.candidates.sort()).toEqual(['chibi', 'pixel-art']);
    expect(p.candidates).toContain(p.styleId);
    expect(p.reason).toMatch(/chibi/i);
    expect(p.reason).toMatch(/pixel art/i);
  });

  it('ignores a style the brief says it does NOT want', () => {
    expect(proposeStyle('Cartoon wolf, not chibi please').candidates).toEqual(['cartoon']);
    expect(proposeStyle('no pixel art, just anime')).toMatchObject({ styleId: 'anime-cel', confidence: 'high' });
  });

  it('a bare "vtuber" mention does not outrank a named style', () => {
    expect(proposeStyle('Chibi emotes for my vtuber')).toMatchObject({ styleId: 'chibi', confidence: 'high' });
    expect(proposeStyle('Art for my vtuber debut')).toMatchObject({ styleId: 'vtuber-model', confidence: 'medium' });
  });

  it('"500 pixels" is a size, not the pixel art style', () => {
    expect(proposeStyle('Logo, 500 pixels wide').styleId).toBeNull();
  });

  it('every proposed style id exists in styles.ts and is routed in skills.json', () => {
    const briefs = [...cases.map(([, b]) => b), 'chibi pixel anime manga cartoon vector viking vtuber cinematic pfp painterly semi-real pastel anime', 'nothing'];
    for (const b of briefs) {
      const p = proposeStyle(b);
      for (const id of [p.styleId, ...p.candidates].filter((x): x is string => x !== null)) {
        expect(styleIds.has(id)).toBe(true);
        expect(routed).toContain(id);
      }
    }
  });

  it('copes with empty or huge text', () => {
    expect(proposeStyle('').styleId).toBeNull();
    expect(proposeStyle(`${'x '.repeat(100_000)} chibi`).styleId).toBeNull(); // beyond the read limit
  });
});

describe('size proposal (slice S2)', () => {
  it.each([
    ['Banner at 1920x1080 please', 1920, 1080, '1920x1080'],
    ['Overlay sized 1920 × 1080', 1920, 1080, '1920 × 1080'],
    ['Logo, 500 by 500 px', 500, 500, '500 by 500 px'],
    ['Icon 500px x 500px transparent', 500, 500, '500px x 500px'],
  ])('reads a size written in the brief: %s', (brief, w, h, matched) => {
    const s = proposeSize(brief, 'twitch', 'static-emotes');
    expect(s).toMatchObject({ width: w, height: h, source: FROM_BRIEF, matchedText: matched });
    expect(s.reason).toContain(matched);
  });

  it('a size in the brief beats the platform standard', () => {
    expect(proposeSize('emote at 1000x1000', 'twitch', 'emote')).toMatchObject({ width: 1000, source: FROM_BRIEF });
  });

  it('no size in the brief: Twitch emote standard, marked as a suggestion', () => {
    const s = proposeSize('A happy chibi emote', 'Twitch', 'static-emotes');
    expect(s).toMatchObject({ width: 112, height: 112, exports: [112, 56, 28], workingCanvas: 1120, source: SUGGESTED });
    expect(s.reason).toMatch(/not in the brief/);
  });

  it.each([
    ['twitch', 'sub-badges', 72, 72, [72, 36, 18]],
    ['youtube', 'youtube-thumbnail', 1280, 720, []],
    ['twitch', 'banner', 1200, 480, []],
    ['kick', 'banner', 1920, 1080, []],
    ['twitch', 'profile-art', 800, 800, []],
  ])('platform standard for %s %s', (platform, item, w, h, exports) => {
    expect(proposeSize('', platform, item)).toMatchObject({ width: w, height: h, exports, source: SUGGESTED });
  });

  it('nothing known: empty, the designer types it', () => {
    for (const s of [proposeSize('make it nice'), proposeSize('make it nice', 'myspace', 'poster'), proposeSize('', 'kick', 'emote')]) {
      expect(s).toMatchObject({ width: null, height: null, exports: [], source: 'unknown' });
    }
  });

  it('ignores numbers that are not a size', () => {
    expect(proposeSize('3x emotes, due in 2 days, budget 50').source).toBe('unknown');
    expect(proposeSize('1920x1080x60').source).toBe('unknown');
  });

  it('never says "from the brief" unless both numbers are in the brief text', () => {
    const texts = [
      '', 'chibi emotes', '1920x1080', 'size 500 by 500 px', '3x', '12x34', '99999x99999', '1080p video', 'width 1920 height 1080',
      'x by px ×', '100x', 'x100', '640 x 480 and 1280x720', '  2560×1440  ', 'emote 28x28', '1e3x1e3',
    ];
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const alphabet = '0123456789 xX×bypx,.\n-';
    for (let i = 0; i < 500; i++) texts.push(Array.from({ length: 1 + Math.floor(rand() * 20) }, () => alphabet[Math.floor(rand() * alphabet.length)]).join(''));
    for (const t of texts) {
      for (const [platform, item] of [[undefined, undefined], ['twitch', 'emote'], ['youtube', 'thumbnail']] as const) {
        const s = proposeSize(t, platform, item);
        if (s.source !== FROM_BRIEF) continue;
        expect(s.matchedText && t.includes(s.matchedText)).toBe(true);
        const nums = (s.matchedText ?? '').match(/\d+/g)?.map(Number) ?? [];
        expect(nums).toEqual([s.width, s.height]);
      }
    }
  });
});

describe('proposeIntake (slice S2)', () => {
  it('returns both proposals together', () => {
    const r = proposeIntake({ brief: 'Chibi emotes of a fox', platform: 'twitch', item: 'chibi-emotes' });
    expect(r.style.styleId).toBe('chibi');
    expect(r.size).toMatchObject({ width: 112, source: SUGGESTED });
  });
});

describe('size proposal when the portal gives no platform', () => {
  it('reads the platform from the brief text', () => {
    const r = proposeSize('Three hype emotes for my Kick and Discord chat', '', 'Emote Static');
    expect(r).toMatchObject({ width: 128, source: SUGGESTED });
  });
  it('an emote order with no platform anywhere gets the Twitch standard and says it assumed Twitch', () => {
    const r = proposeSize('Make three emotes: cheeky blush, angry rage, hype', '', 'Emote Static');
    expect(r).toMatchObject({ width: 112, height: 112, exports: [112, 56, 28], workingCanvas: 1120, source: SUGGESTED });
    expect(r.reason).toMatch(/no platform named; assumed Twitch/i);
  });
  it('a badge order with no platform gets the Twitch badge standard', () => {
    expect(proposeSize('A sword sub badge', '', 'Sub Badges')).toMatchObject({ width: 72, source: SUGGESTED });
  });
  it('a named platform still wins over the default', () => {
    expect(proposeSize('emotes', 'discord', 'Emote Static')).toMatchObject({ width: 128 });
  });
});
