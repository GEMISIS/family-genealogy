/* What a story needs before it is drawn: the people it names (people-cache.ts) and its pictures, each by id. Online the
   browser holds neither whole, so a page asks first (`needDrawing`) and then draws; a link is taken off only when the
   server knows nobody by that id (`A.absent`), never because somebody has not been asked for.

   Pictures: those that came with a story or a life story (`refs.media`), else `GET /api/pictures?ids=`, kept in the one
   place every page looks (photos-api.ts). The read-only build holds every picture, and nothing here asks for anything there.

   Some HTML is built at once, by a caller that does not wait (a card of the review queue, a card in the editor):
   `later` leaves a place in it, which is filled when what it shows has arrived. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { held, looking } from './people-cache.ts';
import { needPictures, pictureHeard, pictureOf, pictureSaid } from './photos-api.ts';
import { namedBy } from './story-named.ts';
import type { Named, Nameable } from './story-named.ts';
import type { LightPerson, Media } from './types.ts';

const esc = u.esc;
/* An administrator linked to nobody reads the stories that wait, but the record itself is closed to them: nothing is
   asked for, links go by id, and what has no name or picture here is left out. */
const closed = (): boolean => !!st.api && !st.loaded;

/** Pictures that came with a story or a life story (`refs.media`): they are not asked for again. */
export function learnPictures(list: Record<string, Media> | null | undefined): void { if (list) pictureHeard(Object.values(list).filter((m) => m && m.id)); }

/** What else is drawn beside a text: the places to visit and the journeys on its cards, and pictures that came with it. */
export interface Beside {
  places?: readonly { entry: { media?: string; people?: readonly { id: string }[] } }[];
  journeys?: Record<string, { people: readonly string[] }>;
  pictures?: Record<string, Media> | null;
  /** new pictures that wait with a draft: they are drawn from what came with it, and the gallery is not asked for them */
  waiting?: Record<string, Media> | null;
}
function all(docs: readonly (string | Nameable | null | undefined)[], beside: Beside): Named {
  learnPictures(beside.pictures);
  const named = namedBy(...docs), places = beside.places || [];
  return {
    people: named.people.concat(places.flatMap((x) => (x.entry.people || []).map((q) => q.id)), Object.values(beside.journeys || {}).flatMap((j) => j.people)),
    media: named.media.concat(places.flatMap((x) => x.entry.media || [])).filter((id) => !(beside.waiting || {})[id]),
  };
}
/* who is in these pictures: the viewer names them when one is enlarged */
const inThem = (ids: readonly string[]): string[] => ids.flatMap((id) => { const m = pictureOf(id); return m ? [...(m.people || []), ...(m.avatarFor ? [m.avatarFor] : [])] : []; });
/** Whether all of it can be drawn now. */
export function canDraw(docs: readonly (string | Nameable | null | undefined)[], beside: Beside = {}): boolean {
  const named = all(docs, beside);
  return closed() || held.ready(named.people, looking.as) && named.media.every(pictureSaid) && held.ready(inThem(named.media), looking.as);
}
/** Resolves when everyone and every picture these texts name, and those beside them, are here, with who is in the pictures. */
export function needDrawing(docs: readonly (string | Nameable | null | undefined)[], beside: Beside = {}): Promise<void> {
  const named = all(docs, beside);
  if (closed()) return Promise.resolve();
  return Promise.all([A.need(named.people), needPictures(named.media).then(() => A.need(inThem(named.media)))]).then(() => undefined);
}

/* ---------- places left in HTML built at once ---------- */

let places = 0;
/** A place in some HTML, which `draw` fills once `ready` resolves (nothing, when it fails or the place has gone).
    `frame` writes what holds the place meanwhile, with the given attribute on it. */
export function later(ready: Promise<void>, draw: () => string, frame = (mark: string): string => '<span ' + mark + '></span>'): string {
  const key = String(++places), mark = 'data-sto-later="' + key + '"';
  ready.then(() => {
    const at = document.querySelector('[' + mark + ']');
    if (at) at.outerHTML = draw();
  }, () => { /* left empty: what is around it reads all the same */ });
  return frame(mark);
}
/** Someone, drawn by `draw` once it is known whether the record has them (undefined: it does not). */
export function personSlot(id: string, draw: (p: LightPerson | undefined) => string): string {
  const now = held.P[id];
  if (now || closed() || held.ready([id], looking.as)) return draw(now);
  return later(A.need([id]), () => draw(held.P[id]));
}
/** A picture, the same way. */
export function pictureSlot(id: string, draw: (m: Media | undefined) => string): string {
  const now = pictureOf(id);
  if (now || closed() || pictureSaid(id)) return draw(now);
  return later(needPictures([id]), () => draw(pictureOf(id)));
}
/** Someone's name in a line, a link with `link`; their id when the record has nobody by it. */
export function nameSlot(id: string, link?: boolean): string {
  return personSlot(id, (p) => (p ? (link ? '<a href="#p-' + esc(id) + '">' + esc(p.name) + '</a>' : esc(p.name)) : esc(id)));
}
