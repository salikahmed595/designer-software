/**
 * S1 "Packet + mapping": an intake packet is the small folder a portal reader writes on this PC
 * (production/intake/<order>/intake.json + refs/). Lumora only ever reads that folder, never the portal.
 *
 * This module checks a version-1 packet (docs/lumora-concept-plan.md §3) and turns it into a job request
 * plus job settings. It decides nothing the server decides: the request still goes through validateJobRequest
 * and the settings through cleanSettings. Portal text is data — it is quoted into the brief, never obeyed.
 */
import { MAX_REFINED } from './brief-refine';
import { getTemplate } from './catalog';
import { MAX_BRIEF_CHARS, MAX_MORE_REFS, RATIOS, type Ratio, type RefRole } from './flow';
import { intakeReferenceWarning } from './see-everything';
import { cleanSettings, type JobSettings } from './job-settings';
import type { EngineId } from './engines';

/* ---------- the packet contract ---------- */

export const INTAKE_VERSION = 1;
export const SALE_KINDS = ['new', 'upsell'] as const;
export type SaleKind = (typeof SALE_KINDS)[number];
export const SOURCE_KINDS = ['portal-browser', 'testset'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const PACKET_REF_ROLES = ['character', 'style', 'background', 'other'] as const;
export type PacketRefRole = (typeof PACKET_REF_ROLES)[number];

export const BRIEF_FIELDS = ['idea', 'platform', 'characterAndPose', 'background', 'colourTheme', 'description', 'voiceNoteText'] as const;
export type BriefField = (typeof BRIEF_FIELDS)[number];
export type PacketBrief = Record<BriefField, string>;

export interface IntakePacket {
  version: 1;
  /** portal order number, e.g. "UP-502" */
  order: string;
  /** never a real name: always "client-<order without the dash>" */
  clientAlias: string;
  item: { portalName: string; quantity: number };
  saleKind: SaleKind;
  brief: PacketBrief;
  brandKit: { palette: string[]; fonts: string[]; exactText: string; logoFile: string | null };
  references: Array<{ file: string; role: PacketRefRole }>;
  source: { readAt: string; by: SourceKind };
}

/** "UP-502", "F-7018", "GW-119": 1–4 capital letters, a dash, 1–6 digits. Also safe as a folder name. */
export const ORDER_ID = /^[A-Z]{1,4}-\d{1,6}$/;
/** a picture inside the packet's refs/ folder — no sub-folders, no "..", no other file types */
export const REF_FILE = /^refs\/[A-Za-z0-9][A-Za-z0-9_-]{0,79}(?:\.[A-Za-z0-9_-]{1,20})*\.(?:png|jpe?g|webp)$/i;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
/** the testset/portal reader caps each brief field at 20,000 characters; the joined brief must still fit MAX_REFINED */
const MAX_FIELD_CHARS = 20_000;
const MAX_EXACT_TEXT = 200;
const MAX_ITEM_NAME = 80;
const MAX_QUANTITY = 50;
/** pictures one job can hold: one main reference plus the extra ones (the logo counts too) */
export const MAX_JOB_REFS = 1 + MAX_MORE_REFS;
/** pictures a packet may list; the designer sees all of them, the job takes the first MAX_JOB_REFS */
export const MAX_PACKET_REFS = 20;

/** Field names that would carry a person's details. Compared lowercased with non-letters removed, at any depth. */
const PERSONAL_KEYS = new Set([
  'name', 'realname', 'fullname', 'firstname', 'lastname', 'clientname', 'customername', 'username',
  'email', 'emailaddress', 'mail', 'phone', 'phonenumber', 'mobile', 'whatsapp', 'address',
  'payment', 'paymentstatus', 'paymentstate', 'paid', 'amount', 'price', 'invoice',
  'salesrep', 'salesrepname', 'rep', 'salesperson', 'seller',
]);

const ALLOWED_KEYS: Record<string, readonly string[]> = {
  '': ['version', 'order', 'clientAlias', 'item', 'saleKind', 'brief', 'brandKit', 'references', 'source'],
  item: ['portalName', 'quantity'],
  brief: BRIEF_FIELDS,
  brandKit: ['palette', 'fonts', 'exactText', 'logoFile'],
  reference: ['file', 'role'],
  source: ['readAt', 'by'],
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const normKey = (k: string) => k.toLowerCase().replace(/[^a-z]/g, '');
const clientAliasFor = (order: string) => `client-${order.replace('-', '')}`;

/** Walks the whole packet: personal-detail field names, and email addresses written inside any text. */
function personalIssues(v: unknown, path: string, out: string[]): void {
  if (typeof v === 'string') {
    if (EMAIL.test(v)) out.push(`"${path}" contains an email address. Personal details must stay out of the packet; remove it and read the order again.`);
    return;
  }
  if (Array.isArray(v)) { v.forEach((x, i) => personalIssues(x, `${path}[${i}]`, out)); return; }
  if (!isObj(v)) return;
  for (const [k, x] of Object.entries(v)) {
    const p = path ? `${path}.${k}` : k;
    if (PERSONAL_KEYS.has(normKey(k))) out.push(`"${p}" is a personal detail (real name, email, phone, payment or sales rep). The packet must not hold it; the client is only "client-<order>".`);
    else personalIssues(x, p, out);
  }
}

function unknownKeys(obj: Record<string, unknown>, allowed: readonly string[], where: string, out: string[]): void {
  for (const k of Object.keys(obj)) {
    if (PERSONAL_KEYS.has(normKey(k))) continue; // already reported as personal
    if (!allowed.includes(k)) out.push(`Unknown field "${k}"${where ? ` in ${where}` : ''}. The packet must follow intake version 1 exactly.`);
  }
}

type PacketResult = { ok: true; packet: IntakePacket } | { ok: false; errors: string[] };

/** Checks an untrusted intake.json. Every problem is listed with a plain message; nothing is guessed or repaired. */
export function validateIntakePacket(raw: unknown): PacketResult {
  if (!isObj(raw)) return { ok: false, errors: ['The intake packet is not valid: intake.json must hold one object.'] };
  const errors: string[] = [];
  personalIssues(raw, '', errors);
  unknownKeys(raw, ALLOWED_KEYS[''], '', errors);

  if (raw.version !== INTAKE_VERSION) errors.push('This packet is not intake version 1. Read the order again with the current reader.');

  const order = typeof raw.order === 'string' && ORDER_ID.test(raw.order) ? raw.order : null;
  if (!order) errors.push('The order number must look like "UP-502" or "F-7018" (capital letters, a dash, then digits).');
  else if (raw.clientAlias !== clientAliasFor(order)) errors.push(`The client alias must be "${clientAliasFor(order)}" for order ${order}.`);

  // item
  let item: IntakePacket['item'] | null = null;
  if (!isObj(raw.item)) errors.push('The design job item is missing.');
  else {
    unknownKeys(raw.item, ALLOWED_KEYS.item, 'item', errors);
    const portalName = typeof raw.item.portalName === 'string' ? raw.item.portalName.trim() : '';
    const q = raw.item.quantity;
    if (!portalName || portalName.length > MAX_ITEM_NAME) errors.push(`The design job item name must be 1 to ${MAX_ITEM_NAME} characters.`);
    if (typeof q !== 'number' || !Number.isInteger(q) || q < 1 || q > MAX_QUANTITY) errors.push(`The quantity must be a whole number from 1 to ${MAX_QUANTITY}.`);
    if (portalName && portalName.length <= MAX_ITEM_NAME && typeof q === 'number') item = { portalName, quantity: q };
  }

  const saleKind = SALE_KINDS.find((s) => s === raw.saleKind);
  if (!saleKind) errors.push(`The sale kind must be one of: ${SALE_KINDS.join(', ')}.`);

  // brief
  const brief = {} as PacketBrief;
  if (!isObj(raw.brief)) errors.push('The brief is missing.');
  else {
    unknownKeys(raw.brief, ALLOWED_KEYS.brief, 'the brief', errors);
    for (const f of BRIEF_FIELDS) {
      const v = raw.brief[f];
      if (v === undefined || v === null) brief[f] = '';
      else if (typeof v !== 'string') errors.push(`The brief field "${f}" must be text.`);
      else if (v.length > MAX_FIELD_CHARS) errors.push(`The brief field "${f}" is too long (over ${MAX_FIELD_CHARS} characters).`);
      else brief[f] = v.trim();
    }
    if (BRIEF_FIELDS.every((f) => brief[f] === '')) errors.push('The brief is empty. Read the order’s brief page again.');
    else if (BRIEF_FIELDS.every((f) => typeof brief[f] === 'string')) {
      const composed = composeBrief(brief);
      const full = composed.refinedBrief ?? composed.brief;
      if (full.length > MAX_REFINED) errors.push(`The brief is too long: ${full.length} characters, and Lumora keeps at most ${MAX_REFINED}.`);
    }
  }

  // brand kit (optional on the portal, always present in the packet)
  let brandKit: IntakePacket['brandKit'] | null = null;
  if (!isObj(raw.brandKit)) errors.push('The brand kit is missing (use empty lists when the client gave none).');
  else {
    const bk = raw.brandKit;
    unknownKeys(bk, ALLOWED_KEYS.brandKit, 'the brand kit', errors);
    const before = errors.length;
    if (!Array.isArray(bk.palette) || bk.palette.some((h) => typeof h !== 'string' || !/^#[0-9a-f]{6}$/i.test(h.trim()))) {
      errors.push('Each brand kit colour must be a hex code like #FF6A1A.');
    }
    if (!Array.isArray(bk.fonts) || bk.fonts.some((f) => typeof f !== 'string')) errors.push('The brand kit fonts must be a list of names.');
    const exactText = bk.exactText === null || bk.exactText === undefined ? '' : bk.exactText;
    if (typeof exactText !== 'string') errors.push('The brand kit exact text must be text.');
    else if (exactText.trim().length > MAX_EXACT_TEXT) errors.push(`The exact text must be ${MAX_EXACT_TEXT} characters or fewer.`);
    const logoFile = bk.logoFile ?? null;
    if (logoFile !== null && (typeof logoFile !== 'string' || !safeRefFile(logoFile))) errors.push('The logo must be a PNG, JPG or WebP picture inside the packet’s refs/ folder.');
    if (errors.length === before) {
      brandKit = {
        palette: (bk.palette as string[]).map((h) => h.trim()),
        fonts: (bk.fonts as string[]).map((f) => f.trim()).filter(Boolean),
        exactText: (exactText as string).trim(),
        logoFile: logoFile as string | null,
      };
    }
  }

  // references
  const references: IntakePacket['references'] = [];
  if (!Array.isArray(raw.references)) errors.push('The references must be a list (empty when there are none).');
  else {
    if (raw.references.length > MAX_PACKET_REFS) errors.push(`A packet lists at most ${MAX_PACKET_REFS} reference pictures. Keep the most useful ones.`);
    raw.references.forEach((r, i) => {
      if (!isObj(r)) { errors.push(`Reference ${i + 1} is not valid.`); return; }
      unknownKeys(r, ALLOWED_KEYS.reference, `reference ${i + 1}`, errors);
      const fileOk = typeof r.file === 'string' && safeRefFile(r.file);
      const role = PACKET_REF_ROLES.find((x) => x === r.role);
      if (!fileOk) errors.push(`Reference ${i + 1} must be a PNG, JPG or WebP picture inside the packet’s refs/ folder.`);
      if (!role) errors.push(`Reference ${i + 1} needs a role: ${PACKET_REF_ROLES.join(', ')}.`);
      if (fileOk && role) references.push({ file: r.file as string, role });
    });
  }

  // source
  let source: IntakePacket['source'] | null = null;
  if (!isObj(raw.source)) errors.push('The packet must say where it was read from.');
  else {
    unknownKeys(raw.source, ALLOWED_KEYS.source, 'the source', errors);
    const readAt = typeof raw.source.readAt === 'string' && ISO_TIME.test(raw.source.readAt) && !Number.isNaN(Date.parse(raw.source.readAt)) ? raw.source.readAt : null;
    const by = SOURCE_KINDS.find((s) => s === (raw.source as Record<string, unknown>).by);
    if (!readAt) errors.push('The read time must be a date and time like 2026-12-04T10:00:00Z.');
    if (!by) errors.push(`The packet source must be one of: ${SOURCE_KINDS.join(', ')}.`);
    if (readAt && by) source = { readAt, by };
  }

  if (errors.length || !order || !item || !saleKind || !brandKit || !source) return { ok: false, errors: errors.length ? errors : ['The intake packet is not valid.'] };
  return { ok: true, packet: { version: 1, order, clientAlias: clientAliasFor(order), item, saleKind, brief, brandKit, references, source } };
}

function safeRefFile(file: string): boolean {
  return REF_FILE.test(file) && !file.includes('..') && !file.includes('\\');
}

/* ---------- brief ---------- */

/** The brief fields that become the written brief, in reading order. Platform only feeds the size proposal. */
const BRIEF_LABELS: Array<[Exclude<BriefField, 'platform' | 'voiceNoteText'>, string]> = [
  ['idea', 'Idea'],
  ['characterAndPose', 'Character and pose'],
  ['background', 'Background'],
  ['colourTheme', 'Colour theme'],
  ['description', 'Description'],
];
export const VOICE_NOTE_HEADING = '## Production voice note';

/**
 * The client's words as written, one labelled line per field. When the text is over MAX_BRIEF_CHARS (or there is a
 * voice note), `brief` holds a shortened copy and `refinedBrief` the full text plus the voice note.
 */
export function composeBrief(b: PacketBrief): { brief: string; refinedBrief: string | null; split: boolean } {
  const full = BRIEF_LABELS.filter(([k]) => b[k].trim() !== '').map(([k, label]) => `${label}: ${b[k].trim()}`).join('\n');
  const voice = b.voiceNoteText.trim();
  const split = full.length > MAX_BRIEF_CHARS;
  const brief = split ? shorten(full, MAX_BRIEF_CHARS) : full;
  if (!split && !voice) return { brief, refinedBrief: null, split };
  const refinedBrief = voice ? `${full}${full ? '\n\n' : ''}${VOICE_NOTE_HEADING}\n${voice}` : full;
  return { brief: brief || shorten(`Production voice note: ${voice}`, MAX_BRIEF_CHARS), refinedBrief, split };
}

/** Cuts at the last space that fits and adds "…", so the result is at most `max` characters. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = text.slice(0, max - 1);
  const cut = room.lastIndexOf(' ');
  return `${(cut > max / 2 ? room.slice(0, cut) : room).trimEnd()}…`;
}

/* ---------- item table ---------- */

/**
 * Portal item / design-job names (docs/portal-study.md §2) → Lumora artwork templates.
 * Animated items, 3D, video and other services are not ours yet: they are left out on purpose, so the designer picks.
 */
export const ITEM_TEMPLATES: Readonly<Record<string, string>> = {
  'emote static': 'static-emotes',
  'static emotes': 'static-emotes',
  'pfp static': 'profile-art',
  'static logo / pfp': 'profile-art',
  'static pfp': 'profile-art',
  'banner static': 'youtube-banner',
  'static banner': 'youtube-banner',
  'overlay': 'stream-overlay',
  'overlay / screens / banner': 'stream-overlay',
  'screens static': 'starting-soon',
  'panels': 'stream-panels',
  'avatar static': 'pngtuber',
  'pngtuber': 'pngtuber',
  'static wallpaper / background': 'gaming-wallpaper',
  'character / reference sheet': 'character-sheet',
  'twitch stream pack': 'full-stream-kit',
};

const normItem = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** The template for a portal item name, or null when the item is unknown (the designer picks). */
export function templateForItem(portalName: string): string | null {
  const id = ITEM_TEMPLATES[normItem(portalName)];
  return id && getTemplate(id) ? id : null;
}

/* ---------- mapping ---------- */

const ROLE_OF: Record<PacketRefRole, RefRole> = {
  character: 'Character reference',
  style: 'Style reference',
  background: 'Background reference',
  other: 'Other reference',
};

/** The job request before the pictures are loaded; same shape the brief screen sends to validateJobRequest. */
export interface IntakeJobRequest {
  templateId: string | null;
  styleId: string | null;
  ratio: Ratio;
  brief: string;
  refinedBrief: string | null;
  text: string;
  reference: { dataUrl: string; role: RefRole } | null;
  moreReferences: Array<{ dataUrl: string; role: RefRole }>;
  engine?: EngineId;
}

export interface IntakeMapping {
  order: string;
  clientAlias: string;
  saleKind: SaleKind;
  /** shown on the confirm screen; one job per piece for the test version */
  quantity: number;
  /** feeds the size proposal only */
  platform: string;
  item: { portalName: string; templateId: string | null };
  request: IntakeJobRequest;
  settings: JobSettings;
  /** the pictures the job gets (at most MAX_JOB_REFS), main reference first, each with its Lumora role;
   *  the logo is always kept and comes last as "Other reference" */
  references: Array<{ file: string; role: RefRole }>;
  /** packet pictures that did not fit in the job, in packet order; the confirm screen lets the designer swap them in */
  leftOutReferences: Array<{ file: string; role: RefRole }>;
  /** a plain warning when packet pictures did not fit (they never reach the AI unless swapped in), else null */
  referenceWarning: string | null;
  /** true when the brief was over 2000 characters and the full text went to the refined brief */
  briefSplit: boolean;
}

/** What the designer confirmed; everything else comes from the packet. */
export interface IntakeChoice { styleId?: string | null; ratio?: Ratio; engine?: EngineId }

/** Turns a checked packet into a job request + job settings. The server still runs validateJobRequest and cleanSettings. */
export function mapIntakePacket(packet: IntakePacket, choice: IntakeChoice = {}): IntakeMapping {
  const { brief, refinedBrief, split } = composeBrief(packet.brief);
  const templateId = templateForItem(packet.item.portalName);
  const settings = cleanSettings({
    palette: packet.brandKit.palette,
    fonts: packet.brandKit.fonts,
    exactText: packet.brandKit.exactText || null,
  });
  // validateIntakePacket already checked these values, so cleanSettings cannot refuse them
  if (!settings.ok) throw new Error(settings.error);
  const all = packet.references.map((r) => ({ file: r.file, role: ROLE_OF[r.role] }));
  const logo = packet.brandKit.logoFile ? [{ file: packet.brandKit.logoFile, role: 'Other reference' as RefRole }] : [];
  const room = MAX_JOB_REFS - logo.length;
  const references = [...all.slice(0, room), ...logo];
  const leftOutReferences = all.slice(room);
  const ratio = RATIOS.find((r) => r === choice.ratio) ?? 'Auto';
  return {
    order: packet.order,
    clientAlias: packet.clientAlias,
    saleKind: packet.saleKind,
    quantity: packet.item.quantity,
    platform: packet.brief.platform,
    item: { portalName: packet.item.portalName, templateId },
    request: {
      templateId, styleId: choice.styleId ?? null, ratio, brief, refinedBrief, text: '', reference: null, moreReferences: [],
      ...(choice.engine ? { engine: choice.engine } : {}),
    },
    settings: settings.value,
    references,
    leftOutReferences,
    referenceWarning: intakeReferenceWarning(leftOutReferences.length, MAX_JOB_REFS),
    briefSplit: split,
  };
}

/**
 * Puts the loaded pictures (data URLs keyed by packet file) into the request: the first loaded picture is the main
 * reference, the rest are extra references. Size and type are still checked by validateJobRequest.
 */
export function attachReferenceImages(request: IntakeJobRequest, references: IntakeMapping['references'], dataUrls: Readonly<Record<string, string>>): IntakeJobRequest {
  const loaded = references.filter((r) => typeof dataUrls[r.file] === 'string').map((r) => ({ dataUrl: dataUrls[r.file], role: r.role }));
  const [main, ...more] = loaded.slice(0, MAX_JOB_REFS);
  return { ...request, reference: main ?? null, moreReferences: more };
}
