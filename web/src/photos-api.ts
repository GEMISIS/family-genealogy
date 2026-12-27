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
   - Someone not in the tree yet: `POST /api/media/{id}/tags` `{newPerson, region?, label?, order?}` (no `personId`).
   - "This is someone else", ONE request: `POST /api/media/{id}/tags/{wrongPersonId}/replace` `{personId | newPerson,
     region?, label?, order?}`. Both answer as above, with `personId` when an administrator's call made someone;
     an administrator's call that names someone of a name already in the tree is refused `409 namesake_exists`
     unless it carries `allowDuplicate: true` (a member's waits, and the administrator decides).
   - `GET /api/media/{id}` → `{media, tags, pending, declined}`: one picture read again; `declined` is the caller's
     own requests on it that an administrator turned down, each with the reason (`note`).
   - `POST /api/admin/suggestions/{id}/decision`: an administrator decides a tag that waits without leaving the
     picture (the same review queue as the admin pages): `{decision: "approve"}`, for someone new also
     `{…, person}` (as corrected), `{…, existingPersonId}` (tag someone already in the tree, make nobody) and
     `allowDuplicate: true`; or `{decision: "reject", note}`, the reason (3 to 300 characters) being required.
   - The tags that wait are read once for all pictures: a member's own from their suggestions
     (`GET /api/suggestions`), everyone's for an administrator from the review queue.
   - The static build has no routes: a picture's tags come with it in `data/media.json`
     (`tags: [{person: "<person id>", region: {x, y, w, h} | null, label?, order?}]`), read by `tagsIn`. */
import { api, enc, everyPart, qs, store } from './store.ts';
import type { NewPersonProposal, NewPersonRelation } from './person-match.ts';
import type { Media, Suggestion } from './types.ts';

export type { NewPersonProposal };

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

/** An entry already in the record that someone proposed may be (the API's `LikelyPerson`; administrators only). */
export interface Candidate {
  personId: string;
  name: string;
  born: number | null;
  died: number | null;
  /** the parents' names */
  parents: string[];
  /** `name`: exactly that name; the others: the name fits, with the birth year the same or another */
  match: string;
}

/** A tag that waits for an administrator. */
export interface PendingTag {
  /** the suggestion that carries it */
  id: string;
  op: 'add' | 'move' | 'remove' | 'replace';
  /** the person to be tagged (for a replace, the right one); null for someone not in the tree yet */
  person: string | null;
  /** the name of `person` as the answer gave it (they may not be in the index yet) */
  personName: string;
  /** for a replace: the person the box names now */
  replaces: string | null;
  replacesName: string;
  /** someone not in the tree yet, as proposed */
  newPerson: NewPersonProposal | null;
  /** administrators only, with `newPerson`: entries already in the record it may be */
  candidates: Candidate[];
  region: Region | null;
  label: string | null;
  order: number | null;
  /** asked for by the caller (an administrator sees everyone's) */
  mine: boolean;
  created: string;
}

/** One of the caller's own requests on a picture that an administrator turned down. */
export interface DeclinedTag {
  id: string;
  op: PendingTag['op'];
  person: string | null;
  personName: string;
  replaces: string | null;
  replacesName: string;
  newPerson: NewPersonProposal | null;
  region: Region | null;
  label: string | null;
  order: number | null;
  decidedAt: string;
  /** why, in the administrator's words */
  note: string;
}

export interface PhotoView {
  tags: PhotoTag[];
  pending: PendingTag[];
  /** the caller's own turned-down requests on the picture (only `GET /api/media/{id}` and the tag answers give them) */
  declined: DeclinedTag[];
}

export interface TagAnswer extends PhotoView {
  /** true: it shows at once (an administrator's); false: it waits for an administrator */
  applied: boolean;
  suggestionId?: string;
  /** the person an administrator's call made, when it named someone new */
  personId?: string;
}

/** Who a box is: someone in the tree, or someone new. */
export type TagWho = { personId: string } | { newPerson: NewPersonProposal; allowDuplicate?: true };

/** An administrator's decision on a tag that waits. */
export type TagDecision =
  | { decision: 'approve'; person?: NewPersonProposal; existingPersonId?: string; allowDuplicate?: true }
  | { decision: 'reject'; note: string };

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
function nameOf(x: unknown): string { return isRecord(x) && typeof x.name === 'string' ? x.name : ''; }
function str(x: unknown): string | undefined { return typeof x === 'string' && x.trim() ? x : undefined; }
const RELATIONS: readonly NewPersonRelation[] = ['parent', 'child', 'spouse', 'sibling', 'other'];
/** someone new as the API gives the proposal back (unknown fields left out) */
export function proposalOf(x: unknown): NewPersonProposal | null {
  if (!isRecord(x) || typeof x.name !== 'string' || !x.name.trim()) return null;
  const out: NewPersonProposal = { name: x.name };
  const born = str(x.born), died = str(x.died), note = str(x.note);
  if (born) out.born = born;
  if (died) out.died = died;
  if (note) out.note = note;
  if (x.sex === 'M' || x.sex === 'F' || x.sex === 'U') out.sex = x.sex;
  if (x.living === true) out.living = true;
  const r = x.relative;
  if (isRecord(r) && typeof r.relativeId === 'string' && RELATIONS.indexOf(r.relation as NewPersonRelation) >= 0) out.relative = { relativeId: r.relativeId, relation: r.relation as NewPersonRelation };
  return out;
}
function candidatesOf(x: unknown): Candidate[] {
  if (!Array.isArray(x)) return [];
  const out: Candidate[] = [];
  x.forEach((c) => {
    if (!isRecord(c) || typeof c.personId !== 'string') return;
    out.push({ personId: c.personId, name: typeof c.name === 'string' ? c.name : '', born: typeof c.born === 'number' ? c.born : null, died: typeof c.died === 'number' ? c.died : null, parents: Array.isArray(c.parents) ? c.parents.filter((n): n is string => typeof n === 'string') : [], match: typeof c.match === 'string' ? c.match : '' });
  });
  return out;
}
function opOf(x: unknown): PendingTag['op'] { return x === 'move' || x === 'remove' || x === 'replace' ? x : 'add'; }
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
  return {
    id: x.id, op: opOf(x.op), person: personOf(x.person), personName: nameOf(x.person), replaces: personOf(x.replaces), replacesName: nameOf(x.replaces), newPerson: proposalOf(x.newPerson), candidates: candidatesOf(x.candidates),
    region: regionOf(x.region), label: typeof x.label === 'string' && x.label ? x.label : null, order: typeof x.order === 'number' ? x.order : null, mine: x.mine === true, created: typeof x.created === 'string' ? x.created : '',
  };
}
function declinedOf(x: unknown): DeclinedTag | null {
  if (!isRecord(x) || typeof x.id !== 'string') return null;
  return {
    id: x.id, op: opOf(x.op), person: personOf(x.person), personName: nameOf(x.person), replaces: personOf(x.replaces), replacesName: nameOf(x.replaces), newPerson: proposalOf(x.newPerson),
    region: regionOf(x.region), label: typeof x.label === 'string' && x.label ? x.label : null, order: typeof x.order === 'number' ? x.order : null, decidedAt: typeof x.decidedAt === 'string' ? x.decidedAt : '', note: typeof x.note === 'string' ? x.note : '',
  };
}
function viewOf(j: unknown): PhotoView {
  const r = isRecord(j) ? j : {}, pending: PendingTag[] = [], declined: DeclinedTag[] = [];
  if (Array.isArray(r.pending)) r.pending.forEach((p) => { const t = pendingOf(p); if (t) pending.push(t); });
  if (Array.isArray(r.declined)) r.declined.forEach((p) => { const t = declinedOf(p); if (t) declined.push(t); });
  return { tags: tagList(r.tags), pending, declined };
}
function answerOf(j: unknown): TagAnswer {
  const r = isRecord(j) ? j : {}, out: TagAnswer = { ...viewOf(j), applied: r.applied === true };
  if (typeof r.suggestionId === 'string') out.suggestionId = r.suggestionId;
  if (typeof r.personId === 'string') out.personId = r.personId;
  return out;
}
/* who, as a request's body takes it */
function whoBody(who: TagWho): Record<string, unknown> {
  return 'personId' in who ? { personId: who.personId } : { newPerson: who.newPerson, ...(who.allowDuplicate ? { allowDuplicate: true } : {}) };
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
  /* the review queue carries the entries a new person may be beside the suggestion (`candidates`), for administrators */
  const extra: unknown = (s as unknown as Record<string, unknown>).candidates;
  const tag = pendingOf({ id: s.id, op: t.op, person: t.personId, replaces: t.replacesId, newPerson: t.newPerson, candidates: extra, region: t.region, label: t.label, order: t.order, mine, created: s.created });
  return tag ? { mediaId: t.mediaId, tag } : null;
}

export const photosApi = {
  /** → every tag that says more than "is in it" (a region, the words written there, a place in the row), by picture */
  tags: (): Promise<Record<string, PhotoTag[]>> =>
    everyPart<{ tags?: unknown }>('/api/media/tags').then((parts) => {
      const out: Record<string, PhotoTag[]> = {};
      parts.forEach((j) => { const some = isRecord(j.tags) ? j.tags : {}; Object.keys(some).forEach((id) => { out[id] = tagList(some[id]); }); });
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
  /** tags someone in the tree, or someone not in the tree yet (`409 namesake_exists` for an administrator's namesake) */
  tag: (mediaId: string, who: TagWho, body: TagBody): Promise<TagAnswer> =>
    api<unknown>('POST', path(mediaId) + '/tags', { ...whoBody(who), ...body }).then(answerOf),
  /** "This is someone else": the box of `wrongId` names `who` instead, as one request */
  replace: (mediaId: string, wrongId: string, who: TagWho, body: TagBody = {}): Promise<TagAnswer> =>
    api<unknown>('POST', path(mediaId) + '/tags/' + enc(wrongId) + '/replace', { ...whoBody(who), ...body }).then(answerOf),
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
      (`POST /api/admin/suggestions/{id}/decision`; `409 conflict` when it can no longer be applied as asked,
      `409 namesake_exists` when someone new has a name already in the tree, `400 reason_required`). Turning a
      request down takes the reason (`note`, 3 to 300 characters): the person who sent it is told. */
  decide: (suggestionId: string, d: TagDecision): Promise<{ personId?: string; created?: boolean }> =>
    api<unknown>('POST', '/api/admin/suggestions/' + enc(suggestionId) + '/decision', d).then((j) => {
      /* who the tag is now for, when the request named someone new (`proposed.outcome`) */
      const sg = isRecord(j) && isRecord(j.suggestion) ? j.suggestion : {}, pr = isRecord(sg.proposed) ? sg.proposed : {}, out = isRecord(pr.outcome) ? pr.outcome : {};
      return { ...(typeof out.personId === 'string' ? { personId: out.personId } : {}), ...(typeof out.created === 'boolean' ? { created: out.created } : {}) };
    }),
};
