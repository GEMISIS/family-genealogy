/**
 * A member's own story: where they have lived, dated events of their life, their profile picture
 * and other photographs of themselves and their family. All of it is about the member's own person
 * (entries about anyone else go through the ordinary suggestion flow, with sources).
 *
 * Storage: residences and events are `fh.event` rows on the member's person, pictures are
 * `fh.media` rows linked through `fh.media_person` (the profile picture with `is_profile_picture`),
 * all with `origin = 'self'` and the contributing account.
 *
 * Moderation (the owner's rule: an administrator validates contributions before they become part
 * of the record). With `approve-first` (the default) a new entry is `review = 'pending'`: the
 * member and the administrators see it at once, the rest of the family once an administrator has
 * approved it. Everything a member adds while their contribution is waiting is ONE item of the
 * administrators' queue, approved in one action. With `publish-then-review` an entry is shown to
 * everyone at once and the queue item is for looking at afterwards. Either way each entry can
 * still be hidden or removed later.
 *
 * Privacy: no street addresses. Places are towns; a place that reads like a street address is
 * refused. An uploaded picture is never served as it came: the image function re-encodes it and
 * drops all metadata (core/images.ts), and the original is deleted.
 */
import { randomBytes } from 'node:crypto';
import { hiddenFieldsOf, lineShown } from '../db/hidden';
import { normalisePlace, placeIdOf, placeName, yearIn } from '../db/records';
import { planLifeEvent } from '../db/life-writer';
import type { Actor } from '../db/sync';
import { Plan, bumpTreeVersion } from '../db/sync';
import type { Db, Queryable, Row } from '../db/types';
import type { BlobStore, Crop, ImageProcessor } from '../ports';
import { ImageError } from '../ports';
import { writeAudit } from './audit';
import { iso } from './profile';
import type { TreeService } from './snapshot';
import type { SessionUser } from './types';
import { asText, isId, isPlainObject } from './validate';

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
  /** Present (true) only in the administrators' queue, on an entry an administrator has hidden. */
  hidden?: boolean;
}

export interface Story {
  personId: string;
  events: StoryEvent[];
  pictures: StoryPicture[];
  /** What is waiting with the administrators, if anything. */
  contribution: { id: string; status: string; note: string } | null;
  mode: 'approve-first' | 'publish-then-review';
}

export interface StoryService {
  get(user: SessionUser): Promise<Story>;
  addEvent(user: SessionUser, body: unknown): Promise<StoryEvent>;
  updateEvent(user: SessionUser, id: string, body: unknown): Promise<StoryEvent>;
  removeEvent(user: SessionUser, id: string): Promise<void>;
  /** Body: `{uploadId, takenDate?, place?, caption?, people?, profile?, crop?}`. The upload is re-encoded, then deleted. */
  addPicture(user: SessionUser, body: unknown): Promise<StoryPicture>;
  updatePicture(user: SessionUser, id: string, body: unknown): Promise<StoryPicture>;
  removePicture(user: SessionUser, id: string): Promise<void>;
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
 * be a picture.
 */
export async function preparePicture(deps: { db: Db; images: ImageProcessor }, upload: Row, crop: Crop | undefined, refuse: Refuse): Promise<{ imageKey: string; avatarKey: string; width: number; height: number; crop: Crop }> {
  const name = randomBytes(12).toString('hex');
  const imageKey = `media/${name}.jpg`;
  const avatarKey = `media/${name}a.jpg`;
  try {
    const result = await deps.images.process({ sourceKey: String(upload.s3_key), imageKey, avatarKey, crop });
    return { imageKey, avatarKey, width: result.width, height: result.height, crop: result.crop };
  } catch (e) {
    if (!(e instanceof ImageError)) throw e;
    await deps.db.execute('DELETE FROM fh.attachment WHERE id = $1', [upload.id]);
    return e.code === 'too_large' ? refuse(413, 'too_large', 'That picture is too large to read. Choose a smaller one.') : refuse(400, 'not_an_image', 'That file could not be read as a picture. Choose a JPEG or PNG file (photos saved as HEIC cannot be read here).');
  }
}

export function createStoryService(deps: { db: Db; tree: TreeService; blobs: BlobStore; images?: ImageProcessor; mode: 'approve-first' | 'publish-then-review'; notify?: (notice: { type: string; accountId: string; personId?: string; refId?: string }) => Promise<void>; resolved?: (refId: string) => Promise<void>; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): StoryService {
  const { db, tree, blobs, now, mode } = deps;
  const nowIso = () => new Date(now()).toISOString();
  const review = mode === 'approve-first' ? 'pending' : 'approved';

  const actorOf = (user: SessionUser): Actor => ({ accountId: user.sub, kind: 'account', label: user.sub });
  const me = (user: SessionUser): string => (user.personId && user.settled !== false ? user.personId : refuse(403, 'identity_required', 'Settle who you are in the tree first.'));

  function placeOf(v: unknown): { text: string | null; id: string | null; name: string } {
    if (v === undefined || v === null || v === '') return { text: null, id: null, name: '' };
    const text = asText(v, { max: 120, noAngles: true });
    if (text === null) return refuse(400, 'invalid_input', 'The place must be plain text of at most 120 characters.');
    // town level: no street addresses, for the living above all
    if (looksLikeStreetAddress(text)) return refuse(400, 'street_address', 'Give the town or village, not a street address. Street addresses are not kept.');
    const name = placeName(text);
    return { text, id: placeIdOf(name), name };
  }
  /** The shared place row for a town, made when it is new (no country, no coordinates: nothing is guessed). */
  async function ensurePlace(q: Queryable, place: { id: string | null; name: string }): Promise<void> {
    if (!place.id || (await q.query('SELECT 1 FROM fh.place WHERE id = $1', [place.id])).length) return;
    await q.execute('INSERT INTO fh.place (id, name, normalised_name, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)', [place.id, place.name, normalisePlace(place.name), nowIso()]);
  }

  /** The member's contribution that is waiting, made when this is the first entry since the last decision. */
  async function contributionFor(q: Queryable, user: SessionUser, personId: string): Promise<{ id: string; fresh: boolean }> {
    const open = await q.query<{ id: string }>("SELECT id FROM fh.contribution WHERE account_id = $1 AND status = 'pending' ORDER BY created_at LIMIT 1", [user.sub]);
    if (open.length) return { id: open[0].id, fresh: false };
    const id = newId(now(), 'k');
    await q.execute("INSERT INTO fh.contribution (id, account_id, person_id, status, created_at, updated_at) VALUES ($1, $2, $3, 'pending', $4, $4)", [id, user.sub, personId, nowIso()]);
    return { id, fresh: true };
  }
  const told = async (user: SessionUser, personId: string, c: { id: string; fresh: boolean }) => {
    if (c.fresh) await deps.notify?.({ type: 'contribution', accountId: user.sub, personId, refId: c.id });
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
  const ownEvent = async (q: Queryable, user: SessionUser, id: string): Promise<Row> => (await q.query<Row>("SELECT x.*, (SELECT c.status FROM fh.contribution c WHERE c.id = x.contribution_id) AS contribution_status FROM fh.event x WHERE id = $1 AND origin = 'self' AND contributed_by = $2", [id, user.sub]))[0] ?? refuse(404, 'not_found', 'No such entry of yours.');
  const ownPicture = async (q: Queryable, user: SessionUser, id: string): Promise<Row> => (await q.query<Row>("SELECT x.*, (SELECT c.status FROM fh.contribution c WHERE c.id = x.contribution_id) AS contribution_status FROM fh.media x WHERE id = $1 AND origin = 'self' AND contributed_by = $2", [id, user.sub]))[0] ?? refuse(404, 'not_found', 'No such picture of yours.');
  // a row kept only to say someone was taken off a picture (position -1) is not someone in it
  const peopleOf = (q: Queryable, ids: string[]) => (ids.length ? q.query<Row>(`SELECT media_id, person_id, is_profile_picture, position FROM fh.media_person WHERE (position >= 0 OR is_profile_picture) AND media_id IN (${ids.map((_x, i) => `$${i + 1}`).join(', ')})`, ids) : Promise.resolve([]));
  /** What is already public changes the shared tree at once. */
  const publicNow = async (q: Queryable, row: { review?: unknown }) => {
    if (row.review !== 'pending') await bumpTreeVersion(q, nowIso());
  };

  async function peopleIn(personId: string, v: unknown): Promise<string[]> {
    const ids = [personId];
    if (v === undefined || v === null) return ids;
    if (!Array.isArray(v) || v.length > 30) return refuse(400, 'invalid_input', 'people must be a list of at most 30 people from the tree.');
    const snap = await tree.get();
    for (const id of v) {
      if (!isId(id) || !snap.index.pos.has(id)) return refuse(400, 'invalid_person', 'Someone named in the picture is not in the tree.');
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  function pictureFields(body: Record<string, unknown>): { row: Row; place?: { id: string | null; name: string } } {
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
      const p = placeOf(body.place);
      row.place_text = p.text;
      row.place_id = p.id;
      place = p;
    }
    return { row, place };
  }

  return {
    async get(user) {
      const personId = me(user);
      const events = await db.query<Row>("SELECT x.*, (SELECT c.status FROM fh.contribution c WHERE c.id = x.contribution_id) AS contribution_status FROM fh.event x WHERE person_id = $1 AND origin = 'self' AND contributed_by = $2 AND hidden_at IS NULL ORDER BY year NULLS LAST, position", [personId, user.sub]);
      const pictures = await db.query<Row>("SELECT x.*, (SELECT c.status FROM fh.contribution c WHERE c.id = x.contribution_id) AS contribution_status FROM fh.media x WHERE origin = 'self' AND contributed_by = $1 AND hidden_at IS NULL ORDER BY taken_year NULLS LAST, created_at", [user.sub]);
      const hidden = await hiddenFieldsOf(db, personId);
      const people = await peopleOf(db, pictures.map((p) => String(p.id)));
      const c = (await db.query<Row>('SELECT id, status, note FROM fh.contribution WHERE account_id = $1 ORDER BY created_at DESC LIMIT 1', [user.sub]))[0];
      return { personId, events: events.filter((e) => lineShown(hidden, e)).map(eventView), pictures: pictures.map((p) => pictureView(p, people)), contribution: c ? { id: String(c.id), status: String(c.status), note: typeof c.note === 'string' ? c.note : '' } : null, mode };
    },

    async addEvent(user, body) {
      const personId = me(user);
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the entry as JSON.');
      const fields = eventFields(body, false);
      const place = placeOf(body.place);
      if (fields.kind === 'residence' && !place.text) return refuse(400, 'invalid_input', 'Say where: the town or village.');
      if (fields.kind !== 'residence' && !fields.text && !place.text) return refuse(400, 'invalid_input', 'Say what happened, in a sentence.');
      const id = newId(now(), 'self-');
      let made: { id: string; fresh: boolean } | undefined;
      await db.tx(async (q) => {
        if (Number((await q.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.event WHERE contributed_by = $1 AND origin = 'self'", [user.sub]))[0].n) >= MAX_STORY_EVENTS) return refuse(429, 'too_many', 'That is a great many entries. Remove some first.');
        made = await contributionFor(q, user, personId);
        // the row and its change-log entry, through the one writer of life lines (db/life-writer.ts)
        const plan = new Plan();
        await planLifeEvent(q, plan, { op: 'insert', place, row: { id, person_id: personId, kind: fields.kind, date_text: fields.date_text ?? null, year: fields.year ?? null, end_year: fields.end_year ?? null, place_id: place.id, place_text: place.text, text: fields.text ?? null, origin: 'self', position: 5000 + (now() % 100000), contributed_by: user.sub, contribution_id: made.id, review } });
        await plan.applyIn(q, { actor: actorOf(user), nowMs: now(), bumpTree: review !== 'pending' });
      });
      if (made) await told(user, personId, made);
      if (review === 'approved') tree.invalidate();
      deps.log?.('story_event_added', { kind: fields.kind, review });
      return eventView(await ownEvent(db, user, id));
    },

    async updateEvent(user, id, body) {
      const personId = me(user);
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the changes as JSON.');
      let again: { id: string; fresh: boolean } | undefined;
      const fields = eventFields(body, true);
      const place = body.place !== undefined ? placeOf(body.place) : undefined;
      await db.tx(async (q) => {
        const old = await ownEvent(q, user, id);
        if (place) {
          fields.place_id = place.id;
          fields.place_text = place.text;
        }
        // changing an entry that was declined sends it again, with whatever else is waiting
        if (old.contribution_status === 'declined') {
          again = await contributionFor(q, user, personId);
          fields.contribution_id = again.id;
          fields.review = review;
        }
        if (!Object.keys(fields).length) return;
        const plan = new Plan();
        await planLifeEvent(q, plan, { op: 'update', id, fields, place: place ?? null });
        await plan.applyIn(q, { actor: actorOf(user), nowMs: now(), bumpTree: old.review !== 'pending' });
      });
      if (again) await told(user, personId, again);
      tree.invalidate();
      return eventView(await ownEvent(db, user, id));
    },

    async removeEvent(user, id) {
      me(user);
      await db.tx(async (q) => {
        const old = await ownEvent(q, user, id);
        const plan = new Plan();
        await planLifeEvent(q, plan, { op: 'delete', id });
        await plan.applyIn(q, { actor: actorOf(user), nowMs: now(), bumpTree: old.review !== 'pending' });
      });
      tree.invalidate();
    },

    async addPicture(user, body) {
      const personId = me(user);
      if (!deps.images) return refuse(503, 'unavailable', 'Pictures cannot be added at the moment.');
      if (!isPlainObject(body) || !isId(body.uploadId)) return refuse(400, 'invalid_input', 'Upload the picture first, then send {uploadId, …}.');
      const upload = await findPictureUpload({ db, blobs }, user.sub, body.uploadId, refuse);
      const { row, place } = pictureFields(body);
      const people = await peopleIn(personId, body.people);
      if (Number((await db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.media WHERE contributed_by = $1 AND origin = 'self'", [user.sub]))[0].n) >= MAX_STORY_PICTURES) return refuse(429, 'too_many', 'That is a great many pictures. Remove some first.');

      const { imageKey, avatarKey, ...result } = await preparePicture({ db, images: deps.images }, upload, isPlainObject(body.crop) ? (body.crop as unknown as Crop) : undefined, refuse);
      const id = newId(now(), 'self-');
      const profile = body.profile === true;
      let made: { id: string; fresh: boolean } | undefined;
      await db.tx(async (q) => {
        made = await contributionFor(q, user, personId);
        if (place) await ensurePlace(q, place);
        await q.execute(
          `INSERT INTO fh.media (id, s3_key, avatar_s3_key, kind, caption, year, taken_date, taken_year, width, height, place_id, place_text, position, origin, contributed_by, contribution_id, review, avatar_crop, created_at, updated_at, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'self', $14, $15, $16, $17, $18, $18, $14)`,
          [id, imageKey, avatarKey, profile ? 'portrait' : 'photo', row.caption ?? null, row.year ?? null, row.taken_date ?? null, row.taken_year ?? null, result.width, result.height, row.place_id ?? null, row.place_text ?? null, 100000 + (now() % 100000), user.sub, made.id, review, result.crop, nowIso()],
        );
        // one profile picture among the member's own: the newest choice
        if (profile) await q.execute("UPDATE fh.media_person SET is_profile_picture = false WHERE person_id = $1 AND media_id IN (SELECT id FROM fh.media WHERE origin = 'self' AND contributed_by = $2)", [personId, user.sub]);
        for (let i = 0; i < people.length; i++) {
          await q.execute('INSERT INTO fh.media_person (media_id, person_id, is_profile_picture, position, person_position, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)', [id, people[i], profile && people[i] === personId, i, 100000 + (now() % 100000), nowIso()]);
        }
        await q.execute('DELETE FROM fh.attachment WHERE id = $1', [upload.id]);
        await publicNow(q, { review });
      });
      if (made) await told(user, personId, made);
      if (review === 'approved') tree.invalidate();
      deps.log?.('story_picture_added', { review, profile, width: result.width, height: result.height });
      return pictureView(await ownPicture(db, user, id), await peopleOf(db, [id]));
    },

    async updatePicture(user, id, body) {
      const personId = me(user);
      if (!isPlainObject(body)) return refuse(400, 'invalid_input', 'Send the changes as JSON.');
      const { row, place } = pictureFields(body);
      const people = body.people !== undefined ? await peopleIn(personId, body.people) : undefined;
      const old = await ownPicture(db, user, id);
      if (body.crop !== undefined) {
        if (!deps.images) return refuse(503, 'unavailable', 'Pictures cannot be changed at the moment.');
        // the portrait is cut again from the processed picture; the upload is long gone
        const cut = await deps.images.process({ sourceKey: String(old.s3_key), imageKey: String(old.s3_key), avatarKey: String(old.avatar_s3_key), crop: isPlainObject(body.crop) ? (body.crop as unknown as Crop) : undefined, recrop: true });
        row.avatar_crop = cut.crop;
      }
      let again: { id: string; fresh: boolean } | undefined;
      await db.tx(async (q) => {
        if (place) await ensurePlace(q, place);
        if (old.contribution_status === 'declined') {
          again = await contributionFor(q, user, personId);
          row.contribution_id = again.id;
          row.review = review;
        }
        if (body.profile !== undefined) row.kind = body.profile === true ? 'portrait' : 'photo';
        const cols = Object.keys(row);
        if (cols.length) await q.execute(`UPDATE fh.media SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = $${cols.length + 2} WHERE id = $1`, [id, ...cols.map((c) => row[c]), nowIso()]);
        if (people) {
          const was = await q.query<Row>('SELECT person_id, is_profile_picture FROM fh.media_person WHERE media_id = $1', [id]);
          await q.execute('DELETE FROM fh.media_person WHERE media_id = $1', [id]);
          for (let i = 0; i < people.length; i++) {
            await q.execute('INSERT INTO fh.media_person (media_id, person_id, is_profile_picture, position, person_position, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)', [id, people[i], was.some((w) => w.person_id === people[i] && w.is_profile_picture === true), i, 100000 + (now() % 100000), nowIso()]);
          }
        }
        if (body.profile !== undefined) {
          if (body.profile === true) await q.execute("UPDATE fh.media_person SET is_profile_picture = false WHERE person_id = $1 AND media_id IN (SELECT id FROM fh.media WHERE origin = 'self' AND contributed_by = $2)", [personId, user.sub]);
          await q.execute('UPDATE fh.media_person SET is_profile_picture = $3 WHERE media_id = $1 AND person_id = $2', [id, personId, body.profile === true]);
        }
        await publicNow(q, old);
      });
      tree.invalidate();
      return pictureView(await ownPicture(db, user, id), await peopleOf(db, [id]));
    },

    async removePicture(user, id) {
      me(user);
      const old = await ownPicture(db, user, id);
      // the files first, every stored version: if the store refuses, the row still says where they are
      await blobs.remove(String(old.s3_key));
      if (old.avatar_s3_key) await blobs.remove(String(old.avatar_s3_key));
      await db.tx(async (q) => {
        await q.execute('DELETE FROM fh.media_person WHERE media_id = $1', [id]);
        await q.execute('DELETE FROM fh.media_journey WHERE media_id = $1', [id]);
        await q.execute('DELETE FROM fh.media WHERE id = $1', [id]);
        await publicNow(q, old);
      });
      tree.invalidate();
    },

    async pictureUrl(user, id, avatar) {
      if (!isId(id)) return null;
      const row = (await db.query<Row>("SELECT s3_key, avatar_s3_key, contributed_by, review, hidden_at FROM fh.media WHERE id = $1 AND origin = 'self'", [id]))[0];
      if (!row) return null;
      const mine = row.contributed_by === user.sub;
      if (row.hidden_at !== null && !user.isAdmin) return null;
      if (row.review === 'pending' && !mine && !user.isAdmin) return 'forbidden';
      const key = avatar && row.avatar_s3_key ? String(row.avatar_s3_key) : String(row.s3_key);
      return blobs.presign(key, { expiresIn: 300, signingDate: new Date(now()), contentType: 'image/jpeg', cacheControl: 'private, no-store' });
    },

    async queue(status) {
      const wanted = status === 'approved' || status === 'declined' ? status : 'pending';
      const snap = await tree.get();
      const rows = await db.query<Row>('SELECT c.*, a.email, a.given_name, a.family_name FROM fh.contribution c JOIN fh.account a ON a.id = c.account_id WHERE c.status = $1 ORDER BY c.created_at LIMIT 200', [wanted]);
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
          by: { sub: c.account_id, name: `${c.given_name ?? ''} ${c.family_name ?? ''}`.trim(), email: c.email },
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
        if (!c) return refuse(404, 'not_found', 'No such contribution.');
        if (c.status !== 'pending') return refuse(409, 'already_decided', 'That has already been decided.');
        // approved: part of the record for everyone. declined: back to being seen by its author and
        // the administrators only (each entry can still be changed and sent again, or removed).
        const to = status === 'approved' ? 'approved' : 'pending';
        let target = id;
        let remaining = 0;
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
        const events = await q.execute('UPDATE fh.event SET review = $2, updated_at = $3 WHERE contribution_id = $1', [id, to, at]);
        const pictures = await q.execute('UPDATE fh.media SET review = $2, updated_at = $3 WHERE contribution_id = $1', [id, to, at]);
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
