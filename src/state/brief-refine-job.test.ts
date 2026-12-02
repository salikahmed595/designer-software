import { describe, expect, it } from 'vitest';
import shipped from '../../production/skills.json';
import { flowReducer, hydrate, initialFlow, refineStatus, serialize, type FlowAction, type FlowState } from './flow';
import { buildPlanPrompt, planBriefData } from './plan';
import { conceptPrompt, styleContractFor } from './orchestration';
import { normalizeSkillMap, validateJobRequest } from './production';
import { MAX_REFINED } from './brief-refine';

const MAP = normalizeSkillMap(shipped)!;
const good = { styleId: 'pastel-anime', ratio: 'Square', brief: 'anime girl pfp, pink', templateId: 'gaming-avatar', text: '', reference: null };
const REFINED = '## Subject and identity\n- An anime girl, profile picture [client]\n\n## Appearance\n- Long pink twin-tails [answer]\n- Green eyes [ASSUMED]';

describe('the job keeps the original and the refined brief side by side', () => {
  it('validateJobRequest stores both; no refined brief = null', () => {
    const r = validateJobRequest(MAP, { ...good, refinedBrief: `  ${REFINED}  ` });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.job.brief).toBe('anime girl pfp, pink');
    expect(r.job.refinedBrief).toBe(REFINED);
    const none = validateJobRequest(MAP, good);
    expect(none.ok && none.job.refinedBrief).toBe(null);
  });

  it('refuses a refined brief that is too long or not text', () => {
    expect(validateJobRequest(MAP, { ...good, refinedBrief: 'x'.repeat(MAX_REFINED + 1) })).toMatchObject({ ok: false });
    expect(validateJobRequest(MAP, { ...good, refinedBrief: 42 })).toMatchObject({ ok: false });
  });

  it('the planner gets the refined brief, with the client’s words kept', () => {
    const r = validateJobRequest(MAP, { ...good, refinedBrief: REFINED });
    if (!r.ok) throw new Error(r.errors.join(' '));
    const data = planBriefData(r.job, {});
    expect(data.clientBrief).toBe('anime girl pfp, pink');
    expect(data.refinedBrief).toBe(REFINED);
    expect(buildPlanPrompt(r.job, 'C:/p')).toMatch(/refinedBrief/);
    // without one, nothing changes for the planner
    const plain = validateJobRequest(MAP, good);
    if (!plain.ok) throw new Error('x');
    expect(planBriefData(plain.job, {}).refinedBrief).toBe(null);
  });

  it('the concept prompt quotes the refined brief first', () => {
    const r = validateJobRequest(MAP, { ...good, refinedBrief: REFINED });
    if (!r.ok) throw new Error(r.errors.join(' '));
    const p = conceptPrompt(styleContractFor(r.job, null), r.job, []);
    expect(p).toContain('Long pink twin-tails');
    expect(p.indexOf('Long pink twin-tails')).toBeLessThan(p.indexOf('anime girl pfp, pink'));
  });
});

const run = (actions: FlowAction[], from: FlowState = initialFlow()) => actions.reduce(flowReducer, from);
const QUESTIONS = [
  { id: 'hair', question: 'Hair?', why: 'w', suggestions: ['Long', 'Short'], blocking: true, assumption: 'Long pink twin-tails.' },
  { id: 'bg', question: 'Background?', why: 'w', suggestions: ['Plain', 'Sakura'], blocking: false, assumption: 'Plain.' },
];

describe('the brief step: questions, answers and the refined brief', () => {
  const start = run([{ type: 'pickTemplate', templateId: 'gaming-avatar' }, { type: 'setPrompt', prompt: 'anime girl pfp, pink' }]);
  const asked = run([{ type: 'refineQuestions', understood: 'An anime girl.', questions: QUESTIONS }], start);

  it('answers and skips are kept; unanswered blocking questions are listed', () => {
    expect(refineStatus(asked).unansweredBlocking).toEqual(['hair']);
    const s = run([{ type: 'setAnswer', id: 'hair', text: 'Long twin-tails' }, { type: 'skipQuestion', id: 'bg' }], asked);
    expect(s.refine?.answers).toEqual({ hair: 'Long twin-tails' });
    expect(s.refine?.skipped).toEqual(['bg']);
    expect(refineStatus(s).unansweredBlocking).toEqual([]);
    // answering a skipped question un-skips it
    expect(run([{ type: 'setAnswer', id: 'bg', text: 'Sakura' }], s).refine?.skipped).toEqual([]);
  });

  it('answers are saved on this device and resumed later', () => {
    const s = run([{ type: 'setAnswer', id: 'hair', text: 'Long twin-tails' }, { type: 'refineWritten', text: REFINED }], asked);
    const back = hydrate(JSON.parse(serialize(s)));
    expect(back.refine?.answers).toEqual({ hair: 'Long twin-tails' });
    expect(back.refine?.questions).toHaveLength(2);
    expect(back.refine?.refined).toBe(REFINED);
    // stored data is untrusted: a broken saved refine is dropped
    expect(hydrate({ brief: {}, refine: { questions: 'x' } }).refine).toBe(null);
  });

  it('“Use this brief” marks it used and drops an older plan; editing it afterwards un-uses it', () => {
    const written = run([{ type: 'refineWritten', text: REFINED }], asked);
    expect(refineStatus(written).refinedForJob).toBe(null);
    const used = run([{ type: 'useRefined' }], written);
    expect(refineStatus(used).refinedForJob).toBe(REFINED);
    expect(used.plan).toBe(null);
    expect(refineStatus(run([{ type: 'editRefined', text: `${REFINED}\n- More` }], used)).refinedForJob).toBe(null);
  });

  it('a changed client brief makes the refined brief out of date (not sent)', () => {
    const used = run([{ type: 'refineWritten', text: REFINED }, { type: 'useRefined' }], asked);
    const changed = run([{ type: 'setPrompt', prompt: 'anime boy pfp, blue' }], used);
    expect(refineStatus(changed).outdated).toBe(true);
    expect(refineStatus(changed).refinedForJob).toBe(null);
  });

  it('a new analysis keeps the answers to questions asked again', () => {
    const s = run([{ type: 'setAnswer', id: 'hair', text: 'Short bob' }, { type: 'refineQuestions', understood: 'x', questions: [QUESTIONS[0]] }], asked);
    expect(s.refine?.answers).toEqual({ hair: 'Short bob' });
    expect(s.refine?.refined).toBe(null);
  });
});
