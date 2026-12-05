import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadAnatomyLibrary, pickAnatomy, pickJobAnatomy, MAX_PACKS_PER_ASSET } from './anatomy';
import { APPEAL_PACK } from './appeal';

const lib = loadAnatomyLibrary(path.resolve(__dirname, '..', 'anatomy'))!;
const pick = (name: string, brief: string, detail = '') => pickJobAnatomy({ name, detail }, { brief, styleName: 'Chibi' }, lib).map((p) => p.name);

describe('appeal-and-pose: picked for every character and creature job', () => {
  it('the synced library has the appeal-and-pose pack, within the Card and Defects limits', () => {
    const p = lib.packs[APPEAL_PACK];
    expect(p).toBeTruthy();
    expect(p.card).toMatch(/line of action/i);
    expect(p.defects).toMatch(/yes = defect/);
  });
  it.each([
    ['Main subject', 'a roaring chibi Godzilla emote'],
    ['Character', 'a calm chibi dragon'],
    ['Chibi Godzilla', 'chibi Godzilla roaring'],
    ['Girl', 'a streamer girl waving'],
    ['Fox', 'a calm fox knight'],
    ['Body', 'a chibi Godzilla emote'],
    ['Body and legs', 'a chibi kaiju'],
    ['Torso', 'an anime girl'],
  ])('"%s" (brief "%s") gets it, on top of its usual packs', (name, brief) => {
    const usual = pickAnatomy({ name, detail: '' }, { brief, styleName: 'Chibi' }, lib).map((p) => p.name);
    const got = pick(name, brief);
    expect(got).toContain(APPEAL_PACK);
    expect(got.slice(0, usual.length)).toEqual(usual);
    expect(got.length).toBeLessThanOrEqual(MAX_PACKS_PER_ASSET + 1);
  });
  it.each([
    ['Mouth, teeth and tongue', 'chibi Godzilla'],
    ['Hands', 'a chibi dragon'],
    ['Eyes', 'chibi Godzilla'],
    ['Steam puffs', 'chibi Godzilla'],
    ['Background', 'a city'],
    ['Logo text', 'a cafe logo'],
  ])('"%s" (brief "%s") does not: a small part or a non-body part keeps its usual packs', (name, brief) => {
    expect(pick(name, brief)).toEqual(pickAnatomy({ name, detail: '' }, { brief, styleName: 'Chibi' }, lib).map((p) => p.name));
  });
  it('a library without the pack (older sync) changes nothing', () => {
    const { [APPEAL_PACK]: _gone, ...packs } = lib.packs;
    const old = { ...lib, packs };
    expect(pickJobAnatomy({ name: 'Main subject' }, { brief: 'chibi Godzilla' }, old)).toEqual(pickAnatomy({ name: 'Main subject' }, { brief: 'chibi Godzilla' }, old));
    expect(pickJobAnatomy('Main subject', { brief: '' }, null)).toEqual([]);
  });
});
