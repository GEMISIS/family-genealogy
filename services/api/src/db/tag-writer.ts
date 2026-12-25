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

export const TAG_COLUMNS = ['media_id', 'person_id', 'is_profile_picture', 'position', 'person_position', 'region_x', 'region_y', 'region_w', 'region_h', 'label', 'tag_order', 'tagged_by'] as const;
export const TAG_SPEC: TableSpec = { table: 'fh.media_person', key: ['media_id', 'person_id'], columns: TAG_COLUMNS };

export class TagError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TagError';
  }
}

const regionColumns = (r: TagRegion | null): Row => ({ region_x: r?.x ?? null, region_y: r?.y ?? null, region_w: r?.w ?? null, region_h: r?.h ?? null });

/** Plans one tag change. Throws TagError: 404 not_found (picture, person or tag), 409 nothing_to_change. */
export async function planTag(q: Queryable, plan: Plan, change: TagChange, opts: { accountId: string; suggestionId?: string | null }): Promise<'added' | 'moved' | 'removed'> {
  const { mediaId, personId } = change;
  if (!(await q.query('SELECT 1 FROM fh.media WHERE id = $1 AND hidden_at IS NULL', [mediaId])).length) throw new TagError(404, 'not_found', 'That picture is not in the record.');
  const row = (await q.query<Row>(`SELECT ${TAG_COLUMNS.join(', ')} FROM fh.media_person WHERE media_id = $1 AND person_id = $2`, [mediaId, personId]))[0];
  const rowId = `${mediaId}~${personId}`;
  const log = (action: string, before: Row | null, after: Row | null) => plan.log({ table: 'media_person', rowId, action, before, after, suggestionId: opts.suggestionId ?? null, ...(change.reason ? { reason: change.reason } : {}) });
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
  if (!tagged && !(await q.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [personId])).length) throw new TagError(404, 'not_found', 'That person is not in the record.');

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
