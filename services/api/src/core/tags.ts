/**
 * Picture tags by selection: the routes' side of db/tag-writer.ts.
 *
 * A signed-in member marks a person in a picture (optionally the region they chose, the words
 * written there, and the place in the row from left to right). It applies at once, by whoever's hand
 * (core/hand.ts), with one exception: a picture that would come to show on the page of somebody who
 * has an account waits for them, or an administrator. That is a suggestion of kind `tag`, shown to its
 * sender as pending on the picture, and in the inbox of the person named. There is no automatic matching of faces: every
 * tag is a person choosing a person.
 *
 * Besides add, move and remove, a request may be:
 *  - a replace ("this is someone else"): the box naming one person names another, as ONE request
 *    and one decision; approving it removes the first tag and puts the other in its place;
 *  - for someone not in the tree yet (`newPerson`, core/tag-people.ts): an administrator approves by
 *    creating the person or by linking someone already in the record, or turns it down.
 * Turning down any tag request takes a reason (`note`, 3 to 300 characters), which the member sees with
 * the request and is told by email (core/notices.ts `tagDeclined`).
 */
import type { NewPersonProposal, TagChange, TagRegion, TagRequest } from '../db/tag-writer';
import { TagError } from '../db/tag-writer';
import { Plan } from '../db/sync';
import type { MediaTag } from '../db/tree-store';
import type { Db } from '../db/types';
import type { ResearchService } from './research';
import { BRANCH_CLOSED_MESSAGE } from './research';
import type { LikelyPerson } from './setup';
import { fullName } from './setup';
import type { PersonBrief, Snapshot, TreeService } from './snapshot';
import { personBrief } from './snapshot';
import type { SuggestionService } from './suggestions';
import { SuggestionError } from './suggestions';
import type { Approver } from './profile-approvals';
import type { MemberChanges } from './hand';
import { OWN_PAGE_ONLY, actorOf, askedAbout, holdersAmong, isConfirmed } from './hand';
import { OTHERS_CHANGES_PER_DAY } from './profile-changes';
import type { KV } from '../ports';
import { allowToday } from './rate';
import { authorNameOf } from './author-name';
import { candidatesFor, checkRelative, linkedPeople, planTagRequest, refuseNamesake, validateNewPerson } from './tag-people';
import type { Media, SessionUser } from './types';
import { asText, isId, isPlainObject } from './validate';

export { TagError };

export interface TagView {
  person: PersonBrief;
  region: TagRegion | null;
  label: string | null;
  order: number | null;
}

export interface PendingTagView {
  /** The suggestion that carries it. */
  id: string;
  op: TagRequest['op'];
  /** The person to be tagged (for a replace: the right one); null for someone not in the tree yet. */
  person: PersonBrief | null;
  /** For a replace: the person the box names now. */
  replaces: PersonBrief | null;
  /** Someone not in the tree yet, as proposed. */
  newPerson: NewPersonProposal | null;
  region: TagRegion | null;
  label: string | null;
  order: number | null;
  /** True when the caller asked for it (an administrator sees everyone's). */
  mine: boolean;
  created: string;
  /** Administrators only, with `newPerson`: entries already in the record it may be (namesakes first). */
  candidates?: LikelyPerson[];
}

/** One of the caller's own requests about the picture that an administrator turned down. */
export interface DeclinedTagView {
  id: string;
  op: TagRequest['op'];
  person: PersonBrief | null;
  replaces: PersonBrief | null;
  newPerson: NewPersonProposal | null;
  region: TagRegion | null;
  label: string | null;
  order: number | null;
  created: string;
  decidedAt: string;
  /** Why, in the administrator's words. */
  note: string;
}

export interface MediaView {
  media: Media;
  /** The people in the picture: left to right where somebody has said, then in the order they were listed. */
  tags: TagView[];
  /** Tags waiting for an administrator: the caller's own, or all of them for an administrator. */
  pending: PendingTagView[];
  /** The caller's own requests about this picture that were turned down, with the reason (newest first). */
  declined: DeclinedTagView[];
}

const invalid = (message: string): never => {
  throw new TagError(400, 'invalid_tag', message);
};

/** A region as fractions of the picture, from its top left corner: all inside it, and not a speck. */
function regionOf(v: unknown): TagRegion | null {
  if (v === null) return null;
  if (!isPlainObject(v)) return invalid('region must be {x, y, w, h}, or null for no region.');
  const n = (k: string): number => {
    const x = v[k];
    return typeof x === 'number' && Number.isFinite(x) ? x : invalid('region needs x, y, w and h as numbers between 0 and 1.');
  };
  const r = { x: n('x'), y: n('y'), w: n('w'), h: n('h') };
  const eps = 1e-6;
  if (r.x < 0 || r.y < 0 || r.w < 0.005 || r.h < 0.005 || r.x + r.w > 1 + eps || r.y + r.h > 1 + eps) return invalid('The region must lie inside the picture: x, y, w and h are fractions of its width and height.');
  const round = (x: number) => Math.round(Math.min(1, x) * 10000) / 10000;
  return { x: round(r.x), y: round(r.y), w: round(r.w), h: round(r.h) };
}

/** Reads region, label and order into a request (each left out stays as it is). */
function placing(body: Record<string, unknown>, change: { region?: TagRegion | null; label?: string | null; order?: number | null }): void {
  if (body.region !== undefined) change.region = regionOf(body.region);
  if (body.label !== undefined) {
    if (body.label === null || body.label === '') change.label = null;
    else change.label = asText(body.label, { min: 1, max: 120, noAngles: true }) ?? invalid('label is plain text of at most 120 characters.');
  }
  if (body.order !== undefined) {
    if (body.order === null) change.order = null;
    else if (typeof body.order === 'number' && Number.isInteger(body.order) && body.order >= 1 && body.order <= 200) change.order = body.order;
    else invalid('order is a whole number from 1 (leftmost), or null.');
  }
}

/** Reads the body of a tag request. `add` needs a person (or, for `add`, `newPerson`); `move` needs something to change. */
export function validateTagBody(op: 'add' | 'move', mediaId: string, personId: unknown, body: unknown): TagRequest {
  if (!isPlainObject(body)) return invalid('The tag must be a JSON object.');
  let change: TagRequest;
  if (op === 'add' && body.newPerson !== undefined && body.newPerson !== null) {
    if (personId !== undefined && personId !== null && personId !== '') return invalid('Send personId or newPerson, not both.');
    change = { op, mediaId, newPerson: validateNewPerson(body.newPerson) };
  } else {
    if (!isId(personId)) return invalid('personId must be a person in the record (or, for someone not in the tree yet, send newPerson).');
    change = { op, mediaId, personId };
  }
  placing(body, change);
  if (op === 'move' && change.region === undefined && change.label === undefined && change.order === undefined) return invalid('Say what to change: region, label or order.');
  return change;
}

/** Reads "this is someone else": the box of `replacesId` names `personId` (or `newPerson`) instead. */
export function validateReplaceBody(mediaId: string, replacesId: unknown, body: unknown): TagRequest {
  if (!isPlainObject(body)) return invalid('The request must be a JSON object.');
  if (!isId(replacesId)) return invalid('Say whose box this is now.');
  const hasNew = body.newPerson !== undefined && body.newPerson !== null;
  const hasId = body.personId !== undefined && body.personId !== null && body.personId !== '';
  if (hasNew === hasId) return invalid('Say who it really is: personId, or newPerson for someone not in the tree yet.');
  const change: TagRequest = { op: 'replace', mediaId, replacesId };
  if (hasNew) change.newPerson = validateNewPerson(body.newPerson);
  else if (!isId(body.personId)) return invalid('personId must be a person in the record.');
  else change.personId = body.personId;
  if (change.personId === replacesId) return invalid('Choose someone other than the person the box names now.');
  placing(body, change);
  return change;
}

/** The people a request is about, for "one request per person and picture": the person tagged and the one replaced. */
export function peopleOfRequest(t: TagRequest | TagChange): string[] {
  return [t.personId, (t as TagRequest).replacesId].filter((x): x is string => typeof x === 'string');
}

export function tagViews(snap: Snapshot, mediaId: string): TagView[] {
  const out: TagView[] = [];
  for (const t of (snap.tags.get(mediaId) ?? []) as MediaTag[]) {
    if (!t.listed) continue;
    const i = snap.index.pos.get(t.personId);
    if (i === undefined) continue;
    out.push({ person: personBrief(snap.index.light[i]), region: t.region, label: t.label, order: t.order });
  }
  return out;
}

export interface TagService {
  /** `GET /api/media/{id}`. Null when the picture is not in the record. */
  view(user: SessionUser, mediaId: string): Promise<MediaView | null>;
  /**
   * Makes, moves, removes or replaces a tag, for someone in the record or someone new. An administrator's
   * applies at once (`applied: true`; `personId` of the person made, when one was); a member's waits as a
   * suggestion. Throws TagError / SuggestionError: 400 invalid_tag, 403 branch_closed, 404 not_found,
   * 409 nothing_to_change / already_pending / namesake_exists, 429 too_many_pending.
   */
  change(user: SessionUser, change: TagRequest, opts?: { allowDuplicate?: boolean }): Promise<{ applied: boolean; suggestionId?: string; personId?: string; view: MediaView }>;
}

const nameOf = (snap: Snapshot, id: string | undefined): string => (id === undefined ? '' : (snap.index.people[snap.index.pos.get(id) as number]?.name ?? ''));

/** The words of the suggestion an administrator sees in the queue. */
function summaryOf(snap: Snapshot, t: TagRequest, tagged: boolean): string {
  const who = t.newPerson ? `${t.newPerson.name} (not in the tree yet)` : nameOf(snap, t.personId);
  if (t.op === 'replace') return `Change the tag of ${nameOf(snap, t.replacesId)} to ${who} in a picture`.slice(0, 300);
  const verb = t.op === 'add' ? (tagged ? 'Mark where' : 'Tag') : t.op === 'move' ? 'Move the tag of' : 'Remove the tag of';
  return `${verb} ${who} ${t.op === 'add' && tagged ? 'is ' : ''}in a picture`.slice(0, 300);
}

export function createTagService(deps: { db: Db; tree: TreeService; suggestions: SuggestionService; research?: ResearchService; kv: KV; memberChanges?: MemberChanges; asked?: (approvers: readonly Approver[], who: string, line: string) => Promise<void>; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): TagService {
  const { db, tree, suggestions, now } = deps;

  const brief = (snap: Snapshot, id: string | undefined): PersonBrief | null => {
    const i = id === undefined ? undefined : snap.index.pos.get(id);
    return i === undefined ? null : personBrief(snap.index.light[i]);
  };

  async function view(user: SessionUser, mediaId: string): Promise<MediaView | null> {
    const snap = await tree.get();
    const media = snap.mediaById.get(mediaId);
    if (!media) return null;
    const waiting = await suggestions.pendingTags(mediaId, user.isAdmin ? null : user.sub);
    const accounts = user.isAdmin && waiting.some((w) => w.tag.newPerson && !w.tag.personId) ? await linkedPeople(db) : null;
    const pending: PendingTagView[] = waiting.map((w) => {
      const out: PendingTagView = { id: w.id, op: w.tag.op, person: brief(snap, w.tag.personId), replaces: brief(snap, w.tag.replacesId), newPerson: w.tag.newPerson ?? null, region: w.tag.region ?? null, label: w.tag.label ?? null, order: w.tag.order ?? null, mine: w.by === user.sub, created: w.created };
      if (accounts && w.tag.newPerson) out.candidates = candidatesFor(snap, w.tag.newPerson, accounts).candidates;
      return out;
    });
    const declined: DeclinedTagView[] = (await suggestions.declinedTags(mediaId, user.sub)).map((d) => ({ id: d.id, op: d.tag.op, person: brief(snap, d.tag.personId), replaces: brief(snap, d.tag.replacesId), newPerson: d.tag.newPerson ?? null, region: d.tag.region ?? null, label: d.tag.label ?? null, order: d.tag.order ?? null, created: d.created, decidedAt: d.decidedAt, note: d.note }));
    return { media, tags: tagViews(snap, mediaId), pending, declined };
  }

  return {
    view,
    async change(user, change, opts) {
      const snap = await tree.get();
      if (!snap.mediaById.has(change.mediaId)) throw new TagError(404, 'not_found', 'That picture is not in the record.');
      const isTagged = (id: string) => (snap.tags.get(change.mediaId) ?? []).some((t) => t.personId === id && t.listed);
      if (change.personId !== undefined && !snap.index.pos.has(change.personId)) throw new TagError(404, 'not_found', 'That person is not in the record.');
      const tagged = change.personId !== undefined && isTagged(change.personId);
      if (change.op === 'replace') {
        if (!change.replacesId || !isTagged(change.replacesId)) throw new TagError(404, 'not_found', 'That person is not tagged in this picture.');
      } else if (change.op !== 'add' && !tagged) throw new TagError(404, 'not_found', 'That person is not tagged in this picture.');
      if (change.newPerson) checkRelative(snap, change.newPerson);

      const hand = !user.isAdmin && deps.memberChanges !== 'approve-first' && (user.assistant === undefined || user.assistantChanges === true);
      // whoever nobody has confirmed yet names themselves in a picture, and nobody else
      if (!isConfirmed(user) && (change.newPerson || peopleOfRequest(change).some((id) => id !== user.personId))) throw new TagError(403, 'link_unconfirmed', OWN_PAGE_ONLY);
      // it would show on the page of somebody with an account: theirs, or an administrator's, to agree to
      const holders = hand && !tagged && (change.op === 'add' || change.op === 'replace') && change.personId !== undefined ? await holdersAmong(db, user, [change.personId]) : [];
      const waits = await suggestions.pendingTags(change.mediaId, user.sub);
      const about = peopleOfRequest(change);
      const newName = change.newPerson ? fullName(change.newPerson.name) : '';
      const already = waits.some((w) => peopleOfRequest(w.tag).some((id) => about.includes(id)) || (newName && w.tag.newPerson && fullName(w.tag.newPerson.name) === newName));
      const refuseAlready = (): never => {
        throw new TagError(409, 'already_pending', `You have already asked about this person in this picture. It is waiting for ${hand ? 'an answer' : 'an administrator'}.`);
      };

      if (user.isAdmin || (hand && !holders.length)) {
        if (!user.isAdmin && already) refuseAlready();
        if (!user.isAdmin && !(await allowToday(deps.kv, user.sub, 'profile-others', OTHERS_CHANGES_PER_DAY, now()))) throw new TagError(429, 'too_many_changes', 'That is a great many changes for one day. Carry on tomorrow.');
        const nowMs = now();
        let made: { personId: string; created: boolean } | null = null;
        await db.tx(async (q) => {
          // someone of the same name is in the record already: only make a second one when the page says so
          if (change.newPerson && opts?.allowDuplicate !== true) await refuseNamesake(q, snap, change.newPerson);
          const plan = new Plan();
          made = await planTagRequest(q, plan, snap, change, { accountId: user.sub, personReason: user.isAdmin ? 'Named in a picture by an administrator' : `Named in a picture by ${authorNameOf(user, snap)} (account ${user.sub})` });
          await plan.applyIn(q, { actor: actorOf(user), nowMs });
        });
        tree.invalidate();
        const done = made as { personId: string; created: boolean } | null;
        deps.log?.('tag_changed', { op: change.op, by: user.isAdmin ? 'admin' : 'member', newPerson: !!done?.created });
        return { applied: true, ...(done?.created ? { personId: done.personId } : {}), view: (await view(user, change.mediaId)) as MediaView };
      }

      // what a member says about someone new attached to a relative is research into that relative's branch
      const rel = change.newPerson?.relative?.relativeId;
      if (rel && rel !== user.personId && deps.research && !hand) {
        const scope = await deps.research.scope(rel, { fresh: true });
        if (!scope || !scope.open) throw new SuggestionError(403, 'branch_closed', BRANCH_CLOSED_MESSAGE);
      }
      // One request per person and picture at a time: a replace is about both people it names, so neither
      // can be in another of the member's waiting requests on the picture; someone new, by their name.
      if (already) refuseAlready();
      // the suggestion is filed under the person tagged; for someone new, under the person replaced or their relative
      const anchor = change.personId ?? change.replacesId ?? change.newPerson?.relative?.relativeId ?? null;
      const approvals = holders.length ? await askedAbout(db, snap, holders) : [];
      const made = await suggestions.create(user, { personId: anchor, summary: summaryOf(snap, change, tagged), details: '' }, { via: 'web', tag: change, approvals });
      if (approvals.length) await deps.asked?.(approvals, authorNameOf(user, snap), made.summary);
      deps.log?.('tag_requested', { op: change.op, id: made.id, newPerson: !!change.newPerson });
      return { applied: false, suggestionId: made.id, view: (await view(user, change.mediaId)) as MediaView };
    },
  };
}
