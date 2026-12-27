/**
 * Picture tags by selection: who is where in a picture. A tag is a row of `fh.media_person`,
 * optionally with a region (fractions of the picture), the words written there and a place in the
 * row from left to right. Tags are only ever made by a person choosing a person; nothing here, or
 * anywhere else, matches faces.
 *
 * `planTag` plans one change inside a transaction, for an administrator's own tag and for the
 * approval of a member's alike.
 */
import type { Plan, TableSpec } from './sync';
import type { Queryable, Row } from './types';

export interface TagRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TagChange {
  op: 'add' | 'move' | 'remove';
  mediaId: string;
  personId: string;
  /** undefined: leave as it is. null: no region. */
  region?: TagRegion | null;
  label?: string | null;
  order?: number | null;
  /** Why (a removal may say); kept with the change in the history. */
  reason?: string;
}

/** The relations a member may state between someone new and a relative in the tree (core/tag-people.ts). */
export const NEW_PERSON_RELATIONS = ['parent', 'child', 'spouse', 'sibling', 'other'] as const;
export type NewPersonRelation = (typeof NEW_PERSON_RELATIONS)[number];

/** Someone who is not in the tree yet, as a tag request names them. Only `name` is required. */
export interface NewPersonProposal {
  name: string;
  /** The name in parts, when it was given so (docs/spec.md, "Names in parts"); `name` is then put together from them unless sent. */
  given?: string;
  middle?: string;
  surname?: string;
  suffix?: string;
  nickname?: string;
  birthSurname?: string;
  birthMiddle?: string;
  /** Date text as the forms send it ("about 1920", "1924", "14 March 1924"). */
  born?: string;
  died?: string;
  sex?: 'M' | 'F' | 'U';
  /** Said to be alive (as the administrator's own form says it: a person is marked living only when somebody says so). */
  living?: true;
  /** Who they are to someone in the tree: they are the `relation` of `relativeId`. */
  relative?: { relativeId: string; relation: NewPersonRelation };
  /** How the member knows, in their words (at most 300 characters). */
  note?: string;
}

/**
 * What a member's tag request asks for, as it is stored on its suggestion (`proposed.tag`). The plain
 * changes are TagChange as it always was; two more shapes:
 *  - `op: "replace"`: the box now naming `replacesId` names `personId` instead (or `newPerson`), in the
 *    same region unless another is given;
 *  - `op: "add"` with `newPerson` and no `personId`: tag someone who is not in the tree yet.
 */
export interface TagRequest {
  op: 'add' | 'move' | 'remove' | 'replace';
  mediaId: string;
  /** The person tagged (for a replace: the right one). Absent when `newPerson` is given. */
  personId?: string;
  /** For a replace: the person the box names now (the wrong one). */
  replacesId?: string;
  newPerson?: NewPersonProposal;
  region?: TagRegion | null;
  label?: string | null;
  order?: number | null;
  reason?: string;
}

export const TAG_COLUMNS = ['media_id', 'person_id', 'is_profile_picture', 'position', 'person_position', 'region_x', 'region_y', 'region_w', 'region_h', 'label', 'tag_order', 'tagged_by'] as const;
export const TAG_SPEC: TableSpec = { table: 'fh.media_person', key: ['media_id', 'person_id'], columns: TAG_COLUMNS };

export class TagError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** More fields for the answer's body, beside `error` and `message` (`candidates` with `namesake_exists`). */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TagError';
  }
}

const regionColumns = (r: TagRegion | null): Row => ({ region_x: r?.x ?? null, region_y: r?.y ?? null, region_w: r?.w ?? null, region_h: r?.h ?? null });

/** Plans one tag change. Throws TagError: 404 not_found (picture, person or tag), 409 nothing_to_change. */
export async function planTag(q: Queryable, plan: Plan, change: TagChange, opts: { accountId: string; suggestionId?: string | null; reason?: string | null; planned?: boolean }): Promise<'added' | 'moved' | 'removed'> {
  const { mediaId, personId } = change;
  if (!(await q.query('SELECT 1 FROM fh.media WHERE id = $1 AND hidden_at IS NULL', [mediaId])).length) throw new TagError(404, 'not_found', 'That picture is not in the record.');
  const row = (await q.query<Row>(`SELECT ${TAG_COLUMNS.join(', ')} FROM fh.media_person WHERE media_id = $1 AND person_id = $2`, [mediaId, personId]))[0];
  const rowId = `${mediaId}~${personId}`;
  const why = change.reason ?? opts.reason ?? null;
  const log = (action: string, before: Row | null, after: Row | null) => plan.log({ table: 'media_person', rowId, action, before, after, suggestionId: opts.suggestionId ?? null, ...(why ? { reason: why } : {}) });
  const tagged = row !== undefined && Number(row.position) >= 0;

  if (change.op === 'remove') {
    if (!row || !tagged) throw new TagError(404, 'not_found', 'That person is not tagged in this picture.');
    if (row.is_profile_picture) {
      // the picture is still where their portrait is cut from: they leave its list of people, the portrait stays
      const next: Row = { ...row, position: -1, person_position: -1, ...regionColumns(null), label: null, tag_order: null, tagged_by: opts.accountId };
      plan.update(TAG_SPEC, next);
      log('delete', row, next);
    } else {
      plan.delete(TAG_SPEC, { media_id: mediaId, person_id: personId });
      log('delete', row, null);
    }
    return 'removed';
  }

  if (change.op === 'move' && !tagged) throw new TagError(404, 'not_found', 'That person is not tagged in this picture.');
  // `planned`: the person is made by the same plan (a new person named in a picture), so is not a row yet
  if (!tagged && !opts.planned && !(await q.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [personId])).length) throw new TagError(404, 'not_found', 'That person is not in the record.');

  const set: Row = { tagged_by: opts.accountId };
  if (change.region !== undefined) Object.assign(set, regionColumns(change.region));
  if (change.label !== undefined) set.label = change.label;
  if (change.order !== undefined) set.tag_order = change.order;

  if (tagged) {
    const next: Row = { ...row, ...set };
    if (TAG_COLUMNS.every((c) => c === 'tagged_by' || (row[c] ?? null) === (next[c] ?? null))) throw new TagError(409, 'nothing_to_change', 'The tag is already like that.');
    plan.update(TAG_SPEC, next);
    log('update', row, next);
    return change.op === 'add' ? 'added' : 'moved';
  }
  const last = Number((await q.query<{ n: number | null }>('SELECT max(position) AS n FROM fh.media_person WHERE media_id = $1', [mediaId]))[0]?.n ?? -1);
  const mine = Number((await q.query<{ n: number | null }>('SELECT max(person_position) AS n FROM fh.media_person WHERE person_id = $1', [personId]))[0]?.n ?? -1);
  const base: Row = { media_id: mediaId, person_id: personId, is_profile_picture: false, position: Math.max(last, -1) + 1, person_position: Math.max(mine, -1) + 1, ...regionColumns(null), label: null, tag_order: null };
  const next: Row = { ...(row ?? {}), ...base, is_profile_picture: row ? row.is_profile_picture : false, ...set };
  if (row) plan.update(TAG_SPEC, next);
  else plan.insert(TAG_SPEC, next);
  log(row ? 'update' : 'create', row ?? null, next);
  return 'added';
}

/**
 * "This is someone else": the box that names `fromId` names `toId` instead, in one plan. `fromId`'s tag
 * goes (as a removal does: a portrait cut from the picture stays); `toId` gets the region, the words and
 * the place in the row of the tag it takes over unless the change gives its own, and takes its place in
 * the picture's list of people. Someone already tagged in the picture (say, listed without a box) is
 * given the box. Throws TagError: 400 invalid_tag (the same person), 404 not_found.
 */
export async function planReplace(
  q: Queryable,
  plan: Plan,
  change: { mediaId: string; fromId: string; toId: string; region?: TagRegion | null; label?: string | null; order?: number | null; reason?: string },
  opts: { accountId: string; suggestionId?: string | null; reason?: string | null; planned?: boolean },
): Promise<'replaced'> {
  const { mediaId, fromId, toId } = change;
  if (fromId === toId) throw new TagError(400, 'invalid_tag', 'Choose someone other than the person the box names now.');
  if (!(await q.query('SELECT 1 FROM fh.media WHERE id = $1 AND hidden_at IS NULL', [mediaId])).length) throw new TagError(404, 'not_found', 'That picture is not in the record.');
  const from = (await q.query<Row>(`SELECT ${TAG_COLUMNS.join(', ')} FROM fh.media_person WHERE media_id = $1 AND person_id = $2`, [mediaId, fromId]))[0];
  if (!from || Number(from.position) < 0) throw new TagError(404, 'not_found', 'That person is not tagged in this picture.');
  const hasRegion = from.region_x !== null && from.region_x !== undefined;
  const region = change.region !== undefined ? change.region : hasRegion ? { x: Number(from.region_x), y: Number(from.region_y), w: Number(from.region_w), h: Number(from.region_h) } : null;
  const label = change.label !== undefined ? change.label : ((from.label as string | null) ?? null);
  const order = change.order !== undefined ? change.order : from.tag_order === null || from.tag_order === undefined ? null : Number(from.tag_order);

  await planTag(q, plan, { op: 'remove', mediaId, personId: fromId, ...(change.reason ? { reason: change.reason } : {}) }, opts);

  const row = (await q.query<Row>(`SELECT ${TAG_COLUMNS.join(', ')} FROM fh.media_person WHERE media_id = $1 AND person_id = $2`, [mediaId, toId]))[0];
  const tagged = row !== undefined && Number(row.position) >= 0;
  const why = change.reason ?? opts.reason ?? null;
  const log = (action: string, before: Row | null, after: Row | null) => plan.log({ table: 'media_person', rowId: `${mediaId}~${toId}`, action, before, after, suggestionId: opts.suggestionId ?? null, ...(why ? { reason: why } : {}) });
  const set: Row = { ...regionColumns(region), label, tag_order: order, tagged_by: opts.accountId };
  if (tagged) {
    const next: Row = { ...row, ...set };
    plan.update(TAG_SPEC, next);
    log('update', row, next);
    return 'replaced';
  }
  if (!opts.planned && !(await q.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [toId])).length) throw new TagError(404, 'not_found', 'That person is not in the record.');
  const mine = Number((await q.query<{ n: number | null }>('SELECT max(person_position) AS n FROM fh.media_person WHERE person_id = $1', [toId]))[0]?.n ?? -1);
  // the place in the picture's list of people that the replaced tag had
  const next: Row = { media_id: mediaId, person_id: toId, is_profile_picture: row ? row.is_profile_picture : false, position: Number(from.position), person_position: row && Number(row.person_position) >= 0 ? row.person_position : Math.max(mine, -1) + 1, ...set };
  if (row) plan.update(TAG_SPEC, next);
  else plan.insert(TAG_SPEC, next);
  log(row ? 'update' : 'create', row ?? null, next);
  return 'replaced';
}
