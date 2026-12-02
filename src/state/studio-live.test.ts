import { describe, expect, it } from 'vitest';
import { buildRegistry, newOrchestration, STAGES, type AssetRecord, type Orchestration } from './orchestration';
import {
  addAnswer, alreadyAnswered, applyLive, cleanGoal, emptyLive, goalFromBrief, guidanceText, MAX_QUESTIONS_PER_PASS, parseQuestion,
  readLiveLine, redoPartRule, renderGoal, rewindRule, userLine,
} from './studio-live';

const REFINED = `## Subject and identity
- A fox knight [client]

## Must have
- Orange fur [client]
- Silver armour [answer]

## Must avoid
- Gold trim [client]
- Lens flare [ASSUMED]`;

const done = (a: AssetRecord): AssetRecord => ({
  ...a, stages: Object.fromEntries(STAGES.map((s) => [s, { ...a.stages[s], status: 'passed', checkpoint: { file: `checkpoints/${a.id}/${s}/1/${a.id}.ai`, sha256: 'x' } }])) as AssetRecord['stages'],
});
function atFinalReview(): Orchestration {
  const reg = buildRegistry({ parts: [{ name: 'Fox', app: 'Illustrator', detail: '' }, { name: 'Background', app: 'Photoshop', detail: '' }] }, { text: '' }).map(done);
  return { ...newOrchestration(1), state: 'FINAL_REVIEW', pass: 'done', registry: reg, productionRuns: 4, finalCandidate: { version: 'v', files: [], createdAt: 1 } };
}

describe('designer goal card', () => {
  it('takes must-have and must-avoid from the refined brief, without the source tags', () => {
    expect(goalFromBrief({ brief: 'fox', refinedBrief: REFINED })).toEqual({ mustHave: ['Orange fur', 'Silver armour'], mustAvoid: ['Gold trim', 'Lens flare'], answers: [], locks: [] });
    expect(goalFromBrief({ brief: 'fox', refinedBrief: null })).toEqual({ mustHave: [], mustAvoid: [], answers: [], locks: [] });
  });

  it('renders a block for the agent that ranks below the rules and lists answers as never to ask again', () => {
    const text = renderGoal(addAnswer(goalFromBrief({ brief: 'fox', refinedBrief: REFINED }), 'Helmet on or off?', 'Off'));
    expect(text).toMatch(/Designer's goal/i);
    expect(text).toContain('- Orange fur');
    expect(text).toContain('- Gold trim');
    expect(text).toMatch(/do not ask again[\s\S]*Helmet on or off\? → Off/i);
    expect(text).toMatch(/rules .* still win/i);
  });

  it('checks an edited card: lists of short lines, capped, nothing else', () => {
    expect(cleanGoal({ mustHave: ['  A ', '', 'B'], mustAvoid: [], answers: [{ question: 'Q', answer: 'A' }], locks: ['Fox'] })).toEqual({
      ok: true, value: { mustHave: ['A', 'B'], mustAvoid: [], answers: [{ question: 'Q', answer: 'A' }], locks: ['Fox'] },
    });
    expect(cleanGoal({ mustHave: 'nope' }).ok).toBe(false);
    expect(cleanGoal({ mustHave: Array.from({ length: 31 }, () => 'x'), mustAvoid: [], answers: [], locks: [] }).ok).toBe(false);
    expect(cleanGoal({ mustHave: ['x'.repeat(301)], mustAvoid: [], answers: [], locks: [] }).ok).toBe(false);
  });
});

describe('ask when unsure', () => {
  it('reads a well-formed question and refuses anything else', () => {
    expect(parseQuestion({ question: 'Helmet on or off?', why: 'The references conflict', options: ['On', 'Off'], asset: 'fox' }, ['fox'])).toEqual({
      ok: true, value: { question: 'Helmet on or off?', why: 'The references conflict', options: ['On', 'Off'], asset: 'fox' },
    });
    expect(parseQuestion({ question: 'Q?', why: '', options: ['a'], asset: null }, []).ok).toBe(false);
    expect(parseQuestion({ question: 'Q?', why: '', options: ['a', 'b', 'c', 'd', 'e'], asset: null }, []).ok).toBe(false);
    expect(parseQuestion({ question: 'Q?', why: '', options: ['a', 'b'], asset: 'ghost' }, ['fox']).ok).toBe(false);
    expect(parseQuestion({ question: '', why: '', options: ['a', 'b'], asset: null }, []).ok).toBe(false);
    expect(parseQuestion('nope', []).ok).toBe(false);
  });

  it('an answered question is never asked twice (same words, any case or spacing)', () => {
    const card = addAnswer(goalFromBrief({ brief: '', refinedBrief: null }), 'Helmet on or off?', 'Off');
    expect(alreadyAnswered(card, '  helmet ON or off? ')).toBe('Off');
    expect(alreadyAnswered(card, 'Cape colour?')).toBeNull();
    expect(addAnswer(card, 'helmet on or off?', 'On').answers).toEqual([{ question: 'helmet on or off?', answer: 'On' }]);
    expect(MAX_QUESTIONS_PER_PASS).toBe(3);
  });
});

describe('live guidance plumbing (stream-json)', () => {
  it('a message is one stream-json user line', () => {
    const line = userLine('hello');
    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } });
  });

  it('guidance carries its id, and the job rules still win', () => {
    const t = guidanceText('g2', 'Make the eyes bigger');
    expect(t.startsWith('[Designer guidance g2] Make the eyes bigger')).toBe(true);
    expect(t).toMatch(/no clipping masks.*still win/i);
  });

  it('reads the session, the actions in plain words, the read receipt and the reply', () => {
    let s = emptyLive();
    const feed = (o: unknown, at: number) => { for (const e of readLiveLine(JSON.stringify(o))) s = applyLive(s, e, at); };
    s = { ...s, guidance: [{ id: 'g1', text: 'Bigger eyes', at: 1, status: 'sent', reply: null, mode: 'live' }] };
    feed({ type: 'system', subtype: 'init', session_id: 'abc-123' }, 2);
    feed({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__illustrator__path_draw', input: { name: 'fox/eyes' } }] } }, 3);
    feed({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }, 4);
    feed({ type: 'user', isReplay: true, message: { content: [{ type: 'text', text: '[Designer guidance g1] Bigger eyes' }] } }, 5);
    feed({ type: 'assistant', message: { content: [{ type: 'text', text: 'Making the eyes 20% larger on the fox.' }] } }, 6);
    feed({ type: 'result', subtype: 'success' }, 7);
    expect(s.session).toBe('abc-123');
    expect(s.app).toBe('Illustrator');
    expect(s.actions.map((a) => a.text)).toEqual(['Illustrator: path draw “fox/eyes”', 'Says: Making the eyes 20% larger on the fox.']);
    expect(s.guidance[0]).toMatchObject({ status: 'answered', reply: 'Making the eyes 20% larger on the fox.', readAt: 5 });
    expect(s.finished).toBe(true);
  });

  it('keeps only the last few actions, and ignores lines that are not JSON', () => {
    let s = emptyLive();
    for (let i = 0; i < 20; i++) for (const e of readLiveLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__photoshop__layer_add', input: { name: `L${i}` } }] } }))) s = applyLive(s, e, i);
    expect(s.actions).toHaveLength(8);
    expect(s.actions.at(-1)?.text).toBe('Photoshop: layer add “L19”');
    expect(readLiveLine('not json')).toEqual([]);
  });
});

describe('rewind and redo one part', () => {
  it('rewind to a checkpoint redoes only that asset, from the next stage on; the other asset stays locked', () => {
    const o = atFinalReview();
    const r = rewindRule(o, { asset: 'fox', stage: 'color', run: 2, file: 'checkpoints/fox/color/2/fox.ai' }, 'Line art went wrong', 9);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fox = r.orchestration.registry.find((a) => a.id === 'fox')!;
    const bg = r.orchestration.registry.find((a) => a.id === 'background')!;
    expect(r.orchestration.state).toBe('STAGE_CORRECTING');
    expect([fox.stages.comp.status, fox.stages.color.status, fox.stages.sketch.status, fox.stages.line_art.status]).toEqual(['passed', 'passed', 'correcting', 'invalidated']);
    expect(STAGES.map((s) => bg.stages[s].status)).toEqual(['passed', 'passed', 'passed', 'passed']);
    expect(r.orchestration.pass).toBe('lineart');
    expect(r.orchestration.finalCandidate).toBeNull();
    expect(r.orchestration.corrections.join(' ')).toMatch(/checkpoints\/fox\/color\/2\/fox\.ai[\s\S]*only.*fox/i);
    expect(r.orchestration.history.at(-1)).toMatchObject({ actor: 'designer', to: 'STAGE_CORRECTING' });
  });

  it('rewind refuses during a run and for an unknown asset', () => {
    const o = atFinalReview();
    const cp = { asset: 'fox', stage: 'color' as const, run: 2, file: 'checkpoints/fox/color/2/fox.ai' };
    expect(rewindRule({ ...o, state: 'PRODUCTION' }, cp, '', 9).ok).toBe(false);
    expect(rewindRule(o, { ...cp, asset: 'ghost' }, '', 9).ok).toBe(false);
  });

  // Found in the real run: at Gate 1 the designer may prefer an earlier comp. Nothing comes after it yet,
  // so restoring it means "continue that stage from this version".
  it('rewind to the newest stage reached, or the last stage, redoes that stage from the restored version', () => {
    const o = atFinalReview();
    const early = { ...o, state: 'PASS_REVIEW' as const, pass: 'comp' as const, registry: o.registry.map((a) => ({ ...a, stages: { ...a.stages, color: { ...a.stages.color, status: 'pending' as const } } })) };
    const r = rewindRule(early, { asset: 'fox', stage: 'comp', run: 2, file: 'checkpoints/fox/comp/2/fox.ai' }, 'I liked run 2 better', 9);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.orchestration.registry.find((a) => a.id === 'fox')!.stages.comp.status).toBe('correcting');
    expect(r.orchestration.pass).toBe('comp');
    expect(r.orchestration.corrections.at(-1)).toMatch(/checkpoints\/fox\/comp\/2\/fox\.ai[\s\S]*Colour comp/);
    const last = rewindRule(o, { asset: 'fox', stage: 'line_art', run: 2, file: 'checkpoints/fox/line_art/2/fox.ai' }, '', 9);
    expect(last.ok && last.orchestration.registry.find((a) => a.id === 'fox')!.stages.line_art.status).toBe('correcting');
  });

  it('redo one part reopens that asset and stage with the designer’s note', () => {
    const r = redoPartRule(atFinalReview(), { asset: 'fox', stage: 'line_art', note: 'Redo the line art of the hands only' }, 9);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fox = r.orchestration.registry.find((a) => a.id === 'fox')!;
    expect(fox.stages.line_art).toMatchObject({ status: 'correcting', defects: [expect.stringMatching(/hands only/)] });
    expect(fox.stages.sketch.status).toBe('passed');
    expect(r.orchestration.pass).toBe('lineart');
    expect(redoPartRule(atFinalReview(), { asset: 'fox', stage: 'line_art', note: '' }, 9).ok).toBe(false);
  });
});
