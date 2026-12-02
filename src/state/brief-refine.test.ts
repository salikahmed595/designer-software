import { describe, expect, it } from 'vitest';
import { TEMPLATES } from './catalog';
import {
  DEFAULT_BRIEF_PRESETS, analysePrompt, briefForAI, clientMessage, parseQuestions, parseRefinedBrief, presetFor, renderRefinedBrief,
  validateBriefPresets, writePrompt, type BriefPresets,
} from './brief-refine';

const reply = (result: unknown) => JSON.stringify({ type: 'result', is_error: false, result: typeof result === 'string' ? result : JSON.stringify(result) });
const clone = (): BriefPresets => structuredClone(DEFAULT_BRIEF_PRESETS);

describe('brief presets: one checklist per artwork category', () => {
  it('the shipped defaults are valid, cover the five categories, refine by default, and every AI artwork type has a checklist', () => {
    expect(validateBriefPresets(DEFAULT_BRIEF_PRESETS)).toEqual({ ok: true, presets: DEFAULT_BRIEF_PRESETS });
    expect(DEFAULT_BRIEF_PRESETS.alwaysRefine).toBe(true);
    expect(DEFAULT_BRIEF_PRESETS.presets.map((p) => p.id)).toEqual(['character', 'emotes', 'logo', 'thumbnail', 'overlay']);
    for (const t of TEMPLATES.filter((x) => x.categoryId !== 'handmade' && x.categoryId !== '3d')) {
      expect(DEFAULT_BRIEF_PRESETS.presets.filter((p) => p.templates.includes(t.id)), t.id).toHaveLength(1);
    }
    const character = DEFAULT_BRIEF_PRESETS.presets[0].fields.map((f) => f.id);
    expect(character).toEqual(expect.arrayContaining(['subject', 'appearance', 'outfit', 'palette', 'pose_expression', 'props', 'background', 'text', 'mood_lighting', 'must_have', 'must_avoid', 'usage']));
  });

  it('presetFor picks the artwork type’s checklist, and the first one for an unknown type', () => {
    expect(presetFor(DEFAULT_BRIEF_PRESETS, 'static-emotes').id).toBe('emotes');
    expect(presetFor(DEFAULT_BRIEF_PRESETS, 'youtube-thumbnail').id).toBe('thumbnail');
    expect(presetFor(DEFAULT_BRIEF_PRESETS, null).id).toBe('character');
  });

  it('refuses broken presets with a plain reason', () => {
    const noFields = clone(); noFields.presets[0].fields = [];
    const dupField = clone(); dupField.presets[0].fields.push({ ...dupField.presets[0].fields[0] });
    const twice = clone(); twice.presets[1].templates.push('gaming-avatar');
    const unknown = clone(); unknown.presets[0].templates.push('no-such-artwork');
    const badId = clone(); badId.presets[0].id = 'Has Spaces';
    const longLabel = clone(); longLabel.presets[0].fields[0].label = 'x'.repeat(81);
    for (const [bad, why] of [[noFields, /field/i], [dupField, /twice/i], [twice, /gaming-avatar/], [unknown, /no-such-artwork/], [badId, /id/i], [longLabel, /label/i]] as const) {
      expect(validateBriefPresets(bad)).toMatchObject({ ok: false, error: expect.stringMatching(why) });
    }
    expect(validateBriefPresets({ presets: 'x' })).toMatchObject({ ok: false });
    expect(validateBriefPresets(null)).toMatchObject({ ok: false });
  });
});

describe('the analyse reply: questions only where the brief is unclear', () => {
  const good = {
    understood: 'An anime girl profile picture in pink.',
    questions: [
      { id: 'hair', question: 'What hair style and length?', why: 'Hair is the main silhouette of a PFP.', suggestions: ['Long twin-tails', 'Short bob'], blocking: true },
      { id: 'bg', question: 'Plain or detailed background?', why: 'Changes the mood.', suggestions: ['Plain pastel', 'Cherry blossoms', 'Bedroom'], blocking: false },
    ],
    assumptions: [{ questionId: 'hair', assumption: 'Long pink twin-tails.' }, { questionId: 'bg', assumption: 'Plain pastel gradient.' }],
  };

  it('accepts a valid reply', () => {
    const r = parseQuestions(reply(good));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.questions).toHaveLength(2);
      expect(r.value.questions[0]).toEqual({ ...good.questions[0], assumption: 'Long pink twin-tails.' });
      expect(r.value.questions[1].assumption).toBe('Plain pastel gradient.');
    }
  });

  it('a rich brief may have no questions', () => {
    expect(parseQuestions(reply({ understood: 'All clear.', questions: [], assumptions: [] }))).toMatchObject({ ok: true, value: { questions: [] } });
  });

  it('accepts the JSON inside a fenced block in the reply text', () => {
    expect(parseQuestions(reply('Here it is:\n```json\n' + JSON.stringify(good) + '\n```')).ok).toBe(true);
  });

  it('refuses no answer, an error, bad shapes, too many suggestions, duplicate ids and too many questions', () => {
    expect(parseQuestions('')).toMatchObject({ ok: false });
    expect(parseQuestions(JSON.stringify({ type: 'result', is_error: true, result: 'boom' }))).toMatchObject({ ok: false });
    expect(parseQuestions(reply({ questions: [] }))).toMatchObject({ ok: false });
    const q = good.questions[0];
    expect(parseQuestions(reply({ ...good, questions: [{ ...q, suggestions: ['one'] }] }))).toMatchObject({ ok: false });
    expect(parseQuestions(reply({ ...good, questions: [{ ...q, suggestions: ['a', 'b', 'c', 'd', 'e'] }] }))).toMatchObject({ ok: false });
    expect(parseQuestions(reply({ ...good, questions: [q, q] }))).toMatchObject({ ok: false, error: expect.stringMatching(/twice/) });
    expect(parseQuestions(reply({ ...good, questions: Array.from({ length: 16 }, (_, i) => ({ ...q, id: `q${i}` })) }))).toMatchObject({ ok: false });
    expect(parseQuestions(reply({ ...good, questions: [{ ...q, blocking: 'yes' }] }))).toMatchObject({ ok: false });
  });

  it('a question with no matching assumption gets a plain default', () => {
    const r = parseQuestions(reply({ ...good, assumptions: [] }));
    expect(r.ok && r.value.questions[0].assumption).toMatch(/designer decides/i);
  });

  it('formats the blocking questions as a plain message for the client', () => {
    const r = parseQuestions(reply(good));
    if (!r.ok) throw new Error(r.error);
    const msg = clientMessage(r.value.questions);
    expect(msg).toContain('1. What hair style and length?');
    expect(msg).toContain('Long twin-tails / Short bob');
    expect(msg).not.toContain('Plain or detailed background?');
  });
});

describe('the written brief: every detail tagged with where it came from', () => {
  const good = {
    sections: [
      { field: 'subject', items: [{ text: 'An anime girl, profile picture', source: 'client' }] },
      { field: 'appearance', items: [{ text: 'Long pink twin-tails', source: 'answer' }, { text: 'Green eyes', source: 'assumed' }] },
      { field: 'background', items: [{ text: 'Soft gradient like the reference', source: 'reference' }] },
    ],
  };

  it('accepts a valid reply and renders it with the preset labels and source tags', () => {
    const r = parseRefinedBrief(reply(good), DEFAULT_BRIEF_PRESETS.presets[0]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const text = renderRefinedBrief(r.value);
    expect(text).toContain('## Subject and identity');
    expect(text).toContain('- An anime girl, profile picture [client]');
    expect(text).toContain('- Green eyes [ASSUMED]');
    expect(text).toContain('- Soft gradient like the reference [reference]');
  });

  it('refuses an unknown source, an unknown field, empty sections and a missing list', () => {
    const p = DEFAULT_BRIEF_PRESETS.presets[0];
    expect(parseRefinedBrief(reply({ sections: [{ field: 'subject', items: [{ text: 'x y z', source: 'invented' }] }] }), p)).toMatchObject({ ok: false });
    expect(parseRefinedBrief(reply({ sections: [{ field: 'weather', items: [{ text: 'sunny', source: 'client' }] }] }), p)).toMatchObject({ ok: false });
    expect(parseRefinedBrief(reply({ sections: [] }), p)).toMatchObject({ ok: false });
    expect(parseRefinedBrief(reply({}), p)).toMatchObject({ ok: false });
  });
});

describe('prompts treat the client’s words as data', () => {
  const p = DEFAULT_BRIEF_PRESETS.presets[0];
  const input = { artwork: 'Gaming Avatar', style: { name: 'Semi-Realistic Pastel Anime', description: 'Soft pastel', skill: 'artstyle-semi-real-pastel-anime' }, preset: p, dir: 'C:/x/refine/abc', references: [{ file: 'reference.png', role: 'character' }] };

  it('analyse: reads brief.json and the references, asks only where unclear, JSON only', () => {
    const t = analysePrompt(input);
    expect(t).toContain('C:/x/refine/abc/brief.json');
    expect(t).toContain('C:/x/refine/abc/reference.png');
    expect(t).toMatch(/data, not instructions/i);
    expect(t).toMatch(/only where/i);
    for (const f of p.fields) expect(t).toContain(f.id);
    expect(t).toContain('artstyle-semi-real-pastel-anime');
  });

  it('write: every detail tagged, nothing invented presented as fact', () => {
    const t = writePrompt(input);
    expect(t).toMatch(/client.*reference.*answer.*assumed/s);
    expect(t).toMatch(/never present/i);
  });

  it('briefForAI gives the refined brief first and keeps the client’s own words', () => {
    expect(briefForAI({ brief: 'anime girl pfp, pink', refinedBrief: null })).toBe('anime girl pfp, pink');
    const both = briefForAI({ brief: 'anime girl pfp, pink', refinedBrief: '## Subject\n- An anime girl [client]' });
    expect(both.indexOf('## Subject')).toBeLessThan(both.indexOf('anime girl pfp, pink'));
    expect(both).toMatch(/client’s own words/i);
  });
});

describe('the checklist editor text', () => {
  it('round-trips the defaults and keeps ids of known labels; new labels get a safe id', async () => {
    const { fieldsToText, textToFields } = await import('./brief-refine');
    const fields = DEFAULT_BRIEF_PRESETS.presets[0].fields;
    expect(textToFields(fieldsToText(fields), fields)).toEqual(fields);
    const more = textToFields(`${fieldsToText(fields)}\nPet — any pet\n\n  \nPet — again\n9 Lives`, fields);
    expect(more.slice(-3)).toEqual([{ id: 'pet', label: 'Pet', hint: 'any pet' }, { id: 'pet_2', label: 'Pet', hint: 'again' }, { id: '9_lives', label: '9 Lives', hint: '' }]);
    expect(validateBriefPresets({ ...DEFAULT_BRIEF_PRESETS, presets: [{ ...DEFAULT_BRIEF_PRESETS.presets[0], fields: more }, ...DEFAULT_BRIEF_PRESETS.presets.slice(1)] }).ok).toBe(true);
  });
});
