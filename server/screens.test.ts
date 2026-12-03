import { describe, expect, it } from 'vitest';
import { agentLayout, cleanScreenSetting, createScreens, parseFocus, parsePlace, parseScreens } from './screens';
import type { Exec } from './adobe';

const TWO = JSON.stringify([
  { name: '\\\\.\\DISPLAY1', primary: true, x: 0, y: 0, w: 1920, h: 1080, wx: 0, wy: 0, ww: 1920, wh: 1040 },
  { name: '\\\\.\\DISPLAY2', primary: false, x: -2560, y: 0, w: 2560, h: 1440, wx: -2560, wy: 0, ww: 2560, wh: 1400 },
]);

describe('monitors (agent screen)', () => {
  it('reads every monitor, numbered from 1, with its whole area and its work area', () => {
    const s = parseScreens(TWO);
    expect(s).toHaveLength(2);
    expect(s[0]).toEqual({ index: 1, name: '\\\\.\\DISPLAY1', primary: true, bounds: { x: 0, y: 0, w: 1920, h: 1080 }, work: { x: 0, y: 0, w: 1920, h: 1040 } });
    expect(s[1]).toMatchObject({ index: 2, primary: false, work: { x: -2560, w: 2560, h: 1400 } });
  });

  it('accepts a single monitor (PowerShell prints one object, not a list) and skips anything unreadable', () => {
    expect(parseScreens(JSON.stringify({ name: 'D1', primary: true, x: 0, y: 0, w: 1280, h: 720, wx: 0, wy: 0, ww: 1280, wh: 680 }))).toHaveLength(1);
    expect(parseScreens('not json')).toEqual([]);
    expect(parseScreens(JSON.stringify([{ name: 'bad', w: 'x' }, null]))).toEqual([]);
  });
});

describe('layout of the agent monitor', () => {
  const work = { x: 1920, y: 0, w: 1920, h: 1040 };

  it('split: Illustrator left, Photoshop middle, the panel in a 420 px column on the right', () => {
    const l = agentLayout(work, 'split');
    expect(l.panel).toEqual({ x: 1920 + 1500, y: 0, w: 420, h: 1040 });
    expect(l.Illustrator).toEqual({ x: 1920, y: 0, w: 750, h: 1040 });
    expect(l.Photoshop).toEqual({ x: 1920 + 750, y: 0, w: 750, h: 1040 });
  });

  it('full: both apps fill the area left of the panel', () => {
    const l = agentLayout(work, 'full');
    expect(l.Illustrator).toEqual({ x: 1920, y: 0, w: 1500, h: 1040 });
    expect(l.Photoshop).toEqual(l.Illustrator);
  });

  it('the panel never takes more than 30 % of a small monitor', () => {
    const l = agentLayout({ x: 0, y: 0, w: 1000, h: 700 }, 'split');
    expect(l.panel.w).toBe(300);
    expect(l.Illustrator.w + l.Photoshop.w + l.panel.w).toBe(1000);
  });
});

describe('the saved choice', () => {
  it('keeps a monitor number and a known layout, and falls back to no monitor and split', () => {
    expect(cleanScreenSetting({ screen: 2, layout: 'full' })).toEqual({ screen: 2, layout: 'full', handsOff: true });
    expect(cleanScreenSetting({ screen: 0, layout: 'weird' })).toEqual({ screen: null, layout: 'split', handsOff: true });
    expect(cleanScreenSetting('x')).toEqual({ screen: null, layout: 'split', handsOff: true });
    expect(cleanScreenSetting({ screen: 2.5 })).toEqual({ screen: null, layout: 'split', handsOff: true });
  });

  it('hands-off auto-pause is on unless the designer turned it off', () => {
    expect(cleanScreenSetting({ screen: 2, handsOff: false }).handsOff).toBe(false);
    expect(cleanScreenSetting({ screen: 2, handsOff: 'no' }).handsOff).toBe(true);
  });

  it('reads the place reply: placed, not open, or the error', () => {
    expect(parsePlace(0, '{"state":"placed"}\r\n')).toEqual({ state: 'placed' });
    expect(parsePlace(0, '{"state":"not-open"}')).toEqual({ state: 'not-open' });
    expect(parsePlace(0, '{"state":"error","error":"Access is denied"}')).toEqual({ state: 'error', error: 'Access is denied' });
    expect(parsePlace(null, '')).toEqual({ state: 'error', error: 'Windows did not answer in time.' });
  });
});

describe('placing the Adobe windows', () => {
  it('lists the monitors, then moves each open Adobe app to its rectangle on the chosen monitor', async () => {
    const calls: string[][] = [];
    const exec: Exec = async (_bin, args) => {
      calls.push(args);
      if (args.includes('list')) return { code: 0, stdout: TWO };
      return { code: 0, stdout: args.includes('Photoshop') ? '{"state":"not-open"}' : '{"state":"placed"}' };
    };
    const s = createScreens({ exec });
    const r = await s.place({ screen: 2, layout: 'split' });
    if (!r.ok) throw new Error(r.error);
    expect(r.results).toEqual({ Illustrator: { state: 'placed' }, Photoshop: { state: 'not-open' } });
    const ai = calls.find((a) => a.includes('Illustrator'))!;
    expect(ai.slice(ai.indexOf('-X'))).toEqual(['-X', '-2560', '-Y', '0', '-W', '1070', '-H', '1400']);
    expect(ai).toContain('place');
  });

  it('brings one app to the front on the designer\'s click, and says when it is not open', async () => {
    const calls: string[][] = [];
    const exec: Exec = async (_bin, args) => {
      calls.push(args);
      return { code: 0, stdout: args.includes('Photoshop') ? '{"state":"focused"}' : '{"state":"not-open"}' };
    };
    const s = createScreens({ exec });
    expect(await s.focus('Photoshop')).toEqual({ state: 'focused' });
    expect(calls[0].slice(-4)).toEqual(['-Action', 'focus', '-Names', 'Photoshop']);
    expect(await s.focus('Illustrator')).toEqual({ state: 'not-open' });
    expect(parseFocus(null, '')).toEqual({ state: 'error', error: 'Windows did not answer in time.' });
  });

  it('refuses a monitor that is not there', async () => {
    const exec: Exec = async () => ({ code: 0, stdout: TWO });
    const r = await createScreens({ exec }).place({ screen: 3, layout: 'split' });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/monitor 3/i) });
  });
});
