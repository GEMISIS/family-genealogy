/**
 * Somebody who added themselves to the tree as a relative of somebody in it (core/joining.ts), until an administrator has
 * said that it is right.
 *
 * They are in the record like anybody: graded "probable", with evidence that says who entered them. That nobody has
 * confirmed them is a mark of its own (core/join.ts `Unconfirmed`), on them and on the parent in between they named, which
 * every load of the record reads and every page shows. An administrator who grades somebody otherwise on their page has
 * looked at them, and the mark is not shown any more.
 *
 * It ends in one of two ways, each inside the transaction that decides about the account:
 *  - `confirmJoin`: they are who they say. What came with them is as sure as they are;
 *  - `undoJoin`: they are not. They are taken out of the record for good, and so is the parent they named, unless
 *    something else hangs on that person by now.
 * A person another entry was merged into is not theirs alone any more: the mark goes (`unmark`), and with it all of this.
 */
import { LINK_SPEC, PARTNERSHIP_SPEC } from '../db/people-writer';
import type { LinkRow, PartnershipRow } from '../db/records';
import { LINK_COLUMNS, PARTNERSHIP_COLUMNS, partnershipIdOf } from '../db/records';
import { Plan, bumpTreeVersion } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import { writeAudit } from './audit';
import { removePerson } from './removed';
import type { Join, Unconfirmed } from './join';
import { UNCONFIRMED_KIND, joinIn, unconfirmedIn } from './join';

/** Marks somebody who has just been made. */
export const mark = (q: Queryable, personId: string, body: Unconfirmed, at: string): Promise<number> => q.execute('INSERT INTO fh.document (kind, id, body, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)', [UNCONFIRMED_KIND, personId, body, at]);
/** Of two entries that are one now, or of whoever is confirmed. */
export async function unmark(q: Queryable, personIds: readonly string[]): Promise<void> {
  for (const id of personIds) await q.execute('DELETE FROM fh.document WHERE kind = $1 AND id = $2', [UNCONFIRMED_KIND, id]);
}
const markOf = async (q: Queryable, personId: string): Promise<Unconfirmed | null> => unconfirmedIn((await q.query<Row>('SELECT body FROM fh.document WHERE kind = $1 AND id = $2', [UNCONFIRMED_KIND, personId]))[0]?.body);

/** What an account said when it added this person, while that is who it is linked to and the entry is theirs alone. */
export async function joinOf(q: Queryable, sub: string, personId: string): Promise<Join | null> {
  if ((await markOf(q, personId))?.how !== 'self') return null;
  for (const r of await q.query<Row>('SELECT details FROM fh.identity_request WHERE account_id = $1 AND person_id = $2', [sub, personId])) {
    const j = joinIn(r.details);
    if (j?.personId === personId) return j;
  }
  return null;
}
/** Whether an account has ever added itself: it does so once. */
export const hasJoined = async (q: Queryable, sub: string): Promise<boolean> => (await q.query<Row>('SELECT details FROM fh.identity_request WHERE account_id = $1', [sub])).some((r) => joinIn(r.details) !== null);

const REASON = 'They had added themselves to the tree, and an administrator said that this is not who they are.';

/** They are who they say: they, the parent they came through if nobody had confirmed that one, and what ties them are no longer "probable". A grade an administrator gave since stays. */
export async function confirmJoin(q: Queryable, join: Join, at: string): Promise<void> {
  for (const id of [join.personId, join.parent?.id]) {
    const body = id === undefined ? null : await markOf(q, id);
    if (id === undefined || !body) continue;
    await q.execute("UPDATE fh.person SET grade = 'confirmed', updated_at = $2 WHERE id = $1 AND grade = 'probable'", [id, at]);
    for (const parent of body.parents) await q.execute("UPDATE fh.parent_link SET grade = 'confirmed', updated_at = $3 WHERE child_id = $1 AND parent_id = $2 AND grade = 'probable'", [id, parent, at]);
    if (body.partnership) await q.execute("UPDATE fh.partnership SET grade = 'confirmed', updated_at = $2 WHERE id = $1 AND grade = 'probable'", [body.partnership, at]);
    await unmark(q, [id]);
  }
  await bumpTreeVersion(q, at);
}

/** Every row that would lose somebody if the parent they named were taken out, or that says others have used the entry. */
const HANGS: readonly string[] = [
  'fh.parent_link WHERE parent_id = $1', 'fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', 'fh.event WHERE person_id = $1', 'fh.media_person WHERE person_id = $1', 'fh.story_person WHERE person_id = $1',
  'fh.citation WHERE person_id = $1 OR child_id = $1', 'fh.account WHERE person_id = $1', 'fh.invite WHERE person_id = $1', 'fh.journey_person WHERE person_id = $1', 'fh.service_record WHERE person_id = $1 OR via_person_id = $1',
  'fh.occupation WHERE person_id = $1', 'fh.association WHERE person_a_id = $1 OR person_b_id = $1', "fh.suggestion WHERE person_id = $1 AND status = 'pending'", "fh.person WHERE id = $1 AND grade <> 'probable'",
];
async function isBare(q: Queryable, id: string): Promise<boolean> {
  for (const from of HANGS) if ((await q.query(`SELECT 1 FROM ${from} LIMIT 1`, [id])).length) return false;
  return true;
}

/**
 * The account is on somebody else by now, or on nobody, with all its entries: the person it had added goes, and the parent
 * named with them. `into`: who the member is after all. It is the same human, so what others tied to the entry that goes
 * (pictures, children, a marriage) is tied to them.
 */
export async function undoJoin(q: Queryable, join: Join, by: string, nowMs: number, into?: string): Promise<void> {
  const id = join.personId;
  const ctx = { actor: { accountId: by, kind: 'account' as const, label: by }, by, nowMs };
  const gone = async (personId: string): Promise<void> => {
    if (!(await q.query('SELECT 1 FROM fh.person WHERE id = $1', [personId])).length) return;
    await removePerson(q, personId, ctx);
    await writeAudit(q, nowMs, { sub: by }, { action: 'removed', kind: 'person', target: personId, reason: REASON });
  };
  if (into) await moveTies(q, join, into, ctx);
  await gone(id);
  const parent = join.parent?.made ? join.parent.id : undefined;
  if (parent && (await markOf(q, parent)) && (await isBare(q, parent))) await gone(parent);
}

async function moveTies(q: Queryable, join: Join, into: string, ctx: Parameters<typeof removePerson>[2]): Promise<void> {
  const from = join.personId, at = new Date(ctx.nowMs).toISOString(), told = (await markOf(q, from))?.partnership;
  await q.execute('DELETE FROM fh.media_person WHERE person_id = $1 AND media_id IN (SELECT media_id FROM fh.media_person WHERE person_id = $2)', [from, into]);
  await q.execute('UPDATE fh.media_person SET person_id = $2, updated_at = $3 WHERE person_id = $1', [from, into, at]);
  const plan = new Plan();
  for (const l of await q.query<LinkRow & Row>(`SELECT ${LINK_COLUMNS.join(', ')} FROM fh.parent_link WHERE parent_id = $1 AND child_id <> $2 AND NOT EXISTS (SELECT 1 FROM fh.parent_link x WHERE x.parent_id = $2 AND x.child_id = fh.parent_link.child_id)`, [from, into])) plan.insert(LINK_SPEC, { ...l, parent_id: into }, { origin: 'site' });
  for (const s of await q.query<PartnershipRow & Row>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')} FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1`, [from])) {
    const mineIsA = s.person_a_id === from, other = mineIsA ? s.person_b_id : s.person_a_id, id = partnershipIdOf(into, other);
    if (s.id === told || other === into || (await q.query('SELECT 1 FROM fh.partnership WHERE id = $1', [id])).length) continue;
    const sides = mineIsA === into < other ? {} : { text_a: s.text_b, text_b: s.text_a, position_a: s.position_b, position_b: s.position_a };
    plan.insert(PARTNERSHIP_SPEC, { ...s, ...sides, id, person_a_id: into < other ? into : other, person_b_id: into < other ? other : into }, { origin: 'site' });
  }
  await plan.applyIn(q, { actor: ctx.actor, nowMs: ctx.nowMs });
}
