import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IntakePage } from './Intake';
import fixture from '../state/__fixtures__/intake-UP-502.json';
import { mapIntakePacket, validateIntakePacket, type IntakePacket } from '../state/intake';
import { FROM_BRIEF, SUGGESTED, proposeIntake } from '../state/intake-pick';
import type { IntakeConfirmBody, IntakeDetailReply, IntakeListReply } from '../state/intake-api';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function packetFrom(raw: unknown): IntakePacket {
  const r = validateIntakePacket(raw);
  if (!r.ok) throw new Error(r.errors.join(' '));
  return r.packet;
}

/** UP-502 (8 pictures, emotes) with a size written in the brief and "chibi" named. */
const UP502 = packetFrom({ ...fixture, brief: { ...fixture.brief, description: 'Chibi style please, 1000x1000 px each.' } });
/** A YouTube thumbnail with no size in the brief: the size is the platform standard (suggested). */
const F7018 = packetFrom({
  ...fixture, order: 'F-7018', clientAlias: 'client-F7018', item: { portalName: 'Thumbnail', quantity: 1 }, saleKind: 'new',
  brief: { ...fixture.brief, platform: 'YouTube', idea: 'A thumbnail for my speedrun video', characterAndPose: '' },
  references: [{ file: 'refs/style-1.png', role: 'style' }], source: { readAt: '2026-12-03T09:00:00Z', by: 'portal-browser' },
});

function detail(packet: IntakePacket): IntakeDetailReply {
  const mapping = mapIntakePacket(packet);
  const brief = [packet.brief.idea, packet.brief.characterAndPose, packet.brief.description].join('\n');
  const proposal = proposeIntake({ brief, platform: packet.brief.platform, item: packet.item.portalName });
  const images = Object.fromEntries(packet.references.map((r) => [r.file, PNG]));
  return { packet, mapping, proposal, images };
}

const LIST: IntakeListReply = {
  packets: [
    { order: 'UP-502', clientAlias: 'client-UP502', item: { portalName: 'Emote Static', quantity: 3 }, readAt: '2026-12-04T13:32:34Z', by: 'testset', valid: true },
    { order: 'F-7018', clientAlias: 'client-F7018', item: { portalName: 'Thumbnail', quantity: 1 }, readAt: '2026-12-03T09:00:00Z', by: 'portal-browser', valid: true },
    { order: 'GW-119', clientAlias: 'client-GW119', item: { portalName: 'Overlay', quantity: 1 }, readAt: '2026-12-02T09:00:00Z', by: 'portal-browser', valid: false, error: 'The brief is empty. Read the order’s brief page again.' },
  ],
};

interface Serve { list?: () => Response; detail?: (order: string) => Response; confirm?: () => Response }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function serve(over: Serve = {}) {
  const posts: Array<{ url: string; body: IntakeConfirmBody }> = [];
  const gets: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) as IntakeConfirmBody });
      return over.confirm ? over.confirm() : json({ jobId: 'job-intake-1' });
    }
    gets.push(url);
    if (url === '/api/production/intake') return over.list ? over.list() : json(LIST);
    const m = url.match(/^\/api\/production\/intake\/([^/]+)$/);
    if (m) {
      const order = decodeURIComponent(m[1]);
      if (over.detail) return over.detail(order);
      return order === 'UP-502' ? json(detail(UP502)) : order === 'F-7018' ? json(detail(F7018)) : json({ error: 'No such packet.' }, 404);
    }
    return json({ error: 'not found' }, 404);
  }));
  return { posts, gets };
}

afterEach(() => vi.unstubAllGlobals());

async function openPacket(order: RegExp) {
  const user = userEvent.setup();
  const onConfirmed = vi.fn();
  render(<IntakePage onConfirmed={onConfirmed} />);
  await user.click(await screen.findByRole('button', { name: order }));
  await screen.findByRole('heading', { level: 1, name: /confirm/i });
  return { user, onConfirmed };
}

describe('Intake: the packet list', () => {
  it('lists each packet with order, item × quantity, when it was read and where from', async () => {
    serve();
    render(<IntakePage onConfirmed={vi.fn()} />);
    const list = await screen.findByRole('list', { name: /packets/i });
    const up = within(list).getByRole('button', { name: /UP-502/ });
    expect(up).toHaveTextContent('Emote Static × 3');
    expect(up).toHaveTextContent(/test set/i);
    expect(up).toHaveTextContent(/read/i);
    const f = within(list).getByRole('button', { name: /F-7018/ });
    expect(f).toHaveTextContent('Thumbnail × 1');
    expect(f).toHaveTextContent(/from the portal/i);
  });

  it('shows an invalid packet with its plain error, and it cannot be opened', async () => {
    serve();
    render(<IntakePage onConfirmed={vi.fn()} />);
    const list = await screen.findByRole('list', { name: /packets/i });
    expect(within(list).queryByRole('button', { name: /GW-119/ })).toBeNull();
    const item = within(list).getByText('GW-119').closest('li')!;
    expect(item).toHaveTextContent('The brief is empty. Read the order’s brief page again.');
  });

  it('says so plainly when there are no packets yet', async () => {
    serve({ list: () => json({ packets: [] }) });
    render(<IntakePage onConfirmed={vi.fn()} />);
    expect(await screen.findByText(/no packets yet/i)).toBeInTheDocument();
  });

  it('shows a friendly error when the list cannot be read, and Try again works', async () => {
    let fail = true;
    serve({ list: () => (fail ? json({ error: 'The intake folder could not be read.' }, 500) : json(LIST)) });
    const user = userEvent.setup();
    render(<IntakePage onConfirmed={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The intake folder could not be read.');
    fail = false;
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('button', { name: /UP-502/ })).toBeInTheDocument();
  });

  it('shows a friendly error when Lumora does not answer at all', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    render(<IntakePage onConfirmed={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/lumora is not answering/i);
  });
});

describe('Intake: the confirm screen', () => {
  it('shows the brief, the proposed style with its reason and the size with "from the brief"', async () => {
    serve();
    await openPacket(/UP-502/);
    expect(screen.getByText(/Rias Gremory: Cheeky Blush/)).toBeInTheDocument();
    const style = screen.getByRole('group', { name: /art style/i });
    expect(within(style).getByRole('combobox')).toHaveValue('chibi');
    expect(style).toHaveTextContent("Chibi / Super Deformed, because the brief says 'Chibi style'");
    const size = screen.getByRole('group', { name: /size/i });
    expect(within(size).getByLabelText(/width/i)).toHaveValue(1000);
    expect(within(size).getByLabelText(/height/i)).toHaveValue(1000);
    expect(within(size).getByTestId('size-source')).toHaveTextContent(FROM_BRIEF);
    expect(screen.getByRole('group', { name: /brand kit/i })).toHaveTextContent(/no brand kit/i);
  });

  it('labels a platform-standard size "suggested, not in the brief" and shows the brand kit', async () => {
    serve({ detail: () => json(detail({ ...F7018, brandKit: { palette: ['#FF6A1A'], fonts: ['Bebas Neue'], exactText: 'SPEEDRUN', logoFile: null } })) });
    await openPacket(/F-7018/);
    const size = screen.getByRole('group', { name: /size/i });
    expect(within(size).getByLabelText(/width/i)).toHaveValue(1280);
    expect(within(size).getByTestId('size-source')).toHaveTextContent(SUGGESTED);
    expect(size).toHaveTextContent(/YouTube thumbnail standard/);
    const kit = screen.getByRole('group', { name: /brand kit/i });
    expect(kit).toHaveTextContent('#FF6A1A');
    expect(kit).toHaveTextContent('Bebas Neue');
    expect(kit).toHaveTextContent('SPEEDRUN');
  });

  it('an emote with no size in the brief fills the drawing canvas (1120), not the tiny upload size', async () => {
    const plain = packetFrom({ ...fixture });
    const { posts } = serve({ detail: () => json(detail(plain)) });
    const { user, onConfirmed } = await openPacket(/UP-502/);
    const size = screen.getByRole('group', { name: /size/i });
    expect(within(size).getByLabelText(/width/i)).toHaveValue(1120);
    expect(within(size).getByLabelText(/height/i)).toHaveValue(1120);
    expect(within(size).getByTestId('size-source')).toHaveTextContent(SUGGESTED);
    expect(size).toHaveTextContent(/exports 112 \/ 56 \/ 28/);
    await user.selectOptions(within(screen.getByRole('group', { name: /art style/i })).getByRole('combobox'), 'chibi');
    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalled());
    expect(posts[0].body.canvas).toEqual({ width: 1120, height: 1120 });
  });

  it('shows the pictures with roles, and the left-out ones can be swapped in up to 6', async () => {
    serve();
    const { user } = await openPacket(/UP-502/);
    const used = screen.getByRole('list', { name: /pictures the job uses/i });
    expect(within(used).getAllByRole('listitem')).toHaveLength(6);
    expect(used).toHaveTextContent('Style reference');
    expect(used).toHaveTextContent('Character reference');
    const left = screen.getByRole('list', { name: /left out/i });
    expect(within(left).getAllByRole('listitem')).toHaveLength(2);
    // full: a left-out picture cannot come in until one goes out
    for (const b of within(left).getAllByRole('button', { name: /use this picture/i })) expect(b).toBeDisabled();
    await user.click(within(used).getByRole('button', { name: /leave out refs\/other-1\.jpg/i }));
    expect(within(used).getAllByRole('listitem')).toHaveLength(5);
    await user.click(within(screen.getByRole('list', { name: /left out/i })).getByRole('button', { name: /use this picture refs\/character-3\.jpg/i }));
    expect(within(used).getAllByRole('listitem')).toHaveLength(6);
  });

  it('nothing is sent until Confirm; then the designer’s edits are in the body and the job opens', async () => {
    const { posts } = serve();
    const { user, onConfirmed } = await openPacket(/UP-502/);
    expect(posts).toHaveLength(0);

    await user.selectOptions(within(screen.getByRole('group', { name: /art style/i })).getByRole('combobox'), 'anime-cel');
    const size = screen.getByRole('group', { name: /size/i });
    await user.clear(within(size).getByLabelText(/width/i));
    await user.type(within(size).getByLabelText(/width/i), '1120');
    await user.clear(within(size).getByLabelText(/height/i));
    await user.type(within(size).getByLabelText(/height/i), '1120');
    expect(within(size).getByTestId('size-source')).toHaveTextContent(/changed by you/i);
    await user.click(screen.getByRole('radio', { name: /PhotoCraft/i }));
    await user.click(screen.getByRole('radio', { name: 'Square' }));
    const used = screen.getByRole('list', { name: /pictures the job uses/i });
    await user.click(within(used).getByRole('button', { name: /leave out refs\/other-1\.jpg/i }));
    await user.click(within(screen.getByRole('list', { name: /left out/i })).getByRole('button', { name: /use this picture refs\/character-3\.jpg/i }));
    expect(posts).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith('job-intake-1'));
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('/api/production/intake/UP-502/confirm');
    expect(posts[0].body).toEqual({
      styleId: 'anime-cel',
      ratio: 'Square',
      engine: 'craft',
      canvas: { width: 1120, height: 1120 },
      references: [
        { file: 'refs/style-1.png', role: 'Style reference' },
        { file: 'refs/other-2.jpg', role: 'Other reference' },
        { file: 'refs/character-1.jpg', role: 'Character reference' },
        { file: 'refs/character-2.jpg', role: 'Character reference' },
        { file: 'refs/other-3.jpg', role: 'Other reference' },
        { file: 'refs/character-3.jpg', role: 'Character reference' },
      ],
      existingCharacter: true,
    });
  });

  it('sends the proposal unchanged when the designer just confirms (default engine, Auto ratio)', async () => {
    const { posts } = serve();
    const { user, onConfirmed } = await openPacket(/UP-502/);
    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith('job-intake-1'));
    expect(posts[0].body).toEqual({
      styleId: 'chibi', ratio: 'Auto', engine: 'adobe', canvas: { width: 1000, height: 1000 },
      references: mapIntakePacket(UP502).references,
      existingCharacter: true,
    });
  });

  const EXISTING = /existing film \/ tv \/ game \/ anime character/i;

  it('UP-502 names existing characters (fan art): the designer box is pre-ticked and goes in the body', async () => {
    const { posts } = serve();
    const { user, onConfirmed } = await openPacket(/UP-502/);
    const box = screen.getByRole('checkbox', { name: EXISTING });
    expect(box).toBeChecked();
    expect(box).toHaveAccessibleName(/the designer draws this \(hand-made route\)/i);
    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalled());
    expect(posts[0].body.existingCharacter).toBe(true);
  });

  it('the designer can untick it (the client owns the character): false goes in the body', async () => {
    const { posts } = serve();
    const { user, onConfirmed } = await openPacket(/UP-502/);
    await user.click(screen.getByRole('checkbox', { name: EXISTING }));
    expect(screen.getByRole('checkbox', { name: EXISTING })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalled());
    expect(posts[0].body.existingCharacter).toBe(false);
  });

  it('an original brief starts unticked; a chosen part that names fan art ticks it', async () => {
    serve();
    const { user } = await openPacket(/F-7018/);
    expect(screen.getByRole('checkbox', { name: EXISTING })).not.toBeChecked();
    await user.type(screen.getByLabelText(/make only part of this order/i), 'Only the fan art of Goku');
    expect(screen.getByRole('checkbox', { name: EXISTING })).toBeChecked();
  });

  it('the designer can make only part of a multi-item order: the chosen part goes in the body', async () => {
    const { posts } = serve();
    const { user, onConfirmed } = await openPacket(/UP-502/);
    await user.type(screen.getByLabelText(/make only part of this order/i), 'Only the 3 hype emotes');
    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith('job-intake-1'));
    expect(posts[0].body).toMatchObject({ subset: 'Only the 3 hype emotes' });
  });

  it('asks for a style when none was proposed, and refuses a bad size, without sending', async () => {
    const { posts } = serve();
    const { user } = await openPacket(/F-7018/);
    await user.selectOptions(within(screen.getByRole('group', { name: /art style/i })).getByRole('combobox'), '');
    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    expect(await screen.findByText('Choose an art style.')).toBeInTheDocument();
    await user.selectOptions(within(screen.getByRole('group', { name: /art style/i })).getByRole('combobox'), 'cartoon');
    const width = within(screen.getByRole('group', { name: /size/i })).getByLabelText(/width/i);
    await user.clear(width);
    await user.type(width, '5');
    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    expect(await screen.findByText(/whole numbers from 16 to 16384/i)).toBeInTheDocument();
    expect(posts).toHaveLength(0);
  });

  it('shows the server’s plain error when Confirm fails, and stays on the screen', async () => {
    serve({ confirm: () => json({ error: 'This packet was already confirmed as a job.' }, 409) });
    const { user, onConfirmed } = await openPacket(/UP-502/);
    await user.click(screen.getByRole('button', { name: /^confirm/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This packet was already confirmed as a job.');
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^confirm/i })).toBeEnabled();
  });

  it('shows a friendly error when the packet cannot be opened, and Back returns to the list', async () => {
    serve({ detail: () => json({ error: 'This packet has a picture that is too big.' }, 422) });
    const user = userEvent.setup();
    render(<IntakePage onConfirmed={vi.fn()} />);
    await user.click(await screen.findByRole('button', { name: /UP-502/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This packet has a picture that is too big.');
    await user.click(screen.getByRole('button', { name: /back to the list/i }));
    expect(await screen.findByRole('list', { name: /packets/i })).toBeInTheDocument();
  });
});
