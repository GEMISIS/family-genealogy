/**
 * A member's own story: where they have lived, dated events of their life, their profile picture
 * and other photographs of themselves and their family. All of it is about the member's own person
 * (entries about anyone else go through the ordinary suggestion flow, with sources).
 *
 * An account that waits for an administrator to say who it is (`user.waiting`, which the router sets) has a provisional
 * person of its own (core/waiting.ts), and everything here works on that one: what it adds always waits, is in no queue
 * and no log, makes no town a place of the record, and nobody else can be named in its pictures.
 *
 * Storage: residences and events are `fh.event` rows on the member's person, pictures are
 * `fh.media` rows linked through `fh.media_person` (the profile picture with `is_profile_picture`),
 * all with `origin = 'self'` and the contributing account.
 *
 * What a member adds here by hand is about their own page and shows to the family at once (core/hand.ts), whether or
 * not an administrator has confirmed who they are: each entry is part of a contribution they have decided themselves,
 * by which it is found again should it turn out to be somebody else's page (core/waiting.ts `takeBack`).
 * Where the site is set to have administrators approve first (`mode`), and for an account that waits to be linked, a new
 * entry is `review = 'pending'`: the member and the administrators see it at once, the rest of the family once an
 * administrator has approved it, and everything a member adds while their contribution is waiting is ONE item of the
 * administrators' queue, approved in one action. Each entry can still be hidden or removed later.
 *
 * Changing one afterwards. An entry that waits, or was declined, is sent again: the changed one takes
 * its place under a new id, so an administrator who has the earlier one on screen cannot approve words
 * they have not seen (`decide` names the ids it approves). An entry the family sees already is part of
 * the page, and is changed and removed as everything on the page is: through the profile editor
 * (core/profile-changes.ts `submit`) and, for the people in a picture, the tag rules (core/tags.ts),
 * so that what applies at once and what waits is decided in one place.
 *
 * Privacy: no street addresses. Places are towns; a place that reads like a street address is
 * refused. An uploaded picture is never served as it came: the image function re-encodes it and
 * drops all metadata (core/images.ts), and the original is deleted.
 */
import { randomBytes } from 'node:crypto';
import { hiddenFieldsOf, lineShown } from '../db/hidden';
import { normalisePlace, placeIdOf, placeName, yearIn } from '../db/records';
import { planLifeEvent } from '../db/life-writer';
import { Plan, bumpTreeVersion } from '../db/sync';
import type { Db, Queryable, Row } from '../db/types';
import { insertRows } from '../db/types';
import type { BlobStore, Crop, ImageProcessor, KV } from '../ports';
import { ImageError } from '../ports';
import { writeAudit } from './audit';
import { GONE_MEMBER, personOrTypedName } from './author-name';
import { iso } from './profile';
import { approversOf } from './profile-approvals';
import type { ProfileEditService } from './profile-changes';
import { waitingPicturesOf } from './story-pictures';
import { OWN_CHANGES_PER_DAY } from './profile-changes';
import { OWN_PAGE_ONLY, actorOf, holdersAmong, isConfirmed } from './hand';
import { allowToday } from './rate';
import type { TreeService } from './snapshot';
import { squareIn } from './square';
import type { TagService } from './tags';
import type { SessionUser } from './types';
import { asText, isId, isPlainObject } from './validate';
import { placeWritten } from './washington';
import { WAITING_LIMITS, holdPlace, isProvisional, notProvisional, placeOfAccount } from './waiting';

export class StoryError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'StoryError';
  }
}

const refuse = (status: number, code: string, message: string): never => {
  throw new StoryError(status, code, message);
};

export const STORY_EVENT_KINDS = ['residence', 'birth', 'baptism', 'work', 'military', 'migration', 'marriage', 'other'] as const;
export const MAX_STORY_EVENTS = 200;
export const MAX_STORY_PICTURES = 100;
/** Picture uploads the image function can decode. HEIC is not among them (core/images.ts says why). */
const PICTURE_TYPES = new Set(['image/jpeg', 'image/png', 'image/tiff']);

export interface StoryEvent {
  id: string;
  kind: string;
  /** The date as written ("about 1998", "3 May 2001"). */
  date: string;
  year: number | null;
  /** The last year of a stay (residences). */
  endYear: number | null;
  /** The town, as written. */
  place: string;
  text: string;
  /** `pending`: seen by you and the administrators only, until an administrator approves it. */
  review: 'pending' | 'approved';
  /** What became of the contribution it was sent with: `pending` (waiting), `approved`, `declined` (change it to send it again). */
  status: 'pending' | 'approved' | 'declined';
  /** Present (true) while a change the member asked for to an entry the family sees waits to be agreed to: until then it stays as it is. */
  waiting?: true;
  /** Present (true) only in the administrators' queue, on an entry an administrator has hidden. */
  hidden?: boolean;
}

export interface StoryPicture {
  id: string;
  /** Where the picture and its square portrait crop are fetched (for the member and admins before approval too). */
  url: string;
  avatarUrl: string;
  width: number | null;
  height: number | null;
  caption: string;
  takenDate: string;
  takenYear: number | null;
  place: string;
  /** Who is in it (ids from the tree; the member is always one of them). */
  people: string[];
  profile: boolean;
  crop: Crop | null;
  review: 'pending' | 'approved';
  status: 'pending' | 'approved' | 'declined';
  /** Present (true) while a change the member asked for to an entry the family sees waits to be agreed to: until then it stays as it is. */
  waiting?: true;
  /** Present (true) only in the administrators' queue, on an entry an administrator has hidden. */
  hidden?: boolean;
}

export interface Story {
  personId: string;
  events: StoryEvent[];
  pictures: StoryPicture[];
  /** What an administrator has said, or is asked, of something that is still here. Null: nothing (what a member decides themselves is nobody's approval). */
  contribution: { id: string; status: string; note: string } | null;
  mode: 'approve-first' | 'publish-then-review';
}

export interface StoryService {
  get(user: SessionUser): Promise<Story>;
  addEvent(user: SessionUser, body: unknown): Promise<StoryEvent>;
  /** `waiting`: the change waits for an administrator. An entry that was not approved yet comes back under a new id. */
  updateEvent(user: SessionUser, id: string, body: unknown): Promise<{ event: StoryEvent; waiting: boolean }>;
  /** `waiting`: it stays until an administrator agrees. */
  removeEvent(user: SessionUser, id: string): Promise<{ waiting: boolean }>;
  /** Body: `{uploadId, takenDate?, place?, caption?, people?, profile?, crop?}`. The upload is re-encoded, then deleted. */
  addPicture(user: SessionUser, body: unknown): Promise<StoryPicture>;
  /** `waiting`: the change, or a part of it, waits for an administrator. A picture that was not approved yet comes back under a new id. */
  updatePicture(user: SessionUser, id: string, body: unknown): Promise<{ picture: StoryPicture; waiting: boolean }>;
  removePicture(user: SessionUser, id: string): Promise<{ waiting: boolean }>;
  /** A link to a self-contributed picture: for its contributor and administrators always, for everyone once approved. */
  pictureUrl(user: SessionUser, id: string, avatar: boolean): Promise<string | null | 'forbidden'>;
  // administrators
  queue(status: string): Promise<Record<string, unknown>[]>;
  decide(admin: SessionUser, id: string, body: unknown): Promise<Record<string, unknown>>;
}

/** True for text that reads like a street address rather than a town. */
export function looksLikeStreetAddress(place: string): boolean {
  return /^\s*\d+[a-z]?[\s,]+\S/i.test(place) || /\b\d+\s+(\S+\s+){0,3}(street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|drive|dr\.?|court|ct\.?|boulevard|blvd\.?|terrace|close|crescent|strasse|straße|rue|via)\b/i.test(place) || /\b(apt\.?|apartment|unit|flat|suite|p\.?\s?o\.?\s?box)\s*#?\s*\d+/i.test(place);
}

const newId = (nowMs: number, prefix: string) => `${prefix}${nowMs.toString(36)}${randomBytes(5).toString('hex')}`;

type Refuse = (status: number, code: string, message: string) => never;

/** The sender's own upload of a picture, not used yet and arrived whole. */
export async function findPictureUpload(deps: { db: Db; blobs: BlobStore }, accountId: string, uploadId: unknown, refuse: Refuse): Promise<Row> {
  const upload = (await deps.db.query<Row>("SELECT * FROM fh.attachment WHERE id = $1 AND uploaded_by = $2 AND status = 'new'", [uploadId, accountId]))[0];
  if (!upload) return refuse(400, 'invalid_upload', 'That upload could not be found. Choose the picture again.');
  if (!PICTURE_TYPES.has(String(upload.content_type))) return refuse(400, 'invalid_upload', 'A picture must be a JPEG or PNG file. Photos saved as HEIC (the iPhone default) cannot be read here: choose JPEG or PNG.');
  const stored = await deps.blobs.head(String(upload.s3_key));
  if (!stored || stored.size !== Number(upload.bytes)) return refuse(400, 'invalid_upload', 'The picture did not finish uploading. Choose it again.');
  return upload;
}

/**
 * Re-encoded before anything else happens to it: decoded, upright, all metadata dropped, no larger than it
 * needs to be. The uploaded original is deleted by the same step, and so is anything that turns out not to
 * be a picture. `photosOnly`: a JPEG or a PNG by its first bytes, or it is not opened (somebody nobody has vouched for).
 */
export async function preparePicture(deps: { db: Db; images: ImageProcessor }, upload: Row, crop: Crop | undefined, refuse: Refuse, photosOnly = false): Promise<{ imageKey: string; avatarKey: string; width: number; height: number; crop: Crop }> {
  const name = randomBytes(12).toString('hex');
  const imageKey = `media/${name}.jpg`;
  const avatarKey = `media/${name}a.jpg`;
  try {
    const result = await deps.images.process({ sourceKey: String(upload.s3_key), imageKey, avatarKey, crop, ...(photosOnly ? { photosOnly } : {}) });
    return { imageKey, avatarKey, width: result.width, height: result.height, crop: result.crop };
  } catch (e) {
    if (!(e instanceof ImageError)) throw e;
    await deps.db.execute('DELETE FROM fh.attachment WHERE id = $1', [upload.id]);
    return e.code === 'too_large' ? refuse(413, 'too_large', 'That picture is too large to read. Choose a smaller one.') : refuse(400, 'not_an_image', 'That file could not be read as a picture. Choose a JPEG or PNG file (photos saved as HEIC cannot be read here).');
  }
}

export function createStoryService(deps: { db: Db; tree: TreeService; blobs: BlobStore; images?: ImageProcessor; edits: Pick<ProfileEditService, 'submit'>; tags: Pick<TagService, 'view' | 'change'>; mode: 'approve-first' | 'publish-then-review'; kv: KV; notify?: (notice: { type: string; accountId: string; personId?: string; refId?: string }) => Promise<void>; resolved?: (refId: string) => Promise<void>; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): StoryService {
  const { db, tree, blobs, now, mode } = deps;
  const nowIso = () => new Date(now()).toISOString();
  /** Whether what this member writes is shown at once. */
  const reviewFor = (user: SessionUser): 'pending' | 'approved' => (user.waiting || mode === 'approve-first' ? 'pending' : 'approved');

  /** A picture that names somebody else with an account waits for them or an administrator, and for somebody nobody has confirmed one that names anybody else does (core/hand.ts). */
  async function namesAnother(q: Queryable, user: SessionUser, people: readonly string[]): Promise<boolean> {
    const others = people.filter((p) => p !== me(user));
    return !user.isAdmin && others.length > 0 && (!isConfirmed(user) || (await holdersAmong(q, user, others)).length > 0);
  }
  /**
   * What an administrator declined is sent again once something it says is different: where members' changes show at
   * once, sending it as it was, or only choosing it as the portrait, would show what they said no to.
   */
  const stillTheSame = (old: Row, changed: boolean): boolean => mode !== 'approve-first' && old.contribution_status === 'declined' && !changed;

  const me = (user: SessionUser): string => (user.waiting ? placeOfAccount(user.sub) : user.personId && user.settled !== false ? user.personId : refuse(403, 'identity_required', 'Settle who you are in the tree first.'));

  /**
   * First in every transaction that writes. For an account that waits: its provisional person is there, and nobody has
   * linked the account since the request came in.
   */
  async function hold(q: Queryable, user: SessionUser): Promise<void> {
    if (user.waiting && !(await holdPlace(q, user.sub, nowIso()))) refuse(409, 'decided_meanwhile', 'An administrator has just decided who you are here. Open this page again, and carry on from there.');
  }
  /** Carries out what a member adds, changes or takes away. */
  async function carryOut(q: Queryable, plan: Plan, user: SessionUser, bumpTree: boolean): Promise<void> {
    if (user.waiting) plan.unlogged();
    await plan.applyIn(q, { actor: actorOf(user), nowMs: now(), bumpTree });
  }
  /** What is seen by nobody but its author and the administrators changes nothing that is held in memory. */
  const seenAnew = (user: SessionUser): void => {
    if (!user.waiting) tree.invalidate();
  };
  const FULL = 'That is as much as you can add until an administrator has confirmed who you are. Everything you have added is kept, and you can add more after that.';

  function placeOf(v: unknown, user: SessionUser): { text: string | null; id: string | null; name: string } {
    if (v === undefined || v === null || v === '') return { text: null, id: null, name: '' };
    const given = asText(v, { max: 120, noAngles: true });
    if (given === null) return refuse(400, 'invalid_input', 'The place must be plain text of at most 120 characters.');
    const text = placeWritten(given);
    // town level: no street addresses, for the living above all
    if (looksLikeStreetAddress(text)) return refuse(400, 'street_address', 'Give the town or village, not a street address. Street addresses are not kept.');
    const name = placeName(text);
    // (a town of somebody who waits becomes a place of the record once they are linked: core/waiting.ts `settleOn`)
    return { text, id: user.waiting ? null : placeIdOf(name), name };
  }
  /** The shared place row for a town, made when it is new (no country, no coordinates: nothing is guessed). */
  async function ensurePlace(q: Queryable, place: { id: string | null; name: string }, by: string): Promise<void> {
    if (!place.id || (await q.query('SELECT 1 FROM fh.place WHERE id = $1', [place.id])).length) return;
    await q.execute('INSERT INTO fh.place (id, name, normalised_name, created_at, updated_at, updated_by) VALUES ($1, $2, $3, $4, $4, $5)', [place.id, place.name, normalisePlace(place.name), nowIso(), by]);
  }

  /** The member's contribution that is waiting, made when this is the first entry since the last decision. */
  async function contributionFor(q: Queryable, user: SessionUser, personId: string, review: 'pending' | 'approved'): Promise<{ id: string; fresh: boolean }> {
    if (review === 'approved') {
      // shown at once: decided by the member, and in nobody's queue
      const id = newId(now(), 'k');
      await q.execute("INSERT INTO fh.contribution (id, account_id, person_id, status, decided_at, decided_by, created_at, updated_at) VALUES ($1, $2, $3, 'approved', $4, $2, $4, $4)", [id, user.sub, personId, nowIso()]);
      return { id, fresh: false };
    }
    // (an account since linked to someone else starts one about that person)
    const open = await q.query<{ id: string }>("SELECT id FROM fh.contribution WHERE account_id = $1 AND person_id = $2 AND status = 'pending' ORDER BY created_at LIMIT 1", [user.sub, personId]);
    // written to, so that an administrator deciding it at this moment and this entry do not pass each other
    if (open.length && (await q.execute("UPDATE fh.contribution SET updated_at = $2 WHERE id = $1 AND status = 'pending'", [open[0].id, nowIso()]))) return { id: open[0].id, fresh: false };
    const id = newId(now(), 'k');
    await q.execute("INSERT INTO fh.contribution (id, account_id, person_id, status, created_at, updated_at) VALUES ($1, $2, $3, 'pending', $4, $4)", [id, user.sub, personId, nowIso()]);
    return { id, fresh: true };
  }
  const told = async (user: SessionUser, personId: string, c: { id: string; fresh: boolean }) => {
    if (c.fresh && !user.waiting) await deps.notify?.({ type: 'contribution', accountId: user.sub, personId, refId: c.id });
  };

  function eventFields(body: Record<string, unknown>, partial: boolean): Row {
    const out: Row = {};
    if (body.kind !== undefined || !partial) {
      if (typeof body.kind !== 'string' || !(STORY_EVENT_KINDS as readonly string[]).includes(body.kind)) return refuse(400, 'invalid_input', `kind must be one of ${STORY_EVENT_KINDS.join(', ')}.`);
      out.kind = body.kind;
    }
    if (body.date !== undefined) {
      const date = body.date === null || body.date === '' ? null : asText(body.date, { max: 80, noAngles: true });
      if (date === null && body.date) return refuse(400, 'invalid_input', 'The date must be plain text of at most 80 characters ("about 1998" is fine).');
      out.date_text = date;
      out.year = yearIn(date);
    }
    const year = (v: unknown, what: string): number | null => {
      if (v === null || v === '') return null;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1850 || v > new Date(now()).getUTCFullYear()) return refuse(400, 'invalid_input', `${what} must be a year.`);
      return v;
    };
    if (body.fromYear !== undefined) out.year = year(body.fromYear, 'fromYear');
    if (body.toYear !== undefined) out.end_year = year(body.toYear, 'toYear');
    if (typeof out.year === 'number' && typeof out.end_year === 'number' && out.end_year < out.year) return refuse(400, 'invalid_input', 'The last year cannot be before the first.');
    if (body.text !== undefined) {
      const t = body.text === null || body.text === '' ? null : asText(body.text, { max: 600, noAngles: true });
      if (t === null && body.text) return refuse(400, 'invalid_input', 'The sentence can be at most 600 characters of plain text.');
      out.text = t;
    }
    return out;
  }

  const statusOf = (r: Row): 'pending' | 'approved' | 'declined' => (r.contribution_status === 'declined' ? 'declined' : r.contribution_status === 'approved' || r.review === 'approved' ? 'approved' : 'pending');
  const eventView = (r: Row): StoryEvent => ({ id: String(r.id), kind: String(r.kind), date: typeof r.date_text === 'string' ? r.date_text : '', year: r.year === null ? null : Number(r.year), endYear: r.end_year === null ? null : Number(r.end_year), place: typeof r.place_text === 'string' ? r.place_text : '', text: typeof r.text === 'string' ? r.text : '', review: r.review === 'pending' ? 'pending' : 'approved', status: statusOf(r), ...(r.hidden_at ? { hidden: true } : {}) });
  const pictureView = (r: Row, people: Row[]): StoryPicture => ({
    id: String(r.id),
    url: `/api/story/pictures/${r.id}/file`,
    avatarUrl: `/api/story/pictures/${r.id}/file?avatar=1`,
    width: r.width === null ? null : Number(r.width),
    height: r.height === null ? null : Number(r.height),
    caption: typeof r.caption === 'string' ? r.caption : '',
    takenDate: typeof r.taken_date === 'string' ? r.taken_date : '',
    takenYear: r.taken_year === null ? null : Number(r.taken_year),
    place: typeof r.place_text === 'string' ? r.place_text : '',
    people: people.filter((p) => p.media_id === r.id).sort((a, b) => Number(a.position) - Number(b.position)).map((p) => String(p.person_id)),
    profile: people.some((p) => p.media_id === r.id && p.is_profile_picture === true),
    crop: isPlainObject(r.avatar_crop) ? (r.avatar_crop as unknown as Crop) : null,
    review: r.review === 'pending' ? 'pending' : 'approved',
    status: statusOf(r),
    ...(r.hidden_at ? { hidden: true } : {}),
  });
  // about the member's own person as they are linked now: an account linked to someone else since has nothing to say on the first person's page
  const ownEvent = async (q: Queryable, user: SessionUser, id: string): Promise<Row> => (await q.query<Row>("SELECT x.*, (SELECT c.status FROM fh.contribution c WHERE c.id = x.contribution_id) AS contribution_status FROM fh.event x WHERE id = $1 AND origin = 'self' AND contributed_by = $2 AND person_id = $3 AND hidden_at IS NULL", [id, user.sub, me(user)]))[0] ?? refuse(404, 'not_found', 'No such entry of yours.');
  /** A picture sent from My story. One added on a page or with a story is under review with that, or part of that page: it is not changed from here. */
  const ownPicture = async (q: Queryable, user: SessionUser, id: string): Promise<Row> => {
    const row = (await q.query<Row>("SELECT x.*, c.status AS contribution_status, c.person_id AS contribution_person FROM fh.media x LEFT JOIN fh.contribution c ON c.id = x.contribution_id WHERE x.id = $1 AND x.origin = 'self' AND x.contributed_by = $2 AND x.hidden_at IS NULL", [id, user.sub]))[0];
    if (row && row.contribution_id === null) {
      return row.review === 'pending' ? refuse(409, 'waiting', 'This picture is waiting for an administrator with what it was sent with. Withdraw that under “My suggestions”, then send it again.') : refuse(409, 'change_on_page', 'This picture was not added from My story. Change it on the page it was added to.');
    }
    return row && row.contribution_person === me(user) ? row : refuse(404, 'not_found', 'No such picture of yours.');
  };
  // a row kept only to say someone was taken off a picture (position -1) is not someone in it
  const peopleOf = (q: Queryable, ids: string[]) => (ids.length ? q.query<Row>(`SELECT media_id, person_id, is_profile_picture, position FROM fh.media_person WHERE (position >= 0 OR is_profile_picture) AND media_id IN (${ids.map((_x, i) => `$${i + 1}`).join(', ')})`, ids) : Promise.resolve([]));

  /** The entries a waiting change of the member's (to the page, or to who is in a picture) is about. */
  async function waitingChanges(user: SessionUser): Promise<Set<string>> {
    const rows = await db.query<{ proposed: unknown }>("SELECT proposed FROM fh.suggestion WHERE author_id = $1 AND status = 'pending' AND kind IN ('profile', 'tag') AND hidden_at IS NULL LIMIT 500", [user.sub]);
    const about = rows.flatMap(({ proposed: p }) => {
      const op = isPlainObject(p) ? (isPlainObject(p.change) && isPlainObject(p.change.op) ? p.change.op : isPlainObject(p.tag) ? p.tag : {}) : {};
      return [op.id, op.mediaId];
    });
    return new Set(about.filter((x): x is string => typeof x === 'string'));
  }
  const waits = async (user: SessionUser, id: string) => ((await waitingChanges(user)).has(id) ? { waiting: true as const } : {});
  const eventNow = async (user: SessionUser, id: string): Promise<StoryEvent> => ({ ...eventView(await ownEvent(db, user, id)), ...(await waits(user, id)) });
  const pictureNow = async (user: SessionUser, id: string): Promise<StoryPicture> => ({ ...pictureView(await ownPicture(db, user, id), (await peopleOf(db, [id])).filter((p) => !user.waiting || p.person_id === me(user))), ...(await waits(user, id)) });

  /** One change to what the family sees, by the page's own rules. True: it waits. A refusal of the editor's is one of this service's. */
  async function onPage(run: () => Promise<{ applied: boolean }>): Promise<boolean> {
    try {
      return !(await run()).applied;
    } catch (e) {
      const x = e as { status?: unknown; code?: unknown; message?: string };
      if (!(e instanceof StoryError) && typeof x?.status === 'number' && typeof x.code === 'string') return refuse(x.status, x.code, x.message ?? '');
      throw e;
    }
  }
  const DECIDED_MEANWHILE = 'An administrator has just decided this. Look at it again before you change it.';
  /** The editor asks why something is removed. */
  const NOT_WANTED = 'Its sender asked for this from My story.';
  const said = (v: unknown): string => (typeof v === 'string' ? v : '');

  /** An approved entry changed: the whole line of the page, as the page's editor sends it. */
  async function changeEvent(user: SessionUser, old: Row, fields: Row): Promise<boolean> {
    const next: Row = { ...old, ...fields };
    if (!['kind', 'date_text', 'year', 'end_year', 'place_text', 'text'].some((k) => (next[k] ?? null) !== (old[k] ?? null))) return false;
    const home = old.kind === 'residence';
    if (home !== (next.kind === 'residence')) return refuse(400, 'invalid_input', 'A home stays a home, and an event an event. Delete this one and add the other.');
    if (home && !next.place_text) return refuse(400, 'invalid_input', 'Say where: the town or village.');
    if (!home && !next.text && !next.place_text) return refuse(400, 'invalid_input', 'Say what happened, in a sentence.');
    const text = said(next.text);
    const date = said(next.date_text) || (!home && next.year !== null ? String(next.year) : '');
    const item = home
      ? { type: 'home', place: next.place_text, fromYear: next.year, toYear: next.end_year, date, text }
      : { type: 'event', kind: next.kind, title: text.slice(0, 200), ...(text.length > 200 ? { text } : {}), date, toYear: next.end_year, place: next.place_text };
    const was = { kind: old.kind, date: said(old.date_text), fromYear: old.year, toYear: old.end_year, place: said(old.place_text), text: said(old.text) };
    // what a member says here of their own life, they know themselves
    return onPage(() => deps.edits.submit(user, me(user), { op: { op: 'life-edit', id: old.id, item, was }, ...(home || date ? { sources: [{ kind: 'self' }] } : {}) }));
  }

  /** Whether this waiting picture waits for this member's own answer. */
  async function askedToSee(user: SessionUser, id: string): Promise<boolean> {
    if (!user.personId || user.linkStatus !== 'confirmed') return false;
    const rows = await db.query<{ approvals: unknown; proposed: unknown }>("SELECT approvals, proposed FROM fh.suggestion WHERE kind = 'profile' AND status = 'pending' AND hidden_at IS NULL AND person_id = $1", [user.personId]);
    return rows.some((r) => isPlainObject(r.proposed) && isPlainObject(r.proposed.change) && waitingPicturesOf(r.proposed.change).includes(id) && approversOf(r.approvals).some((a) => a.personId === user.personId));
  }

  /** One of the day's changes to the member's own page: of what is shown at once, and of what the image function is asked to do. */
  async function countToday(user: SessionUser): Promise<void> {
    if (user.waiting && !(await allowToday(deps.kv, user.sub, 'waiting-change', WAITING_LIMITS.changesPerDay, now()))) refuse(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
    if (!user.isAdmin && !(await allowToday(deps.kv, user.sub, 'profile-own', OWN_CHANGES_PER_DAY, now()))) refuse(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
  }

  /** The portrait cut again, into a file of its own: what is shown now stays as it is until the change is stored. Null: it is that square already. */
  async function recut(user: SessionUser, old: Row, crop: unknown): Promise<{ avatar_s3_key: string; avatar_crop: Crop } | null> {
    if (!deps.images) return refuse(503, 'unavailable', 'Pictures cannot be changed at the moment.');
    const is = old.avatar_s3_key && isPlainObject(old.avatar_crop) && old.width !== null && old.height !== null ? old.avatar_crop : null;
    const asked = squareIn(Number(old.width), Number(old.height), isPlainObject(crop) ? (crop as unknown as Crop) : undefined);
    if (is && is.x === asked.x && is.y === asked.y && is.size === asked.size) return null;
    await countToday(user);
    const avatarKey = `media/${randomBytes(12).toString('hex')}a.jpg`;
    // from the processed picture; the upload is long gone
    const cut = await deps.images.process({ sourceKey: String(old.s3_key), imageKey: String(old.s3_key), avatarKey, crop: isPlainObject(crop) ? (crop as unknown as Crop) : undefined, recrop: true });
    return { avatar_s3_key: avatarKey, avatar_crop: cut.crop };
  }

  /** An approved picture changed: its words by the page's editor, who is in it by the tag rules, and the portrait by the page's choice of one. */
  async function changePicture(user: SessionUser, old: Row, body: Record<string, unknown>, row: Row, people: string[] | undefined): Promise<boolean> {
    const id = String(old.id);
    const personId = me(user);
    const inIt = await peopleOf(db, [id]);
    const portrait = inIt.some((p) => p.person_id === personId && p.is_profile_picture === true);
    if (body.profile === false && portrait) return refuse(400, 'invalid_input', 'Choose another picture as your profile picture, and this one stops being it.');
    if (body.crop !== undefined) {
      // the square is the member's own choice, as the portrait is; there is no change of it that could wait
      if (mode === 'approve-first' && !isConfirmed(user)) return refuse(403, 'link_unconfirmed', 'Your place in the tree has not been confirmed by an administrator yet, so the square of a picture the family sees stays as it is for now.');
      if (inIt.some((p) => p.person_id !== personId && p.is_profile_picture === true)) return refuse(409, 'in_use', 'This picture is someone else’s portrait too, so its square stays as it is.');
      const cut = await recut(user, old, body.crop);
      if (cut) await db.tx(async (q) => {
        const plan = new Plan();
        plan.statement('UPDATE fh.media SET avatar_s3_key = $2, avatar_crop = $3, updated_at = $4, updated_by = $5 WHERE id = $1', [id, cut.avatar_s3_key, cut.avatar_crop, nowIso(), user.sub], 1);
        plan.log({ table: 'media', rowId: id, action: 'update', before: { square: old.avatar_crop ?? null }, after: { square: cut.avatar_crop } });
        await plan.applyIn(q, { actor: actorOf(user), nowMs: now(), bumpTree: true });
      });
      if (cut && old.avatar_s3_key) await blobs.remove(String(old.avatar_s3_key));
    }
    let waiting = false;
    const was = { caption: said(old.caption) || null, date: said(old.taken_date) || said(old.year) || null, place: said(old.place_text) || null };
    const sent: Record<string, unknown> = { caption: row.caption, date: row.taken_date, place: row.place_text };
    const picture = Object.fromEntries((['caption', 'date', 'place'] as const).filter((k) => sent[k] !== undefined && sent[k] !== was[k]).map((k) => [k, sent[k]]));
    if (Object.keys(picture).length) waiting = await onPage(() => deps.edits.submit(user, personId, { op: { op: 'picture-edit', mediaId: id, picture, was } }));
    if (people) {
      const { index } = await tree.get();
      const have = inIt.filter((p) => Number(p.position) >= 0).map((p) => String(p.person_id));
      const asked = ((await deps.tags.view(user, id))?.pending ?? []).filter((p) => p.mine).map((p) => p.person?.id);
      const requests = [...people.filter((p) => !have.includes(p)).map((p) => ({ op: 'add' as const, personId: p })), ...have.filter((p) => !people.includes(p) && index.pos.has(p)).map((p) => ({ op: 'remove' as const, personId: p }))];
      // one request about a person at a time: what is asked already goes on waiting
      for (const r of requests) if (asked.includes(r.personId) || (await onPage(() => deps.tags.change(user, { ...r, mediaId: id })))) waiting = true;
    }
    if (body.profile === true && !portrait && (await onPage(() => deps.edits.submit(user, personId, { op: { op: 'portrait', mediaId: id } })))) waiting = true;
    return waiting;
  }

  /** The rows of a picture: the picture itself, and who is in it in their order. */
  async function writePicture(q: Queryable, row: Row, people: readonly string[], personId: string, profile: boolean): Promise<void> {
    await insertRows(q, 'fh.media', Object.keys(row), [row]);
    for (let i = 0; i < people.length; i++) {
      await q.execute('INSERT INTO fh.media_person (media_id, person_id, is_profile_picture, position, person_position, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)', [row.id, people[i], profile && people[i] === personId, i, 100000 + (now() % 100000), nowIso()]);
    }
  }
  /** One profile picture among the member's own: the newest choice. The one the family sees stays it until a new one is approved (`decide`). */
  const clearPortrait = (q: Queryable, user: SessionUser, personId: string, shown: boolean) => q.execute(`UPDATE fh.media_person SET is_profile_picture = false WHERE person_id = $1 AND media_id IN (SELECT id FROM fh.media WHERE origin = 'self' AND contributed_by = $2${shown ? '' : " AND review = 'pending'"})`, [personId, user.sub]);
  const logPicture = (plan: Plan, row: Row, people: readonly string[]) => plan.log({ table: 'media', rowId: String(row.id), action: 'create', before: null, after: { id: row.id, caption: row.caption ?? null, date: row.taken_date ?? null, place: row.place_text ?? null, people } });
  // it was never part of the record and goes for good: the log says that it was, not what it said
  const logGone = (plan: Plan, id: string) => plan.log({ table: 'media', rowId: id, action: 'delete', before: null, after: null });

  async function peopleIn(user: SessionUser, v: unknown): Promise<string[]> {
    const ids = [me(user)];
    if (v === undefined || v === null) return ids;
    // (nobody is looked up: whether somebody is in the record is not said either)
    if (user.waiting) return Array.isArray(v) && !v.length ? ids : refuse(403, 'identity_required', 'You can say who else is in a picture once an administrator has confirmed who you are.');
    if (!Array.isArray(v) || v.length > 30) return refuse(400, 'invalid_input', 'people must be a list of at most 30 people from the tree.');
    if (!isConfirmed(user) && v.some((id) => id !== ids[0])) return refuse(403, 'link_unconfirmed', OWN_PAGE_ONLY);
    const snap = await tree.get();
    for (const id of v) {
      if (!isId(id) || !snap.index.pos.has(id)) return refuse(400, 'invalid_person', 'Someone named in the picture is not in the tree.');
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  function pictureFields(body: Record<string, unknown>, user: SessionUser): { row: Row; place?: { id: string | null; name: string } } {
    const row: Row = {};
    let place: { id: string | null; name: string } | undefined;
    if (body.caption !== undefined) {
      const c = body.caption === null || body.caption === '' ? null : asText(body.caption, { max: 400, noAngles: true });
      if (c === null && body.caption) return refuse(400, 'invalid_input', 'The caption can be at most 400 characters of plain text.');
      row.caption = c;
    }
    if (body.takenDate !== undefined) {
      const d = body.takenDate === null || body.takenDate === '' ? null : asText(body.takenDate, { max: 80, noAngles: true });
      if (d === null && body.takenDate) return refuse(400, 'invalid_input', 'Say when it was taken in at most 80 characters ("about 1998" is fine).');
      row.taken_date = d;
      row.taken_year = yearIn(d);
      row.year = d;
    }
    if (body.place !== undefined) {
      const p = placeOf(body.place, user);
      row.place_text = p.text;
      row.place_id = p.id;
      place = p;
    }
    return { row, place };
  }

  return {
    async get(user) {
      const personId = me(user);
      const waiting = await waitingChanges(user);
      const mark = (id: string) => (waiting.has(id) ? { waiting: true as const } : {});
      const events = await db.query<Row>("SELECT x.*, (SELECT c.status FROM fh.contribution c WHERE c.id = x.contribution_id) AS contribution_status FROM fh.event x WHERE person_id = $1 AND origin = 'self' AND contributed_by = $2 AND hidden_at IS NULL ORDER BY year NULLS LAST, position", [personId, user.sub]);
      const pictures = await db.query<Row>("SELECT x.*, c.status AS contribution_status FROM fh.media x JOIN fh.contribution c ON c.id = x.contribution_id WHERE x.origin = 'self' AND x.contributed_by = $1 AND x.hidden_at IS NULL AND c.person_id = $2 ORDER BY x.taken_year NULLS LAST, x.created_at", [user.sub, personId]);
      const hidden = await hiddenFieldsOf(db, personId);
      const { index } = await tree.get();
      const people = (await peopleOf(db, pictures.map((p) => String(p.id)))).filter((p) => p.person_id === personId || (!user.waiting && index.pos.has(String(p.person_id))));
      const lines = events.filter((e) => lineShown(hidden, e));
      // newest first. One the member decided themselves is what showed at once; one with nothing left in it says nothing;
      // and an approval that something has been shown after says nothing of what they added since
      const all = await db.query<Row>('SELECT id, status, note, decided_by, created_at FROM fh.contribution WHERE account_id = $1 AND person_id = $2 ORDER BY created_at DESC, id DESC', [user.sub, personId]);
      const here = new Set([...lines, ...pictures].map((x) => x.contribution_id));
      const since = (at: unknown): boolean => all.some((o) => o.decided_by === user.sub && new Date(o.created_at as Date).getTime() >= new Date(at as Date).getTime());
      const c = all.find((x) => x.decided_by !== user.sub && here.has(x.id) && !(x.status === 'approved' && since(x.created_at)));
      const mine = pictures.map((p) => ({ ...pictureView(p, people), ...mark(String(p.id)) }));
      // a new choice of portrait that waits stands before the one the family sees until then
      const chosen = mine.filter((p) => p.profile).sort((a, b) => Number(b.review === 'pending') - Number(a.review === 'pending'))[0];
      return { personId, events: lines.map((e) => ({ ...eventView(e), ...mark(String(e.id)) })), pictures: mine.map((p) => (p.profile && p !== chosen ? { ...p, profile: false } : p)), contribution: c ? { id: String(c.id), status: String(c.status), note: typeof c.note === 'string' ? c.note : '' } : null, mode };
    },

    async addEvent(user, body) {
      const personId = me(user);
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the entry as JSON.');
      const fields = eventFields(body, false);
      const place = placeOf(body.place, user);
      if (fields.kind === 'residence' && !place.text) return refuse(400, 'invalid_input', 'Say where: the town or village.');
      if (fields.kind !== 'residence' && !fields.text && !place.text) return refuse(400, 'invalid_input', 'Say what happened, in a sentence.');
      const id = newId(now(), 'self-');
      const review = reviewFor(user);
      if (review === 'approved' || user.waiting) await countToday(user);
      let made: { id: string; fresh: boolean } | undefined;
      await db.tx(async (q) => {
        await hold(q, user);
        if (user.waiting && Number((await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.event WHERE person_id = $1', [personId]))[0].n) >= WAITING_LIMITS.entries) return refuse(429, 'too_many', FULL);
        if (Number((await q.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.event WHERE contributed_by = $1 AND origin = 'self'", [user.sub]))[0].n) >= MAX_STORY_EVENTS) return refuse(429, 'too_many', 'That is a great many entries. Remove some first.');
        made = await contributionFor(q, user, personId, review);
        // the row and its change-log entry, through the one writer of life lines (db/life-writer.ts)
        const plan = new Plan();
        await planLifeEvent(q, plan, { op: 'insert', place, row: { id, person_id: personId, kind: fields.kind, date_text: fields.date_text ?? null, year: fields.year ?? null, end_year: fields.end_year ?? null, place_id: place.id, place_text: place.text, text: fields.text ?? null, origin: 'self', position: 5000 + (now() % 100000), contributed_by: user.sub, contribution_id: made.id, review } });
        await carryOut(q, plan, user, review !== 'pending');
      });
      if (made) await told(user, personId, made);
      if (review === 'approved') tree.invalidate();
      deps.log?.('story_event_added', { kind: fields.kind, review });
      return eventView(await ownEvent(db, user, id));
    },

    async updateEvent(user, id, body) {
      const personId = me(user);
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the changes as JSON.');
      const fields = eventFields(body, true);
      const place = body.place !== undefined ? placeOf(body.place, user) : undefined;
      if (place) Object.assign(fields, { place_id: place.id, place_text: place.text });
      const old = await ownEvent(db, user, id);
      if (old.review !== 'pending') {
        const waiting = await changeEvent(user, old, fields);
        return { event: await eventNow(user, id), waiting };
      }
      if (stillTheSame(old, ['kind', 'date_text', 'year', 'end_year', 'place_text', 'text'].some((k) => k in fields && (fields[k] ?? null) !== (old[k] ?? null)))) return refuse(409, 'declined', 'An administrator declined this. Correct what it says before you send it again.');
      // the family does not see it yet: the changed entry is sent in its place, with whatever else is waiting
      const again = newId(now(), 'self-');
      const review = reviewFor(user);
      if (review === 'approved' || user.waiting) await countToday(user);
      let made: { id: string; fresh: boolean } | undefined;
      await db.tx(async (q) => {
        await hold(q, user);
        const row = await ownEvent(q, user, id);
        if (row.review !== 'pending') return refuse(409, 'already_decided', DECIDED_MEANWHILE);
        made = await contributionFor(q, user, personId, review);
        const plan = new Plan();
        await planLifeEvent(q, plan, { op: 'delete', id });
        await planLifeEvent(q, plan, { op: 'insert', place: place ?? null, row: { ...row, ...fields, id: again, contribution_id: made.id, review } });
        await carryOut(q, plan, user, review !== 'pending');
      });
      if (made) await told(user, personId, made);
      seenAnew(user);
      return { event: await eventNow(user, again), waiting: false };
    },

    async removeEvent(user, id) {
      const personId = me(user);
      if ((await ownEvent(db, user, id)).review !== 'pending') {
        const waiting = await onPage(() => deps.edits.submit(user, personId, { op: { op: 'life-remove', id, reason: NOT_WANTED } }));
        return { waiting };
      }
      await db.tx(async (q) => {
        await hold(q, user);
        if ((await ownEvent(q, user, id)).review !== 'pending') return refuse(409, 'already_decided', DECIDED_MEANWHILE);
        const plan = new Plan();
        await planLifeEvent(q, plan, { op: 'delete', id });
        await carryOut(q, plan, user, false);
      });
      seenAnew(user);
      return { waiting: false };
    },

    async addPicture(user, body) {
      const personId = me(user);
      if (!deps.images) return refuse(503, 'unavailable', 'Pictures cannot be added at the moment.');
      if (!isPlainObject(body) || !isId(body.uploadId)) return refuse(400, 'invalid_input', 'Upload the picture first, then send {uploadId, …}.');
      const upload = await findPictureUpload({ db, blobs }, user.sub, body.uploadId, refuse);
      const { row, place } = pictureFields(body, user);
      const people = await peopleIn(user, body.people);
      const full = async (q: Queryable): Promise<void> => {
        if (user.waiting && Number((await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.media_person WHERE person_id = $1', [personId]))[0].n) >= WAITING_LIMITS.pictures) refuse(429, 'too_many', FULL);
      };
      await full(db);
      if (user.waiting) await countToday(user);
      if (Number((await db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.media WHERE contributed_by = $1 AND origin = 'self'", [user.sub]))[0].n) >= MAX_STORY_PICTURES) return refuse(429, 'too_many', 'That is a great many pictures. Remove some first.');

      const { imageKey, avatarKey, ...result } = await preparePicture({ db, images: deps.images }, upload, isPlainObject(body.crop) ? (body.crop as unknown as Crop) : undefined, refuse, user.waiting === true);
      const id = newId(now(), 'self-');
      const profile = body.profile === true;
      const review = reviewFor(user);
      // shown at once, it shows the member: anyone else in it is asked for, as every tag is
      const named = review === 'approved' ? [personId] : people;
      let made: { id: string; fresh: boolean } | undefined;
      const store = () => db.tx(async (q) => {
        await hold(q, user);
        await full(q);
        made = await contributionFor(q, user, personId, review);
        if (place) await ensurePlace(q, place, user.sub);
        if (profile) await clearPortrait(q, user, personId, review === 'approved');
        const { crop, ...size } = result;
        const at = nowIso();
        const stored: Row = { id, s3_key: imageKey, avatar_s3_key: avatarKey, kind: profile ? 'portrait' : 'photo', ...row, ...size, position: 100000 + (now() % 100000), origin: 'self', contributed_by: user.sub, contribution_id: made.id, review, avatar_crop: crop, created_at: at, updated_at: at, updated_by: user.sub };
        await writePicture(q, stored, named, personId, profile);
        const plan = new Plan();
        logPicture(plan, stored, named);
        await carryOut(q, plan, user, review !== 'pending');
        await q.execute('DELETE FROM fh.attachment WHERE id = $1', [upload.id]);
      });
      try {
        await store();
      } catch (e) {
        // no row says where these files are
        for (const key of [imageKey, avatarKey]) await blobs.remove(key).catch(() => undefined);
        throw e;
      }
      if (made) await told(user, personId, made);
      if (review === 'approved') tree.invalidate();
      for (const p of people) if (!named.includes(p)) await onPage(() => deps.tags.change(user, { op: 'add', mediaId: id, personId: p }));
      deps.log?.('story_picture_added', { review, profile, width: result.width, height: result.height });
      return pictureNow(user, id);
    },

    async updatePicture(user, id, body) {
      const personId = me(user);
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the changes as JSON.');
      const { row, place } = pictureFields(body, user);
      const people = body.people !== undefined ? await peopleIn(user, body.people) : undefined;
      const old = await ownPicture(db, user, id);
      if (old.review !== 'pending') {
        const waiting = await changePicture(user, old, body, row, people);
        tree.invalidate();
        return { picture: await pictureNow(user, id), waiting };
      }
      const { index } = await tree.get();
      const seenIn = (await peopleOf(db, [id])).map((p) => String(p.person_id)).filter((p) => p === personId || index.pos.has(p));
      const changed = ['caption', 'taken_date', 'place_text'].some((k) => k in row && (row[k] ?? null) !== (old[k] ?? null)) || (people !== undefined && (people.some((p) => !seenIn.includes(p)) || seenIn.some((p) => !people.includes(p))));
      if (stillTheSame(old, changed)) return refuse(409, 'declined', 'An administrator declined this picture. Correct its caption, date, place or who is in it before you send it again, or choose another picture.');
      // the family does not see it yet: the changed picture is sent in its place, with whatever else is waiting
      if (user.waiting) await countToday(user);
      const cut = body.crop !== undefined ? await recut(user, old, body.crop) : null;
      const again = newId(now(), 'self-');
      let review = reviewFor(user);
      let made: { id: string; fresh: boolean } | undefined;
      try {
        await db.tx(async (q) => {
          await hold(q, user);
          const { contribution_status: _status, contribution_person: _person, ...stored } = await ownPicture(q, user, id);
          if (stored.review !== 'pending') return refuse(409, 'already_decided', DECIDED_MEANWHILE);
          const inIt = (await peopleOf(q, [id])).sort((a, b) => Number(a.position) - Number(b.position));
          // (someone hidden is not among the people the member was shown, and stays in the picture)
          const had = inIt.map((p) => String(p.person_id));
          const shown = people ? [...people, ...had.filter((p) => !people.includes(p) && !index.pos.has(p))] : had;
          if (review === 'approved' && (await namesAnother(q, user, shown))) review = 'pending';
          made = await contributionFor(q, user, personId, review);
          if (place) await ensurePlace(q, place, user.sub);
          const profile = body.profile !== undefined ? body.profile === true : inIt.some((p) => p.person_id === personId && p.is_profile_picture === true);
          await q.execute('DELETE FROM fh.media_person WHERE media_id = $1', [id]);
          await q.execute('DELETE FROM fh.media_journey WHERE media_id = $1', [id]);
          await q.execute('DELETE FROM fh.media WHERE id = $1', [id]);
          if (body.profile === true) await clearPortrait(q, user, personId, review === 'approved');
          const next: Row = { ...stored, ...row, ...cut, id: again, contribution_id: made.id, review, updated_at: nowIso(), updated_by: user.sub, ...(body.profile !== undefined ? { kind: profile ? 'portrait' : 'photo' } : {}) };
          await writePicture(q, next, shown, personId, profile);
          const plan = new Plan();
          logGone(plan, id);
          logPicture(plan, next, shown);
          await carryOut(q, plan, user, review !== 'pending');
        });
      } catch (e) {
        if (cut) await blobs.remove(cut.avatar_s3_key);
        throw e;
      }
      if (cut && old.avatar_s3_key) await blobs.remove(String(old.avatar_s3_key));
      if (made) await told(user, personId, made);
      seenAnew(user);
      return { picture: await pictureNow(user, again), waiting: false };
    },

    async removePicture(user, id) {
      const personId = me(user);
      const old = await ownPicture(db, user, id);
      if (old.review !== 'pending') {
        const waiting = await onPage(() => deps.edits.submit(user, personId, { op: { op: 'picture-remove', mediaId: id, reason: NOT_WANTED } }));
        return { waiting };
      }
      let gone: { picture: Row; people: Row[] } | undefined;
      await db.tx(async (q) => {
        await hold(q, user);
        const { contribution_status: _status, contribution_person: _person, ...picture } = await ownPicture(q, user, id);
        if (picture.review !== 'pending') return refuse(409, 'already_decided', DECIDED_MEANWHILE);
        gone = { picture, people: await q.query<Row>('SELECT * FROM fh.media_person WHERE media_id = $1', [id]) };
        await q.execute('DELETE FROM fh.media_person WHERE media_id = $1', [id]);
        await q.execute('DELETE FROM fh.media_journey WHERE media_id = $1', [id]);
        await q.execute('DELETE FROM fh.media WHERE id = $1', [id]);
        const plan = new Plan();
        logGone(plan, id);
        await carryOut(q, plan, user, false);
      });
      try {
        // every stored version
        await blobs.remove(String(old.s3_key));
        if (old.avatar_s3_key) await blobs.remove(String(old.avatar_s3_key));
      } catch (e) {
        // the store refuses: the rows go back, for they say where the files are
        const back = gone as unknown as { picture: Row; people: Row[] };
        await db.tx(async (q) => {
          await hold(q, user);
          await insertRows(q, 'fh.media', Object.keys(back.picture), [back.picture]);
          if (back.people.length) await insertRows(q, 'fh.media_person', Object.keys(back.people[0]), back.people);
        });
        throw e;
      }
      seenAnew(user);
      return { waiting: false };
    },

    async pictureUrl(user, id, avatar) {
      if (!isId(id)) return null;
      const row = (await db.query<Row>("SELECT m.s3_key, m.avatar_s3_key, m.contributed_by, m.review, m.hidden_at, c.person_id AS about FROM fh.media m LEFT JOIN fh.contribution c ON c.id = m.contribution_id WHERE m.id = $1 AND m.origin = 'self'", [id]))[0];
      if (!row) return null;
      // somebody who waits has the pictures they added while they wait, and no others
      if (user.waiting && row.about !== me(user)) return null;
      const mine = row.contributed_by === user.sub;
      if (row.hidden_at !== null && !user.isAdmin) return null;
      // (whoever is asked whether it may show on their page looks at it first)
      if (row.review === 'pending' && !mine && !user.isAdmin && !(await askedToSee(user, id))) return 'forbidden';
      const key = avatar && row.avatar_s3_key ? String(row.avatar_s3_key) : String(row.s3_key);
      return blobs.presign(key, { expiresIn: 300, signingDate: new Date(now()), contentType: 'image/jpeg', cacheControl: 'private, no-store' });
    },

    async queue(status) {
      const wanted = status === 'approved' || status === 'declined' ? status : 'pending';
      const snap = await tree.get();
      const rows = await db.query<Row>(`SELECT c.*, a.email, a.given_name, a.family_name, a.person_id AS linked_to, a.id AS account FROM fh.contribution c LEFT JOIN fh.account a ON a.id = c.account_id WHERE c.status = $1 AND (c.decided_by IS NULL OR c.decided_by <> c.account_id) AND ${notProvisional('c.person_id')} ORDER BY c.created_at LIMIT 200`, [wanted]);
      const out: Record<string, unknown>[] = [];
      for (const c of rows) {
        const events = await db.query<Row>('SELECT x.*, (SELECT c.status FROM fh.contribution c WHERE c.id = x.contribution_id) AS contribution_status FROM fh.event x WHERE contribution_id = $1 ORDER BY year NULLS LAST, position', [c.id]);
        const pictures = await db.query<Row>('SELECT x.*, (SELECT c.status FROM fh.contribution c WHERE c.id = x.contribution_id) AS contribution_status FROM fh.media x WHERE contribution_id = $1 ORDER BY created_at', [c.id]);
        const people = await peopleOf(db, pictures.map((p) => String(p.id)));
        const i = snap.index.pos.get(String(c.person_id));
        out.push({
          id: c.id,
          status: c.status,
          note: c.note ?? '',
          created: iso(c.created_at as Date),
          decidedAt: iso(c.decided_at as Date | null),
          // (an account that was removed: what it sent is still decided here, from a member who has none any more)
          by: c.account === null ? { sub: c.account_id, name: GONE_MEMBER, email: '', gone: true } : { sub: c.account_id, name: personOrTypedName(snap, c.linked_to, `${c.given_name ?? ''} ${c.family_name ?? ''}`), email: c.email },
          personId: c.person_id,
          personName: i === undefined ? null : snap.index.people[i].name,
          events: events.map(eventView),
          pictures: pictures.map((p) => pictureView(p, people)),
        });
      }
      return out;
    },

    async decide(admin, id, body) {
      if (!isPlainObject(body) || (body.decision !== 'approve' && body.decision !== 'decline')) return refuse(400, 'invalid_input', 'decision must be "approve" or "decline".');
      const note = body.note === undefined || body.note === null || body.note === '' ? null : asText(body.note, { max: 1000, multiline: true });
      const status = body.decision === 'approve' ? 'approved' : 'declined';
      const at = nowIso();
      // some entries only: {events: [ids], pictures: [ids]} decides those and leaves the rest waiting
      const ids = (v: unknown, what: string): string[] | null => {
        if (v === undefined || v === null) return null;
        if (!Array.isArray(v) || v.length > 500 || v.some((x) => !isId(x))) return refuse(400, 'invalid_input', `${what} must be a list of ids.`);
        return [...new Set(v as string[])];
      };
      const someEvents = ids(body.events, 'events');
      const somePictures = ids(body.pictures, 'pictures');
      const partial = someEvents !== null || somePictures !== null;
      const counts = await db.tx(async (q) => {
        const c = (await q.query<Row>('SELECT id, account_id, person_id, status FROM fh.contribution WHERE id = $1', [id]))[0];
        if (!c || isProvisional(c.person_id)) return refuse(404, 'not_found', 'No such contribution.');
        if (c.status !== 'pending') return refuse(409, 'already_decided', 'That has already been decided.');
        // what is published is what was on the administrator's screen, never what was added or changed since
        if (status === 'approved' && !partial) return refuse(400, 'entries_required', 'Name the entries and pictures you have looked at ({events: [ids], pictures: [ids]}): those are approved, and anything added since goes on waiting.');
        // approved: part of the record for everyone. declined: back to being seen by its author and
        // the administrators only (each entry can still be changed and sent again, or removed).
        const to = status === 'approved' ? 'approved' : 'pending';
        let target = id;
        let remaining = 0;
        let only: string[] = [];
        if (partial) {
          const mine = async (table: string, wanted: string[] | null): Promise<string[]> => {
            const have = (await q.query<{ id: string }>(`SELECT id FROM fh.${table} WHERE contribution_id = $1`, [id])).map((r) => r.id);
            const chosen = (wanted ?? []).filter((x) => have.includes(x));
            if (wanted && chosen.length !== wanted.length) return refuse(400, 'invalid_input', 'An entry named is not part of this contribution.');
            remaining += have.length - chosen.length;
            return chosen;
          };
          const events = await mine('event', someEvents);
          const pictures = await mine('media', somePictures);
          if (!events.length && !pictures.length) return refuse(400, 'invalid_input', 'Name at least one entry, or leave events and pictures out to decide the whole contribution.');
          // a portrait approved becomes the one: the member's earlier choice stops being it
          if (status === 'approved') for (const m of pictures) await q.execute("UPDATE fh.media_person SET is_profile_picture = false WHERE person_id = $1 AND media_id <> $2 AND media_id IN (SELECT id FROM fh.media WHERE origin = 'self' AND contributed_by = $3 AND review = 'approved') AND EXISTS (SELECT 1 FROM fh.media_person p WHERE p.media_id = $2 AND p.person_id = $1 AND p.is_profile_picture)", [c.person_id, m, c.account_id]);
          only = [...events, ...pictures];
          if (remaining > 0) {
            // the entries decided now leave the waiting contribution for one of their own, which carries the decision
            target = newId(now(), 'k');
            await q.execute('INSERT INTO fh.contribution (id, account_id, person_id, status, note, decided_at, decided_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $6, $6)', [target, c.account_id, c.person_id, status, note, at, admin.sub]);
            const move = async (table: string, list: string[]): Promise<number> => (list.length ? q.execute(`UPDATE fh.${table} SET contribution_id = $1, review = $2, updated_at = $3 WHERE contribution_id = $4 AND id IN (${list.map((_x, k) => `$${k + 5}`).join(', ')})`, [target, to, at, id, ...list]) : 0);
            const moved = { events: await move('event', events), pictures: await move('media', pictures) };
            await bumpTreeVersion(q, at);
            await writeAudit(q, now(), admin, { action: status === 'approved' ? 'contribution-approved' : 'contribution-declined', kind: 'contribution', target, reason: '', detail: { ...moved, of: id } });
            return { ...moved, remaining, decided: target };
          }
        }
        // one administrator decides: only a contribution that is still waiting
        if (!(await q.execute("UPDATE fh.contribution SET status = $2, note = $3, decided_at = $4, decided_by = $5, updated_at = $4 WHERE id = $1 AND status = 'pending'", [id, status, note, at, admin.sub]))) return refuse(409, 'already_decided', 'That has already been decided.');
        const among = only.length ? ` AND id IN (${only.map((_x, i) => `$${i + 4}`).join(', ')})` : '';
        const events = await q.execute(`UPDATE fh.event SET review = $2, updated_at = $3 WHERE contribution_id = $1${among}`, [id, to, at, ...only]);
        const pictures = await q.execute(`UPDATE fh.media SET review = $2, updated_at = $3 WHERE contribution_id = $1${among}`, [id, to, at, ...only]);
        await bumpTreeVersion(q, at);
        await writeAudit(q, now(), admin, { action: status === 'approved' ? 'contribution-approved' : 'contribution-declined', kind: 'contribution', target: id, reason: '', detail: { events, pictures } });
        return { events, pictures, remaining: 0, decided: id };
      });
      tree.invalidate();
      // nothing of it is waiting any more: the notice that announced it goes
      if (counts.remaining === 0) await deps.resolved?.(id);
      deps.log?.('contribution_decided', { status, events: counts.events, pictures: counts.pictures, remaining: counts.remaining });
      return { id, status, ...counts };
    },
  };
}
