/**
 * Pictures a page at a time (`GET /api/pictures`, docs/spec.md, "Pictures, namesakes and places"): which ones a
 * list holds and in what order is the pages' own code (web/src/photo-kinds.ts).
 *
 * Only `snap.media` is read, the same list `GET /api/media` sends: db/tree-store.ts `loadRecord` puts in it
 * approved pictures that are not hidden, so a picture that still waits for an administrator, or one hidden or
 * removed, is in no answer here to anybody (its sender and the administrators open a waiting one through
 * `GET /api/story/pictures/{id}/file`).
 */
import { adminText, foldWords, holdsWords, nearFirst, profileOrder, shownPictures, storyText } from '../../../../web/src/photo-kinds.ts';
import type { Viewer } from './relative';
import type { MarkedTag, Snapshot } from './snapshot';
import { marksOf } from './snapshot';
import type { Media } from './types';
import { pageWithCast } from './viewer';
import type { PersonView } from './viewer';

export const PICTURES_DEFAULT_LIMIT = 60;
export const PICTURES_MAX_LIMIT = 200;

export interface PictureAsk {
  /** One person's pictures; else the gallery's. */
  person: string | null;
  /** Narrows to pictures naming one of these (the gallery only). */
  ancestors: ReadonlySet<string> | null;
  kind: string;
  q: string;
  /** These pictures and no others, in the order asked. */
  ids: string[] | null;
  /** Those left out of the gallery too, and words match the id: the admin pages' search. */
  all: boolean;
  /** Pictures naming more of these people come first. */
  first: string[];
  /** A person's pictures as their profile shows them. */
  profile: boolean;
  /** A picture left out of the gallery that is listed all the same. */
  keep: string;
}

/** The words of each picture as each search reads them, made when first searched. */
const texts = new WeakMap<Snapshot, { story: Map<Media, string>; admin: Map<Media, string> }>();

function matching(snap: Snapshot, list: readonly Media[], ask: PictureAsk): Media[] {
  let kept = texts.get(snap);
  if (!kept) texts.set(snap, (kept = { story: new Map(), admin: new Map() }));
  const [made, textOf] = ask.all ? [kept.admin, adminText] : [kept.story, storyText];
  const nameOf = (id: string) => {
    const i = snap.index.pos.get(id);
    return i === undefined ? undefined : snap.index.light[i].name;
  };
  const typed = ask.all ? ask.q.toLowerCase() : foldWords(ask.q);
  return list.filter((m) => {
    let text = made.get(m);
    if (text === undefined) made.set(m, (text = textOf(m, nameOf)));
    return holdsWords(text, typed);
  });
}

/** Every picture that answers the question, in order. */
export function listPictures(snap: Snapshot, ask: PictureAsk): Media[] {
  const from = ask.ids ? ask.ids.flatMap((id) => snap.mediaById.get(id) ?? []) : snap.media;
  let list = shownPictures(from, { who: ask.person, anc: ask.ancestors, kind: ask.kind, keep: ask.keep, all: ask.all || ask.ids !== null });
  if (ask.q) list = matching(snap, list, ask);
  if (ask.first.length) list = nearFirst(list, new Set(ask.first));
  if (ask.profile && ask.person) list = profileOrder(list, ask.person);
  return list;
}

export interface PicturesPage {
  total: number;
  /** Where in the list the first picture here is: the next page starts at `offset + pictures.length`. */
  offset: number;
  /** How many pictures the record holds at all. */
  inRecord: number;
  pictures: (Media & { tags: MarkedTag[] })[];
  /** Everyone named in them, as whoever is looking sees them. */
  cast: PersonView[];
}

/**
 * One page of `list`. With no `offset`, the page holding `around` (which the list has), else the first. A page
 * may be shorter than `limit`: pictures and the people in them together stop at `PEOPLE_MAX_BYTES`.
 */
export function picturesPage(snap: Snapshot, list: readonly Media[], ask: { offset: number | null; limit: number; around: string }, me: Viewer | null): PicturesPage {
  const take = (from: number) =>
    pageWithCast(
      snap,
      list.slice(from, from + ask.limit).map((m) => ({ ...m, tags: marksOf(snap.tags.get(m.id) ?? []) })),
      (m) => (m.avatarFor ? [...(m.people ?? []), m.avatarFor] : (m.people ?? [])),
      me,
    );
  const at = ask.offset === null && ask.around ? list.findIndex((m) => m.id === ask.around) : -1;
  let offset = ask.offset ?? (at < 0 ? 0 : at - (at % ask.limit));
  let page = take(offset);
  // a page cut short before the picture asked for starts at that picture instead
  if (at >= offset + page.rows.length) page = take((offset = at));
  return { total: list.length, offset, inRecord: snap.media.length, pictures: page.rows, cast: page.cast };
}
