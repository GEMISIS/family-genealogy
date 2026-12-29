/**
 * New pictures of a story: photographs its writer adds while writing, which become pictures of the
 * gallery in their own right.
 *
 * What the site's editor sends (`POST /api/stories`, `PUT /api/stories/:slug`): in the markdown, and
 * as `hero`, a new picture is written `upload:<upload id>` where one of the gallery is
 * `picture:<id>` (`![caption](upload:<upload id>)`), and `pictures` may carry what is known of each:
 * `[{uploadId, caption?, date?, place?, people?}]`, the fields a picture of the gallery has.
 *
 * `upload:` is only how a picture is sent. Before anything is stored each upload is made a picture
 * exactly as one added on a person's page is (`preparePicture`, `storeWaitingPicture`): re-encoded
 * without its metadata, stored with `review = 'pending'` (its sender and the administrators can open
 * it, nobody else), and the reference rewritten to `picture:<its id>`. So a story, waiting or
 * published, never holds an `upload:` reference.
 *
 * An administrator's save keeps the pictures (`planKeepPicture`) in the transaction that publishes
 * the story. A member's draft names them in the suggestion's `proposed.pictures`; approving it keeps
 * those the approved text still shows in that same transaction, and drops the others. Withdrawn or
 * removed for good, they go; turned down, they stay with the draft, which its writer may change and
 * send again (`picture:<id>` of a waiting picture is accepted from the member whose draft holds it).
 *
 * An assistant's come the same way (mcp/web-files.ts): it names each by its web address, the file is fetched
 * into an upload of the member it works for, and `page` and `credit` say where it was found and whose it is.
 *
 * The life story on a person's page takes new pictures in the same way (core/profile-changes.ts): they
 * wait with the change (`change.pictures`), are kept with it, and go when it is turned down.
 */
import type { Crop, BlobStore, ImageProcessor } from '../ports';
import type { Db, Row } from '../db/types';
import { selectIn } from '../db/sync';
import { ProfileError } from './profile-approvals';
import type { PictureOrigin, PictureWords } from './profile-life';
import { discardWaitingPicture, pictureOrigin, picturePeople, pictureWords, storeWaitingPicture } from './profile-life';
import type { Snapshot } from './snapshot';
import { MAX_STORY_PICTURES, findPictureUpload, preparePicture } from './story';
import { LIFE_STORY, STORY, storyMdRefs } from './story-md';
import { SuggestionError } from './suggestions';
import type { SessionUser } from './types';
import { isId, isPlainObject } from './validate';

export const MAX_NEW_PICTURES = 10;

/** A waiting picture of a draft, as `proposed.pictures` holds it. Shown from `/api/story/pictures/<id>/file`. */
export interface DraftPicture {
  id: string;
  caption?: string;
  date?: string;
  place?: string;
  people?: string[];
  /** Where it was found and whose it is, when it came from the web. */
  page?: string;
  credit?: string;
  w?: number;
  h?: number;
}

export interface PictureDeps {
  db: Db;
  blobs: BlobStore;
  images?: ImageProcessor;
  now: () => number;
  /** The story is only looked at: the uploads it names are not there yet, and `store` is not called. */
  toCome?: boolean;
  /** Which of the people in a new picture are to be asked first (core/hand.ts): they are left off it, and named in `asks`. */
  asks?: (people: readonly string[]) => Promise<string[]>;
}

const refuse = (status: number, code: string, message: string): never => {
  throw new SuggestionError(status, code, message);
};

const UPLOAD_LINE_RE = /^( {0,3}!\[.*\]\()upload:([^()\s]+)(\)[ \t]*)$/gm;
const UPLOAD_RE = /^upload:([^()\s]+)$/;

/** The waiting pictures a suggestion's `proposed` (or a change to a page) names. */
export function draftPictures(proposed: unknown): DraftPicture[] {
  const list = isPlainObject(proposed) ? proposed.pictures : undefined;
  return Array.isArray(list) ? list.filter((p): p is DraftPicture => isPlainObject(p) && isId(p.id)) : [];
}

/** The pictures stored waiting for a change to a person's page: the one it adds, or the new ones of a life story. */
export function waitingPicturesOf(change: Record<string, unknown>): string[] {
  const { op } = change;
  return [...(isPlainObject(op) && op.op === 'picture-add' && isId(op.mediaId) ? [op.mediaId] : []), ...draftPictures(change).map((p) => p.id)];
}

/** Whether a story (its text or its cover) shows a picture. */
export function shows(story: { markdown: string; hero?: string }): (id: string) => boolean {
  const used = new Set(storyMdRefs(story.markdown).media);
  if (story.hero) used.add(story.hero);
  return (id) => used.has(id);
}

export interface SentPictures {
  markdown: string;
  hero?: unknown;
  /** Ids the text may show although the gallery does not have them yet. */
  ids: ReadonlySet<string>;
  /**
   * Makes the uploads waiting pictures (which uses them up) and gives the story as it is stored. Call it
   * once everything else that may be refused has been looked at, and `drop` when the story is then not stored.
   */
  store(): Promise<{ markdown: string; hero?: unknown; pictures: DraftPicture[]; asks: { mediaId: string; personId: string }[] }>;
  /** Everybody said to be in the new pictures. */
  people?: string[];
  drop(): Promise<void>;
}

/**
 * Reads the new pictures of a story as sent. Nothing is changed yet: until `store`, each stands in the
 * text under its upload's id. `page`: the text is the life story of that person, who is in each picture
 * unless `people` says who is. Throws SuggestionError.
 */
export async function readStoryPictures(deps: PictureDeps, user: SessionUser, snap: Snapshot, sent: { markdown: string; hero?: unknown; pictures?: unknown }, page?: string): Promise<SentPictures> {
  // before anything is looked for in it; the whole of the check follows once its pictures are known (story-md.ts)
  const rule = page === undefined ? STORY : LIFE_STORY;
  if (sent.markdown.length > rule.max * 2) return refuse(400, page === undefined ? 'invalid_story' : 'invalid_change', `${rule.a} is at most ${rule.max} characters.`);
  const uploads: string[] = [];
  const want = (id: string): string => {
    if (!isId(id)) return refuse(400, 'invalid_upload', 'A picture of the story could not be found. Choose it again.');
    if (!uploads.includes(id)) uploads.push(id);
    return `picture:${id}`;
  };
  const markdown = sent.markdown.replace(/\r\n?/g, '\n').replace(UPLOAD_LINE_RE, (_all, before: string, id: string, after: string) => `${before}${want(id)}${after}`);
  const asHero = typeof sent.hero === 'string' ? UPLOAD_RE.exec(sent.hero) : null;
  if (asHero) want(asHero[1] as string);
  const hero = asHero ? asHero[1] : sent.hero;
  if (uploads.length > MAX_NEW_PICTURES) return refuse(400, 'too_many', `At most ${MAX_NEW_PICTURES} new pictures at a time. Send these first, then add the others.`);

  // pictures of the caller's own that wait with an earlier draft of theirs
  const shown = storyMdRefs(markdown).media.concat(typeof hero === 'string' ? [hero] : []);
  const unknown = [...new Set(shown)].filter((id) => !uploads.includes(id) && !snap.mediaById.has(id));
  const carried = unknown.length && page === undefined ? (await ownDraftPictures(deps.db, user.sub)).filter((p) => unknown.includes(p.id)) : [];

  const told = new Map<string, Record<string, unknown>>();
  if (sent.pictures !== undefined && sent.pictures !== null) {
    if (!Array.isArray(sent.pictures) || sent.pictures.length > 50) return refuse(400, page === undefined ? 'invalid_story' : 'invalid_change', 'pictures must be a list of {uploadId, caption?, date?, place?, people?}.');
    for (const p of sent.pictures) if (isPlainObject(p) && typeof p.uploadId === 'string') told.set(p.uploadId, p);
  }
  const fresh: { upload: Row; words: PictureWords & PictureOrigin; people: string[] }[] = [];
  if (uploads.length) {
    if (!deps.images) return refuse(503, 'unavailable', 'Pictures cannot be added at the moment.');
    if (!user.isAdmin && Number((await deps.db.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.media WHERE contributed_by = $1 AND origin = 'self'", [user.sub]))[0]?.n ?? 0) + uploads.length > MAX_STORY_PICTURES) return refuse(429, 'too_many', 'That is a great many pictures. Remove some first.');
  }
  for (const id of uploads) {
    const raw = told.get(id) ?? {};
    let words: PictureWords & PictureOrigin;
    let people: string[];
    try {
      words = { ...pictureWords(raw), ...pictureOrigin(raw) };
      people = picturePeople(raw.people ?? (page === undefined ? [] : [page]), (p) => snap.index.pos.has(p));
    } catch (e) {
      if (e instanceof ProfileError) return refuse(e.status, e.code, e.message);
      throw e;
    }
    fresh.push({ upload: deps.toCome ? { id } : await findPictureUpload(deps, user.sub, id, refuse), words, people });
  }

  const made = new Map<string, DraftPicture>();
  const asks: { mediaId: string; personId: string }[] = [];
  const drop = async (): Promise<void> => {
    for (const p of made.values()) await discardWaitingPicture(deps.db, deps.blobs, p.id);
    made.clear();
  };
  return {
    markdown,
    ...(hero !== undefined ? { hero } : {}),
    ids: new Set([...uploads, ...carried.map((p) => p.id)]),
    drop,
    people: [...new Set(fresh.flatMap((f) => f.people))],
    async store() {
      try {
        // read at the same time (each is its own run of the image function), stored one after the other
        const read = await Promise.allSettled(fresh.map(({ upload }) => preparePicture({ db: deps.db, images: deps.images as ImageProcessor }, upload, undefined as Crop | undefined, refuse)));
        const failed = read.find((r) => r.status === 'rejected');
        if (failed) {
          for (const r of read) if (r.status === 'fulfilled') for (const key of [r.value.imageKey, r.value.avatarKey]) await deps.blobs.remove(key);
          throw failed.reason;
        }
        for (const [i, { upload, words, people: said }] of fresh.entries()) {
          const ask = (await deps.asks?.(said)) ?? [];
          const people = said.filter((p) => !ask.includes(p));
          const picture = (read[i] as PromiseFulfilledResult<Awaited<ReturnType<typeof preparePicture>>>).value;
          const id = await storeWaitingPicture(deps.db, people, { ...picture, uploadId: String(upload.id) }, words, { accountId: user.sub, origin: user.isAdmin ? 'admin' : 'self', nowMs: deps.now(), portrait: false });
          asks.push(...ask.map((personId) => ({ mediaId: id, personId })));
          const place = typeof words.place === 'string' ? words.place : words.place?.name;
          made.set(String(upload.id), { id, ...(words.caption ? { caption: words.caption } : {}), ...(words.date ? { date: words.date } : {}), ...(place ? { place } : {}), ...(people.length ? { people } : {}), ...(words.page ? { page: words.page } : {}), ...(words.credit ? { credit: words.credit } : {}), w: picture.width, h: picture.height });
        }
      } catch (e) {
        await drop();
        throw e;
      }
      const now = (id: string): string => made.get(id)?.id ?? id;
      const stored = markdown.replace(/^( {0,3}!\[.*\]\(picture:)([^()\s]+)(\)[ \t]*)$/gm, (_all, before: string, id: string, after: string) => `${before}${now(id)}${after}`);
      return { markdown: stored, ...(hero !== undefined ? { hero: typeof hero === 'string' ? now(hero) : hero } : {}), pictures: [...made.values(), ...carried], asks };
    },
  };
}

/** The pictures that still wait with the drafts an account has sent. */
async function ownDraftPictures(db: Db, accountId: string): Promise<DraftPicture[]> {
  const rows = await db.query<{ proposed: unknown }>("SELECT proposed FROM fh.suggestion WHERE kind = 'story' AND author_id = $1 AND status <> 'approved' AND hidden_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 200", [accountId]);
  const all = new Map(rows.flatMap((r) => draftPictures(r.proposed)).map((p) => [p.id, p]));
  if (!all.size) return [];
  const there = await selectIn<Row>(db, 'SELECT id FROM fh.media', 'id', [...all.keys()], "AND review = 'pending' AND hidden_at IS NULL");
  return there.map((r) => all.get(String(r.id)) as DraftPicture);
}

/** Drops waiting pictures of a draft that is no longer to be, except those another waiting draft of the same account holds. */
export async function dropDraftPictures(db: Db, discard: (mediaId: string) => Promise<void>, draft: { id: string; author_id: string }, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const others = await db.query<{ proposed: unknown }>("SELECT proposed FROM fh.suggestion WHERE kind = 'story' AND author_id = $1 AND status = 'pending' AND id <> $2", [draft.author_id, draft.id]);
  const held = new Set(others.flatMap((r) => draftPictures(r.proposed)).map((p) => p.id));
  for (const id of ids) if (!held.has(id)) await discard(id);
}
