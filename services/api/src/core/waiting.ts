/**
 * A place of their own for somebody who waits for an administrator to say who they are.
 *
 * An account with a request about its identity (core/setup.ts) does the rest of the setup meanwhile, and what it adds
 * is kept on a provisional person: a row of `fh.person` that belongs to this account alone. It is hidden from the
 * first moment (`hidden_at`), so that nothing that reads the record finds it, and its id is one that no request can
 * name: `waiting <account id>` has a space in it, which `isId` refuses, so no route or tool takes it from anybody. The
 * id is also the mark that says whose it is; nothing an administrator hid looks like it, and nothing un-hides it
 * (core/admin.ts `hide`). There is one for each account, which the primary key sees to.
 *
 * While it is there, its entries are nobody's business but the account's: they are not in the administrators' queue
 * (core/story.ts `queue`), not in the change log, and the towns they name are not made places of the record.
 *
 * It ends in one of two ways, each inside the transaction that decides it:
 *  - `settleOn`, when the account is linked, by whatever way: the entries go to that person (contributor and origin
 *    kept), where they show to the family at once, or wait for an administrator where members' changes do (`settleOn`),
 *    and the provisional row is gone;
 *  - `dropPlace`, when the account is removed.
 * And back again (`takeBack`): somebody who is linked to a person and says that is not them has their entries again, and
 * so has somebody who said who they are themselves, when an administrator says otherwise (`refute`). No page shows them any
 * more, the change log no longer says what they said, and a town only they named is no place again.
 *
 * Neither way takes back what an administrator has said no to: a declined contribution goes with its entries as it is,
 * declined and with its note, and a hidden entry stays hidden.
 *
 * Every write to a provisional person also writes to its row (`holdPlace`), and making the row writes to the account.
 * So of an entry being added and an administrator linking the account at the same moment, one is done first and the
 * other sees it: no entry is left on a row that is gone, and no row is made for an account that is linked.
 */
import { randomBytes } from 'node:crypto';
import { LIFE_EVENT_COLUMNS, LIFE_EVENT_SPEC, planPlace } from '../db/life-writer';
import { placeIdOf, placeName } from '../db/records';
import { Plan, bumpTreeVersion } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import { joinIn } from './join';
import { earlierIds, scrubLog } from './kept-log';

const PREFIX = 'waiting ';

export const placeOfAccount = (sub: string): string => `${PREFIX}${sub}`;
export const isProvisional = (personId: unknown): boolean => typeof personId === 'string' && personId.startsWith(PREFIX);
/** For a query: the rows that are not about a provisional person. */
export const notProvisional = (column: string): string => `${column} NOT LIKE '${PREFIX}%'`;

/** What such an account may keep until it is linked: enough for anybody's setup, and no more for a stranger with a forwarded link. */
export const WAITING_LIMITS = { entries: 30, pictures: 8, changesPerDay: 120, uploadsPerDay: 15, megabytesPerDay: 75 } as const;

/** Whether an account waits: it is linked to nobody, and a request of its own is with the administrators. */
export async function isWaiting(q: Queryable, sub: string): Promise<boolean> {
  return (await q.query("SELECT 1 FROM fh.account a WHERE a.id = $1 AND a.person_id IS NULL AND EXISTS (SELECT 1 FROM fh.identity_request r WHERE r.account_id = a.id AND r.status = 'pending')", [sub])).length > 0;
}

async function makePlace(q: Queryable, sub: string, at: string): Promise<void> {
  // (the name is nobody's: who they are is on the account and in the request)
  await q.execute("INSERT INTO fh.person (id, display_name, is_living, hidden_at, hidden_by, created_at, updated_at) VALUES ($1, 'Somebody who waits to be linked', true, $2, 'waiting', $2, $2)", [placeOfAccount(sub), at]);
}

/** First in every transaction that writes for a waiting account: its provisional person, made when there is none yet. Null: it does not wait (any more). */
export async function holdPlace(q: Queryable, sub: string, at: string): Promise<string | null> {
  const id = placeOfAccount(sub);
  if (!(await isWaiting(q, sub))) return null;
  if (await q.execute('UPDATE fh.person SET updated_at = $2 WHERE id = $1', [id, at])) return id;
  if (!(await q.execute('UPDATE fh.account SET updated_at = $2 WHERE id = $1 AND person_id IS NULL', [sub, at]))) return null;
  await makePlace(q, sub, at);
  return id;
}

export interface Added {
  homes: number;
  events: number;
  pictures: number;
}
/** How much is on the provisional persons of these accounts. */
export async function addedBy(q: Queryable, subs: readonly string[]): Promise<Map<string, Added>> {
  const out = new Map<string, Added>(subs.map((s) => [s, { homes: 0, events: 0, pictures: 0 }]));
  if (!subs.length) return out;
  const ids = subs.map(placeOfAccount), marks = ids.map((_x, i) => `$${i + 1}`).join(', ');
  const at = (personId: unknown): Added => out.get(String(personId).slice(PREFIX.length)) as Added;
  for (const r of await q.query<Row>(`SELECT person_id, kind = 'residence' AS home, count(*) AS n FROM fh.event WHERE person_id IN (${marks}) GROUP BY person_id, kind = 'residence'`, ids)) at(r.person_id)[r.home === true ? 'homes' : 'events'] = Number(r.n);
  for (const r of await q.query<Row>(`SELECT person_id, count(*) AS n FROM fh.media_person WHERE person_id IN (${marks}) GROUP BY person_id`, ids)) at(r.person_id).pictures = Number(r.n);
  return out;
}

/** What a member has added of their own to the page of the person they are linked to: how much, how much of it is on the page, and how much waits for an administrator. The rest was declined, or is hidden. */
export interface AddedAs extends Added {
  onPage: number;
  waiting: number;
}
export async function addedAs(q: Queryable, sub: string, personId: string): Promise<AddedAs> {
  const out = { homes: 0, events: 0, pictures: 0, onPage: 0, waiting: 0 };
  // (whoever approved it: an entry shown at once was looked at by nobody, and is on the page all the same)
  const stands = (x: string): string => `${x}.hidden_at IS NULL AND ${x}.review = 'approved' AS shown, ${x}.hidden_at IS NULL AND ${x}.review = 'pending' AND c.status IS DISTINCT FROM 'declined' AS waits`;
  const count = (r: Row, what: 'homes' | 'events' | 'pictures'): void => {
    out[what] += Number(r.n);
    if (r.shown === true) out.onPage += Number(r.n);
    if (r.waits === true) out.waiting += Number(r.n);
  };
  for (const r of await q.query<Row>(`SELECT x.kind = 'residence' AS home, ${stands('x')}, count(*) AS n FROM fh.event x LEFT JOIN fh.contribution c ON c.id = x.contribution_id WHERE x.person_id = $2 AND x.contributed_by = $1 AND x.origin = 'self' GROUP BY 1, 2, 3`, [sub, personId])) count(r, r.home === true ? 'homes' : 'events');
  for (const r of await q.query<Row>(`SELECT ${stands('m')}, count(*) AS n FROM fh.media m JOIN fh.contribution c ON c.id = m.contribution_id WHERE c.person_id = $2 AND m.contributed_by = $1 AND m.origin = 'self' GROUP BY 1, 2`, [sub, personId])) count(r, 'pictures');
  return out;
}

/** The pictures of a provisional person: by what they were sent with, for whoever is tagged in one is not what makes it theirs. */
const PICTURES = 'm.contribution_id IN (SELECT id FROM fh.contribution WHERE person_id = $1)';

/** Every column that names a place of the record (test/waiting-setup.test.ts holds it against the schema). */
export const PLACE_USES: readonly (readonly [table: string, column: string])[] = [
  ['battle', 'place_id'], ['enslaved_record', 'place_id'], ['event', 'place_id'], ['journey', 'from_place_id'], ['journey', 'to_place_id'], ['journey_stop', 'place_id'], ['media', 'place_id'], ['occupation', 'place_id'], ['organization', 'place_id'],
  ['person', 'birth_place_id'], ['person', 'burial_place_id'], ['person', 'death_place_id'], ['place', 'parent_place_id'], ['place_to_visit', 'place_id'], ['repository', 'place_id'], ['story_place', 'place_id'],
];

/**
 * Entries that are on no page any more: the change log keeps that they were made, and not what they said; and a place
 * that was made for them (its row is the account's), and that nothing else names, is gone.
 * The entries themselves name no place by now.
 */
async function untell(q: Queryable, sub: string, events: readonly Row[], pictures: readonly Row[], at: string): Promise<void> {
  for (const [table, rows] of [['event', events], ['media', pictures]] as const) {
    const ids = new Set<string>();
    for (const r of rows) for (const id of await earlierIds(q, table, String(r.id))) ids.add(id);
    await scrubLog(q, table, [...ids], at);
  }
  const places = new Set([...events, ...pictures].map((r) => r.place_id).filter((p): p is string => typeof p === 'string'));
  const unused = PLACE_USES.map(([table, column]) => `NOT EXISTS (SELECT 1 FROM fh.${table} u WHERE u.${column} = $1)`).join(' AND ');
  for (const p of places) await q.execute(`DELETE FROM fh.place WHERE id = $1 AND updated_by = $2 AND latitude IS NULL AND ${unused}`, [p, sub]);
}

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Inside the transaction that links an account to `into`: what is on its provisional person is put on them, and the
 * provisional person is gone. Nothing happens for an account that has none. True when there was one.
 *
 * `atOnce` (where members' changes show at once: core/hand.ts): each entry arrives as one the member adds by hand there
 * does (core/story.ts), seen by the family, in a contribution they have decided themselves, by which it is found again
 * should the page turn out to be somebody else's (`takeBack`). A picture waits all the same when it names somebody else
 * who has an account, and anybody else when no administrator has said that the link is right (their own page only).
 * Without `atOnce`, and for what waits: it is for an administrator to approve, whatever it was before.
 * What an administrator declined stays declined, in its own contribution; what one hid stays hidden.
 * Either way the entries are in the change log from now on.
 */
export async function settleOn(q: Queryable, sub: string, into: string, nowMs: number, atOnce: boolean): Promise<boolean> {
  const from = placeOfAccount(sub);
  if (!(await q.query('SELECT 1 FROM fh.person WHERE id = $1', [from])).length) return false;
  const at = new Date(nowMs).toISOString();
  const events = await q.query<Row>(`SELECT ${LIFE_EVENT_COLUMNS.join(', ')}, hidden_at FROM fh.event WHERE person_id = $1 ORDER BY position, id`, [from]);
  const pictures = await q.query<Row>(`SELECT m.*, mp.is_profile_picture FROM fh.media m LEFT JOIN fh.media_person mp ON mp.media_id = m.id AND mp.person_id = $1 WHERE ${PICTURES} ORDER BY m.position, m.id`, [from]);
  // (a picture they sent while they were somebody else may show this very person already)
  const there = new Map((await q.query<Row>(`SELECT mp.media_id, mp.is_profile_picture FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE mp.person_id = $2 AND ${PICTURES}`, [from, into])).map((r) => [r.media_id, r.is_profile_picture === true]));
  // (who waits can name nobody: somebody else is in a picture only if it was sent by a member, and taken back)
  const named = atOnce ? await q.query<{ media_id: string }>(`SELECT mp.media_id FROM fh.media_person mp JOIN fh.media m ON m.id = mp.media_id WHERE ${PICTURES} AND mp.person_id NOT IN ($1, $2) AND (mp.position >= 0 OR mp.is_profile_picture) AND (EXISTS (SELECT 1 FROM fh.account a WHERE a.person_id = mp.person_id) OR EXISTS (SELECT 1 FROM fh.account a WHERE a.id = $3 AND a.link_state = 'self-confirmed'))`, [from, into, sub]) : [];
  const held = new Set<unknown>(named.map((r) => r.media_id));
  const turnedDown = new Set<unknown>((await q.query<{ id: string }>("SELECT id FROM fh.contribution WHERE person_id = $1 AND status = 'declined'", [from])).map((r) => r.id));
  const declined = (entry: Row): boolean => turnedDown.has(entry.contribution_id);
  const waits = (picture: Row): boolean => !atOnce || held.has(picture.id) || declined(picture);
  const shows = (event: Row): boolean => atOnce && !declined(event);
  const coming = events.filter(shows).length + pictures.filter((m) => !waits(m)).length;
  const waiting = [...events, ...pictures].filter((x) => !declined(x)).length - coming;

  // what shows at once is decided by the member, and in nobody's queue
  let shown: string | undefined;
  if (coming) {
    shown = `k${nowMs.toString(36)}${randomBytes(5).toString('hex')}`;
    await q.execute("INSERT INTO fh.contribution (id, account_id, person_id, status, decided_at, decided_by, created_at, updated_at) VALUES ($1, $2, $3, 'approved', $4, $2, $4, $4)", [shown, sub, into, at]);
  }
  // one contribution of theirs about a person waits at a time: they join one that does already
  const mine = (await q.query<{ id: string }>("SELECT id FROM fh.contribution WHERE person_id = $1 AND status <> 'declined'", [from])).map((r) => r.id);
  let contribution = waiting ? (await q.query<{ id: string }>("SELECT id FROM fh.contribution WHERE account_id = $1 AND person_id = $2 AND status = 'pending' ORDER BY created_at LIMIT 1", [sub, into]))[0]?.id : undefined;
  if (contribution) await q.execute('UPDATE fh.contribution SET updated_at = $2 WHERE id = $1', [contribution, at]);
  else if (waiting && mine[0]) {
    contribution = mine[0];
    await q.execute('UPDATE fh.contribution SET person_id = $2, updated_at = $3 WHERE id = $1', [contribution, into, at]);
  }
  // (after the reading of what is here, which goes by where a contribution is)
  await q.execute("UPDATE fh.contribution SET person_id = $2, updated_at = $3 WHERE person_id = $1 AND status = 'declined'", [from, into, at]);

  const plan = new Plan();
  const planned = new Set<string>();
  const town = async (text: unknown): Promise<string | null> => {
    const name = placeName(textOf(text)), id = name ? placeIdOf(name) : null;
    await planPlace(q, plan, { id, name }, planned);
    return id;
  };
  // what the family does not see is logged as theirs all the same, and not among what members changed on the site
  const unseen = (entry: Row, comes: boolean): { by?: string } => (comes && !entry.hidden_at ? {} : { by: sub });
  for (const e of events) {
    const { hidden_at: _hidden, ...kept } = e;
    const row: Row = { ...kept, person_id: into, place_id: await town(e.place_text), contribution_id: declined(e) ? e.contribution_id : atOnce ? shown : contribution, review: shows(e) ? 'approved' : 'pending' };
    plan.update(LIFE_EVENT_SPEC, row);
    plan.log({ table: 'event', rowId: String(e.id), action: 'create', before: null, after: row, detail: { type: 'life' }, ...unseen(e, shows(e)) });
  }
  // the newest choice of a portrait is the one; one that waits leaves the portrait the family sees until it is approved
  const chosen = pictures.some((m) => m.is_profile_picture === true && !declined(m));
  const portrait = pictures.filter((m) => m.is_profile_picture === true && !waits(m) && !m.hidden_at).sort((a, b) => new Date(b.created_at as Date).getTime() - new Date(a.created_at as Date).getTime())[0];
  if (chosen) plan.statement(`UPDATE fh.media_person SET is_profile_picture = false WHERE person_id = $1 AND media_id IN (SELECT id FROM fh.media WHERE origin = 'self' AND contributed_by = $2${portrait ? '' : " AND review = 'pending'"})`, [into, sub], 1);
  for (const m of pictures) {
    plan.statement('UPDATE fh.media SET place_id = $2, contribution_id = $3, review = $4, updated_at = $5 WHERE id = $1', [m.id, await town(m.place_text), declined(m) ? m.contribution_id : waits(m) ? contribution : shown, waits(m) ? 'pending' : 'approved', at], 1);
    // (one that was turned down stops being their choice once another of theirs is shown)
    const profile = m.is_profile_picture === true && (declined(m) ? !portrait : waits(m) || m === portrait);
    // one row for each person in a picture: theirs takes the place of the one that is there
    if (m.is_profile_picture !== null && there.has(m.id)) plan.statement('DELETE FROM fh.media_person WHERE media_id = $1 AND person_id = $2', [m.id, into], 1);
    plan.statement('UPDATE fh.media_person SET person_id = $2, is_profile_picture = $5, updated_at = $3 WHERE media_id = $1 AND person_id = $4', [m.id, into, at, from, profile || (!chosen && there.get(m.id) === true)], 1);
    plan.log({ table: 'media', rowId: String(m.id), action: 'create', before: null, after: { id: m.id, caption: m.caption ?? null, date: m.taken_date ?? null, place: m.place_text ?? null, people: [into] }, ...unseen(m, !waits(m)) });
  }
  plan.statement('DELETE FROM fh.contribution WHERE person_id = $1', [from], 1);
  plan.statement('DELETE FROM fh.person WHERE id = $1', [from], 1);
  // (a member's own changes are marked in the log: core/hand.ts `actorOf`)
  const member = atOnce && !(await q.query("SELECT 1 FROM fh.account WHERE id = $1 AND role = 'admin'", [sub])).length;
  await plan.applyIn(q, { actor: { accountId: sub, kind: 'account', label: sub, ...(member ? { note: { member: true } } : {}) }, nowMs, bumpTree: coming > 0 });
  return true;
}

/**
 * Inside the transaction that takes an account off a person its member has never said they are, or an administrator has
 * never confirmed: what they added there, and no administrator has approved, is theirs again. It waits from here on, also
 * what the page showed at once (`publish-then-review`: the record then moves). What an administrator declined is theirs
 * too, and stays declined, with the note. `all`: what was approved as well, for the person goes (core/joined.ts), and
 * their page with them.
 */
export async function takeBack(q: Queryable, sub: string, from: string, at: string, all = false): Promise<void> {
  const open = (await q.query<{ id: string }>(`SELECT id FROM fh.contribution WHERE account_id = $1 AND person_id = $2${all ? '' : " AND status IN ('pending', 'declined')"}`, [sub, from])).map((r) => r.id);
  if (!open.length) return;
  const id = placeOfAccount(sub);
  await makePlace(q, sub, at);
  const events: Row[] = [], pictures: Row[] = [];
  for (const c of open) {
    events.push(...(await q.query<Row>('SELECT id, place_id, review, hidden_at FROM fh.event WHERE contribution_id = $1', [c])));
    pictures.push(...(await q.query<Row>('SELECT id, place_id, review, hidden_at FROM fh.media WHERE contribution_id = $1', [c])));
    await q.execute("UPDATE fh.event SET person_id = $2, place_id = NULL, review = 'pending', updated_at = $3 WHERE contribution_id = $1", [c, id, at]);
    await q.execute("UPDATE fh.media SET place_id = NULL, review = 'pending', updated_at = $2 WHERE contribution_id = $1", [c, at]);
    await q.execute('UPDATE fh.media_person SET person_id = $2, updated_at = $3 WHERE person_id = $4 AND media_id IN (SELECT id FROM fh.media WHERE contribution_id = $1)', [c, id, at, from]);
    await q.execute("UPDATE fh.contribution SET person_id = $2, status = CASE WHEN status = 'declined' THEN status ELSE 'pending' END, note = CASE WHEN status = 'declined' THEN note END, decided_at = CASE WHEN status = 'declined' THEN decided_at END, decided_by = CASE WHEN status = 'declined' THEN decided_by END, updated_at = $3 WHERE id = $1", [c, id, at]);
  }
  await untell(q, sub, events, pictures, at);
  if ([...events, ...pictures].some((r) => r.review !== 'pending' && r.hidden_at === null)) await bumpTreeVersion(q, at);
}

/** Where the files of a waiting account are: its pictures, and what it sent and never used. */
export async function filesOfPlace(q: Queryable, sub: string): Promise<string[]> {
  const pictures = await q.query<Row>(`SELECT m.s3_key, m.avatar_s3_key FROM fh.media m WHERE ${PICTURES}`, [placeOfAccount(sub)]);
  const unused = await q.query<Row>("SELECT s3_key FROM fh.attachment WHERE uploaded_by = $1 AND status = 'new' AND EXISTS (SELECT 1 FROM fh.account a WHERE a.id = $1 AND a.person_id IS NULL)", [sub]);
  return [...pictures.flatMap((m) => [m.s3_key, m.avatar_s3_key]), ...unused.map((u) => u.s3_key)].filter((k): k is string => typeof k === 'string' && k !== '');
}

/** Inside the transaction that removes an account, before its row goes: its provisional person and everything on it. The files are the caller's to remove. */
export async function dropPlace(q: Queryable, sub: string, at: string): Promise<void> {
  const id = placeOfAccount(sub);
  const events = await q.query<Row>('SELECT id, place_id FROM fh.event WHERE person_id = $1', [id]);
  const pictures = await q.query<Row>(`SELECT m.id, m.place_id FROM fh.media m WHERE ${PICTURES}`, [id]);
  for (const m of pictures) {
    // with whoever else is in it: it may be from when they were a member
    for (const table of ['media_person', 'media_journey']) await q.execute(`DELETE FROM fh.${table} WHERE media_id = $1`, [m.id]);
    await q.execute('DELETE FROM fh.media WHERE id = $1', [m.id]);
  }
  for (const e of events) await q.execute('DELETE FROM fh.citation WHERE event_id = $1', [e.id]);
  await q.execute('DELETE FROM fh.event WHERE person_id = $1', [id]);
  await untell(q, sub, events, pictures, at);
  await q.execute('DELETE FROM fh.contribution WHERE person_id = $1', [id]);
  await q.execute('DELETE FROM fh.person WHERE id = $1', [id]);
  await q.execute("DELETE FROM fh.attachment WHERE uploaded_by = $1 AND status = 'new' AND EXISTS (SELECT 1 FROM fh.account a WHERE a.id = $1 AND a.person_id IS NULL)", [sub]);
}

/** The id of a request: it begins with the time it was made at, so that ids are in the order the requests came. */
export const requestId = (nowMs: number): string => `${nowMs.toString(36).padStart(9, '0')}${randomBytes(5).toString('hex')}`;

/**
 * Inside the transaction in which a member says who they are and is linked at once: what they said, and what they had
 * typed to find it, as a request that is answered already, by themselves. (An administrator has decided nothing:
 * `decided_by` is the account's own.)
 */
export async function keepClaim(q: Queryable, sub: string, personId: string, details: Record<string, unknown>, nowMs: number): Promise<void> {
  await q.execute("INSERT INTO fh.identity_request (id, account_id, status, details, person_id, decided_at, decided_by, created_at, updated_at) VALUES ($1, $2, 'approved', $3, $4, $5, $2, $5, $5)", [requestId(nowMs), sub, { claim: true, ...details }, personId, new Date(nowMs).toISOString()]);
}
/** What the member had said when they linked themselves to this person: the request that keeps it. */
export async function claimOf(q: Queryable, sub: string, personId: string): Promise<Row | undefined> {
  const said = await q.query<Row>("SELECT * FROM fh.identity_request WHERE account_id = $1 AND person_id = $2 AND status = 'approved' AND decided_by = $1 ORDER BY created_at DESC, id DESC", [sub, personId]);
  // (a request that was answered by adding themselves is beside the one that says how)
  return said.find((r) => joinIn(r.details)) ?? said[0];
}

/**
 * Inside the transaction in which an administrator says that a member is not the person they said they are: the claim is
 * declined, by the administrator, which stays with the account (it does not link itself again: core/setup.ts `claimRule`).
 * `ask`: nobody has said who they are instead, so a request to be added is made of it, with what is known of them, and
 * they wait with all they have added.
 */
export async function refute(q: Queryable, sub: string, personId: string, by: string, nowMs: number, ask: boolean): Promise<void> {
  const at = new Date(nowMs).toISOString();
  const said = await claimOf(q, sub, personId);
  const person = (await q.query<{ display_name: string }>('SELECT display_name FROM fh.person WHERE id = $1', [personId]))[0];
  const details = (said?.details ?? { claim: true, name: person?.display_name ?? '', born: '' }) as { name?: unknown; typed?: { born?: unknown; birthSurname?: unknown; parents?: unknown } };
  if (said) await q.execute("UPDATE fh.identity_request SET status = 'declined', decided_at = $2, decided_by = $3, updated_at = $2 WHERE id = $1", [said.id, at, by]);
  else await q.execute("INSERT INTO fh.identity_request (id, account_id, status, details, person_id, decided_at, decided_by, created_at, updated_at) VALUES ($1, $2, 'declined', $3, $4, $5, $6, $5, $5)", [requestId(nowMs), sub, details, personId, at, by]);
  if (!ask) return;
  const a = (await q.query<Row>('SELECT given_name, family_name, birth_surname FROM fh.account WHERE id = $1', [sub]))[0];
  // (somebody who had added themselves is told which place that was: as they said it, and by no id)
  const join = joinIn(said?.details);
  const asked = { name: `${textOf(a?.given_name)} ${textOf(a?.family_name)}`.trim(), birthSurname: textOf(details.typed?.birthSurname) || textOf(a?.birth_surname), born: textOf(details.typed?.born), parents: textOf(details.typed?.parents), spouse: '', relation: '', notThem: { name: textOf(details.name), note: '', ...(join ? { added: { relation: join.relation, relative: join.relativeName } } : {}) } };
  await q.execute("INSERT INTO fh.identity_request (id, account_id, status, details, created_at, updated_at) VALUES ($1, $2, 'pending', $3, $4, $4)", [requestId(nowMs + 1), sub, asked, at]);
  await holdPlace(q, sub, at);
}

/** Inside the transaction that links an account: whatever it had asked the administrators is answered by that. */
export async function answerRequests(q: Queryable, sub: string, personId: string, by: string, at: string): Promise<void> {
  await q.execute("UPDATE fh.identity_request SET status = 'approved', person_id = $2, decided_at = $3, decided_by = $4, updated_at = $3 WHERE account_id = $1 AND status = 'pending'", [sub, personId, at, by]);
}
