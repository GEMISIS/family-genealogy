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
 *  - `settleOn`, when the account is linked, by whatever way: the entries go to that person as they are (contributor,
 *    origin and review kept), as if they had been added there, and the provisional row is gone;
 *  - `dropPlace`, when the account is removed.
 * And back again (`takeBack`): somebody who is linked to a person and says that is not them has their entries again.
 *
 * Every write to a provisional person also writes to its row (`holdPlace`), and making the row writes to the account.
 * So of an entry being added and an administrator linking the account at the same moment, one is done first and the
 * other sees it: no entry is left on a row that is gone, and no row is made for an account that is linked.
 */
import { LIFE_EVENT_COLUMNS, LIFE_EVENT_SPEC, planPlace } from '../db/life-writer';
import { placeIdOf, placeName } from '../db/records';
import { Plan } from '../db/sync';
import type { Queryable, Row } from '../db/types';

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

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Inside the transaction that links an account to `into`: what is on its provisional person is put on them, and the
 * provisional person is gone. The entries wait for an administrator there, as any member's do, and are in the change
 * log from now on. Nothing happens for an account that has none. True when there was one.
 */
export async function settleOn(q: Queryable, sub: string, into: string, nowMs: number): Promise<boolean> {
  const from = placeOfAccount(sub);
  if (!(await q.query('SELECT 1 FROM fh.person WHERE id = $1', [from])).length) return false;
  const at = new Date(nowMs).toISOString();
  const events = await q.query<Row>(`SELECT ${LIFE_EVENT_COLUMNS.join(', ')} FROM fh.event WHERE person_id = $1 ORDER BY position, id`, [from]);
  const pictures = await q.query<Row>('SELECT m.*, mp.is_profile_picture FROM fh.media m JOIN fh.media_person mp ON mp.media_id = m.id WHERE mp.person_id = $1 ORDER BY m.position, m.id', [from]);

  // one contribution of theirs about a person waits at a time: they join one that does already
  const mine = (await q.query<{ id: string }>('SELECT id FROM fh.contribution WHERE person_id = $1', [from])).map((r) => r.id);
  let contribution = events.length + pictures.length ? (await q.query<{ id: string }>("SELECT id FROM fh.contribution WHERE account_id = $1 AND person_id = $2 AND status = 'pending' ORDER BY created_at LIMIT 1", [sub, into]))[0]?.id : undefined;
  if (contribution) await q.execute('UPDATE fh.contribution SET updated_at = $2 WHERE id = $1', [contribution, at]);
  else if (events.length + pictures.length && mine[0]) {
    contribution = mine[0];
    await q.execute('UPDATE fh.contribution SET person_id = $2, updated_at = $3 WHERE id = $1', [contribution, into, at]);
  }

  const plan = new Plan();
  const planned = new Set<string>();
  const town = async (text: unknown): Promise<string | null> => {
    const name = placeName(textOf(text)), id = name ? placeIdOf(name) : null;
    await planPlace(q, plan, { id, name }, planned);
    return id;
  };
  for (const e of events) {
    const row: Row = { ...e, person_id: into, place_id: await town(e.place_text), contribution_id: contribution };
    plan.update(LIFE_EVENT_SPEC, row);
    plan.log({ table: 'event', rowId: String(e.id), action: 'create', before: null, after: row, detail: { type: 'life' } });
  }
  // the newest choice of a portrait is the one
  if (pictures.some((m) => m.is_profile_picture === true)) plan.statement("UPDATE fh.media_person SET is_profile_picture = false WHERE person_id = $1 AND media_id IN (SELECT id FROM fh.media WHERE origin = 'self' AND contributed_by = $2 AND review = 'pending')", [into, sub], 1);
  for (const m of pictures) {
    plan.statement('UPDATE fh.media SET place_id = $2, contribution_id = $3, updated_at = $4 WHERE id = $1', [m.id, await town(m.place_text), contribution, at], 1);
    plan.statement('UPDATE fh.media_person SET person_id = $2, updated_at = $3 WHERE media_id = $1 AND person_id = $4', [m.id, into, at, from], 1);
    plan.log({ table: 'media', rowId: String(m.id), action: 'create', before: null, after: { id: m.id, caption: m.caption ?? null, date: m.taken_date ?? null, place: m.place_text ?? null, people: [into] } });
  }
  plan.statement('DELETE FROM fh.contribution WHERE person_id = $1', [from], 1);
  plan.statement('DELETE FROM fh.person WHERE id = $1', [from], 1);
  await plan.applyIn(q, { actor: { accountId: sub, kind: 'account', label: sub }, nowMs, bumpTree: false });
  return true;
}

/**
 * Inside the transaction that takes an account off a person its member has never said they are: what they added while
 * they waited, and no administrator has looked at yet, was put on that person when they were linked, and is theirs again.
 */
export async function takeBack(q: Queryable, sub: string, from: string, at: string): Promise<void> {
  const open = (await q.query<{ id: string }>("SELECT id FROM fh.contribution WHERE account_id = $1 AND person_id = $2 AND status = 'pending'", [sub, from])).map((r) => r.id);
  if (!open.length) return;
  const id = placeOfAccount(sub);
  await makePlace(q, sub, at);
  for (const c of open) {
    await q.execute('UPDATE fh.event SET person_id = $2, updated_at = $3 WHERE contribution_id = $1', [c, id, at]);
    await q.execute('UPDATE fh.media_person SET person_id = $2, updated_at = $3 WHERE person_id = $4 AND media_id IN (SELECT id FROM fh.media WHERE contribution_id = $1)', [c, id, at, from]);
    await q.execute('UPDATE fh.contribution SET person_id = $2, updated_at = $3 WHERE id = $1', [c, id, at]);
  }
}

/** Where the files of a waiting account are: its pictures, and what it sent and never used. */
export async function filesOfPlace(q: Queryable, sub: string): Promise<string[]> {
  const pictures = await q.query<Row>('SELECT s3_key, avatar_s3_key FROM fh.media WHERE id IN (SELECT media_id FROM fh.media_person WHERE person_id = $1)', [placeOfAccount(sub)]);
  const unused = await q.query<Row>("SELECT s3_key FROM fh.attachment WHERE uploaded_by = $1 AND status = 'new' AND EXISTS (SELECT 1 FROM fh.account a WHERE a.id = $1 AND a.person_id IS NULL)", [sub]);
  return [...pictures.flatMap((m) => [m.s3_key, m.avatar_s3_key]), ...unused.map((u) => u.s3_key)].filter((k): k is string => typeof k === 'string' && k !== '');
}

/** Inside the transaction that removes an account, before its row goes: its provisional person and everything on it. The files are the caller's to remove. */
export async function dropPlace(q: Queryable, sub: string): Promise<void> {
  const id = placeOfAccount(sub);
  const pictures = (await q.query<{ media_id: string }>('SELECT media_id FROM fh.media_person WHERE person_id = $1', [id])).map((r) => r.media_id);
  await q.execute('DELETE FROM fh.media_person WHERE person_id = $1', [id]);
  for (const m of pictures) await q.execute('DELETE FROM fh.media WHERE id = $1', [m]);
  await q.execute('DELETE FROM fh.event WHERE person_id = $1', [id]);
  await q.execute('DELETE FROM fh.contribution WHERE person_id = $1', [id]);
  await q.execute('DELETE FROM fh.person WHERE id = $1', [id]);
  await q.execute("DELETE FROM fh.attachment WHERE uploaded_by = $1 AND status = 'new' AND EXISTS (SELECT 1 FROM fh.account a WHERE a.id = $1 AND a.person_id IS NULL)", [sub]);
}

/** Inside the transaction that links an account: whatever it had asked the administrators is answered by that. */
export async function answerRequests(q: Queryable, sub: string, personId: string, by: string, at: string): Promise<void> {
  await q.execute("UPDATE fh.identity_request SET status = 'approved', person_id = $2, decided_at = $3, decided_by = $4, updated_at = $3 WHERE account_id = $1 AND status = 'pending'", [sub, personId, at, by]);
}
