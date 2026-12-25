/**
 * Picture tags by selection: the routes' side of db/tag-writer.ts.
 *
 * A signed-in member marks a person in a picture (optionally the region they chose, the words
 * written there, and the place in the row from left to right). An administrator's tag applies at
 * once. A member's becomes a suggestion of kind `tag`, shown to them as pending on the picture,
 * and applies when an administrator approves it. There is no automatic matching of faces: every
 * tag is a person choosing a person.
 */
import type { TagChange, TagRegion } from '../db/tag-writer';
import { TagError, planTag } from '../db/tag-writer';
import { Plan } from '../db/sync';
import type { MediaTag } from '../db/tree-store';
import type { Db } from '../db/types';
import type { PersonBrief, Snapshot, TreeService } from './snapshot';
import { personBrief } from './snapshot';
import type { SuggestionService } from './suggestions';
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
  op: TagChange['op'];
  person: PersonBrief | null;
  region: TagRegion | null;
  label: string | null;
  order: number | null;
  /** True when the caller asked for it (an administrator sees everyone's). */
  mine: boolean;
  created: string;
}

export interface MediaView {
  media: Media;
  /** The people in the picture: left to right where somebody has said, then in the order they were listed. */
  tags: TagView[];
  /** Tags waiting for an administrator: the caller's own, or all of them for an administrator. */
  pending: PendingTagView[];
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

/** Reads the body of a tag request. `add` needs a person; `move` needs something to change. */
export function validateTagBody(op: 'add' | 'move', mediaId: string, personId: unknown, body: unknown): TagChange {
  if (!isPlainObject(body)) return invalid('The tag must be a JSON object.');
  if (!isId(personId)) return invalid('personId must be a person in the record.');
  const change: TagChange = { op, mediaId, personId };
  if (body.region !== undefined) change.region = regionOf(body.region);
  if (body.label !== undefined) {
    if (body.label === null || body.label === '') change.label = null;
    else change.label = asText(body.label, { min: 1, max: 120, noAngles: true }) ?? invalid('label is plain text of at most 120 characters.');
  }
  if (body.order !== undefined) {
    if (body.order === null) change.order = null;
    else if (typeof body.order === 'number' && Number.isInteger(body.order) && body.order >= 1 && body.order <= 200) change.order = body.order;
    else return invalid('order is a whole number from 1 (leftmost), or null.');
  }
  if (op === 'move' && change.region === undefined && change.label === undefined && change.order === undefined) return invalid('Say what to change: region, label or order.');
  return change;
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
   * Makes, moves or removes a tag. An administrator's applies at once (`applied: true`); a
   * member's waits as a suggestion. Throws TagError: 400 invalid_tag, 404 not_found,
   * 409 nothing_to_change / already_pending, 429 too_many_pending.
   */
  change(user: SessionUser, change: TagChange): Promise<{ applied: boolean; suggestionId?: string; view: MediaView }>;
}

export function createTagService(deps: { db: Db; tree: TreeService; suggestions: SuggestionService; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): TagService {
  const { db, tree, suggestions, now } = deps;

  async function view(user: SessionUser, mediaId: string): Promise<MediaView | null> {
    const snap = await tree.get();
    const media = snap.mediaById.get(mediaId);
    if (!media) return null;
    const waiting = await suggestions.pendingTags(mediaId, user.isAdmin ? null : user.sub);
    const pending: PendingTagView[] = waiting.map((w) => {
      const i = snap.index.pos.get(w.tag.personId);
      return { id: w.id, op: w.tag.op, person: i === undefined ? null : personBrief(snap.index.light[i]), region: w.tag.region ?? null, label: w.tag.label ?? null, order: w.tag.order ?? null, mine: w.by === user.sub, created: w.created };
    });
    return { media, tags: tagViews(snap, mediaId), pending };
  }

  return {
    view,
    async change(user, change) {
      const snap = await tree.get();
      if (!snap.mediaById.has(change.mediaId)) throw new TagError(404, 'not_found', 'That picture is not in the record.');
      const at = snap.index.pos.get(change.personId);
      if (at === undefined) throw new TagError(404, 'not_found', 'That person is not in the record.');
      const tagged = (snap.tags.get(change.mediaId) ?? []).some((t) => t.personId === change.personId && t.listed);
      if (change.op !== 'add' && !tagged) throw new TagError(404, 'not_found', 'That person is not tagged in this picture.');

      if (user.isAdmin) {
        const nowMs = now();
        await db.tx(async (q) => {
          const plan = new Plan();
          await planTag(q, plan, change, { accountId: user.sub });
          await plan.applyIn(q, { actor: { accountId: user.sub, kind: 'account', label: user.sub }, nowMs });
        });
        tree.invalidate();
        deps.log?.('tag_changed', { op: change.op, by: 'admin' });
        return { applied: true, view: (await view(user, change.mediaId)) as MediaView };
      }

      // one request per person and picture at a time
      const waiting = await suggestions.pendingTags(change.mediaId, user.sub);
      if (waiting.some((w) => w.tag.personId === change.personId)) throw new TagError(409, 'already_pending', 'You have already asked for a tag of this person in this picture. It is waiting for an administrator.');
      const name = snap.index.people[at].name;
      const verb = change.op === 'add' ? (tagged ? 'Mark where' : 'Tag') : change.op === 'move' ? 'Move the tag of' : 'Remove the tag of';
      const summary = `${verb} ${name} ${change.op === 'add' && tagged ? 'is ' : ''}in a picture`.slice(0, 300);
      const made = await suggestions.create(user, { personId: change.personId, summary, details: '' }, { via: 'web', tag: change });
      deps.log?.('tag_requested', { op: change.op, id: made.id });
      return { applied: false, suggestionId: made.id, view: (await view(user, change.mediaId)) as MediaView };
    },
  };
}
