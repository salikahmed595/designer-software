import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { CATEGORIES, HOME_POPULAR, TEMPLATES } from './state/catalog';
import shipped from '../production/skills.json';
import { ART_STYLES, applySkillChange, normalizeSkillMap, parseSkillFile, type InstalledSkill, type SkillMap } from './state/production';
import { hasArt, indexThumbnails } from './glass/Thumb';
import type { DesignPlan } from './state/plan';
import { buildRegistry, newOrchestration } from './state/orchestration';
import { DEFAULT_BRIEF_PRESETS } from './state/brief-refine';

type Runner = 'claude' | 'off';
interface StubOptions { engines?: Record<'adobe' | 'craft', { ok: boolean; detail: string }>; jobs?: unknown[]; installed?: string[]; rejectPost?: string; fileError?: string; rejectHandIn?: string; rejectPlan?: string; plan?: DesignPlan; pause?: unknown; usage?: unknown; alwaysRefine?: boolean; rejectAnalyse?: string; jobsDown?: () => boolean; unreadable?: unknown[]; live?: unknown; adobe?: Array<{ app: string; light: string; reason: string }>; reconnecting?: boolean }

const PLAN: DesignPlan = {
  understood: 'A gamer portrait of a wolf wearing a neon headset.',
  concept: 'Confident wolf, cyan rim light.',
  composition: 'Head and shoulders, centred, readable in a circle.',
  palette: [{ name: 'Night', hex: '#101020' }, { name: 'Neon cyan', hex: '#00E5FF' }],
  typography: 'Orbitron for the gamertag.',
  parts: [{ name: 'Background', app: 'Photoshop', detail: 'Dark gradient' }, { name: 'Wolf > Head', app: 'Illustrator', detail: 'Clean shapes' }],
  assets: ['A display font'],
  assumptions: ['No colours were given, so night blue and neon cyan.'],
  styleNote: null,
};

const SHIPPED = normalizeSkillMap(shipped)!;
const ALL_INSTALLED = ['2d-artwork-photoshop-illustrator', '2d-pfp', '2dvector-photoshop-illustrator-salik', 'hand-made', 'vtuber-master'];

/** Fake production bridge so no test ever starts a real agent. Skill changes go through the same rules as the real bridge. */
function stubBridge(runner: Runner | 'offline' = 'claude', opts: StubOptions = {}) {
  const posted: unknown[] = [];
  const skillCalls: { path: string; body: unknown }[] = [];
  const handIns: { url: string; contentType: string | undefined; body: unknown }[] = [];
  const planCalls: Record<string, unknown>[] = [];
  const refineCalls: { step: string; body: Record<string, unknown> }[] = [];
  const presetPosts: Record<string, unknown>[] = [];
  let presets = { ...structuredClone(DEFAULT_BRIEF_PRESETS), alwaysRefine: opts.alwaysRefine ?? false };
  const jobs: unknown[] = [...(opts.jobs ?? [])];
  let map: SkillMap = structuredClone(SHIPPED);
  let pause = opts.pause ?? null;
  const resumes: unknown[] = [];
  let models: Record<string, unknown> = {
    creator: { model: 'opus', effort: 'high', maxTurns: 250 }, preview: { model: 'sonnet', effort: 'medium', maxTurns: 12 },
    verifier: { model: 'sonnet', effort: 'medium', maxTurns: 40 }, finalReview: { model: 'sonnet', effort: 'medium', maxTurns: 30 }, drafter: { model: 'sonnet', effort: 'low', maxTurns: 10 }, refiner: { model: 'sonnet', effort: 'medium', maxTurns: 8 },
  };
  const modelPosts: unknown[] = [];
  const feedbackPosts: Record<string, unknown>[] = [];
  const changeCalls: { id: string; body: Record<string, unknown> }[] = [];
  const improveCalls: { url: string; body: unknown }[] = [];
  const liveCalls: { action: string; body: Record<string, unknown> }[] = [];
  let adobe = opts.adobe;
  const reconnects: number[] = [];
  const feedback: Record<string, unknown>[] = [];
  let proposal: Record<string, unknown> | null = null;
  const history: Record<string, unknown>[] = [];
  const installed: InstalledSkill[] = (opts.installed ?? ALL_INSTALLED).map((name) => ({ name, description: `About ${name}` }));
  const state = () => ({ map, installed, fileError: opts.fileError ?? null });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (runner === 'offline') throw new Error('offline');
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;
    if (url.endsWith('/health')) return json({ online: true, subscriptionOnly: true, runner, detail: runner === 'claude' ? 'Connected: a Claude Code agent will draw.' : 'Claude Code was not found on this computer.', ...(opts.engines ? { engines: opts.engines } : {}), ...(adobe ? { adobe } : {}), reconnecting: opts.reconnecting ?? false, pause });
    if (url.endsWith('/adobe/reconnect') && init?.method === 'POST') {
      reconnects.push(1);
      adobe = adobe?.map((l) => ({ ...l, light: 'green', reason: `${l.app} is open and connected.` }));
      return json({ adobe });
    }
    if (url.endsWith('/models') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      modelPosts.push(body);
      if (body.models?.creator?.maxTurns === 0) return json({ error: 'Drawing agent: the turn cap must be a whole number from 1 to 1000.' }, 400);
      models = body.models;
      return json({ models, error: null });
    }
    if (url.endsWith('/models')) return json({ models, error: null });
    if (url.endsWith('/usage')) {
      return json(opts.usage ?? { summary: { runs: 0, total: { runs: 0, failed: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, durationMs: 0 }, cacheHitRate: null, byRole: {}, byJob: {} }, recent: [] });
    }
    if (url.endsWith('/limits/resume') && init?.method === 'POST') {
      resumes.push(JSON.parse(String(init.body)));
      pause = null;
      return json({ pause: null, resumed: [] });
    }
    if (/\/jobs\/[a-z0-9]{12}\/live$/.test(url)) return opts.live ? json(opts.live) : json({ error: 'Not found.' }, 404);
    const liveAct = /\/jobs\/([a-z0-9]{12})\/(pause|guide|answer|goal|rewind|redo|settings|pass\/reject|pass\/override)$/.exec(url);
    if (liveAct && init?.method === 'POST') {
      liveCalls.push({ action: liveAct[2], body: JSON.parse(String(init.body)) });
      return json({ job: jobs.find((j) => (j as { id: string }).id === liveAct[1]) });
    }
    const change = /\/jobs\/([a-z0-9]{12})\/change$/.exec(url);
    if (change && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      changeCalls.push({ id: change[1], body });
      if (String(body.note ?? '').trim().length < 3) return json({ error: 'Say what should change.' }, 400);
      return json({ job: jobs.find((j) => (j as { id: string }).id === change[1]) });
    }
    if (url.endsWith('/feedback') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      feedbackPosts.push(body);
      if (String(body.note ?? '').trim().length < 5) return json({ error: 'Write what should be better (a few words at least).' }, 400);
      const entry = { id: `f${String(feedback.length).padStart(11, '0')}`, at: 1_764_633_600_000 + feedback.length, resolvedBy: null, artworkType: null, stage: null, jobId: null, source: 'suggestion', ...body };
      feedback.unshift(entry);
      return json({ entry }, 201);
    }
    const fbView = /\/skills\/([a-z0-9-]+)\/feedback$/.exec(url);
    if (fbView) return json({ skill: fbView[1], feedback: feedback.filter((f) => f.skill === fbView[1]), proposal, history, lessons: '' });
    const improveUrl = /\/(skills\/[a-z0-9-]+\/(improve|rollback)|proposals\/[a-f0-9]+\/(approve|reject))$/.exec(url);
    if (improveUrl && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      improveCalls.push({ url: improveUrl[1], body });
      if (improveUrl[2] === 'improve') {
        proposal = { id: 'abcdefabcdef', skill: '2d-pfp', at: 1, file: 'LESSONS.md', before: '', after: '# Lessons\n- Hands: four short rounded fingers.\n', reason: 'two notes about hands', feedbackIds: feedback.map((f) => f.id), dropped: 0 };
        return json({ ok: true, proposal });
      }
      if (improveUrl[3] === 'approve') {
        proposal = null;
        for (const f of feedback) f.resolvedBy = 'abcdefabcdef';
        history.unshift({ ts: '2026-12-02T10-00-00-000Z', file: 'LESSONS.md', reason: 'two notes about hands', existed: false });
        return json({ ok: true, snapshot: '2026-12-02T10-00-00-000Z' });
      }
      if (improveUrl[3] === 'reject') { proposal = null; return json({ ok: true }); }
      return json({ ok: true, snapshot: '2026-12-02T10-05-00-000Z' });
    }
    if (url.endsWith('/skills')) return json(state());
    if (url.endsWith('/skills/assign') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      skillCalls.push({ path: 'assign', body });
      const r = applySkillChange(map, body, new Set(installed.map((s) => s.name)));
      if (!r.ok) return json({ error: r.error }, 400);
      map = r.map;
      return json(state());
    }
    if (url.endsWith('/skills/add') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      skillCalls.push({ path: 'add', body });
      const parsed = parseSkillFile(body.content);
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      if (installed.some((s) => s.name === parsed.name)) return json({ error: `A skill called “${parsed.name}” is already installed.` }, 409);
      installed.push({ name: parsed.name, description: parsed.description });
      if (body.useFor) {
        const r = applySkillChange(map, { ...body.useFor, skill: parsed.name }, new Set(installed.map((s) => s.name)));
        if (r.ok) map = r.map;
      }
      return json({ ...state(), added: parsed.name }, 201);
    }
    const handIn = /\/jobs\/([a-z0-9]+)\/hand-in\/(psd|ai)$/.exec(url);
    if (handIn && init?.method === 'POST') {
      handIns.push({ url, contentType: (init.headers as Record<string, string> | undefined)?.['Content-Type'], body: init.body });
      if (opts.rejectHandIn) return json({ error: opts.rejectHandIn }, 400);
      const job = jobs.find((j) => (j as { id: string }).id === handIn[1]) as { files: string[]; layers: number | null; handedInAt?: number } | undefined;
      if (!job) return json({ error: 'Not found.' }, 404);
      job.files = [...new Set([`artwork.${handIn[2]}`, ...job.files])];
      if (handIn[2] === 'psd') job.layers = 7;
      job.handedInAt = 1_700_000_000_000;
      return json({ job });
    }
    if (url.endsWith('/brief-presets') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      presetPosts.push(body);
      presets = body.presets;
      return json({ presets, error: null });
    }
    if (url.endsWith('/brief-presets')) return json({ presets, error: null });
    const refineStep = /\/brief\/(analyse|write)$/.exec(url);
    if (refineStep && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      refineCalls.push({ step: refineStep[1], body });
      if (refineStep[1] === 'analyse') {
        if (opts.rejectAnalyse) return json({ error: opts.rejectAnalyse }, 502);
        return json({ understood: 'A wolf gamer portrait.', preset: 'character', questions: [
          { id: 'colours', question: 'Which colours should the wolf have?', why: 'Colour is the identity.', suggestions: ['Grey and cyan', 'Black and red'], blocking: true, assumption: 'Grey fur, cyan glow.' },
          { id: 'headset', question: 'Is the headset a brand?', why: 'Logos need permission.', suggestions: ['No brand', 'Their own logo'], blocking: true, assumption: 'No brand.' },
          { id: 'bg', question: 'Background?', why: 'Mood.', suggestions: ['Plain', 'City at night'], blocking: false, assumption: 'Plain dark gradient.' },
        ] });
      }
      return json({ preset: 'character', brief: { sections: [] }, text: '## Subject and identity\n- A wolf gamer [client]\n\n## Colours and palette\n- Black and red [answer]\n- Dark gradient background [ASSUMED]' });
    }
    if (url.endsWith('/brief/traits') && init?.method === 'POST') {
      refineCalls.push({ step: 'traits', body: JSON.parse(String(init.body)) });
      return json({ card: { items: [{ id: 'view_angle', group: 'body', kind: 'view_angle', label: 'View angle', value: 'three-quarter', side: null, count: null, from: ['brief'], edited: false }], conflicts: [] }, palette: { swatches: [], notes: [] } });
    }
    if (url.endsWith('/plan') && init?.method === 'POST') {
      planCalls.push(JSON.parse(String(init.body)));
      if (opts.rejectPlan) return json({ error: opts.rejectPlan }, 502);
      return json({ plan: structuredClone(opts.plan ?? PLAN) });
    }
    if (url.endsWith('/jobs') && init?.method === 'POST') {
      if (opts.rejectPost) return json({ error: opts.rejectPost }, 409);
      const body = JSON.parse(String(init.body));
      posted.push(body);
      jobs.unshift({ id: 'abc123abc123', createdAt: 1, status: 'queued', styleName: 'Cinematic PFP', skills: [{ name: '2d-pfp', role: 'style' }], ratio: body.ratio, templateTitle: 'Gaming Avatar', briefExcerpt: body.brief, runner, message: null, hasPreview: false, files: [], layers: null });
      return json({ job: jobs[0] }, 201);
    }
    if (opts.jobsDown?.()) throw new TypeError('Failed to fetch');
    return json({ jobs: structuredClone(jobs), unreadable: opts.unreadable ?? [] }); // a real fetch returns new objects every time
  }));
  return { posted, skillCalls, handIns, planCalls, refineCalls, presetPosts, resumes, modelPosts, feedbackPosts, improveCalls, changeCalls, liveCalls, reconnects, currentMap: () => map };
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const setup = (runner: Runner | 'offline' = 'claude', opts: StubOptions = {}) => {
  const bridge = stubBridge(runner, opts);
  const user = userEvent.setup();
  const view = render(<App />);
  return { user, ...bridge, ...view };
};
const heading = (name: RegExp) => screen.getByRole('heading', { level: 1, name });
const artwork = () => screen.getByRole('list', { name: 'Artwork' });

describe('thumbnails', () => {
  it('every artwork type, category cover and art style has its own drawn thumbnail', () => {
    for (const t of TEMPLATES) expect(hasArt(t.id), t.id).toBe(true);
    for (const c of CATEGORIES) expect(hasArt(c.coverId), c.coverId).toBe(true);
    for (const s of ART_STYLES) expect(hasArt(`style-${s.id}`), s.id).toBe(true);
  });

  it('a real image in the thumbnails folder replaces the drawn sketch, matched by file name', () => {
    const photos = indexThumbnails({
      '/thumbnails/stream-overlay.jpg': '/assets/a.jpg',
      '/thumbnails/Style-Manga.PNG': '/assets/b.png',
      '/thumbnails/README.md': '/assets/readme',
      '/thumbnails/style-chibi.svg': '/assets/d.svg',
      '/thumbnails/not-a-real-artwork.webp': '/assets/c.webp',
    });
    expect(photos.get('stream-overlay')).toBe('/assets/a.jpg');
    expect(photos.get('style-manga')).toBe('/assets/b.png');
    expect(photos.get('style-chibi')).toBe('/assets/d.svg');
    expect(photos.has('readme')).toBe(false);
    expect(photos.has('not-a-real-artwork')).toBe(false);
  });
});

describe('only what a designer needs', () => {
  it('the header has three destinations and the old tools are gone', () => {
    setup();
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual(['New artwork', 'Jobs', 'Skills']);
    for (const gone of [/tools/i, /my projects/i, /find my artwork/i, /generate/i, /credits/i]) {
      expect(screen.queryByRole('button', { name: gone })).not.toBeInTheDocument();
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
  });
});

describe('step 1 — choose the artwork', () => {
  it('opens on popular artwork with thumbnails; categories are one click away; 3D is marked coming soon', async () => {
    const { user, container } = setup();
    expect(heading(/what does the client need/i)).toBeInTheDocument();
    expect(within(artwork()).getAllByRole('button')).toHaveLength(HOME_POPULAR.length);
    expect(container.querySelectorAll('[data-template] [data-thumb]')).toHaveLength(HOME_POPULAR.length);

    const tabs = within(screen.getByRole('tablist', { name: /artwork categories/i })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Popular', 'Streaming', 'Discord', 'Characters & VTubers', 'Emotes & Badges', 'Gaming Branding', 'Hand-made', '3D ArtworkComing soon']);
    expect(tabs[7]).toBeDisabled();

    await user.click(screen.getByRole('tab', { name: 'Emotes & Badges' }));
    expect(within(artwork()).getAllByRole('button')).toHaveLength(8);
    expect(within(artwork()).getByRole('button', { name: /subscriber badges/i })).toBeInTheDocument();
  });

  it('search understands everyday words and recovers from no results', async () => {
    const { user } = setup();
    const box = screen.getByRole('searchbox', { name: /search artwork/i });
    await user.type(box, 'pfp');
    expect(within(screen.getByRole('list', { name: /search results/i })).getAllByRole('button')[0]).toHaveTextContent(/profile picture/i);
    await user.clear(box);
    await user.type(box, 'qqqqzz');
    expect(screen.getByText(/nothing matches/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /show all artwork/i }));
    expect(within(artwork()).getAllByRole('button')).toHaveLength(HOME_POPULAR.length);
  });
});

describe('step 2 — the brief', () => {
  const openBrief = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(artwork()).getByRole('button', { name: /gaming avatar/i }));
    expect(heading(/brief for gaming avatar/i)).toBeInTheDocument();
  };

  it('one click from the first screen; shows every art style with a thumbnail and a live checklist', async () => {
    const { user, container } = setup();
    await openBrief(user);
    expect(within(screen.getByRole('list', { name: 'Progress' })).getByText('Brief').closest('li')).toHaveAttribute('aria-current', 'step');
    const styles = within(screen.getByRole('radiogroup', { name: 'Art style' })).getAllByRole('radio');
    expect(styles).toHaveLength(ART_STYLES.length);
    expect(container.querySelectorAll('.style-card [data-thumb]')).toHaveLength(ART_STYLES.length);

    const checklist = screen.getByRole('list', { name: 'Checklist' });
    expect(checklist).toHaveTextContent(/art style\s*not chosen yet/i);
    await user.click(screen.getByRole('radio', { name: /cinematic pfp/i }));
    expect(checklist).toHaveTextContent(/art style\s*cinematic pfp/i);
    expect(screen.getByText('2d-pfp')).toBeInTheDocument();
  });

  it('catches a pasted brief that was cut off at the limit and will not plan or draw from it', async () => {
    const { user } = setup();
    await openBrief(user);
    await user.click(screen.getByRole('radio', { name: /cinematic pfp/i }));
    const box = screen.getByLabelText(/paste the client’s brief/i);
    await user.click(box);
    await user.paste('x'.repeat(2100));
    expect(screen.getByRole('alert')).toHaveTextContent(/2,100 characters.*2,000 fit.*last 100 were cut off/i);
    expect(screen.getByRole('list', { name: 'Checklist' })).toHaveTextContent(/client brief\s*cut off/i);
    await user.click(screen.getByRole('button', { name: /plan with claude|send to production/i }));
    expect(screen.queryByText(/claude is planning/i)).not.toBeInTheDocument();
    await user.clear(box);
    await user.type(box, 'A calm samurai on a rooftop');
    expect(screen.queryByText(/were cut off/i)).not.toBeInTheDocument();
  });

  it('shows which dedicated skills will draw it, and promises editable layered files', async () => {
    const { user } = setup();
    await openBrief(user);
    const drawnWith = () => screen.getByRole('list', { name: 'Drawn with' });
    expect(within(drawnWith()).getByText('2d-pfp')).toBeInTheDocument();
    expect(drawnWith()).toHaveTextContent(/artwork/i);

    await user.click(screen.getByRole('radio', { name: /vector artwork/i }));
    // one skill per job: the style's own skill draws it alone, the artwork's skill is not mixed in
    expect(within(drawnWith()).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringMatching(/art style.*artstyle-cartoon-vector/i),
    ]);
    expect(screen.getByText(/every part on its own named layer/i)).toBeInTheDocument();
  });

  it('says when a style has no dedicated skill yet and the general one is used', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('tab', { name: 'Streaming' }));
    await user.click(within(artwork()).getByRole('button', { name: /stream overlay/i }));
    await user.click(screen.getByRole('radio', { name: /^comic ink/i }));
    expect(screen.getByRole('list', { name: 'Drawn with' })).toHaveTextContent(/general.*2d-artwork-photoshop-illustrator/i);
  });

  it('shows the bridge’s reason when a skill is missing, and keeps the brief', async () => {
    const { user } = setup('claude', { rejectPost: 'The skill “anime-art” is not installed on this computer, so this can’t be drawn yet.' });
    await openBrief(user);
    await user.click(screen.getByRole('radio', { name: /cinematic pfp/i }));
    await user.type(screen.getByLabelText(/paste the client’s brief/i), 'A wolf gamer');
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    await user.click(await screen.findByRole('button', { name: /approve plan and draw/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/“anime-art” is not installed/);
    expect(heading(/brief for gaming avatar/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/paste the client’s brief/i)).toHaveValue('A wolf gamer');
  });

  describe('brief refiner', () => {
    const fill = async (user: ReturnType<typeof userEvent.setup>) => {
      await openBrief(user);
      await user.click(screen.getByRole('radio', { name: /cinematic pfp/i }));
      await user.type(screen.getByLabelText(/paste the client’s brief/i), 'A wolf gamer');
    };

    it('“Always refine” on: Claude asks first; the designer answers, writes, edits and uses the brief; plan and job get both briefs', async () => {
      const { user, refineCalls, planCalls, posted } = setup('claude', { alwaysRefine: true });
      await fill(user);
      await user.click(await screen.findByRole('button', { name: /refine brief with claude/i }));
      const qs = await screen.findByRole('region', { name: /clarifying questions/i });
      expect(refineCalls[0]).toMatchObject({ step: 'analyse', body: { brief: 'A wolf gamer' } });
      expect(qs).toHaveTextContent('A wolf gamer portrait.');
      // pick a suggestion, type an answer, skip one
      await user.click(within(qs).getByRole('button', { name: 'Black and red' }));
      await user.type(within(qs).getByLabelText(/your answer to: is the headset a brand/i), 'No brand at all');
      await user.click(within(qs).getByRole('button', { name: /skip: use “plain dark gradient\.”/i }));
      await user.click(within(qs).getByRole('button', { name: /write the brief/i }));
      const refined = await screen.findByLabelText(/refined brief/i);
      expect(refineCalls[1]).toMatchObject({ step: 'write', body: { refine: { answers: { colours: 'Black and red', headset: 'No brand at all' } } } });
      expect((refined as HTMLTextAreaElement).value).toContain('[ASSUMED]');
      const end = (refined as HTMLTextAreaElement).value.length;
      // "[[" types a literal "[" in user-event
      await user.type(refined, '\n- Gold eyes [[answer]', { initialSelectionStart: end, initialSelectionEnd: end });
      // E3: a character brief is used only after the character card is confirmed
      expect(screen.getByRole('button', { name: /use this brief/i })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: /read the character card/i }));
      await user.click(await screen.findByRole('button', { name: /confirm the card/i }));
      expect(refineCalls[2]).toMatchObject({ step: 'traits', body: { brief: 'A wolf gamer' } });
      await user.click(screen.getByRole('button', { name: /use this brief/i }));
      await user.click(screen.getByRole('button', { name: /^plan with claude/i }));
      await screen.findByRole('button', { name: /approve plan and draw/i });
      expect(planCalls[0].refinedBrief).toMatch(/^## Character card\n- Body plan, view angle: three-quarter \(brief\) \[client\]/);
      expect(planCalls[0].refinedBrief).toMatch(/Gold eyes \[answer\] \(R\d+\)$/);
      expect(planCalls[0].brief).toBe('A wolf gamer');
      await user.click(screen.getByRole('button', { name: /approve plan and draw/i }));
      await waitFor(() => expect(posted).toHaveLength(1));
      expect(posted[0]).toMatchObject({ brief: 'A wolf gamer', refinedBrief: expect.stringContaining('Gold eyes') });
    });

    it('unanswered blocking questions: writing warns, then “continue with assumptions” goes on', async () => {
      const { user, refineCalls } = setup('claude', { alwaysRefine: true });
      await fill(user);
      await user.click(await screen.findByRole('button', { name: /refine brief with claude/i }));
      const qs = await screen.findByRole('region', { name: /clarifying questions/i });
      await user.click(within(qs).getByRole('button', { name: /write the brief/i }));
      expect(within(qs).getByRole('alert')).toHaveTextContent(/2 blocking questions.*not answered/i);
      expect(refineCalls).toHaveLength(1);
      await user.click(within(qs).getByRole('button', { name: /continue with assumptions/i }));
      expect(await screen.findByLabelText(/refined brief/i)).toBeInTheDocument();
      expect(refineCalls[1].step).toBe('write');
    });

    it('copies the blocking questions as a plain message for the client', async () => {
      const writeText = vi.fn(async () => undefined);
      const { user } = setup('claude', { alwaysRefine: true });
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      await fill(user);
      await user.click(await screen.findByRole('button', { name: /refine brief with claude/i }));
      const qs = await screen.findByRole('region', { name: /clarifying questions/i });
      await user.click(within(qs).getByRole('button', { name: /copy questions for the client/i }));
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('1. Which colours should the wolf have?'));
      expect(writeText).toHaveBeenCalledWith(expect.not.stringContaining('Background?'));
    });

    it('a bad reply shows the error and keeps the client’s brief; “plan without refining” still works', async () => {
      const { user, planCalls } = setup('claude', { alwaysRefine: true, rejectAnalyse: 'Claude’s reply was not the expected JSON. The original brief is kept; try again.' });
      await fill(user);
      await user.click(await screen.findByRole('button', { name: /refine brief with claude/i }));
      expect(await screen.findByText(/not the expected JSON/)).toBeInTheDocument();
      expect(screen.getByLabelText(/paste the client’s brief/i)).toHaveValue('A wolf gamer');
      await user.click(screen.getByRole('button', { name: /plan without refining/i }));
      await user.click(screen.getByRole('button', { name: /^plan with claude/i }));
      await screen.findByRole('button', { name: /approve plan and draw/i });
      expect(planCalls[0].refinedBrief ?? null).toBe(null);
    });

    it('answers are kept on this device and come back after a reload', async () => {
      const first = setup('claude', { alwaysRefine: true });
      await fill(first.user);
      await first.user.click(await screen.findByRole('button', { name: /refine brief with claude/i }));
      const qs = await screen.findByRole('region', { name: /clarifying questions/i });
      await first.user.click(within(qs).getByRole('button', { name: 'Grey and cyan' }));
      first.unmount();
      const again = setup('claude', { alwaysRefine: true });
      await again.user.click(screen.getByRole('button', { name: /continue/i }));
      const back = await screen.findByRole('region', { name: /clarifying questions/i });
      expect(within(back).getByLabelText(/your answer to: which colours/i)).toHaveValue('Grey and cyan');
    });

    it('“Always refine” off: planning goes straight on, with an optional “Refine brief” button', async () => {
      const { user, planCalls } = setup('claude', { alwaysRefine: false });
      await fill(user);
      expect(await screen.findByRole('button', { name: /^refine brief$/i })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /^plan with claude/i }));
      await screen.findByRole('button', { name: /approve plan and draw/i });
      expect(planCalls).toHaveLength(1);
    });
  });

  it('brief checklists on the Skills screen: the “always refine” switch and each category’s fields are saved', async () => {
    const { user, presetPosts } = setup('claude', { alwaysRefine: true });
    await user.click(screen.getByRole('button', { name: /^skills$/i }));
    const box = await screen.findByRole('region', { name: /brief checklists/i });
    const toggle = within(box).getByRole('checkbox', { name: /always refine before planning/i });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(presetPosts).toHaveLength(1));
    expect((presetPosts[0].presets as { alwaysRefine: boolean }).alwaysRefine).toBe(false);
    const fields = within(box).getByLabelText(/fields for characters, pfps and vtubers/i);
    expect((fields as HTMLTextAreaElement).value).toContain('Pose and expression — ');
    await user.type(fields, '\nPet — any pet with the character');
    await user.click(within(box).getByRole('button', { name: /save characters, pfps and vtubers/i }));
    await waitFor(() => expect(presetPosts).toHaveLength(2));
    const saved = (presetPosts[1].presets as { presets: Array<{ fields: Array<{ id: string; label: string }> }> }).presets[0].fields;
    expect(saved.at(-1)).toMatchObject({ id: 'pet', label: 'Pet' });
    expect(saved.find((f) => f.label === 'Pose and expression')?.id).toBe('pose_expression');
  });

  it('explains what is missing instead of planning or sending an incomplete job', async () => {
    const { user, posted, planCalls } = setup();
    await openBrief(user);
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(expect.arrayContaining(['Choose an art style.', 'Write the client brief.']));
    expect(posted).toHaveLength(0);
    expect(planCalls).toHaveLength(0);
  });

  it('changing the artwork keeps what was already filled in', async () => {
    const { user } = setup();
    await openBrief(user);
    await user.click(screen.getByRole('radio', { name: /chibi/i }));
    await user.type(screen.getByLabelText(/paste the client’s brief/i), 'A wolf gamer');
    await user.click(screen.getByRole('button', { name: /change artwork/i }));
    expect(screen.getByText(/unfinished brief for/i)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Characters & VTubers' }));
    await user.click(within(artwork()).getByRole('button', { name: /mascot character/i }));
    expect(heading(/brief for mascot character/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/paste the client’s brief/i)).toHaveValue('A wolf gamer');
    expect(screen.getByRole('radio', { name: /chibi/i })).toHaveAttribute('aria-checked', 'true');
  });

  it('sends artwork + style + brief + size, then shows the job and clears the brief for the next client', async () => {
    const { user, posted } = setup();
    await openBrief(user);
    await user.click(screen.getByRole('radio', { name: /cinematic pfp/i }));
    await user.type(screen.getByLabelText(/paste the client’s brief/i), 'A wolf gamer with a neon headset');
    await user.type(screen.getByLabelText(/gamertag/i), 'NightWolf');
    await user.click(within(screen.getByRole('radiogroup', { name: 'Size' })).getByRole('radio', { name: 'Square' }));
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    await user.click(await screen.findByRole('button', { name: /approve plan and draw/i }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Jobs' })).toBeInTheDocument();
    expect(posted).toEqual([{ styleId: 'pfp-cinematic', ratio: 'Square', brief: 'A wolf gamer with a neon headset', templateId: 'gaming-avatar', text: 'NightWolf', reference: null, moreReferences: [], engine: 'adobe', refinedBrief: null, existingCharacter: false, plan: PLAN }]);
    const job = within(screen.getByRole('list', { name: 'Jobs' })).getByRole('listitem');
    expect(job).toHaveTextContent(/gaming avatar/i);
    expect(job).toHaveTextContent(/waiting/i);
    expect(within(screen.getByRole('navigation', { name: 'Primary' })).getByLabelText('1 in progress')).toBeInTheDocument();

    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'New artwork' }));
    expect(screen.queryByText(/unfinished brief/i)).not.toBeInTheDocument();
  });

  it('takes more references (character, background, style, other), each with its role, and sends them with the job', async () => {
    const { user, posted } = setup();
    await openBrief(user);
    await user.click(screen.getByRole('radio', { name: /cinematic pfp/i }));
    await user.type(screen.getByLabelText(/paste the client’s brief/i), 'A wolf gamer');
    const img = (name: string) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
    await user.upload(screen.getByLabelText('Choose an extra reference image'), img('hero.png'));
    await user.upload(screen.getByLabelText('Choose an extra reference image'), img('city.png'));
    expect(await screen.findByAltText('Extra reference 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Say what this reference is for.');
    expect(posted).toHaveLength(0);
    await user.click(within(screen.getByRole('radiogroup', { name: 'What is hero.png for?' })).getByRole('radio', { name: 'Character reference' }));
    await user.click(within(screen.getByRole('radiogroup', { name: 'What is city.png for?' })).getByRole('radio', { name: 'Background reference' }));
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    await user.click(await screen.findByRole('button', { name: /approve plan and draw/i }));
    await screen.findByRole('heading', { level: 1, name: 'Jobs' });
    expect((posted[0] as { moreReferences: Array<{ role: string }> }).moreReferences.map((r) => r.role)).toEqual(['Character reference', 'Background reference']);
  });
});

describe('step 3 — Claude plans the design, the designer approves it', () => {
  const fillBrief = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(artwork()).getByRole('button', { name: /gaming avatar/i }));
    await user.click(screen.getByRole('radio', { name: /cinematic pfp/i }));
    await user.type(screen.getByLabelText(/paste the client’s brief/i), 'A wolf gamer with a neon headset');
  };
  const planPanel = () => screen.getByRole('region', { name: /claude’s design plan/i });

  it('Claude reads the brief first and shows what it understood; nothing is drawn yet', async () => {
    const { user, planCalls, posted } = setup();
    await fillBrief(user);
    expect(screen.queryByRole('button', { name: /approve plan and draw/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    expect(await screen.findByLabelText(/what the client wants/i)).toHaveValue(PLAN.understood);
    expect(planCalls).toEqual([{ styleId: 'pfp-cinematic', ratio: 'Auto', brief: 'A wolf gamer with a neon headset', templateId: 'gaming-avatar', text: '', reference: null, moreReferences: [], engine: 'adobe', refinedBrief: null, existingCharacter: false }]);
    expect(posted).toHaveLength(0);
    expect(within(planPanel()).getByLabelText(/^concept/i)).toHaveValue(PLAN.concept);
    expect(within(planPanel()).getByDisplayValue('#00E5FF')).toBeInTheDocument();
    expect(within(planPanel()).getByDisplayValue('Wolf > Head')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Checklist' })).toHaveTextContent(/design plan\s*ready to approve/i);
  });

  it('the designer edits the plan, and the edited plan is what gets drawn', async () => {
    const { user, posted } = setup();
    await fillBrief(user);
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    const concept = await screen.findByLabelText(/^concept/i);
    await user.clear(concept);
    await user.type(concept, 'Wolf with a gold headset');
    await user.click(screen.getByRole('button', { name: /approve plan and draw/i }));
    await screen.findByRole('heading', { level: 1, name: 'Jobs' });
    expect((posted[0] as { plan: DesignPlan }).plan.concept).toBe('Wolf with a gold headset');
  });

  it('redo with a note sends the note and the current plan for Claude to revise', async () => {
    const { user, planCalls } = setup('claude', { plan: { ...PLAN, styleNote: 'Cartoon would suit a younger audience.' } });
    await fillBrief(user);
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    expect(await screen.findByText(/cartoon would suit a younger audience/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/what should claude change/i), 'Make it warmer');
    await user.click(screen.getByRole('button', { name: /redo the plan/i }));
    await vi.waitFor(() => expect(planCalls).toHaveLength(2));
    expect(planCalls[1]).toMatchObject({ note: 'Make it warmer', previous: { concept: PLAN.concept } });
  });

  it('changing the brief makes the plan out of date, so it is planned again before drawing', async () => {
    const { user, posted } = setup();
    await fillBrief(user);
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    await screen.findByLabelText(/what the client wants/i);
    await user.type(screen.getByLabelText(/paste the client’s brief/i), ' and a scar');
    expect(screen.getByText(/you changed the brief after this plan/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve plan and draw/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    await user.click(await screen.findByRole('button', { name: /approve plan and draw/i }));
    await screen.findByRole('heading', { level: 1, name: 'Jobs' });
    expect(posted).toHaveLength(1);
  });

  it('says why planning failed and keeps the brief', async () => {
    const { user, posted } = setup('claude', { rejectPlan: 'Claude’s reply was not a plan. Try again.' });
    await fillBrief(user);
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not a plan\. try again/i);
    expect(screen.getByLabelText(/paste the client’s brief/i)).toHaveValue('A wolf gamer with a neon headset');
    expect(posted).toHaveLength(0);
  });

  it('will not draw an edited plan that lost its parts', async () => {
    const { user, posted } = setup('claude', { plan: { ...PLAN, parts: [PLAN.parts[0]] } });
    await fillBrief(user);
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    await user.clear(await screen.findByDisplayValue('Background'));
    await user.click(screen.getByRole('button', { name: /approve plan and draw/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/must list the parts to draw/i);
    expect(posted).toHaveLength(0);
  });
});

describe('the designer picks the drawing apps per job', () => {
  const fillBrief = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(artwork()).getByRole('button', { name: /gaming avatar/i }));
    await user.click(screen.getByRole('radio', { name: /cinematic pfp/i }));
    await user.type(screen.getByLabelText(/paste the client’s brief/i), 'A wolf gamer with a neon headset');
  };
  const drawWith = () => screen.getByRole('radiogroup', { name: /draw with/i });
  const BOTH = { adobe: { ok: true, detail: 'Connected: Photoshop 2023, Illustrator 2022.' }, craft: { ok: true, detail: 'Connected: PhotoCraft 0.23.1, VectorCraft 0.24.1 (headless).' } };

  it('offers Adobe and PhotoCraft + VectorCraft, starts on Adobe, and shows the choice in the checklist', async () => {
    const { user } = setup('claude', { engines: BOTH });
    await fillBrief(user);
    expect(within(drawWith()).getByRole('radio', { name: /photoshop \+ illustrator/i })).toHaveAttribute('aria-checked', 'true');
    expect(within(drawWith()).getByRole('radio', { name: /photocraft \+ vectorcraft/i })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('list', { name: 'Checklist' })).toHaveTextContent(/drawing apps\s*photoshop \+ illustrator/i);
  });

  it('plans and draws in PhotoCraft + VectorCraft when the designer picks them', async () => {
    const { user, planCalls, posted } = setup('claude', { engines: BOTH });
    await fillBrief(user);
    await user.click(within(drawWith()).getByRole('radio', { name: /photocraft \+ vectorcraft/i }));
    expect(screen.getByRole('list', { name: 'Checklist' })).toHaveTextContent(/drawing apps\s*photocraft \+ vectorcraft/i);
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    await user.click(await screen.findByRole('button', { name: /approve plan and draw/i }));
    await screen.findByRole('heading', { level: 1, name: 'Jobs' });
    expect(planCalls[0]).toMatchObject({ engine: 'craft' });
    expect(posted[0]).toMatchObject({ engine: 'craft' });
  });

  it('the plan names each part’s app as PhotoCraft or VectorCraft for a Craft job (the plan keeps its roles)', async () => {
    const { user, posted } = setup('claude', { engines: BOTH });
    await fillBrief(user);
    await user.click(within(drawWith()).getByRole('radio', { name: /photocraft \+ vectorcraft/i }));
    await user.click(screen.getByRole('button', { name: /plan with claude/i }));
    const head = await screen.findByDisplayValue('Wolf > Head');
    const row = head.closest('li') as HTMLElement;
    expect(within(row).getByRole('combobox')).toHaveDisplayValue('VectorCraft');
    await user.click(screen.getByRole('button', { name: /approve plan and draw/i }));
    await screen.findByRole('heading', { level: 1, name: 'Jobs' });
    expect((posted[0] as { plan: DesignPlan }).plan.parts.map((x) => x.app)).toEqual(['Photoshop', 'Illustrator']);
  });

  it('says why apps that are not connected can’t be picked, and switches to the pair that is', async () => {
    const { user } = setup('claude', { engines: { adobe: { ok: false, detail: 'Photoshop 2023 is not installed.' }, craft: BOTH.craft } });
    await fillBrief(user);
    const adobe = within(drawWith()).getByRole('radio', { name: /photoshop \+ illustrator/i });
    expect(adobe).toBeDisabled();
    expect(drawWith()).toHaveTextContent(/photoshop 2023 is not installed/i);
    expect(within(drawWith()).getByRole('radio', { name: /photocraft \+ vectorcraft/i })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('honest about production', () => {
  it('says plainly when the agent is missing', async () => {
    const { user } = setup('off');
    await user.click(within(artwork()).getByRole('button', { name: /gaming avatar/i }));
    expect(await screen.findByText(/claude code was not found/i)).toBeInTheDocument();
    expect(screen.getByText(/can’t start until the agent is available/i)).toBeInTheDocument();
  });

  it('blocks sending and explains when production is offline', async () => {
    const { user } = setup('offline');
    await user.click(within(artwork()).getByRole('button', { name: /gaming avatar/i }));
    expect(await screen.findByText(/production is offline\. start the studio app/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send to production/i })).toBeDisabled();
  });

  it('the Jobs screen has a friendly empty state', async () => {
    const { user } = setup();
    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Jobs' }));
    expect(heading(/^jobs$/i)).toBeInTheDocument();
    expect(screen.getByText(/no jobs yet/i)).toBeInTheDocument();
  });
});

const openJobs = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Jobs' }));
  expect(heading(/^jobs$/i)).toBeInTheDocument();
};

describe('finished artwork can be edited by the designer', () => {
  const done = {
    id: 'aaaaaaaaaaaa', createdAt: 2, status: 'done', styleName: 'Vector Artwork', ratio: 'Square', templateTitle: 'VTuber Model Art', briefExcerpt: 'Fox girl',
    runner: 'claude', message: 'Made it.', hasPreview: true, files: ['artwork.psd', 'artwork.ai'], layers: 42,
    skills: [{ name: '2dvector-photoshop-illustrator-salik', role: 'style' }, { name: 'vtuber-master', role: 'artwork' }],
  };

  it('offers the layered PSD and AI as downloads, with the layer count and the skills used', async () => {
    const { user } = setup('claude', { jobs: [done] });
    await openJobs(user);
    const job = within(await screen.findByRole('list', { name: 'Jobs' })).getByRole('listitem');
    expect(within(job).getByRole('link', { name: /download layered psd/i })).toHaveAttribute('href', '/api/production/jobs/aaaaaaaaaaaa/files/artwork.psd');
    expect(within(job).getByRole('link', { name: /download illustrator file/i })).toHaveAttribute('href', '/api/production/jobs/aaaaaaaaaaaa/files/artwork.ai');
    expect(job).toHaveTextContent('42 layers');
    expect(job).toHaveTextContent(/2dvector-photoshop-illustrator-salik.*vtuber-master/);
  });

  it('still shows jobs saved before per-job skills existed', async () => {
    const old = { ...done, id: 'bbbbbbbbbbbb', skills: undefined, files: undefined, layers: undefined, skill: '2d-pfp' };
    const { user } = setup('claude', { jobs: [old] });
    await openJobs(user);
    const job = within(await screen.findByRole('list', { name: 'Jobs' })).getByRole('listitem');
    expect(job).toHaveTextContent('2d-pfp');
    expect(within(job).queryByRole('link', { name: /download/i })).not.toBeInTheDocument();
  });
});

describe('Hand-made: the client’s own design, drawn by a designer from a job sheet', () => {
  const PNG_FILE = () => new File([new Uint8Array([137, 80, 78, 71])], 'machine-corps.png', { type: 'image/png' });
  const openHandmade = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('tab', { name: 'Hand-made' }));
    expect(within(artwork()).getAllByRole('button')).toHaveLength(4);
    await user.click(within(artwork()).getByRole('button', { name: /hand-made emblem/i }));
    expect(heading(/brief for hand-made emblem/i)).toBeInTheDocument();
  };

  it('asks for the original instead of an art style, and says a designer draws it from a job sheet — no agent, no AI, no choice to turn on', async () => {
    const { user, posted } = setup();
    await openHandmade(user);
    expect(screen.queryByRole('radiogroup', { name: 'Art style' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Size' })).not.toBeInTheDocument();
    expect(screen.getByText(/a designer draws it by hand/i, { selector: 'p.stage-sub' })).toHaveTextContent(/no ai/i);
    expect(screen.queryByText(/redrawn in photoshop and illustrator/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Drawn with' })).getByText('hand-made')).toBeInTheDocument();
    expect(screen.getByText(/by a designer, from a job sheet/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /send to production/i }));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Add the client’s original design — the image to redraw.');
    expect(posted).toHaveLength(0);
  });

  it('the designer adds and removes changes, then sends the original for a job sheet', async () => {
    const { user, posted } = setup();
    await openHandmade(user);
    expect(screen.getByText(/none — an exact copy/i)).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Something to add' }), 'A sixth star{Enter}');
    await user.type(screen.getByRole('textbox', { name: 'Something to add' }), 'Gold outline');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.type(screen.getByRole('textbox', { name: 'Something to take out' }), 'The tagline');
    await user.click(screen.getByRole('button', { name: 'Take out' }));
    expect(within(screen.getByRole('list', { name: 'Add to the design' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('A sixth star'), expect.stringContaining('Gold outline')]);
    await user.click(screen.getByRole('button', { name: 'Delete “Gold outline”' }));
    expect(within(screen.getByRole('list', { name: 'Add to the design' })).getAllByRole('listitem')).toHaveLength(1);

    await user.upload(screen.getByLabelText('Upload reference image'), PNG_FILE());
    expect(await screen.findAllByText('machine-corps.png')).toHaveLength(2); // the upload box and the checklist
    await user.click(screen.getByRole('button', { name: /send to production/i }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Jobs' })).toBeInTheDocument();
    expect(posted).toEqual([{
      templateId: 'handmade-emblem', brief: '',
      changes: { add: ['A sixth star'], remove: ['The tagline'] },
      reference: { dataUrl: expect.stringMatching(/^data:image\/png;base64,/), role: 'Original to redraw' },
    }]);
  });

  it('an older finished redraw still offers its layered files and says how it was made', async () => {
    const drawn = {
      id: 'eeeeeeeeeeee', createdAt: 5, status: 'done', styleName: 'Matches the original', ratio: 'Auto', templateTitle: 'Hand-made Emblem', briefExcerpt: 'Exact copy of the client’s original',
      runner: 'claude', message: 'Redrawn.', hasPreview: true, files: ['artwork.psd', 'artwork.ai'], layers: 18,
      skills: [{ name: SHIPPED.defaultSkill, role: 'general' }], handmade: 'draw',
    };
    const { user } = setup('claude', { jobs: [drawn] });
    await openJobs(user);
    const job = within(await screen.findByRole('list', { name: 'Jobs' })).getByRole('listitem');
    expect(within(job).getByRole('link', { name: /download layered psd/i })).toHaveTextContent('18 layers');
    expect(within(job).getByRole('link', { name: /download illustrator file/i })).toBeInTheDocument();
    expect(job).toHaveTextContent(/redrawn in photoshop\/illustrator with manual tools \(no ai image generation\)/i);
    expect(within(job).getByLabelText('Replace layered PSD')).toBeInTheDocument();
  });

  it('a finished “job sheet only” job offers its job sheet, not artwork', async () => {
    const sheetJob = {
      id: 'cccccccccccc', createdAt: 3, status: 'done', styleName: 'Matches the original', ratio: 'Auto', templateTitle: 'Hand-made Emblem', briefExcerpt: 'Exact copy of the client’s original',
      runner: 'claude', message: 'Job sheet ready. A designer draws this by hand — no AI was used for this job.', hasPreview: false, files: ['handmade-job-sheet.md'], layers: null,
      skills: [{ name: 'hand-made', role: 'artwork' }], handmade: 'strict',
    };
    const { user } = setup('claude', { jobs: [sheetJob] });
    await openJobs(user);
    const job = within(await screen.findByRole('list', { name: 'Jobs' })).getByRole('listitem');
    expect(within(job).getByRole('link', { name: /download job sheet/i })).toHaveAttribute('href', '/api/production/jobs/cccccccccccc/files/handmade-job-sheet.md');
    expect(within(job).queryByRole('link', { name: /psd/i })).not.toBeInTheDocument();
    expect(job).toHaveTextContent(/hand-made/i);
  });

  describe('handing in the finished, hand-drawn artwork', () => {
    const sheetOnly = () => ({
      id: 'dddddddddddd', createdAt: 4, status: 'done', styleName: 'Matches the original', ratio: 'Auto', templateTitle: 'Hand-made Logo', briefExcerpt: 'Exact copy of the client’s original',
      runner: 'claude', message: 'Job sheet ready.', hasPreview: false, files: ['handmade-job-sheet.md'], layers: null, skills: [{ name: 'hand-made', role: 'artwork' }], handmade: 'strict',
    });
    const openJob = async (user: ReturnType<typeof userEvent.setup>) => {
      await openJobs(user);
      return within(await screen.findByRole('list', { name: 'Jobs' })).getByRole('listitem');
    };

    it('uploads the layered PSD as the file itself, then offers it for download with its layer count', async () => {
      const { user, handIns } = setup('claude', { jobs: [sheetOnly()] });
      const job = await openJob(user);
      expect(within(job).getByText(/hand in the finished artwork/i)).toBeInTheDocument();
      const psd = new File([new Uint8Array([0x38, 0x42, 0x50, 0x53])], 'logo-final.psd', { type: '' });
      await user.upload(within(job).getByLabelText('Upload layered PSD'), psd);
      expect(await within(job).findByRole('link', { name: /download layered psd/i })).toHaveAttribute('href', '/api/production/jobs/dddddddddddd/files/artwork.psd');
      expect(job).toHaveTextContent('7 layers');
      expect(handIns).toEqual([{ url: '/api/production/jobs/dddddddddddd/hand-in/psd', contentType: 'application/octet-stream', body: psd }]);
      expect(within(job).getByText(/handed in/i)).toBeInTheDocument();
      expect(within(job).getByLabelText('Replace layered PSD')).toBeInTheDocument();
      expect(within(job).getByLabelText('Upload Illustrator file')).toBeInTheDocument();
    });

    it('says what is wrong with a wrong file before uploading anything', async () => {
      const { user, handIns } = setup('claude', { jobs: [sheetOnly()] });
      const job = await openJob(user);
      fireEvent.change(within(job).getByLabelText('Upload Illustrator file'), { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
      expect(await within(job).findByRole('alert')).toHaveTextContent('Choose an Illustrator file (.ai).');
      expect(handIns).toHaveLength(0);
    });

    it('shows the server’s reason when it refuses the file', async () => {
      const { user } = setup('claude', { jobs: [sheetOnly()], rejectHandIn: 'This PSD has only one layer — it was flattened.' });
      const job = await openJob(user);
      await user.upload(within(job).getByLabelText('Upload layered PSD'), new File(['8BPS'], 'flat.psd'));
      expect(await within(job).findByRole('alert')).toHaveTextContent(/flattened/);
      expect(within(job).queryByRole('link', { name: /download layered psd/i })).not.toBeInTheDocument();
    });

    it('is offered only on hand-made jobs', async () => {
      const agentJob = { ...sheetOnly(), handmade: undefined, files: ['artwork.psd'], layers: 9, templateTitle: 'Gaming Avatar' };
      const { user } = setup('claude', { jobs: [agentJob] });
      const job = await openJob(user);
      expect(within(job).queryByText(/hand in the finished artwork/i)).not.toBeInTheDocument();
      expect(within(job).queryByLabelText(/upload/i)).not.toBeInTheDocument();
    });
  });

  it('the Skills screen has no drawing skill for hand-made types, because no agent draws them', async () => {
    const { user } = setup();
    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Skills' }));
    await screen.findByRole('table', { name: 'Artwork types' });
    expect(screen.getByRole('combobox', { name: 'Skill for Gaming Avatar' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /skill for hand-made/i })).not.toBeInTheDocument();
  });
});

describe('the Skills section (designers manage skills here)', () => {
  const openSkills = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Skills' }));
    expect(heading(/^skills$/i)).toBeInTheDocument();
    await screen.findByRole('table', { name: 'Art styles' });
  };
  const styleRow = (name: RegExp) => within(screen.getByRole('table', { name: 'Art styles' })).getByRole('row', { name });
  const MANGA_SKILL = '---\nname: manga-effects\ndescription: Black-and-white manga inks with screentone.\n---\n\n# Manga\n';

  it('is one click from the header, and lists every style and every artwork type an agent draws, with a skill picker', async () => {
    const { user } = setup();
    await openSkills(user);
    expect(within(screen.getByRole('table', { name: 'Art styles' })).getAllByRole('row')).toHaveLength(ART_STYLES.length + 1);
    expect(within(screen.getByRole('table', { name: 'Artwork types' })).getAllByRole('row')).toHaveLength(TEMPLATES.filter((t) => !t.id.startsWith('handmade-')).length + 1);
    expect(screen.getByRole('combobox', { name: 'Skill for Cinematic PFP' })).toHaveValue('2d-pfp');
    expect(screen.getByRole('combobox', { name: 'Skill for Manga' })).toHaveValue('artstyle-anime-manga');
    expect(screen.getByRole('combobox', { name: 'Skill for Comic Ink' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Skill for VTuber Model Art' })).toHaveValue('vtuber-master');
    const options = within(screen.getByRole('combobox', { name: 'Skill for Comic Ink' })).getAllByRole('option').map((o) => o.textContent);
    expect(options[0]).toMatch(/default skill.*2d-artwork-photoshop-illustrator/i);
    expect(options).toEqual(expect.arrayContaining(['2d-pfp', 'vtuber-master']));
  });

  it('shows and changes the default skill', async () => {
    const { user, skillCalls, currentMap } = setup();
    await openSkills(user);
    const pick = screen.getByRole('combobox', { name: 'Default skill' });
    expect(pick).toHaveValue('2d-artwork-photoshop-illustrator');
    await user.selectOptions(pick, '2d-pfp');
    expect(skillCalls).toEqual([{ path: 'assign', body: { kind: 'default', skill: '2d-pfp' } }]);
    expect(await screen.findByText(/default skill is now 2d-pfp/i)).toBeInTheDocument();
    expect(currentMap().defaultSkill).toBe('2d-pfp');
    expect(within(screen.getByRole('combobox', { name: 'Skill for Manga' })).getAllByRole('option')[0]).toHaveTextContent(/default skill.*2d-pfp/i);
  });

  it('gives a style its own skill with one pick, and sets it back to the default', async () => {
    const { user, skillCalls } = setup();
    await openSkills(user);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Skill for Manga' }), 'vtuber-master');
    expect(await screen.findByText(/manga now uses vtuber-master/i)).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Skill for Cinematic PFP' }), '');
    expect(await screen.findByText(/cinematic pfp now uses the default skill/i)).toBeInTheDocument();
    expect(skillCalls.map((c) => c.body)).toEqual([
      { kind: 'style', id: 'manga', skill: 'vtuber-master' },
      { kind: 'style', id: 'pfp-cinematic', skill: null },
    ]);
  });

  it('the brief uses the new choice straight away', async () => {
    const { user } = setup();
    await openSkills(user);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Skill for Manga' }), 'vtuber-master');
    await screen.findByText(/manga now uses vtuber-master/i);
    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'New artwork' }));
    await user.click(screen.getByRole('tab', { name: 'Streaming' }));
    await user.click(within(artwork()).getByRole('button', { name: /stream overlay/i }));
    await user.click(screen.getByRole('radio', { name: /^manga/i }));
    expect(screen.getByRole('list', { name: 'Drawn with' })).toHaveTextContent(/art style\s*vtuber-master/i);
  });

  it('finds a style or artwork by name', async () => {
    const { user } = setup();
    await openSkills(user);
    await user.type(screen.getByRole('searchbox', { name: /find a style or artwork/i }), 'viking');
    expect(within(screen.getByRole('table', { name: 'Art styles' })).getAllByRole('row')).toHaveLength(2);
    expect(screen.queryByRole('table', { name: 'Artwork types' })).not.toBeInTheDocument();
    expect(screen.getByText(/no artwork types match/i)).toBeInTheDocument();
  });

  it('adds a designer’s own skill from a SKILL.md file and uses it for a style right away', async () => {
    const { user, skillCalls, currentMap } = setup();
    await openSkills(user);
    const add = screen.getByRole('region', { name: 'Add a skill' });
    expect(within(add).getByRole('button', { name: /add skill/i })).toBeDisabled();
    await user.upload(within(add).getByLabelText(/skill\.md file/i), new File([MANGA_SKILL], 'SKILL.md', { type: 'text/markdown' }));
    expect(await within(add).findByText(/ready to add/i)).toHaveTextContent(/manga-effects/);
    // the file's text also fills the paste box, so look for the description in the preview line
    expect(within(add).getByText(/black-and-white manga inks/i, { selector: 'p' })).toBeInTheDocument();
    expect(within(add).getByLabelText(/or paste/i)).toHaveValue(MANGA_SKILL);
    await user.selectOptions(within(add).getByRole('combobox', { name: /use it for/i }), 'style:manga');
    await user.click(within(add).getByRole('button', { name: /add skill/i }));

    expect(await screen.findByText(/added “manga-effects”/i)).toBeInTheDocument();
    expect(skillCalls).toEqual([{ path: 'add', body: { content: MANGA_SKILL, useFor: { kind: 'style', id: 'manga' } } }]);
    expect(currentMap().styles.manga).toBe('manga-effects');
    expect(screen.getByRole('combobox', { name: 'Skill for Manga' })).toHaveValue('manga-effects');
    expect(within(screen.getByRole('combobox', { name: 'Skill for Chibi / Super Deformed' })).getByRole('option', { name: 'manga-effects' })).toBeInTheDocument();
    expect(within(add).getByLabelText(/or paste/i)).toHaveValue('');
  });

  it('adds a pasted skill, and explains what is wrong with a bad one', async () => {
    const { user } = setup();
    await openSkills(user);
    const add = screen.getByRole('region', { name: 'Add a skill' });
    const box = within(add).getByLabelText(/or paste/i);
    await user.click(box);
    await user.paste('# just some notes');
    expect(within(add).getByRole('alert')).toHaveTextContent(/starts with/i);
    expect(within(add).getByRole('button', { name: /add skill/i })).toBeDisabled();

    await user.clear(box);
    await user.click(box);
    await user.paste(MANGA_SKILL);
    await user.click(within(add).getByRole('button', { name: /add skill/i }));
    expect(await screen.findByText(/added “manga-effects”/i)).toBeInTheDocument();
  });

  it('refuses to add a skill whose name is already installed, and says why', async () => {
    const { user } = setup();
    await openSkills(user);
    const add = screen.getByRole('region', { name: 'Add a skill' });
    await user.click(within(add).getByLabelText(/or paste/i));
    await user.paste(MANGA_SKILL.replace('manga-effects', '2d-pfp'));
    await user.click(within(add).getByRole('button', { name: /add skill/i }));
    expect(await within(add).findByRole('alert')).toHaveTextContent(/already installed/i);
  });

  it('warns about a skill that is not installed on this computer, without hiding the choice', async () => {
    const artstyles = ['anime-manga', 'semi-real-pastel-anime', 'semi-realistic', 'chibi-sd', 'cartoon-vector', 'pixel-art', 'digital-painting-concept', 'viking-medieval'].map((s) => `artstyle-${s}`);
    const { user } = setup('claude', { installed: ['2d-artwork-photoshop-illustrator', 'vtuber-master', '2dvector-photoshop-illustrator-salik', 'hand-made', ...artstyles] });
    await openSkills(user);
    expect(screen.getByText(/1 skill is not installed on this computer: 2d-pfp/i)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Skill for Cinematic PFP' })).toHaveValue('2d-pfp');
    expect(within(styleRow(/cinematic pfp/i)).getByText(/not installed/i)).toBeInTheDocument();
  });

  it('says plainly when the skills file had to be reset', async () => {
    const { user } = setup('claude', { fileError: 'skills.json could not be read, so the built-in defaults are used.' });
    await openSkills(user);
    expect(screen.getByText(/could not be read/i)).toBeInTheDocument();
  });
});

describe("subscription only", () => {
  it("shows a Subscription only badge that explains no API is ever billed", async () => {
    setup();
    const badge = await screen.findByText("Subscription only");
    expect(badge).toHaveAttribute("title", expect.stringMatching(/Claude subscription.*never.*API/i));
  });

  it("does not show the badge while production is offline", async () => {
    setup("offline");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText("Subscription only")).not.toBeInTheDocument();
  });
});

describe('limit-aware pause on the dashboard', () => {
  it('shows "Paused: session limit" with the reset time; Resume asks the server to go on and the note goes away', async () => {
    const at = new Date(2026, 11, 2, 15, 0).getTime();
    const { user, resumes } = setup('claude', { pause: { kind: 'session', label: 'session limit', message: "You've hit your session limit · resets 3pm", since: at - 3600_000, retryAt: at } });
    await openJobs(user);
    const note = await screen.findByRole('status', { name: /usage limit/i });
    expect(note).toHaveTextContent(/Paused: session limit/);
    expect(note).toHaveTextContent(/resumes by itself at/i);
    expect(note).toHaveTextContent(/no other account/i);
    await user.click(within(note).getByRole('button', { name: 'Resume now' }));
    expect(resumes).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('status', { name: /usage limit/i })).not.toBeInTheDocument());
  });

  it('a weekly limit with no reset time says the owner resumes it', async () => {
    const { user } = setup('claude', { pause: { kind: 'weekly', label: 'weekly limit', message: "You've hit your weekly limit", since: 1, retryAt: null } });
    await openJobs(user);
    const note = await screen.findByRole('status', { name: /usage limit/i });
    expect(note).toHaveTextContent(/Paused: weekly limit/);
    expect(note).toHaveTextContent(/press Resume/i);
  });
});

describe('usage panel and role models on the Jobs screen', () => {
  const t = (o: Record<string, number>) => ({ runs: 0, failed: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, durationMs: 0, ...o });
  const usage = {
    summary: {
      runs: 3, total: t({ runs: 3, input: 120, output: 1200, cacheRead: 9800, cacheWrite: 2080, turns: 12, durationMs: 62_000 }), cacheHitRate: 0.8167,
      byRole: { creator: t({ runs: 1, output: 1000, cacheRead: 8000, durationMs: 60_000 }), verifier: t({ runs: 2, failed: 1, output: 200, cacheRead: 1800 }) }, byJob: {},
    },
    recent: [],
  };

  it('shows the runs per role, tokens and the cache hit rate', async () => {
    const { user } = setup('claude', { usage });
    await openJobs(user);
    const panel = await screen.findByRole('region', { name: /usage and models/i });
    expect(within(panel).getByText(/3 runs/)).toBeInTheDocument();
    expect(within(panel).getByText(/82% from cache/)).toBeInTheDocument();
    const rows = within(within(panel).getByRole('table', { name: /usage per role/i })).getAllByRole('row');
    expect(rows.map((r) => r.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/Drawing agent.*1/), expect.stringMatching(/Stage verifier.*2.*1 failed/)]));
  });

  it('the owner changes a role’s model, effort and turn cap, and Save sends models.json', async () => {
    const { user, modelPosts } = setup('claude', { usage });
    await openJobs(user);
    const panel = await screen.findByRole('region', { name: /usage and models/i });
    await user.click(within(panel).getByRole('button', { name: /edit models/i }));
    await user.selectOptions(within(panel).getByLabelText('Stage verifier model'), 'opus');
    await user.selectOptions(within(panel).getByLabelText('Stage verifier effort'), 'high');
    const turns = within(panel).getByLabelText('Stage verifier max turns');
    await user.clear(turns);
    await user.type(turns, '25');
    await user.click(within(panel).getByRole('button', { name: 'Save models' }));
    expect(modelPosts).toHaveLength(1);
    expect((modelPosts[0] as { models: Record<string, unknown> }).models.verifier).toEqual({ model: 'opus', effort: 'high', maxTurns: 25 });
    expect(await within(panel).findByText(/saved/i)).toBeInTheDocument();
  });

  it('a refused change shows the reason and keeps the form open', async () => {
    const { user } = setup('claude', { usage });
    await openJobs(user);
    const panel = await screen.findByRole('region', { name: /usage and models/i });
    await user.click(within(panel).getByRole('button', { name: /edit models/i }));
    const turns = within(panel).getByLabelText('Drawing agent max turns');
    await user.clear(turns);
    await user.type(turns, '0');
    await user.click(within(panel).getByRole('button', { name: 'Save models' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent(/turn cap/);
    expect(within(panel).getByRole('button', { name: 'Save models' })).toBeInTheDocument();
  });
});

describe('designer feedback improves a skill, only with the owner’s approval', () => {
  const doneJob = {
    id: 'bbbbbbbbbbbb', createdAt: 2, status: 'done', styleName: 'Cinematic PFP', ratio: 'Square', templateTitle: 'Gaming Avatar', briefExcerpt: 'Wolf',
    runner: 'claude', message: 'Made it.', hasPreview: false, files: ['artwork.psd'], layers: 12,
    skills: [{ name: 'universal-artwork-production-agent', role: 'orchestration' }, { name: '2d-pfp', role: 'style' }],
  };
  const openSkillsTab = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: 'Skills' }));
    const panel = await screen.findByRole('region', { name: /improve a skill/i });
    await user.selectOptions(within(panel).getByLabelText(/skill to improve/i), '2d-pfp');
    return panel;
  };

  it('a job card takes a suggestion for the skill that drew it', async () => {
    const { user, feedbackPosts } = setup('claude', { jobs: [doneJob] });
    await openJobs(user);
    const job = within(await screen.findByRole('list', { name: 'Jobs' })).getByRole('listitem');
    await user.click(within(job).getByRole('button', { name: /suggest an improvement/i }));
    await user.type(within(job).getByLabelText(/suggestion for 2d-pfp/i), 'Hands look like sausages');
    await user.selectOptions(within(job).getByLabelText(/^stage/i), 'line_art');
    await user.click(within(job).getByRole('button', { name: /save suggestion/i }));
    expect(feedbackPosts).toEqual([{ skill: '2d-pfp', note: 'Hands look like sausages', stage: 'line_art', jobId: 'bbbbbbbbbbbb', source: 'suggestion' }]);
    expect(await within(job).findByText(/saved for 2d-pfp/i)).toBeInTheDocument();
  });

  it('on the Skills screen: feedback, Improve this skill shows the before/after; Approve applies it; Rollback is offered', async () => {
    const { user, improveCalls } = setup();
    const panel = await openSkillsTab(user);
    await user.click(within(panel).getByRole('button', { name: /suggest an improvement/i }));
    await user.type(within(panel).getByLabelText(/suggestion for 2d-pfp/i), 'Hands look like sausages');
    await user.click(within(panel).getByRole('button', { name: /save suggestion/i }));
    expect(await within(panel).findByText('Hands look like sausages')).toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: /improve this skill/i }));
    const diff = await within(panel).findByRole('region', { name: /proposed change/i });
    expect(within(diff).getByText(/LESSONS\.md/)).toBeInTheDocument();
    expect(within(diff).getByText('- Hands: four short rounded fingers.').closest('[data-op]')).toHaveAttribute('data-op', 'add');
    expect(within(diff).getByText(/nothing is written until you approve/i)).toBeInTheDocument();

    await user.click(within(diff).getByRole('button', { name: /approve/i }));
    expect(improveCalls.map((c) => c.url)).toEqual(['skills/2d-pfp/improve', 'proposals/abcdefabcdef/approve']);
    const hist = await within(panel).findByRole('list', { name: /earlier versions/i });
    await user.click(within(hist).getByRole('button', { name: /roll back/i }));
    await waitFor(() => expect(improveCalls[2]).toEqual({ url: 'skills/2d-pfp/rollback', body: { ts: '2026-12-02T10-00-00-000Z' } }));
  });

  it('Reject drops the proposal and writes nothing', async () => {
    const { user, improveCalls } = setup();
    const panel = await openSkillsTab(user);
    await user.click(within(panel).getByRole('button', { name: /improve this skill/i }));
    const diff = await within(panel).findByRole('region', { name: /proposed change/i });
    await user.click(within(diff).getByRole('button', { name: /reject/i }));
    await waitFor(() => expect(within(panel).queryByRole('region', { name: /proposed change/i })).not.toBeInTheDocument());
    expect(improveCalls.map((c) => c.url)).toEqual(['skills/2d-pfp/improve', 'proposals/abcdefabcdef/reject']);
  });
});

describe('request change on a job in progress or delivered', () => {
  const deliveredJob = {
    id: 'dddddddddddd', createdAt: 2, status: 'done', styleName: 'Cinematic PFP', ratio: 'Square', templateTitle: 'Gaming Avatar', briefExcerpt: 'Wolf',
    runner: 'claude', message: 'Delivered.', hasPreview: false, files: ['artwork.psd', 'artwork.ai', 'artwork.png'], layers: 12,
    skills: [{ name: 'universal-artwork-production-agent', role: 'orchestration' }, { name: '2d-pfp', role: 'style' }],
    orchestration: { ...newOrchestration(1), state: 'DELIVERED' },
  };

  it('sends the note, the stage and "save as suggestion" to the job', async () => {
    const { user, changeCalls } = setup('claude', { jobs: [deliveredJob] });
    await openJobs(user);
    const job = within(await screen.findByRole('list', { name: 'Jobs' })).getAllByRole('listitem')[0];
    await user.click(within(job).getByRole('button', { name: /^request change$/i }));
    await user.type(within(job).getByLabelText(/what should change/i), 'Make the eyes a little bigger');
    await user.selectOptions(within(job).getByLabelText(/change at stage/i), 'line_art');
    await user.click(within(job).getByLabelText(/save as suggestion for 2d-pfp/i));
    await user.click(within(job).getByRole('button', { name: /send change request/i }));
    await waitFor(() => expect(changeCalls).toEqual([{ id: 'dddddddddddd', body: { note: 'Make the eyes a little bigger', stage: 'line_art', save: true } }]));
  });

  it('a refused request shows why and keeps the form', async () => {
    const { user } = setup('claude', { jobs: [deliveredJob] });
    await openJobs(user);
    const job = within(await screen.findByRole('list', { name: 'Jobs' })).getAllByRole('listitem')[0];
    await user.click(within(job).getByRole('button', { name: /^request change$/i }));
    await user.type(within(job).getByLabelText(/what should change/i), 'x');
    await user.click(within(job).getByRole('button', { name: /send change request/i }));
    expect(await within(job).findByRole('alert')).toHaveTextContent(/say what should change/i);
    expect(within(job).getByRole('button', { name: /send change request/i })).toBeInTheDocument();
  });
});

// Bug audit of c5a87c3, findings 8 and 9: the Jobs screen says when the bridge stops answering and when a job cannot be read.
describe('jobs screen: bridge down, unreadable jobs', () => {
  const RUNNING = { id: 'abc123abc123', createdAt: 1, status: 'running', styleName: 'Cinematic PFP', skills: [{ name: '2d-pfp', role: 'style' }], ratio: 'Square', templateTitle: 'Gaming Avatar', briefExcerpt: 'wolf', runner: 'claude', message: null, hasPreview: false, files: [], layers: null };

  it('after three failed refreshes it shows that Lumora is not answering, and clears when it answers again', async () => {
    let down = false;
    const { user } = setup('claude', { jobs: [RUNNING], jobsDown: () => down });
    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Jobs' }));
    await screen.findByRole('heading', { level: 1, name: 'Jobs' });
    down = true;
    const refresh = screen.getAllByRole('button', { name: 'Refresh' })[0];
    await user.click(refresh);
    await user.click(refresh);
    expect(screen.queryByText(/not answering/i)).not.toBeInTheDocument();
    await user.click(refresh);
    expect(await screen.findByRole('alert')).toHaveTextContent(/lumora is not answering.*may be out of date/i);
    down = false;
    await user.click(refresh);
    await waitFor(() => expect(screen.queryByText(/not answering/i)).not.toBeInTheDocument());
  });

  it('a job whose files could not be read is listed with the reason instead of vanishing', async () => {
    const { user } = setup('claude', { unreadable: [{ id: 'ffff0000aaaa', error: 'Job ffff0000aaaa could not be read (Unexpected token).' }] });
    await user.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Jobs' }));
    expect(await screen.findByText(/job ffff0000aaaa could not be read/i)).toBeInTheDocument();
  });
});

// Slice C: the live studio on the job card — live window, guidance, the agent's question, rewind.
describe('live studio on a job in production', () => {
  const registry = buildRegistry({ parts: [{ name: 'Fox', app: 'Illustrator', detail: '' }, { name: 'Background', app: 'Photoshop', detail: '' }] }, { text: '' });
  const askingJob = {
    id: 'eeeeeeeeeeee', createdAt: 3, engine: 'adobe', status: 'running', styleName: 'Cinematic PFP', ratio: 'Square', templateTitle: 'Gaming Avatar', briefExcerpt: 'Fox',
    runner: 'claude', message: null, hasPreview: false, files: [], layers: null,
    skills: [{ name: 'universal-artwork-production-agent', role: 'orchestration' }, { name: '2d-pfp', role: 'style' }],
    orchestration: {
      ...newOrchestration(1), state: 'HUMAN_INTERVENTION_REQUIRED', resumeTo: 'STAGE_CORRECTING', blocker: 'The drawing agent needs your answer', registry, pass: 'comp',
      concept: { ...newOrchestration(1).concept, locked: { version: 1, sha256: 'a'.repeat(64) } },
      question: { question: 'Helmet on or off?', why: 'The references conflict', options: ['On', 'Off'], asset: 'fox', run: 1, at: 1 },
      questionsThisPass: 1,
      goal: { mustHave: ['Orange fur'], mustAvoid: ['Gold trim'], answers: [], locks: [] },
    },
  };
  const live = {
    app: 'Illustrator',
    capture: { state: 'ok', app: 'Illustrator', title: 'fox.ai', at: 1 },
    live: { session: 's', finished: false, app: 'Illustrator', actions: [{ at: 1_764_633_600_000, text: 'Illustrator: path draw “fox/eyes”' }], guidance: [{ id: 'g1', text: 'Bigger eyes', at: 1, status: 'answered', reply: 'Making the eyes larger.', mode: 'live' }] },
    checkpoints: [{ asset: 'fox', stage: 'comp', run: 1, file: 'checkpoints/fox/comp/1/fox.ai' }, { asset: 'fox', stage: 'line_art', run: 3, file: 'checkpoints/fox/line_art/3/fox.ai' }],
  };
  const openCard = async (user: ReturnType<typeof userEvent.setup>) => {
    await openJobs(user);
    return within(await screen.findByRole('list', { name: 'Jobs' })).getAllByRole('listitem')[0];
  };

  it('shows the live window, what the agent did, the guidance it read, and the end goal', async () => {
    const { user } = setup('claude', { jobs: [askingJob], live });
    const card = await openCard(user);
    const studio = await within(card).findByRole('region', { name: 'Live studio' });
    expect(await within(studio).findByRole('img', { name: /illustrator window, live/i })).toHaveAttribute('src', expect.stringMatching(/\/jobs\/eeeeeeeeeeee\/live\.jpg/));
    expect(within(studio).getByText(/you can also work in the real illustrator window/i)).toBeInTheDocument();
    expect(within(studio).getByRole('list', { name: /what the agent did last/i })).toHaveTextContent('path draw “fox/eyes”');
    expect(within(studio).getByRole('list', { name: /your messages/i })).toHaveTextContent(/Read and answered.*Making the eyes larger/);
    expect(within(studio).getByRole('region', { name: 'End goal' })).toHaveTextContent(/Orange fur[\s\S]*Gold trim/);
  });

  it('the agent asks: option buttons, a counter, save as a suggestion; the answer is sent', async () => {
    const { user, liveCalls } = setup('claude', { jobs: [askingJob], live });
    const card = await openCard(user);
    const q = await within(card).findByRole('region', { name: /the agent asks/i });
    expect(q).toHaveTextContent(/question 1 of 3/i);
    expect(q).toHaveTextContent(/Why: The references conflict/);
    await user.click(within(q).getByLabelText(/save as a suggestion for 2d-pfp/i));
    await user.click(within(q).getByRole('button', { name: 'Off' }));
    await waitFor(() => expect(liveCalls).toContainEqual({ action: 'answer', body: { answer: 'Off', saveForSkill: true } }));
  });

  it('a blocked pass: the designer can approve it anyway, only with a note saying why', async () => {
    const blockedJob = { ...askingJob, orchestration: { ...askingJob.orchestration, question: null, blocker: 'fox / Colour comp: still failing after 2 corrections' } };
    const { user, liveCalls } = setup('claude', { jobs: [blockedJob], live });
    const card = await openCard(user);
    const needs = await within(card).findByRole('region', { name: 'Needs you' });
    const approve = within(needs).getByRole('button', { name: 'Approve this pass anyway (designer decision)' });
    expect(approve).toBeDisabled(); // a note is required
    await user.type(within(needs).getByLabelText(/why you approve this pass anyway/i), 'Client accepted the new scope');
    await user.click(approve);
    await waitFor(() => expect(liveCalls).toContainEqual({ action: 'pass/override', body: { note: 'Client accepted the new scope' } }));
  });

  it('tell the agent, rewind to a checkpoint and edit the goal', async () => {
    const { user, liveCalls } = setup('claude', { jobs: [askingJob], live });
    const card = await openCard(user);
    const studio = await within(card).findByRole('region', { name: 'Live studio' });
    await user.type(within(studio).getByLabelText(/tell the agent/i), 'Warmer shadows please');
    await user.click(within(studio).getByRole('button', { name: /^send$/i }));
    await waitFor(() => expect(liveCalls).toContainEqual({ action: 'guide', body: { text: 'Warmer shadows please' } }));
    await user.click(await within(studio).findByText(/rewind \(2 checkpoints\)/i));
    const restore = within(studio).getAllByRole('button', { name: /restore and redo from here/i });
    expect(restore).toHaveLength(2); // every checkpoint, the last stage too (it then continues from that version)
    await user.type(within(studio).getByLabelText(/what went wrong after this point/i), 'cape lost');
    await user.click(restore[0]);
    await waitFor(() => expect(liveCalls).toContainEqual({ action: 'rewind', body: { checkpoint: live.checkpoints[0], note: 'cape lost' } }));
    const goal = within(studio).getByRole('region', { name: 'End goal' });
    await user.click(within(goal).getByRole('button', { name: /edit the goal/i }));
    await user.type(within(goal).getByLabelText(/^locked/i), 'Background');
    await user.click(within(goal).getByRole('button', { name: /save the goal/i }));
    await waitFor(() => expect(liveCalls).toContainEqual({ action: 'goal', body: { goal: { mustHave: ['Orange fur'], mustAvoid: ['Gold trim'], locks: ['Background'], answers: [] } } }));
  });

  it('says when the window is minimized instead of showing an old frame', async () => {
    const { user } = setup('claude', { jobs: [askingJob], live: { ...live, capture: { state: 'minimized', app: 'Illustrator', title: null, at: 1 } } });
    const card = await openCard(user);
    expect(await within(card).findByText(/illustrator is minimized, so the live view is paused/i)).toBeInTheDocument();
    expect(within(card).queryByRole('img', { name: /window, live/i })).not.toBeInTheDocument();
  });
});

describe('Adobe status lights in the header (slice A)', () => {
  it('shows a light per app with the reason on hover, and Reconnect checks again and updates them', async () => {
    const { user, reconnects } = setup('claude', { adobe: [
      { app: 'photoshop', light: 'amber', reason: 'Photoshop is not open. Press Reconnect to open it.' },
      { app: 'illustrator', light: 'green', reason: 'Illustrator is open and connected.' },
    ] });
    const ps = await screen.findByRole('status', { name: /photoshop: not open/i });
    expect(ps).toHaveAttribute('title', 'Photoshop is not open. Press Reconnect to open it.');
    expect(ps).toHaveAttribute('data-light', 'amber');
    expect(screen.getByRole('status', { name: /illustrator: connected/i })).toHaveAttribute('data-light', 'green');
    await user.click(screen.getByRole('button', { name: /reconnect/i }));
    expect(reconnects).toHaveLength(1);
    expect(await screen.findByRole('status', { name: /photoshop: connected/i })).toHaveAttribute('data-light', 'green');
  });

  it('while the studio checks the apps in the background, the button says so and waits', async () => {
    setup('claude', { reconnecting: true, adobe: [{ app: 'photoshop', light: 'green', reason: 'Photoshop is open and connected.' }] });
    const b = await screen.findByRole('button', { name: /checking/i });
    expect(b).toBeDisabled();
  });

  it('shows no lights when the bridge sends none (demo runner, older bridge)', async () => {
    setup('claude');
    await screen.findByRole('button', { name: /lumora home/i });
    expect(screen.queryByRole('button', { name: /reconnect/i })).toBeNull();
  });
});

// Slice B: designer controls on the job card — settings, a note for one asset pinned to the preview, Advanced models.
describe('designer controls on a job (slice B)', () => {
  const registry = buildRegistry({ parts: [{ name: 'Fox', app: 'Illustrator', detail: '' }, { name: 'Background', app: 'Photoshop', detail: '' }] }, { text: '' });
  const base = {
    id: 'ffffffffffff', createdAt: 3, engine: 'adobe', status: 'running', styleName: 'Cinematic PFP', ratio: 'Square', templateTitle: 'Gaming Avatar', briefExcerpt: 'Fox',
    runner: 'claude', message: null, hasPreview: true, files: [], layers: null,
    skills: [{ name: 'universal-artwork-production-agent', role: 'orchestration' }, { name: '2d-pfp', role: 'style' }],
  };
  const gateJob = {
    ...base,
    orchestration: {
      ...newOrchestration(1), state: 'PASS_REVIEW', registry, pass: 'comp', passCandidate: { pass: 'comp', sha256: 'b'.repeat(64), createdAt: 1 },
      concept: { ...newOrchestration(1).concept, locked: { version: 1, sha256: 'a'.repeat(64) } },
    },
  };
  const openCard = async (user: ReturnType<typeof userEvent.setup>) => {
    await openJobs(user);
    return within(await screen.findByRole('list', { name: 'Jobs' })).getAllByRole('listitem')[0];
  };

  it('a gate note can be for one asset and pinned to a spot on the preview', async () => {
    const { user, liveCalls } = setup('claude', { jobs: [gateJob] });
    const card = await openCard(user);
    const gate = await within(card).findByRole('region', { name: /gate 1/i });
    const img = within(gate).getByRole('img', { name: /preview/i });
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.click(img, { clientX: 60, clientY: 20 });
    expect(within(gate).getByText(/pinned at 30% from the left, 20% from the top/i)).toBeInTheDocument();
    await user.selectOptions(within(gate).getByLabelText(/which asset/i), 'fox');
    await user.type(within(gate).getByLabelText(/what should change in this pass/i), 'Ear tip too sharp');
    await user.click(within(gate).getByRole('button', { name: /request changes/i }));
    await waitFor(() => expect(liveCalls).toContainEqual({ action: 'pass/reject', body: { feedback: 'Ear tip too sharp', asset: 'fox', pin: { x: 0.3, y: 0.2 } } }));
  });

  it('job settings: palette, text, deliverables and the redo cap are saved for the next run', async () => {
    const { user, liveCalls } = setup('claude', { jobs: [gateJob] });
    const card = await openCard(user);
    const panel = await within(card).findByRole('group', { name: /job settings/i });
    await user.click(within(panel).getByText(/job settings/i));
    await user.type(within(panel).getByLabelText(/locked palette/i), '#ff6a1a, #111111');
    await user.type(within(panel).getByLabelText(/exact text/i), 'FOX');
    await user.click(within(panel).getByLabelText(/^EPS$/));
    await user.type(within(panel).getByLabelText(/redo cap/i), '3');
    await user.click(within(panel).getByRole('button', { name: /save settings/i }));
    await waitFor(() => expect(liveCalls.find((c) => c.action === 'settings')?.body).toMatchObject({
      settings: { palette: ['#ff6a1a', '#111111'], exactText: 'FOX', maxRedos: 3, deliverables: { psd: true, ai: true, eps: false, png: true, pngSizes: [] } },
    }));
  });

  it('Advanced shows the model and effort of each role from models.json', async () => {
    const { user } = setup('claude', { jobs: [gateJob] });
    const card = await openCard(user);
    const panel = await within(card).findByRole('group', { name: /job settings/i });
    await user.click(within(panel).getByText(/job settings/i));
    await user.click(within(panel).getByText(/advanced/i));
    expect(await within(panel).findByText(/opus, effort high/i)).toBeInTheDocument();
  });
});
