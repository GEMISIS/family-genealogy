/* Pictures and their tags: the shapes, and one typed call per route.

   A tag says that a person is in a picture; it may carry a region (where in the picture, as fractions of
   its width and height from the top left corner, so it holds at any display size), the words written there
   (a name on a headstone or a document) and a place in the row from left to right. A tag has no kind of its
   own: whether a mark is a face or a name on a stone is read from the picture's kind.

   - `GET /api/media` lists every picture with the people in it (`people`) and, when somebody has said, where
     it was taken (`place`, a town).
   - `GET /api/media/tags` → `{tags: {"<media id>": [{personId, region, label, order}]}}`: every tag that says
     more than "is in it", for all pictures at once.
   - `POST /api/media/{id}/tags` `{personId, region?, label?, order?}`, `PATCH …/tags/{personId}`
     `{region?, label?, order?}`, `DELETE …/tags/{personId}?reason=` → 200 `{applied: true, media, tags, pending}`
     for an administrator, 202 `{applied: false, suggestionId, media, tags, pending}` for a member, whose
     request waits as a suggestion of kind `tag` (`proposed.tag = {op, mediaId, personId, region?, label?, order?}`).
   - `DELETE /api/media/{id}/tags/pending/{suggestionId}` → `{ok: true}`: the member takes back a tag of their
     own that still waits.
   - `GET /api/media/{id}` → `{media, tags, pending}`: one picture read again (after an administrator decided a tag on it).
   - `POST /api/admin/suggestions/{id}/decision` `{decision: "approve" | "reject"}`: an administrator decides a tag
     that waits without leaving the picture (the same review queue as the admin pages).
   - The tags that wait are read once for all pictures: a member's own from their suggestions
     (`GET /api/suggestions`), everyone's for an administrator from the review queue.
   - The static build has no routes: a picture's tags come with it in `data/media.json`
     (`tags: [{person: "<person id>", region: {x, y, w, h} | null, label?, order?}]`), read by `tagsIn`. */
import { api, enc, qs, store } from './store.ts';
import type { Media, Suggestion } from './types.ts';

declare module './types.ts' {
  interface Media {
    /** where the picture was taken (a town), when somebody has said */
    place?: string;
  }
}

/** Where in a picture: fractions of its width and height (0–1), from its top left corner. */
export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One person in one picture. */
export interface PhotoTag {
  /** person id */
  person: string;
  region: Region | null;
  /** what is written there (a name on a stone or a document); null for a face */
  label: string | null;
  /** place in the row from left to right when somebody has said (1 = leftmost) */
  order: number | null;
}

/** A tag that waits for an administrator. */
export interface PendingTag {
  /** the suggestion that carries it */
  id: string;
  op: 'add' | 'move' | 'remove';
  person: string | null;
  region: Region | null;
  label: string | null;
  order: number | null;
  /** asked for by the caller (an administrator sees everyone's) */
  mine: boolean;
  created: string;
}

export interface PhotoView {
  tags: PhotoTag[];
  pending: PendingTag[];
}

export interface TagAnswer extends PhotoView {
  /** true: it shows at once (an administrator's); false: it waits for an administrator */
  applied: boolean;
  suggestionId?: string;
}

/** What a tag request carries. `undefined` leaves a part as it is; `null` clears it. */
export interface TagBody {
  region?: Region | null;
  label?: string | null;
  order?: number | null;
}

/** A picture as the listing gives it, with what the static build adds. */
export type Photo = Media & {
  /** static build: the people in the picture with their regions */
  tags?: unknown;
};

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null; }
function frac(x: unknown): number | null { return typeof x === 'number' && isFinite(x) && x >= 0 && x <= 1 ? x : null; }

/** A region as sent, or null when it is not four fractions inside the picture. */
export function regionOf(x: unknown): Region | null {
  if (!isRecord(x)) return null;
  const rx = frac(x.x), ry = frac(x.y), rw = frac(x.w), rh = frac(x.h);
  if (rx === null || ry === null || rw === null || rh === null || rw <= 0 || rh <= 0) return null;
  return { x: rx, y: ry, w: Math.min(rw, 1 - rx), h: Math.min(rh, 1 - ry) };
}
function personOf(x: unknown): string | null {
  if (typeof x === 'string' && x) return x;
  if (isRecord(x) && typeof x.id === 'string' && x.id) return x.id;
  return null;
}
function tagOf(x: unknown): PhotoTag | null {
  if (!isRecord(x)) return null;
  const person = personOf(x.person) || personOf(x.personId);
  if (!person) return null;
  return { person, region: regionOf(x.region), label: typeof x.label === 'string' && x.label ? x.label : null, order: typeof x.order === 'number' && isFinite(x.order) ? x.order : null };
}
function tagList(x: unknown): PhotoTag[] {
  const out: PhotoTag[] = [];
  if (Array.isArray(x)) x.forEach((t) => { const tag = tagOf(t); if (tag && !out.some((o) => o.person === tag.person)) out.push(tag); });
  return out;
}
function pendingOf(x: unknown): PendingTag | null {
  if (!isRecord(x) || typeof x.id !== 'string') return null;
  const op = x.op === 'move' || x.op === 'remove' ? x.op : 'add';
  return { id: x.id, op, person: personOf(x.person), region: regionOf(x.region), label: typeof x.label === 'string' && x.label ? x.label : null, order: typeof x.order === 'number' ? x.order : null, mine: x.mine === true, created: typeof x.created === 'string' ? x.created : '' };
}
function viewOf(j: unknown): PhotoView {
  const r = isRecord(j) ? j : {}, pending: PendingTag[] = [];
  if (Array.isArray(r.pending)) r.pending.forEach((p) => { const t = pendingOf(p); if (t) pending.push(t); });
  return { tags: tagList(r.tags), pending };
}
function answerOf(j: unknown): TagAnswer {
  const r = isRecord(j) ? j : {}, out: TagAnswer = { ...viewOf(j), applied: r.applied === true };
  if (typeof r.suggestionId === 'string') out.suggestionId = r.suggestionId;
  return out;
}

/** The people of a picture: those with a mark (`marked`: the static build's own `tags`, or the API's tags
    for that picture) and, after them, everyone else the picture lists, without a region. */
export function tagsIn(m: Photo, marked?: PhotoTag[]): PhotoTag[] {
  const tags = marked ? marked.slice() : tagList(m.tags), listed = m.people || [];
  /* someone listed but not marked is still in the picture */
  listed.forEach((id) => { if (!tags.some((t) => t.person === id)) tags.push({ person: id, region: null, label: null, order: null }); });
  return tags;
}

const path = (mediaId: string): string => '/api/media/' + enc(mediaId);

/* a suggestion of kind `tag` that still waits, as the tag it asks for */
function waitingOf(s: Suggestion, mine: boolean): { mediaId: string; tag: PendingTag } | null {
  const t = s.proposed ? s.proposed.tag : null;
  if (String(s.kind) !== 'tag' || s.status !== 'pending' || !isRecord(t) || typeof t.mediaId !== 'string') return null;
  const tag = pendingOf({ id: s.id, op: t.op, person: t.personId, region: t.region, label: t.label, order: t.order, mine, created: s.created });
  return tag ? { mediaId: t.mediaId, tag } : null;
}

export const photosApi = {
  /** → every tag that says more than "is in it" (a region, the words written there, a place in the row), by picture */
  tags: (): Promise<Record<string, PhotoTag[]>> =>
    api<{ tags?: unknown }>('GET', '/api/media/tags').then((j) => {
      const out: Record<string, PhotoTag[]> = {}, all = isRecord(j.tags) ? j.tags : {};
      Object.keys(all).forEach((id) => { out[id] = tagList(all[id]); });
      return out;
    }),
  /** → the tags that wait for an administrator, by picture: the caller's own; for an administrator, everyone's */
  waiting: (user: { sub: string; isAdmin: boolean }): Promise<Record<string, PendingTag[]>> =>
    (user.isAdmin ? api<{ suggestions?: Suggestion[] }>('GET', '/api/admin/suggestions' + qs({ status: 'pending' })).then((j) => j.suggestions || []) : store.mySuggestions()).then((list) => {
      const out: Record<string, PendingTag[]> = {};
      /* oldest first, as the picture's own answer lists them */
      list.slice().reverse().forEach((s) => { const w = waitingOf(s, user.isAdmin ? !!s.by && s.by.sub === user.sub : true); if (w) (out[w.mediaId] = out[w.mediaId] || []).push(w.tag); });
      return out;
    }),
  /** tags a person (or, for someone already named on the picture, marks where they are) */
  add: (mediaId: string, personId: string, body: TagBody): Promise<TagAnswer> =>
    api<unknown>('POST', path(mediaId) + '/tags', { personId, ...body }).then(answerOf),
  /** another region, other words or another place in the row */
  move: (mediaId: string, personId: string, body: TagBody): Promise<TagAnswer> =>
    api<unknown>('PATCH', path(mediaId) + '/tags/' + enc(personId), body).then(answerOf),
  /** `reason` (an administrator's, optional) is kept with the change */
  remove: (mediaId: string, personId: string, reason?: string): Promise<TagAnswer> =>
    api<unknown>('DELETE', path(mediaId) + '/tags/' + enc(personId) + (reason ? qs({ reason }) : '')).then(answerOf),
  /** A member takes back a tag of their own that still waits (`404`: none of theirs waits under that id; `409 already_decided`). */
  withdraw: (mediaId: string, suggestionId: string): Promise<void> =>
    api<{ ok: boolean }>('DELETE', path(mediaId) + '/tags/pending/' + enc(suggestionId)).then(() => undefined),
  /** → one picture's tags and the tags of it that wait (`GET /api/media/{id}`) */
  view: (mediaId: string): Promise<PhotoView> => api<unknown>('GET', path(mediaId)).then(viewOf),
  /** An administrator approves or turns down a tag that waits, through the ordinary review queue
      (`POST /api/admin/suggestions/{id}/decision`; `409 conflict` when it can no longer be applied as asked). */
  decide: (suggestionId: string, decision: 'approve' | 'reject', note?: string): Promise<void> =>
    /* turning a request down takes the reason (`note`, 3 to 300 characters): the person who sent it is told */
    api<unknown>('POST', '/api/admin/suggestions/' + enc(suggestionId) + '/decision', note ? { decision, note } : { decision }).then(() => undefined),
};
