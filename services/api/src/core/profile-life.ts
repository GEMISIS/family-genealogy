/**
 * "Edit profile": the entries of "A life over time" that are not lines of the life itself — journeys,
 * pictures and service records — changed from the person's page, and what describes them (and the
 * derived entries: a birth, a child's birth, a marriage) in the profile's answer. Homes, events, work
 * and the research's timeline lines are the `life-…` ops of core/profile-changes.ts. docs/spec.md,
 * "Every entry of a life, changeable from the page".
 *
 * Nothing here has a writer of its own where one exists: a journey is checked by core/journeys.ts
 * `validateJourney` and written by db/journey-writer.ts `planJourney`, a tag goes by db/tag-writer.ts
 * `planTag`, a service record by db/facts.ts `readFact` and `planFact`.
 *
 * What is removed or changed stays so through an import: a journey or a service record changed here is
 * the site's from then on (origin `site`; the import leaves it alone), a removed one is hidden, a picture
 * tag taken off is kept as an unlisted row (`position -1`, `tagged_by`), and a research picture whose
 * words were changed is marked `site` so the import keeps them.
 */
import { randomBytes } from 'node:crypto';
import type { StoredJourney } from '../db/journey-writer';
import { loadJourneyRecords, planJourney } from '../db/journey-writer';
import { BATTLE_KINDS, ENDED_AS, FACTS, FactError, loadFact, organizationIndex, planDeleteFact, planFact, readFact } from '../db/facts';
import { SERVICE_SOURCE_SPEC } from '../db/notebooks';
import { PLACE_SPEC } from '../db/people-writer';
import { canonical, normalisePlace, parseDate, placeIdOf, placeName, sourceIdOf, yearIn } from '../db/records';
import type { Plan } from '../db/sync';
import { selectIn } from '../db/sync';
import { TAG_COLUMNS, TAG_SPEC } from '../db/tag-writer';
import type { Db, Queryable, Row } from '../db/types';
import type { BlobStore } from '../ports';
import type { FactView, Outcome } from './profile-changes';
import { ProfileError } from './profile-approvals';
import type { JourneyContext, JourneyRecord } from './journeys';
import { JOURNEY_KINDS, JOURNEY_MEANS, JourneyError, journeyContext, validateJourney } from './journeys';
import type { DuplicateEntry, DuplicateJourney } from './profile-duplicates';
import type { PersonBrief, Snapshot } from './snapshot';
import { briefById } from './snapshot';
import { looksLikeStreetAddress } from './story';
import { asHttpUrl, asText, isId, isPlainObject } from './validate';

export interface PictureWords {
  caption?: string | null;
  date?: string | null;
  place?: string | { name: string; cc?: string; rg?: string } | null;
}
/** Where a picture that came from the web was found, and who made or holds it (required of an assistant: mcp/web-files.ts). */
export interface PictureOrigin {
  page?: string;
  credit?: string;
}
/** Everything a service entry shows. `conflict` and `side` are ids of the record; `organization` is a name; `grade` is an administrator's. */
export interface ServiceWords {
  conflict?: string | null;
  side?: string | null;
  unit?: string | null;
  organization?: string | null;
  rank?: string | null;
  from?: string | null;
  to?: string | null;
  endedAs?: string | null;
  ended?: string | null;
  fate?: string | null;
  grade?: string | null;
}
/** A battle of a service record: this person's part in it, and (shared by everyone who was there) its name, kind, date and place. */
export interface BattleWords {
  presence?: string | null;
  outcome?: string | null;
  note?: string | null;
  grade?: string | null;
  name?: string | null;
  kind?: string | null;
  date?: string | null;
  place?: string | null;
}

/** `label` (what it is, in words) and `others` (who else it is about) are set by the server, never read from a request. */
interface Named {
  label?: string;
  others?: string[];
}
export type LifeOp = Named &
  (
    | { op: 'journey-edit'; id: string; journey: Record<string, unknown>; was: Record<string, unknown> }
    | { op: 'journey-leave'; id: string; reason: string }
    | { op: 'journey-remove'; id: string; reason: string }
    | { op: 'picture-untag'; mediaId: string; reason: string }
    | { op: 'picture-edit'; mediaId: string; picture: PictureWords; was: Record<string, unknown> }
    | { op: 'picture-remove'; mediaId: string; reason: string }
    /** `uploadId` as sent; `mediaId` once the picture has been prepared (it is stored waiting until the change is applied). */
    /** `people`: who else is in it, besides the person whose page it is. */
    | ({ op: 'picture-add'; uploadId: string; mediaId?: string; asPortrait?: boolean; people?: string[] } & PictureWords & PictureOrigin)
    | { op: 'service-edit'; id: string; service: ServiceWords; was: Record<string, unknown> }
    | { op: 'service-remove'; id: string; reason: string }
    /** `id` is the service record, `battleId` the battle. */
    | { op: 'battle-edit'; id: string; battleId: string; battle: BattleWords; was: Record<string, unknown> }
    | { op: 'battle-remove'; id: string; battleId: string; reason: string }
  );

export const LIFE_OPS = ['journey-edit', 'journey-leave', 'journey-remove', 'picture-untag', 'picture-edit', 'picture-remove', 'picture-add', 'service-edit', 'service-remove', 'battle-edit', 'battle-remove'] as const;
export const LIFE_REMOVALS: ReadonlySet<string> = new Set(['journey-leave', 'journey-remove', 'picture-untag', 'picture-remove', 'service-remove', 'battle-remove']);
export const isLifeOp = <T extends { op: string }>(op: T): op is Extract<T, { op: LifeOp['op'] }> => (LIFE_OPS as readonly string[]).includes(op.op);

const refuse = (status: number, code: string, message: string, extra?: Record<string, unknown>): never => {
  throw new ProfileError(status, code, message, extra);
};
const invalid = (message: string): never => refuse(400, 'invalid_change', message);
const gone = (what: string): never => refuse(404, 'not_found', `There is no such ${what} on this page.`);

const JOURNEY_KEYS = ['title', 'kind', 'from', 'to', 'depart', 'arrive', 'means', 'vessel', 'route', 'summary', 'stops', 'people', 'grade'] as const;
/** The fields a change may name, each with the most characters it may have. */
const SERVICE_KEYS = { conflict: 200, side: 200, unit: 300, organization: 200, rank: 120, from: 80, to: 80, endedAs: 40, ended: 300, fate: 1000, grade: 20 } as const;
const BATTLE_KEYS = { presence: 40, outcome: 40, note: 2000, grade: 20, name: 200, kind: 40, date: 80, place: 160 } as const;
/** What of a battle is everyone's who was there, not this person's alone. */
const BATTLE_OWN = ['name', 'kind', 'date', 'place'] as const;
const ID_RE = /^[A-Za-z0-9_:~.-]{1,200}$/;

// ---------------------------------------------------------------------------------------------
// reading a change (pure)
// ---------------------------------------------------------------------------------------------

/** Text that may be emptied: absent → undefined, null or "" → null. */
function words(v: unknown, max: number, what: string, multiline = false): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  return asText(v, { max, multiline, noAngles: true }) ?? invalid(`${what} must be plain text of at most ${max} characters.`);
}

function town(v: unknown, what: string): PictureWords['place'] {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const obj = isPlainObject(v) ? v : null;
  const name = asText(obj ? obj.name : v, { min: 1, max: 120, noAngles: true }) ?? invalid(`${what} must be a town as plain text (at most 120 characters).`);
  if (looksLikeStreetAddress(name)) return refuse(400, 'street_address', 'Give the town or village, not a street address. Street addresses are not kept.');
  if (!obj) return name;
  const out: { name: string; cc?: string; rg?: string } = { name };
  if (typeof obj.cc === 'string' && /^[A-Z]{2}$/.test(obj.cc)) {
    out.cc = obj.cc;
    if (typeof obj.rg === 'string' && /^[A-Za-z0-9-]{1,12}$/.test(obj.rg)) out.rg = obj.rg;
  }
  return out;
}

/** A picture's caption, date and place as sent. Throws ProfileError. */
export function pictureWords(raw: Record<string, unknown>): PictureWords {
  const out: PictureWords = {};
  const caption = words(raw.caption, 400, 'caption');
  const date = words(raw.date, 80, 'date');
  const place = town(raw.place, 'place');
  if (caption !== undefined) out.caption = caption;
  if (date !== undefined) out.date = date;
  if (place !== undefined) out.place = place;
  return out;
}

/** The page a picture was found on and its credit, as sent. Throws ProfileError. */
export function pictureOrigin(raw: Record<string, unknown>): PictureOrigin {
  const page = raw.page === undefined || raw.page === null || raw.page === '' ? undefined : (asHttpUrl(raw.page) ?? invalid('page must be the http(s) address of the web page the picture is on.'));
  const credit = words(raw.credit, 300, 'credit');
  return { ...(page ? { page } : {}), ...(credit ? { credit } : {}) };
}

/** The people in a new picture, as sent: ids of the tree. Throws ProfileError. */
export function picturePeople(v: unknown, known: (id: string) => boolean): string[] {
  if (!Array.isArray(v) || v.length > 30) return refuse(400, 'invalid_input', 'people must be a list of at most 30 people from the tree.');
  for (const p of v) if (!isId(p) || !known(p)) return refuse(400, 'invalid_person', 'Someone named in the picture is not in the tree.');
  return [...new Set(v as string[])];
}

/** Reads one of these ops. What it points at is checked when it is planned. */
export function readLifeOp(raw: Record<string, unknown>, why: (v: unknown) => string): LifeOp {
  const op = raw.op as LifeOp['op'];
  if (op === 'picture-add') {
    if (!isId(raw.uploadId)) return invalid('Upload the picture first, then send {uploadId, caption?, date?, place?, people?, page?, credit?, asPortrait?}.');
    const w = pictureWords(raw);
    // (who they are is checked against the tree as the picture is looked at)
    const people = raw.people === undefined || raw.people === null ? [] : picturePeople(raw.people, () => true);
    return { op, uploadId: raw.uploadId, ...w, ...pictureOrigin(raw), ...(people.length ? { people } : {}), ...(raw.asPortrait === true ? { asPortrait: true } : {}) };
  }
  if (op === 'picture-untag' || op === 'picture-edit' || op === 'picture-remove') {
    const mediaId = typeof raw.mediaId === 'string' && ID_RE.test(raw.mediaId) ? raw.mediaId : invalid('mediaId must be one of the pictures of the page.');
    if (op !== 'picture-edit') return { op, mediaId, reason: why(raw.reason) };
    if (!isPlainObject(raw.picture)) return invalid('picture must be {caption?, date?, place?}.');
    const picture = pictureWords(raw.picture);
    if (!Object.keys(picture).length) return invalid('Say what changes: caption, date or place.');
    if (!isPlainObject(raw.was)) return invalid('was must be the picture as the page showed it.');
    return { op, mediaId, picture, was: raw.was };
  }
  const id = typeof raw.id === 'string' && ID_RE.test(raw.id) ? raw.id : invalid('id must be the id of the entry.');
  if (op === 'journey-leave' || op === 'journey-remove' || op === 'service-remove') return { op, id, reason: why(raw.reason) };
  const fieldsOf = (given: unknown, what: string, keys: Record<string, number>): Record<string, string | null> => {
    if (!isPlainObject(given)) return invalid(`${what} must hold what changes: ${Object.keys(keys).join(', ')}.`);
    const out: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(given)) {
      if (!(k in keys)) return invalid(`${what} has no field "${k.slice(0, 20)}" that can be changed here.`);
      out[k] = words(v, keys[k], `${what}.${k}`, k === 'fate' || k === 'note') ?? null;
    }
    if (!Object.keys(out).length) return invalid('Say what changes.');
    return out;
  };
  if (op === 'battle-edit' || op === 'battle-remove') {
    const battleId = typeof raw.battleId === 'string' && ID_RE.test(raw.battleId) ? raw.battleId : invalid('battleId must be one of the battles of the service record.');
    if (op === 'battle-remove') return { op, id, battleId, reason: why(raw.reason) };
    const battle = fieldsOf(raw.battle, 'battle', BATTLE_KEYS) as BattleWords;
    if (battle.place && looksLikeStreetAddress(battle.place)) return refuse(400, 'street_address', 'Give the town or village, not a street address. Street addresses are not kept.');
    if (battle.name === null) return invalid('A battle keeps a name.');
    if ('kind' in battle && !(BATTLE_KINDS as readonly unknown[]).includes(battle.kind)) return invalid(`battle.kind must be one of ${BATTLE_KINDS.join(', ')}.`);
    return isPlainObject(raw.was) ? { op, id, battleId, battle, was: raw.was } : invalid('was must be the entry as the page showed it.');
  }
  if (!isPlainObject(raw.was)) return invalid('was must be the entry as the page showed it.');
  if (op === 'service-edit') {
    const service = fieldsOf(raw.service, 'service', SERVICE_KEYS) as ServiceWords;
    if (service.conflict === null) return invalid('A service record keeps its war or period of service.');
    if (service.endedAs && !(ENDED_AS as readonly string[]).includes(service.endedAs)) return invalid(`service.endedAs must be one of ${ENDED_AS.join(', ')}.`);
    return { op, id, service, was: raw.was };
  }
  if (!isPlainObject(raw.journey)) return invalid(`journey must hold what changes: ${JOURNEY_KEYS.join(', ')}.`);
  const journey: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw.journey)) {
    if (!(JOURNEY_KEYS as readonly string[]).includes(k)) return invalid(`journey has no field "${k.slice(0, 20)}" that can be changed here.`);
    if (k === 'stops' || k === 'people') {
      if (!Array.isArray(v) || v.length > (k === 'stops' ? 30 : 80) || v.some((x) => !isPlainObject(x))) return invalid(`journey.${k} must be a list.`);
    } else if (k === 'kind' && !(JOURNEY_KINDS as readonly unknown[]).includes(v)) return invalid(`journey.kind must be one of ${JOURNEY_KINDS.join(', ')}.`);
    else if (k === 'means' && !(JOURNEY_MEANS as readonly unknown[]).includes(v)) return invalid(`journey.means must be one of ${JOURNEY_MEANS.join(', ')}.`);
    else if (v !== null && typeof v !== 'string' && !((k === 'from' || k === 'to') && isPlainObject(v))) return invalid(`journey.${k} must be text.`);
    journey[k] = v ?? '';
  }
  if (!Object.keys(journey).length) return invalid('Say what changes.');
  return { op: 'journey-edit', id, journey, was: raw.was };
}

/** The key of the entry a change is about (a picture being added has one once it is prepared). */
export function lifeKeyOf(op: LifeOp): string {
  if (op.op === 'picture-add') return op.mediaId ? `picture:${op.mediaId}` : 'picture:new';
  if (op.op === 'picture-untag' || op.op === 'picture-edit' || op.op === 'picture-remove') return `picture:${op.mediaId}`;
  if (op.op === 'battle-edit' || op.op === 'battle-remove') return `battle:${op.id}/${op.battleId}`;
  return `${op.op.startsWith('journey') ? 'journey' : 'service'}:${op.id}`;
}

/** Whether a member's change of this kind must say how they know. A picture is its own evidence, as for a tag. */
export const lifeNeedsSource = (op: LifeOp): boolean => op.op === 'journey-edit' || op.op === 'service-edit' || op.op === 'battle-edit';
/** Whether a change sets how sure the record is: a judgement an administrator makes. */
export const lifeSetsGrade = (op: LifeOp): boolean => (op.op === 'journey-edit' && 'grade' in op.journey) || (op.op === 'service-edit' && 'grade' in op.service) || (op.op === 'battle-edit' && 'grade' in op.battle);

/**
 * The pages a change is about besides the page it was made from: the other travellers of a journey that
 * is edited or removed for everyone. Each is asked, as for a fact of theirs; an administrator decides in
 * the end.
 */
export const sharedWith = (op: LifeOp): string[] => (op.op === 'journey-edit' || op.op === 'journey-remove' ? (op.others ?? []) : []);

const others = (n: number, verb: [string, string]) => (n ? ` (${n} other ${n === 1 ? `person ${verb[0]}` : `people ${verb[1]}`})` : '');

export function lifeSummary(op: LifeOp): string {
  const what = op.label ?? '';
  const n = op.others?.length ?? 0;
  switch (op.op) {
    case 'journey-edit':
      return `Change the journey ${what}${others(n, ['is on it', 'are on it'])}`;
    case 'journey-leave':
      return `Take off the journey ${what}${others(n, ['stays on it', 'stay on it'])}`;
    case 'journey-remove':
      return `Remove the journey ${what}${others(n, ['is on it', 'are on it'])}`;
    case 'picture-untag':
      return `Not in this picture: ${what}`;
    case 'picture-edit':
      return `Change a picture: ${what}`;
    case 'picture-remove':
      return `Remove a picture from the site: ${what}${others(n, ['is in it', 'are in it'])}`;
    case 'picture-add':
      return `Add a picture${op.caption ? `: ${op.caption}` : ''}${op.asPortrait ? ' (as the profile picture)' : ''}`;
    case 'service-edit':
      return `Change military service: ${what}`;
    case 'service-remove':
      return `Remove military service: ${what}`;
    case 'battle-edit':
      return `Change a battle: ${what}${BATTLE_OWN.some((k) => k in op.battle) ? others(n, ['was in it too', 'were in it too']) : ''}`;
    case 'battle-remove':
      return `Take a battle off the service record: ${what}`;
  }
}

// ---------------------------------------------------------------------------------------------
// what the page holds now
// ---------------------------------------------------------------------------------------------

/** The journey, when it is shown and this person is on it. */
async function journeyOn(q: Queryable, personId: string, id: string): Promise<StoredJourney | null> {
  const j = (await loadJourneyRecords(q, [id])).get(id);
  return j && !j.hidden && j.record.people.some((p) => p.id === personId) ? j : null;
}

/** A journey as `value` and `was` have it. `shown`: travellers the page may name (a hidden person is left out). */
function journeyValue(r: JourneyRecord, shown: (id: string) => boolean = () => true): Record<string, unknown> {
  return { title: r.title, kind: r.kind, from: r.from, to: r.to, depart: r.depart, arrive: r.arrive, means: r.means, vessel: r.vessel, route: r.route, summary: r.summary, grade: r.grade, stops: r.stops.map((s) => ({ place: s.place, date: s.date, note: s.note })), people: r.people.filter((p) => shown(p.id)).map((p) => ({ id: p.id, role: p.role, age: p.age, note: p.note })) };
}
const journeyLabel = (r: JourneyRecord): string => [r.from, r.to].filter(Boolean).join(' → ') || r.title;

interface PictureOn {
  media: Row;
  /** This person's row in the picture (listed, or the portrait cut from it). */
  tag: Row;
  others: string[];
}
const MEDIA_READ = 'SELECT id, s3_key, avatar_s3_key, caption, year, taken_date, taken_year, place_id, place_text, credit, page_url, width, height, origin, review, contributed_by, contribution_id, hidden_at FROM fh.media';
async function pictureOn(q: Queryable, personId: string, mediaId: string): Promise<PictureOn | null> {
  const media = (await q.query<Row>(`${MEDIA_READ} WHERE id = $1 AND hidden_at IS NULL`, [mediaId]))[0];
  if (!media) return null;
  const rows = await q.query<Row>(`SELECT ${TAG_COLUMNS.join(', ')} FROM fh.media_person WHERE media_id = $1`, [mediaId]);
  const tag = rows.find((r) => r.person_id === personId && (Number(r.position) >= 0 || r.is_profile_picture === true));
  return tag ? { media, tag, others: rows.filter((r) => r.person_id !== personId && Number(r.position) >= 0).map((r) => String(r.person_id)) } : null;
}
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
/** A battle of a record as `value` and `was` have it: this person's part, and the battle itself. */
const battleValue = (part: Row, battle: Row): Record<string, unknown> => ({ presence: str(part.presence), outcome: str(part.outcome), note: str(part.note), grade: str(part.grade), name: str(battle.name), kind: str(battle.kind), date: str(battle.from_date_text), place: str(battle.place_text) });
const pictureValue = (m: Row): Record<string, unknown> => ({ caption: str(m.caption), date: str(m.taken_date) ?? str(m.year), place: str(m.place_text) });
/** Its size, so that the place it takes is known before it is there. */
const pictureSizeOf = (m: Row): Record<string, unknown> => (m.width && m.height ? { w: Number(m.width), h: Number(m.height) } : {});
/** Where a page may show it: a member's own picture by the story route (waiting ones too), any other once it is on the site. */
export const pictureUrlOf = (m: Row): string => (m.origin === 'self' ? `/api/story/pictures/${String(m.id)}/file` : `/api/media/file/${String(m.s3_key).slice(String(m.s3_key).lastIndexOf('/') + 1)}`);

interface ServiceOn {
  stored: { row: Row; src: number[] };
  value: Record<string, unknown>;
  label: string;
  sources: number[];
  research: boolean;
}
async function serviceOn(q: Queryable, personId: string, id: string): Promise<ServiceOn | null> {
  const meta = (await q.query<Row>('SELECT person_id, origin, hidden_at FROM fh.service_record WHERE id = $1', [id]))[0];
  if (!meta || meta.hidden_at !== null || meta.person_id !== personId) return null;
  const stored = await loadFact(q, FACTS.service, { id });
  if (!stored) return null;
  const row = stored.row;
  const named = async (table: 'conflict' | 'conflict_side' | 'organization', key: unknown) => (key ? str((await q.query<Row>(`SELECT name FROM fh.${table} WHERE id = $1`, [key]))[0]?.name) : null);
  const conflict = await named('conflict', row.conflict_id);
  const sources = (await q.query<{ source_id: string }>('SELECT source_id FROM fh.service_record_source WHERE service_record_id = $1 ORDER BY position', [id])).map((r) => Number(r.source_id.slice(1)));
  return {
    stored,
    value: {
      conflict: str(row.conflict_id), conflictName: conflict, side: str(row.side_id), sideName: await named('conflict_side', row.side_id), unit: str(row.unit), organization: await named('organization', row.organization_id),
      rank: str(row.rank), from: str(row.from_text), to: str(row.to_text), endedAs: str(row.ended_as), ended: str(row.ended_text), fate: str(row.fate), grade: str(row.grade),
    },
    label: [conflict, str(row.unit)].filter(Boolean).join(', ') || 'a service record',
    sources,
    research: meta.origin !== 'site',
  };
}

interface BattleOn {
  service: ServiceOn;
  battleId: string;
  /** This person's part (fh.service_battle) and the battle itself (fh.battle). */
  link: Row;
  battle: Row;
  value: Record<string, unknown>;
  label: string;
  /** Others whose service records have this battle. */
  others: string[];
}
async function battleOn(q: Queryable, personId: string, serviceId: string, battleId: string): Promise<BattleOn | null> {
  const service = await serviceOn(q, personId, serviceId);
  if (!service) return null;
  const link = (await q.query<Row>('SELECT service_record_id, battle_id, presence, outcome, note, grade FROM fh.service_battle WHERE service_record_id = $1 AND battle_id = $2', [serviceId, battleId]))[0];
  const battle = link ? (await q.query<Row>('SELECT id, conflict_id, name, kind, from_date_text, place_text FROM fh.battle WHERE id = $1', [battleId]))[0] : undefined;
  if (!link || !battle) return null;
  const others = await q.query<{ person_id: string }>('SELECT DISTINCT r.person_id FROM fh.service_battle b JOIN fh.service_record r ON r.id = b.service_record_id WHERE b.battle_id = $1 AND r.hidden_at IS NULL AND r.person_id IS NOT NULL AND r.person_id <> $2', [battleId, personId]);
  return {
    service,
    battleId,
    link,
    battle,
    value: battleValue(link, battle),
    label: str(battle.name) ?? 'a battle',
    others: others.map((o) => o.person_id),
  };
}

/** The entry as `was` compares it, for a change sent without one. Null: no such entry on this page. */
export async function lifeValueNow(q: Queryable, snap: Snapshot, personId: string, raw: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (raw.op === 'picture-edit') {
    const p = await pictureOn(q, personId, typeof raw.mediaId === 'string' ? raw.mediaId : '');
    return p ? pictureValue(p.media) : null;
  }
  if (raw.op === 'battle-edit') return (await battleOn(q, personId, id, typeof raw.battleId === 'string' ? raw.battleId : ''))?.value ?? null;
  if (raw.op === 'service-edit') return (await serviceOn(q, personId, id))?.value ?? null;
  const j = await journeyOn(q, personId, id);
  return j ? journeyValue(j.record, (p) => snap.index.pos.has(p)) : null;
}

/** How the sender of a waiting picture changes it: one sent from My story is sent again from there, any other is part of what it waits with. */
const changeWaiting = (m: Row): string => (m.contribution_id ? 'You can change it in My story.' : 'To change it, withdraw what it was sent with and send it again.');
/**
 * An edit of a journey as the record has it: `was` what it holds now, `journey` the values as they would be kept (a
 * traveller's entry whole, a place or a date written "unknown" as none). Null: no such journey on this page.
 */
export async function journeyOnRecord(q: Queryable, snap: Snapshot, personId: string, op: Extract<LifeOp, { op: 'journey-edit' }>): Promise<LifeOp | null> {
  const j = await journeyOn(q, personId, op.id);
  if (!j) return null;
  const shown = (p: string) => snap.index.pos.has(p);
  const after = journeyValue(editedJourney(snap, j.record, op.journey, personId).record, shown);
  return { ...op, was: journeyValue(j.record, shown), journey: Object.fromEntries(Object.keys(op.journey).map((k) => [k, after[k] ?? null])) };
}

/** Says what the change is about and who else it is about. 404 when the entry is not on this page. */
export async function prepareLifeOp(q: Queryable, snap: Snapshot, personId: string, op: LifeOp, viewer: { sub: string; isAdmin: boolean }): Promise<LifeOp> {
  const { label: _label, others: _others, ...bare } = op;
  // the change is served to those who answer it: someone hidden is not named in it, by id either
  const seen = (ids: Iterable<string>): string[] => [...ids].filter((id) => snap.index.pos.has(id));
  const o = bare as LifeOp;
  if (o.op === 'picture-add') return o;
  if (o.op === 'journey-edit' || o.op === 'journey-leave' || o.op === 'journey-remove') {
    const j = (await journeyOn(q, personId, o.id)) ?? gone('journey');
    const ids = new Set(j.record.people.map((p) => p.id));
    // those an edit puts on the journey are asked too
    if (o.op === 'journey-edit' && Array.isArray(o.journey.people)) for (const p of o.journey.people) if (isPlainObject(p) && isId(p.id)) ids.add(p.id);
    ids.delete(personId);
    if (o.op === 'journey-leave' && !ids.size) invalid('Nobody else is on this journey: remove it (journey-remove).');
    return { ...o, label: journeyLabel(j.record), others: seen(ids) };
  }
  if (o.op === 'picture-untag' || o.op === 'picture-edit' || o.op === 'picture-remove') {
    const p = (await pictureOn(q, personId, o.mediaId)) ?? gone('picture');
    // one still waiting is nobody else's to know of, and not yet part of the page
    if (p.media.review === 'pending' && !viewer.isAdmin) {
      if (p.media.contributed_by !== viewer.sub) gone('picture');
      refuse(409, 'waiting', `This picture is waiting for an administrator. ${changeWaiting(p.media)}`);
    }
    return { ...o, label: str(p.media.caption) ?? str(p.media.year) ?? 'a picture without a caption', others: seen(p.others) };
  }
  if (o.op === 'battle-edit' || o.op === 'battle-remove') {
    const b = (await battleOn(q, personId, o.id, o.battleId)) ?? gone('battle');
    return { ...o, label: b.label, others: seen(b.others) };
  }
  const s = (await serviceOn(q, personId, o.id)) ?? gone('service record');
  return { ...o, label: s.label };
}

/**
 * Whether a member's change waits for an administrator (the owner's rule for something that exists): what
 * the research wrote, what rests on a document, what others are part of, and every removal of a picture
 * from the site. What a member added on their own word they change at once.
 */
export async function lifeNeedsAdmin(q: Queryable, personId: string, op: LifeOp, accountId: string, documented: (sources: number[]) => boolean): Promise<boolean> {
  if (op.op === 'picture-add' || op.op === 'picture-remove') return true;
  if (op.op === 'picture-untag' || op.op === 'picture-edit') {
    const p = await pictureOn(q, personId, op.mediaId);
    return !p || !(p.media.origin === 'self' && p.media.contributed_by === accountId);
  }
  if (op.op === 'service-edit' || op.op === 'service-remove' || op.op === 'battle-edit' || op.op === 'battle-remove') {
    const s = await serviceOn(q, personId, op.id);
    // a battle's name, date and place are everyone's who was there
    if (op.op === 'battle-edit' && BATTLE_OWN.some((k) => k in op.battle)) return true;
    return !s || s.research || documented(s.sources);
  }
  const j = await journeyOn(q, personId, op.id);
  // (someone hidden who travelled too is not named in the change, and is an administrator's to think of)
  const shared = op.op !== 'journey-leave' && (sharedWith(op).length > 0 || !!j?.record.people.some((p) => p.id !== personId));
  return !j || shared || j.origin !== 'site' || documented(j.record.src);
}

/** The part of the page a change touches, now and as it would be. */
export async function lifeBeforeAfter(q: Queryable, snap: Snapshot, personId: string, op: LifeOp): Promise<{ before: unknown; after: unknown }> {
  const briefs = (ids: string[]) => ids.map((id) => briefById(snap, id)).filter((b): b is PersonBrief => b !== null);
  if (op.op === 'picture-add') {
    const m = op.mediaId ? (await q.query<Row>(`${MEDIA_READ} WHERE id = $1`, [op.mediaId]))[0] : undefined;
    // while it waits, as it is stored: that, and not what was sent, is what keeping it puts on the site
    const stored = m?.review === 'pending' ? m : null;
    const people = stored ? (await q.query<{ person_id: string }>('SELECT person_id FROM fh.media_person WHERE media_id = $1 AND position >= 0 AND person_id <> $2 ORDER BY position', [op.mediaId, personId])).map((p) => p.person_id) : (op.people ?? []);
    return { before: null, after: { ...(op.mediaId ? { mediaId: op.mediaId } : {}), ...(m ? { url: pictureUrlOf(m), ...pictureSizeOf(m) } : {}), ...(stored ? pictureValue(stored) : { caption: op.caption ?? null, date: op.date ?? null, place: isPlainObject(op.place) ? op.place.name : (op.place ?? null) }), ...(people.length ? { people: briefs(people) } : {}), ...(op.credit ? { credit: op.credit } : {}), ...(op.page ? { page: op.page } : {}), ...(op.asPortrait ? { asPortrait: true } : {}) } };
  }
  if (op.op === 'journey-edit' || op.op === 'journey-leave' || op.op === 'journey-remove') {
    const j = (await loadJourneyRecords(q, [op.id])).get(op.id);
    if (!j) return { before: null, after: null };
    const value = journeyValue(j.record, (id) => snap.index.pos.has(id));
    const travellers = briefs(j.record.people.map((p) => p.id));
    if (op.op === 'journey-remove') return { before: { ...value, travellers }, after: null };
    if (op.op === 'journey-leave') return { before: { title: j.record.title, from: j.record.from, to: j.record.to, travellers }, after: { title: j.record.title, from: j.record.from, to: j.record.to, travellers: travellers.filter((t) => t.id !== personId) } };
    const before: Record<string, unknown> = {};
    for (const k of Object.keys(op.journey)) before[k] = value[k];
    return { before, after: op.journey };
  }
  if (op.op === 'picture-untag' || op.op === 'picture-edit' || op.op === 'picture-remove') {
    const m = (await q.query<Row>(`${MEDIA_READ} WHERE id = $1`, [op.mediaId]))[0];
    if (!m) return { before: null, after: null };
    const value = { mediaId: op.mediaId, url: pictureUrlOf(m), ...pictureValue(m) };
    if (op.op !== 'picture-edit') return { before: value, after: null };
    return { before: value, after: { mediaId: op.mediaId, url: value.url, ...op.picture, ...(isPlainObject(op.picture.place) ? { place: op.picture.place.name } : {}) } };
  }
  const some = (value: Record<string, unknown>, changes: object) => ({ before: Object.fromEntries(Object.keys(changes).map((k) => [k, value[k] ?? null])), after: changes });
  if (op.op === 'battle-edit' || op.op === 'battle-remove') {
    const b = await battleOn(q, personId, op.id, op.battleId);
    if (!b) return { before: null, after: null };
    if (op.op === 'battle-remove') return { before: { battle: b.label, ...b.value }, after: null };
    return some(b.value, op.battle);
  }
  const s = await serviceOn(q, personId, op.id);
  if (!s) return { before: null, after: null };
  if (op.op === 'service-remove') return { before: { label: s.label, ...s.value }, after: null };
  return some(s.value, op.service);
}

// ---------------------------------------------------------------------------------------------
// applying a change
// ---------------------------------------------------------------------------------------------

export interface PlanLifeContext {
  suggestionId: string | null;
  accountId: string;
  /** ISO time of the change. */
  at: string;
  reason: string | null;
  sources: { numbers: number[]; notes: Map<number, string> };
  acceptCurrent?: boolean;
}

/** Compared as `was`: empty, null and absent are the same, and a list is compared in its order. */
function plainValue(v: unknown): unknown {
  if (v === undefined || v === '') return null;
  if (typeof v === 'string') return v.trim() || null;
  if (Array.isArray(v)) return v.map(plainValue);
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plainValue(x)]).filter(([, x]) => x !== null));
  return v;
}
function checkWas(ctx: PlanLifeContext, was: Record<string, unknown>, now: Record<string, unknown>): void {
  if (ctx.acceptCurrent) return;
  if (Object.keys(was).some((k) => k in now && canonical(plainValue(now[k])) !== canonical(plainValue(was[k])))) refuse(409, 'changed_since', 'This entry has changed since you opened the page. Look at it again.', { now });
}

/** The journey as it would be, checked by the journeys module. What it points at already stays allowed. */
function editedJourney(snap: Snapshot, stored: JourneyRecord, changes: Record<string, unknown>, personId: string): { record: JourneyRecord; hints: ReturnType<typeof validateJourney>['hints'] } {
  const base = journeyContext(snap);
  const kept = <T>(list: T[], has: (x: T) => boolean) => (x: T) => has(x) || list.includes(x);
  const ctx: JourneyContext = {
    hasPerson: kept(stored.people.map((p) => p.id), base.hasPerson),
    hasMedia: kept(stored.media, base.hasMedia),
    hasVisit: kept(stored.places_to_visit, base.hasVisit),
    hasStory: kept(stored.stories, base.hasStory),
    hasSource: kept(stored.src, base.hasSource),
    hasEvent: kept([stored.event], base.hasEvent),
  };
  const input: Record<string, unknown> = { ...stored, ...changes };
  if (Array.isArray(changes.people)) {
    // what a traveller's entry does not say stays as it was
    const sent = changes.people.map((p) => ({ ...stored.people.find((x) => isPlainObject(p) && x.id === p.id), ...(p as object) }) as Record<string, unknown>);
    // a hidden traveller is not on the page's list, and is not taken off by its absence
    input.people = [...sent, ...stored.people.filter((x) => !base.hasPerson(x.id) && !sent.some((p) => p.id === x.id))];
  }
  let checked: ReturnType<typeof validateJourney>;
  try {
    checked = validateJourney(input, ctx);
  } catch (e) {
    if (e instanceof JourneyError) return invalid(e.message);
    throw e;
  }
  const { record, hints } = checked;
  if (!record.people.some((p) => p.id === personId)) invalid('This person stays on the journey here: to take them off it, use journey-leave.');
  // a year given by hand stays while its date is left alone
  if (!('depart' in changes) && stored.departYear !== undefined) record.departYear = stored.departYear;
  if (!('arrive' in changes) && stored.arriveYear !== undefined) record.arriveYear = stored.arriveYear;
  return { record, hints };
}

/** The import leaves a journey changed here alone from now on. */
const KEEP_JOURNEY = "UPDATE fh.journey SET origin = 'site', import_hash = NULL WHERE id = $1";

async function placeRow(q: Queryable, plan: Plan, place: PictureWords['place']): Promise<{ id: string | null; text: string | null }> {
  if (!place) return { id: null, text: null };
  const where = typeof place === 'string' ? { name: place } : place;
  const name = placeName(where.name);
  const id = placeIdOf(name);
  if (id && !(await q.query('SELECT 1 FROM fh.place WHERE id = $1', [id])).length) plan.insert(PLACE_SPEC, { id, name, normalised_name: normalisePlace(name), kind: null, country: where.cc ?? null, region: where.cc ? (where.rg ?? null) : null, latitude: null, longitude: null, names_then: null, parent_place_id: null });
  return { id, text: where.name };
}

const PICTURE_GONE = 'That picture is not there any more. Send it again.';

/** A picture stored waiting (`storeWaitingPicture`) becomes one of the gallery: of a page's change, or of a story (core/story-pictures.ts). */
export async function planKeepPicture(q: Queryable, plan: Plan, mediaId: string, how: { at: string; suggestionId: string | null; reason?: PlanLifeContext['reason']; about?: Record<string, unknown> }): Promise<void> {
  const media = (await q.query<Row>(`${MEDIA_READ} WHERE id = $1 AND hidden_at IS NULL`, [mediaId]))[0];
  if (!media) return refuse(404, 'not_found', PICTURE_GONE);
  plan.statement("UPDATE fh.media SET review = 'approved', updated_at = $2 WHERE id = $1", [mediaId, how.at], 1);
  plan.log({ table: 'media', rowId: mediaId, action: 'create', before: null, after: { id: mediaId, ...how.about, ...pictureValue(media), ...(media.credit ? { credit: media.credit } : {}), ...(media.page_url ? { page: media.page_url } : {}) }, suggestionId: how.suggestionId, reason: how.reason });
}

/**
 * Plans one of these changes on `personId`'s page, against the record as it is now. `noop`: the record
 * holds it already (the entry is gone). Throws ProfileError.
 */
export async function planLifeRecord(q: Queryable, plan: Plan, snap: Snapshot, personId: string, op: LifeOp, ctx: PlanLifeContext): Promise<{ noop: boolean; fields: string[]; made: string[] }> {
  const done = (field: string, made: string[] = []) => ({ noop: false, fields: [field], made });
  const nothing = { noop: true, fields: [], made: [] };
  const log = (table: string, rowId: string, action: string, before: unknown, after: unknown, detail?: Record<string, unknown>) => plan.log({ table, rowId, action, before, after, suggestionId: ctx.suggestionId, reason: ctx.reason, ...(detail ? { detail } : {}) });
  const hide = (table: 'journey' | 'media' | 'service_record', id: string) => plan.statement(`UPDATE fh.${table} SET hidden_at = $2, hidden_by = $3, updated_at = $2 WHERE id = $1`, [id, ctx.at, ctx.accountId], 1);

  if (op.op === 'journey-edit' || op.op === 'journey-leave' || op.op === 'journey-remove') {
    const stored = await journeyOn(q, personId, op.id);
    if (!stored) return op.op === 'journey-edit' ? gone('journey') : nothing;
    if (op.op === 'journey-remove') {
      // hidden, not deleted: an import keeps it hidden, and an administrator can show it again
      hide('journey', op.id);
      log('journey', op.id, 'hidden', null, null, { title: stored.record.title, from: stored.record.from, to: stored.record.to });
      return done('journeys');
    }
    if (op.op === 'journey-leave') {
      const record = { ...stored.record, people: stored.record.people.filter((p) => p.id !== personId) };
      if (!record.people.length) invalid('Nobody else is on this journey: remove it (journey-remove).');
      await planJourney(q, plan, record, { before: stored, suggestionId: ctx.suggestionId, reason: ctx.reason });
      plan.statement(KEEP_JOURNEY, [op.id], 1);
      return done('journeys');
    }
    checkWas(ctx, op.was, journeyValue(stored.record, (id) => snap.index.pos.has(id)));
    const { record, hints } = editedJourney(snap, stored.record, op.journey, personId);
    for (const n of ctx.sources.numbers) if (!record.src.includes(n)) record.src.push(n);
    if (canonical(journeyValue(record)) === canonical(journeyValue(stored.record))) return nothing;
    await planJourney(q, plan, record, { hints, before: stored, suggestionId: ctx.suggestionId, reason: ctx.reason });
    plan.statement(KEEP_JOURNEY, [op.id], 1);
    return done('journeys');
  }

  if (op.op === 'picture-add') {
    if (!op.mediaId) return refuse(404, 'not_found', PICTURE_GONE);
    await planKeepPicture(q, plan, op.mediaId, { at: ctx.at, suggestionId: ctx.suggestionId, reason: ctx.reason, about: { personId } });
    if (op.asPortrait) {
      // one portrait a person: every other picture of theirs stops being it
      const count = Number((await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.media_person WHERE person_id = $1', [personId]))[0]?.n ?? 0);
      plan.statement('UPDATE fh.media_person SET is_profile_picture = (media_id = $2) WHERE person_id = $1', [personId, op.mediaId], count);
      log('media_person', `${op.mediaId}|${personId}`, 'portrait', null, { portrait: [op.mediaId] });
    }
    return done('pictures', [op.mediaId]);
  }

  if (op.op === 'picture-untag' || op.op === 'picture-edit' || op.op === 'picture-remove') {
    const p = await pictureOn(q, personId, op.mediaId);
    if (!p) return op.op === 'picture-edit' ? gone('picture') : nothing;
    if (op.op === 'picture-untag') {
      // the row stays, unlisted and marked with who took it off, so that an import does not tag them again
      const next: Row = { ...p.tag, is_profile_picture: false, position: -1, person_position: -1, region_x: null, region_y: null, region_w: null, region_h: null, label: null, tag_order: null, tagged_by: ctx.accountId };
      plan.update(TAG_SPEC, next);
      log('media_person', `${op.mediaId}~${personId}`, 'delete', p.tag, next);
      return done('pictures');
    }
    if (op.op === 'picture-remove') {
      hide('media', op.mediaId);
      log('media', op.mediaId, 'hidden', null, null, { caption: str(p.media.caption) });
      return done('pictures');
    }
    const before = pictureValue(p.media);
    checkWas(ctx, op.was, before);
    const set: Row = {};
    if (op.picture.caption !== undefined && op.picture.caption !== before.caption) set.caption = op.picture.caption;
    if (op.picture.date !== undefined && op.picture.date !== before.date) Object.assign(set, { taken_date: op.picture.date, year: op.picture.date, taken_year: yearIn(op.picture.date) });
    if (op.picture.place !== undefined) {
      const place = await placeRow(q, plan, op.picture.place);
      if (place.text !== before.place) Object.assign(set, { place_id: place.id, place_text: place.text });
    }
    const cols = Object.keys(set);
    if (!cols.length) return nothing;
    // a picture of the research's whose words are changed here keeps them through an import
    if (p.media.origin === 'import') set.origin = 'site';
    const all = Object.keys(set);
    plan.statement(`UPDATE fh.media SET ${all.map((c, i) => `${c} = $${i + 4}`).join(', ')}, updated_at = $2, updated_by = $3 WHERE id = $1`, [op.mediaId, ctx.at, ctx.accountId, ...all.map((c) => set[c])], 1);
    log('media', op.mediaId, 'update', before, pictureValue({ ...p.media, ...set }));
    return done('pictures');
  }

  // the import leaves a record changed or removed here, and its battles, alone
  const keep = () => plan.statement("UPDATE fh.service_record SET origin = 'site' WHERE id = $1", [op.id], 1);
  if (op.op === 'battle-edit' || op.op === 'battle-remove') {
    const b = await battleOn(q, personId, op.id, op.battleId);
    if (!b) return op.op === 'battle-edit' ? gone('battle') : nothing;
    const rowId = `${op.id}~${op.battleId}`;
    const detail = { type: 'service-battle' };
    if (op.op === 'battle-remove') {
      planDeleteFact(plan, FACTS['service-battle'], { service_record_id: op.id, battle_id: op.battleId });
      keep();
      log('service_battle', rowId, 'delete', { ...b.link, name: b.label }, null, detail);
      return done('service');
    }
    checkWas(ctx, op.was, b.value);
    const changed = (Object.keys(op.battle) as (keyof BattleWords)[]).filter((k) => canonical(op.battle[k] ?? null) !== canonical(b.value[k] ?? null));
    if (!changed.length) return nothing;
    const part = changed.filter((k) => !(BATTLE_OWN as readonly string[]).includes(k));
    if (part.length) {
      // checked as any record's words are; only what changed is taken from what was read
      const read = factOrInvalid(() => readFact('service-battle', { service: op.id, battle: op.battleId, ...Object.fromEntries(part.map((k) => [k, op.battle[k]]).filter(([, v]) => v !== null)) }, { hasPerson: () => true, hasSource: () => false }));
      const next: Row = {};
      for (const k of part) next[k] = read.row[k] ?? null;
      plan.statement(`UPDATE fh.service_battle SET ${part.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE service_record_id = $1 AND battle_id = $2`, [op.id, op.battleId, ...part.map((k) => next[k])], 1);
      log('service_battle', rowId, 'update', b.link, { ...b.link, ...next }, detail);
    }
    if (part.length < changed.length) {
      const set: Row = {};
      if (changed.includes('name')) set.name = op.battle.name;
      if (changed.includes('kind')) set.kind = op.battle.kind;
      if (changed.includes('date')) Object.assign(set, { from_date_text: op.battle.date, from_year: yearIn(op.battle.date ?? undefined), from_qualifier: op.battle.date ? parseDate(op.battle.date).qualifier : null });
      if (changed.includes('place')) {
        const place = await placeRow(q, plan, op.battle.place);
        Object.assign(set, { place_id: place.id, place_text: place.text });
      }
      const cols = Object.keys(set);
      // the battle is the family's from now on: neither the seed nor the import writes over it
      plan.statement(`UPDATE fh.battle SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, origin = 'site', import_hash = NULL WHERE id = $1`, [op.battleId, ...cols.map((c) => set[c])], 1);
      log('battle', op.battleId, 'update', b.battle, { ...b.battle, ...set }, { type: 'battle' });
    }
    keep();
    return done('service');
  }

  const s = await serviceOn(q, personId, op.id);
  if (!s) return op.op === 'service-edit' ? gone('service record') : nothing;
  if (op.op === 'service-remove') {
    hide('service_record', op.id);
    keep();
    log('service_record', op.id, 'hidden', null, null, { type: 'service', label: s.label });
    return done('service');
  }
  checkWas(ctx, op.was, s.value);
  const changed = (Object.keys(op.service) as (keyof ServiceWords)[]).filter((k) => canonical(op.service[k] ?? null) !== canonical(s.value[k] ?? null));
  if (!changed.length) return nothing;
  const row = s.stored.row;
  const conflict = changed.includes('conflict') ? (op.service.conflict as string) : ((row.conflict_id as string | null) ?? 'unknown');
  if (changed.includes('conflict') && !(await q.query('SELECT 1 FROM fh.conflict WHERE id = $1', [conflict])).length) invalid('That war or period of service is not in the record.');
  // a side belongs to its war: a new war without a side named leaves none
  const side = changed.includes('side') ? (op.service.side ?? null) : changed.includes('conflict') ? null : (row.side_id as string | null);
  const sideRow = side ? (await q.query<Row>('SELECT name FROM fh.conflict_side WHERE id = $1 AND conflict_id = $2', [side, conflict]))[0] : undefined;
  if (side && !sideRow && (changed.includes('side') || changed.includes('conflict'))) invalid('That side is not one of the sides of that war.');
  const orgId = await organizationIndex(q);
  // the words are checked as any record's are; only the columns they name are taken from what was read
  const READ: Partial<Record<keyof ServiceWords, string>> = { unit: 'unit', rank: 'rank', from: 'from', to: 'to', endedAs: 'ended_as', ended: 'ended', fate: 'fate', grade: 'grade', organization: 'organization' };
  const read = factOrInvalid(() => readFact('service', { person: personId, conflict, ...Object.fromEntries(changed.flatMap((k) => (READ[k] && op.service[k] !== null ? [[READ[k], op.service[k]]] : []))) }, { hasPerson: () => true, hasSource: () => false, orgId }, { id: op.id }));
  const COLUMNS: Record<keyof ServiceWords, string[]> = { conflict: [], side: [], unit: ['unit'], organization: ['organization_id'], rank: ['rank'], from: ['from_text', 'from_year', 'from_qualifier'], to: ['to_text', 'to_year', 'to_qualifier'], endedAs: ['ended_as'], ended: ['ended_text'], fate: ['fate'], grade: ['grade'] };
  const next: Row = { ...row };
  for (const k of changed) for (const c of COLUMNS[k]) next[c] = op.service[k] === null ? null : (read.row[c] ?? null);
  if (next.grade === null) next.grade = row.grade;
  if (changed.includes('conflict') || changed.includes('side')) Object.assign(next, { conflict_id: conflict, side_id: side });
  // the unit's organisation follows its name: the one on record by that name, else none
  if (changed.includes('unit') && !changed.includes('organization')) next.organization_id = op.service.unit ? (orgId(op.service.unit) ?? null) : null;
  await planFact(q, plan, { spec: FACTS.service, row: next, src: [], places: new Map(), orgs: changed.includes('organization') ? read.orgs : new Map(), people: [personId], dropped: [] }, { origin: 'site', suggestionId: ctx.suggestionId, reason: ctx.reason, stored: s.stored });
  // the pages of service by war read the words kept beside the ids
  const beside: Row = {};
  if (changed.includes('conflict') || changed.includes('side')) beside.side = str(sideRow?.name);
  if (changed.includes('conflict')) {
    beside.side_group = null;
    beside.war_key = row.war_key === null ? null : (str((await q.query<Row>('SELECT war_key FROM fh.service_record WHERE conflict_id = $1 AND war_key IS NOT NULL ORDER BY position, id LIMIT 1', [conflict]))[0]?.war_key) ?? conflict);
  }
  const cols = Object.keys(beside);
  if (cols.length) plan.statement(`UPDATE fh.service_record SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [op.id, ...cols.map((c) => beside[c])], 1);
  keep();
  ctx.sources.numbers.filter((n) => !s.sources.includes(n)).forEach((n, i) => plan.insert(SERVICE_SOURCE_SPEC, { service_record_id: op.id, source_id: sourceIdOf(n), position: s.sources.length + i }));
  return done('service');
}

/** A record refused by db/facts.ts is a refusal of the change, in its own words. */
function factOrInvalid<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (e instanceof FactError) return invalid(e.message);
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// a picture added from the page
// ---------------------------------------------------------------------------------------------

export interface PreparedPicture {
  imageKey: string;
  avatarKey: string;
  width: number;
  height: number;
  crop: unknown;
  uploadId: string;
}

/**
 * Stores a prepared picture as waiting (`review = 'pending'`: the family cannot open it) and tags the
 * people in it. The change that was asked for approves it. Returns its id.
 */
export async function storeWaitingPicture(db: Db, people: readonly string[], picture: PreparedPicture, words: PictureWords & PictureOrigin, by: { accountId: string; origin: 'self' | 'admin'; nowMs: number; portrait: boolean }): Promise<string> {
  const id = `${by.origin === 'self' ? 'self' : 'site'}-${by.nowMs.toString(36)}${randomBytes(5).toString('hex')}`;
  const at = new Date(by.nowMs).toISOString();
  const place = words.place ? (typeof words.place === 'string' ? { name: words.place } : words.place) : null;
  const placeId = place ? placeIdOf(placeName(place.name)) : null;
  await db.tx(async (q) => {
    if (placeId && place && !(await q.query('SELECT 1 FROM fh.place WHERE id = $1', [placeId])).length) {
      await q.execute('INSERT INTO fh.place (id, name, normalised_name, country, region, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)', [placeId, placeName(place.name), normalisePlace(placeName(place.name)), place.cc ?? null, place.cc ? (place.rg ?? null) : null, at]);
    }
    await q.execute(
      `INSERT INTO fh.media (id, s3_key, avatar_s3_key, kind, caption, year, taken_date, taken_year, width, height, place_id, place_text, position, origin, contributed_by, review, avatar_crop, created_at, updated_at, updated_by, credit, page_url)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'pending', $15, $16, $16, $14, $17, $18)`,
      [id, picture.imageKey, picture.avatarKey, by.portrait ? 'portrait' : 'photo', words.caption ?? null, words.date ?? null, yearIn(words.date ?? undefined), picture.width, picture.height, placeId, place?.name ?? null, 100000 + (by.nowMs % 100000), by.origin, by.accountId, picture.crop, at, words.credit ?? null, words.page ?? null],
    );
    for (let i = 0; i < people.length; i++) await q.execute('INSERT INTO fh.media_person (media_id, person_id, is_profile_picture, position, person_position, created_at, updated_at) VALUES ($1, $2, false, $3, $4, $5, $5)', [id, people[i], i, 100000 + (by.nowMs % 100000), at]);
    await q.execute('DELETE FROM fh.attachment WHERE id = $1', [picture.uploadId]);
  });
  return id;
}

/** A waiting picture that will not be kept (turned down, withdrawn): its files and rows go. One already kept is left. */
export async function discardWaitingPicture(db: Db, blobs: BlobStore, mediaId: string): Promise<void> {
  const m = (await db.query<Row>("SELECT s3_key, avatar_s3_key FROM fh.media WHERE id = $1 AND review = 'pending'", [mediaId]))[0];
  if (!m) return;
  await blobs.remove(String(m.s3_key));
  if (m.avatar_s3_key) await blobs.remove(String(m.avatar_s3_key));
  await db.tx(async (q) => {
    await q.execute('DELETE FROM fh.media_person WHERE media_id = $1', [mediaId]);
    await q.execute('DELETE FROM fh.media WHERE id = $1', [mediaId]);
  });
}

// ---------------------------------------------------------------------------------------------
// what the profile answer says of these entries
// ---------------------------------------------------------------------------------------------

type Doing = { onChange: Outcome; alsoAdmin?: true };

export interface LifeFactsContext {
  personId: string;
  viewer: { sub: string; isAdmin: boolean };
  editable: boolean;
  /** What a change on this page does for the caller, when it does or does not wait for an administrator. */
  outcome: (critical: boolean) => Doing;
  /** The same for a change that is about others too: each of them is asked. */
  shared: (others: string[]) => Promise<Doing>;
  waiting: (key: string) => string[];
  documented: (sources: number[]) => boolean;
  /** An administrator has hidden the person's pictures. */
  hidePictures: boolean;
}

/** Journeys, pictures and service records of the person, each a fact with its ways of changing and removing it. */
export async function lifeFacts(q: Queryable, snap: Snapshot, ctx: LifeFactsContext): Promise<{ facts: FactView[]; journeys: DuplicateJourney[]; sources: number[] }> {
  const facts: FactView[] = [];
  const journeys: DuplicateJourney[] = [];
  const sources = new Set<number>();
  const { personId, editable } = ctx;
  const removal = (op: string, d: Doing, n?: number) => ({ op, ...d, ...(n ? { others: n } : {}) });
  const fact = (key: string, label: string, op: string, value: unknown, src: number[], origin: FactView['origin'], edit: Doing, removes: NonNullable<FactView['removes']>, o: { editable?: boolean; why?: string } = {}) => {
    const ok = o.editable ?? editable;
    facts.push({ key, label, op, value, editable: ok, removable: ok, ...edit, onRemove: removes[0].onChange, removes: ok ? removes : [], sources: src, origin, waiting: ctx.waiting(key), ...(o.why ? { why: o.why } : {}) });
    for (const n of src) sources.add(n);
  };

  const mine = snap.journeysOf.get(personId) ?? [];
  const records = mine.length ? await loadJourneyRecords(q, mine.map((j) => j.id)) : new Map<string, StoredJourney>();
  for (const j of mine) {
    const stored = records.get(j.id);
    if (!stored || stored.hidden) continue;
    const r = stored.record;
    const rest = r.people.map((p) => p.id).filter((id) => id !== personId);
    const critical = stored.origin !== 'site' || ctx.documented(r.src);
    const own = ctx.outcome(critical);
    const forAll = rest.length ? await ctx.shared(rest) : own;
    const value = { ...journeyValue(r, (id) => snap.index.pos.has(id)), travellers: r.people.map((p) => briefById(snap, p.id)).filter((b) => b !== null), companions: rest.filter((id) => snap.index.pos.has(id)).length };
    fact(`journey:${j.id}`, 'Journey', 'journey-edit', value, r.src.filter((n) => snap.sourceByN.has(n)), stored.origin === 'site' ? 'site' : 'research', forAll, rest.length ? [removal('journey-leave', own), removal('journey-remove', forAll, value.companions)] : [removal('journey-remove', own)]);
    journeys.push({ key: `journey:${j.id}`, kind: j.kind, from: r.from, to: r.to, year: j.depart.year ?? j.arrive.year, arriveYear: j.arrive.year, means: j.means, vessel: j.vessel, stops: r.stops.length });
  }

  if (!ctx.hidePictures) {
    const rows = await q.query<Row>(
      `SELECT m.id, m.s3_key, m.caption, m.year, m.taken_date, m.taken_year, m.place_text, m.origin, m.review, m.contributed_by, m.contribution_id, mp.is_profile_picture, mp.position
         FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id
        WHERE mp.person_id = $1 AND m.hidden_at IS NULL AND mp.position >= 0 ORDER BY mp.person_position, m.id`,
      [personId],
    );
    const company = rows.length ? await selectIn<Row>(q, 'SELECT media_id, person_id FROM fh.media_person', 'media_id', rows.map((m) => m.id), 'AND position >= 0') : [];
    for (const m of rows) {
      const waiting = m.review === 'pending';
      // a picture still waiting is its sender's and the administrators' to see
      if (waiting && !ctx.viewer.isAdmin && m.contributed_by !== ctx.viewer.sub) continue;
      if (!waiting && !snap.mediaById.has(String(m.id))) continue;
      const own = m.origin === 'self' && m.contributed_by === ctx.viewer.sub;
      const change = ctx.outcome(!own);
      const inIt = company.filter((c) => c.media_id === m.id && c.person_id !== personId && snap.index.pos.has(String(c.person_id))).length;
      const value = { mediaId: String(m.id), url: pictureUrlOf(m), ...pictureValue(m), year: m.taken_year === null ? null : Number(m.taken_year), isPortrait: m.is_profile_picture === true, others: inIt, ...(waiting ? { pending: true } : {}) };
      const locked = waiting && !ctx.viewer.isAdmin;
      fact(`picture:${String(m.id)}`, 'Picture', 'picture-edit', value, [], m.origin === 'import' ? 'research' : own ? 'own' : 'site', change, [removal('picture-untag', change), removal('picture-remove', ctx.outcome(true), inIt)], locked ? { editable: false, why: `It is waiting for an administrator. ${changeWaiting(m)}` } : {});
    }
  }

  for (const r of await q.query<{ id: string }>('SELECT id FROM fh.service_record WHERE person_id = $1 AND hidden_at IS NULL ORDER BY sequence NULLS LAST, from_year NULLS LAST, position, id', [personId])) {
    const s = await serviceOn(q, personId, r.id);
    if (!s) continue;
    const d = ctx.outcome(s.research || ctx.documented(s.sources));
    const shown = s.sources.filter((n) => snap.sourceByN.has(n));
    fact(`service:${r.id}`, 'Military service', 'service-edit', { ...s.value, label: s.label }, shown, s.research ? 'research' : 'site', d, [removal('service-remove', d)]);
    const fought = await q.query<Row>('SELECT sb.battle_id, sb.presence, sb.outcome, sb.note, sb.grade, b.name, b.kind, b.from_date_text, b.place_text FROM fh.service_battle sb JOIN fh.battle b ON b.id = sb.battle_id WHERE sb.service_record_id = $1 ORDER BY sb.position, sb.battle_id', [r.id]);
    for (const b of fought) {
      const battleId = String(b.battle_id);
      fact(`battle:${r.id}/${battleId}`, 'Battle', 'battle-edit', { ...battleValue(b, b), serviceId: r.id, battleId }, [], s.research ? 'research' : 'site', d, [removal('battle-remove', d)]);
    }
  }
  return { facts, journeys, sources: [...sources] };
}

/** The lines of a life as the duplicates are looked for in them. */
export const duplicateEntries = (life: { key?: string; type: 'home' | 'event' | 'work'; kind: string; title: string; organization: string; place: string; fromYear: number | null; toYear: number | null; date: string }[]): DuplicateEntry[] =>
  life.map((l) => ({ key: l.key as string, type: l.type, kind: l.kind, title: l.title, organization: l.organization, place: l.place, year: l.fromYear ?? yearIn(l.date), endYear: l.toYear }));

export interface DerivedFrom {
  value: unknown;
  editable: boolean;
  onChange: Outcome;
  alsoAdmin?: true;
  sources: number[];
  origin: FactView['origin'];
  waiting: string[];
  hidden?: true;
}

export interface DerivedInput {
  born: DerivedFrom;
  died: DerivedFrom;
  buried: DerivedFrom;
  connections: (DerivedFrom & { key: string; relation: string; kind: string; person: PersonBrief | null; start: { d: string | null; p: string | null } | null; end: { d: string | null; reason: string | null; p?: string } | null })[];
  life: { key?: string; type: string; kind: string; title: string; origin: string; fromYear: number | null; place: string; pending?: true }[];
  /** What a change of a child's own date and place of birth (on their page) does for the caller. */
  child: (childId: string) => Promise<{ editable: boolean; onChange: Outcome; alsoAdmin?: true }>;
}

/**
 * The entries a life shows that are not facts of their own: the birth, death and burial (from this page's
 * fields), a marriage and its end (from the partner link) and a child's birth (from the child's own field). `derivedFrom`
 * is the fact whose dialog changes it: on this page, except for a child's birth, where `opens` says whose
 * page and which fact and `derivedFrom` is the link to the child here. `also`: the lines of the life the
 * entry carries (the research's own words for the same event), folded as core/life.ts folds them.
 */
export async function derivedFacts(snap: Snapshot, o: DerivedInput): Promise<FactView[]> {
  const out: FactView[] = [];
  const add = (key: string, label: string, op: string, from: string, value: unknown, f: DerivedFrom, extra: Partial<FactView> = {}) =>
    out.push({ key, label, op, derivedFrom: from, value, editable: f.editable, removable: false, onChange: f.onChange, ...(f.alsoAdmin ? { alsoAdmin: true as const } : {}), sources: f.sources, origin: f.origin, waiting: f.waiting, ...extra });
  const lineOf = (kind: string, match: (l: DerivedInput['life'][number]) => boolean) => o.life.find((l) => l.type === 'event' && l.kind === kind && l.origin === 'research' && !l.pending && match(l));
  const also = (l: { key?: string } | undefined) => (l?.key ? { also: [l.key] } : {});
  for (const [name, label, field, f, kind] of [['birth', 'Birth', 'born', o.born, 'birth'], ['death', 'Death', 'died', o.died, 'death'], ['burial', 'Burial', 'buried', o.buried, '']] as const) {
    const v = (f.value ?? {}) as { d?: string; p?: string };
    if (f.hidden || (!v.d && !v.p)) continue;
    const year = yearIn(v.d);
    const line = kind ? lineOf(kind, (l) => f.origin === 'site' || (l.fromYear === year && (!l.place || !v.p || l.place === v.p))) : undefined;
    add(`derived:${name}`, label, 'fields', `field:${field}`, v, f, also(line));
  }
  for (const c of o.connections) {
    if (!c.person) continue;
    if (c.relation === 'child') {
      const i = snap.index.pos.get(c.person.id);
      const born = i === undefined ? undefined : snap.index.light[i].born;
      if (!born?.d || yearIn(born.d) === null) continue;
      const can = await o.child(c.person.id);
      add(`derived:child:${c.person.id}`, 'Child born', 'fields', c.key, { person: c.person, d: born.d, p: born.p ?? null }, { ...c, ...can, sources: [], waiting: [] }, { opens: { personId: c.person.id, key: 'field:born' } });
    } else if (c.relation === 'partner' && (c.start?.d || c.start?.p)) {
      const year = yearIn(c.start.d ?? undefined);
      const first = c.person.name.split(' ')[0];
      const line = lineOf('marriage', (l) => (year !== null && l.fromYear === year) || l.title.includes(first));
      add(`derived:marriage:${c.person.id}`, 'Marriage', 'connection-edit', c.key, { person: c.person, kind: c.kind, d: c.start.d, p: c.start.p, end: c.end }, c, also(line));
    }
    // a recorded end (a death is its own fact already)
    if (c.relation === 'partner' && c.end && (c.end.d || c.end.reason) && c.end.reason !== 'death') {
      const year = yearIn(c.end.d ?? undefined);
      const line = lineOf('other', (l) => year !== null && l.fromYear === year && /^(divorced|separated|annulled|marriage annulled)\b/i.test(l.title.trim()));
      add(`derived:marriage-end:${c.person.id}`, c.kind === 'partnership' ? 'Partnership ended' : 'Marriage ended', 'connection-edit', c.key, { person: c.person, kind: c.kind, d: c.end.d, p: c.end.p ?? null, reason: c.end.reason }, c, also(line));
    }
  }
  return out;
}
