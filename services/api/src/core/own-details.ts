/**
 * What a member says about themselves when they sign up, put on their page in the tree: their name as it is now, the
 * surname they were born with, and their date of birth.
 *
 * It is their own change, made with the page editor's own planner (core/profile-changes.ts `planProfileChange`, on "I know
 * this myself"), so the page then reads as if it had been edited by hand: in the change log under their account, cited to
 * their family statement, a value that gives way kept beside the new one. It applies at once. What the editor refuses (a
 * field that is hidden, a name past its length) is left out, and never stands in the way of the sign-up.
 *
 * The rules (`detailsFor`):
 *  - a surname that differs from the page's becomes the surname; the page's becomes the surname at birth where there is
 *    none, unless they gave one, which goes before any;
 *  - a first name fills an empty one or an initial, and corrects the spelling of the same name, with the name as it was
 *    kept as "also known as". A short form of the page's, or another name altogether, is only added as "also known as":
 *    the second may mean that this is the wrong person, and an administrator will look;
 *  - a date of birth fills an empty one, completes a year, and takes the place of another.
 *
 * Everything written here carries one reason in the change log (`SIGN_UP`), by which it is found again: when an
 * administrator says that the member is not this person, `undoOwnDetails` puts the page back, inside the transaction that
 * unlinks them, and the log keeps both. So does it with whatever else they changed by hand on that page before anybody had
 * confirmed who they are (core/hand.ts). What somebody else has changed since stays as they left it.
 */
import { planNamesUndo } from '../db/name-parts';
import { planPeople } from '../db/people-writer';
import { yearIn } from '../db/records';
import { fieldValue, fieldValues, sameValue, setFieldValue } from '../db/site-fields';
import { Plan } from '../db/sync';
import type { Actor } from '../db/sync';
import { loadPeopleFull } from '../db/tree-store';
import type { Db, Queryable, Row } from '../db/types';
import { FactAdminError, isFactType, planFactUndo } from './fact-admin';
import { hiddenFieldsOf } from '../db/hidden';
import { partsOfName, sameName, splitGiven } from './name-parts';
import type { Applied, CurrentFields } from './profile-changes';
import { currentFields, planKeepCitations, planProfileChange } from './profile-changes';
import { isLine, undoIfStands } from './undo';
import { ProfileError } from './profile-approvals';
import { near } from './setup';
import type { Snapshot, TreeService } from './snapshot';
import { briefById } from './snapshot';
import { fold, squash } from './tree';
import type { Person } from './types';
import { isPlainObject } from './validate';

export const SIGN_UP = 'What they said about themselves on signing up';

/** What a member gave, whichever form it came from. */
export interface OwnDetails {
  given?: string;
  middle?: string;
  surname?: string;
  birthSurname?: string;
  born?: string;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const plain = (s: string): string => squash(fold(s));

/** A full name as typed, in the parts the page has. */
export function detailsOfName(name: string, birthSurname: string, page: Pick<CurrentFields, 'birthSurname' | 'derivedBirth' | 'parts'>): OwnDetails {
  const p = partsOfName(name, birthSurname || page.birthSurname || page.derivedBirth || page.parts.surname);
  return { ...(p.given ? { given: p.given } : {}), ...(p.middle ? { middle: p.middle } : {}), ...(p.surname ? { surname: p.surname } : {}), ...(birthSurname ? { birthSurname } : {}) };
}

/** What a page takes of it. `also`: a name to keep as "also known as". */
export function detailsFor(page: CurrentFields, own: OwnDetails, others: readonly string[] = []): { fields: Record<string, unknown>; also: string | null } {
  const fields: Record<string, unknown> = {};
  let also: string | null = null;
  const { given: first, middle, surname } = page.parts;

  const mine = text(own.surname), typedBirth = text(own.birthSurname), changed = mine !== '' && !sameName(mine, surname);
  if (changed) fields.surname = mine;
  if (typedBirth) {
    const now = changed ? mine : surname;
    if (!sameName(typedBirth, page.birthSurname) && (page.birthSurname !== null || !sameName(typedBirth, now))) fields.birthSurname = typedBirth;
  } else if (changed && page.birthSurname === null) {
    const was = page.derivedBirth ?? surname;
    if (was) fields.birthSurname = was;
    // (the name that gives way is the one they were born with, its middle names too)
    if (was && middle && was === surname && !page.parts.birthMiddle) fields.birthMiddle = middle;
  }

  const given = text(own.given);
  if (given && given.toLocaleLowerCase() !== (first ?? '').toLocaleLowerCase()) {
    const a = plain(given), b = plain(first ?? '');
    if (!b || b.replace(/\./g, '').length === 1) fields.given = given;
    else if (a === b || near(a, b)) {
      fields.given = given;
      also = page.name;
    } else also = `${given} ${mine || (surname ?? '')}`.trim();
  }
  // (middle names are only ever added: nobody leaves theirs out to say that they have none)
  const inner = text(own.middle);
  if (inner && !middle && !(also && !fields.given)) fields.middle = inner;

  const born = text(own.born), year = yearIn(born), had = page.born.d ?? '';
  if (year !== null && plain(born) !== plain(had)) {
    const bareNow = /^\d{4}$/.test(born), agrees = yearIn(had) === year;
    // a bare year says nothing against a date of that year
    if (!(bareNow && agrees)) fields.born = { d: born };
  }
  if (also !== null && [...others, ...(fields.given || fields.surname ? [] : [page.name])].some((n) => plain(n) === plain(also as string))) also = null;
  return { fields, also };
}

/**
 * Inside the caller's transaction: puts what they gave on the page of `personId`, which is theirs. `detailsOf` reads it
 * against the page as it is. What was written, or null when the page says all of it already.
 */
export async function writeOwnDetails(q: Queryable, snap: Snapshot, who: { sub: string; personId: string }, detailsOf: (page: CurrentFields) => OwnDetails, nowMs: number, log?: (event: string, fields?: Record<string, unknown>) => void): Promise<string[] | null> {
  const page = await currentFields(q, who.personId);
  if (!page) return null;
  const known = (await q.query<Row>('SELECT full_text FROM fh.person_name WHERE person_id = $1', [who.personId])).map((r) => String(r.full_text));
  const { fields, also } = detailsFor(page, detailsOf(page), known);
  if ((await hiddenFieldsOf(q, who.personId)).has('born')) delete fields.born;
  const at = new Date(nowMs).toISOString(), actor: Actor = { accountId: who.sub, kind: 'account', label: who.sub, note: { member: true } };
  const ctx = { personId: who.personId, role: 'self' as const, authorPersonId: who.personId, accountId: who.sub, authorName: briefById(snap, who.personId)?.name ?? '', at, suggestionId: null, sourceOptional: false, acceptCurrent: true };
  const written: string[] = [];
  const apply = async (op: Parameters<typeof planProfileChange>[3]['op'], cited: readonly string[]): Promise<void> => {
    const plan = new Plan();
    let done: Applied;
    try {
      done = await planProfileChange(q, plan, snap, { op, sources: [{ kind: 'self' }] }, ctx);
    } catch (e) {
      if (!(e instanceof ProfileError)) throw e;
      log?.('own_details_refused', { code: e.code });
      return;
    }
    if (done.noop) return;
    await planKeepCitations(q, plan, who.personId, cited, done.sources);
    plan.reasonForAll(SIGN_UP);
    await plan.applyIn(q, { actor, nowMs });
    written.push(...done.fields);
  };
  if (Object.keys(fields).length) await apply({ op: 'fields', fields, was: {} }, [...(Object.keys(fields).some((k) => k !== 'born') ? ['name'] : []), ...('born' in fields ? ['born'] : [])]);
  if (also) await apply({ op: 'name-add', name: { kind: 'alias', full: also } }, []);
  return written.length ? written : null;
}

/** "Your details", saved by a member who is linked: the names go to their page too. */
export async function carryNames(deps: { db: Db; tree: TreeService; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }, sub: string, personId: string, names: { givenName?: string; familyName?: string; birthSurname?: string }): Promise<void> {
  const snap = await deps.tree.get(), said = splitGiven(names.givenName ?? null);
  const own: OwnDetails = { ...(said.given ? { given: said.given } : {}), ...(said.middle ? { middle: said.middle } : {}), surname: names.familyName, birthSurname: names.birthSurname };
  const written = await deps.db.tx(async (q) => {
    // (they may have been linked to somebody else, or to nobody, this very moment)
    if (!(await q.query('SELECT 1 FROM fh.account WHERE id = $1 AND person_id = $2 AND identity_settled_at IS NOT NULL', [sub, personId])).length) return null;
    return writeOwnDetails(q, snap, { sub, personId }, () => own, deps.now(), deps.log);
  });
  if (!written) return;
  deps.tree.invalidate();
  deps.log?.('own_details', { fields: written.length });
}

const ORDER = ['person', 'person-profile', 'person-names'];
/** How many entries go back at once: as many as one transaction carries with room to spare. Older ones stay in the change log, to be taken back there. */
const AT_ONCE = 300;
/**
 * Inside the transaction that takes a member off the person they had said they were: the page goes back to what it said
 * before they signed up. `since`: when they said so. What they have changed by hand from then on is of this page (nobody
 * had confirmed them, core/hand.ts), and goes back with it, newest first.
 */
export async function undoOwnDetails(q: Queryable, sub: string, by: string, nowMs: number, since: string | null = null): Promise<void> {
  const entries = await q.query<Row>("SELECT * FROM fh.change_log WHERE account_id = $1 AND (reason = $2 OR ($3::timestamptz IS NOT NULL AND at >= $3::timestamptz AND (detail ->> 'member') = 'true')) AND action <> 'undo' AND undone_at IS NULL ORDER BY id DESC LIMIT $4", [sub, SIGN_UP, since, AT_ONCE]);
  if (!entries.length) return;
  const at = new Date(nowMs).toISOString(), actor: Actor = { accountId: by, kind: 'account', label: by };
  const rank = (e: Row): number => (ORDER.includes(String(e.table_name)) ? ORDER.indexOf(String(e.table_name)) : isPlainObject(e.detail) && isFactType(e.detail.type) ? 3 : e.table_name === 'citation' ? 4 : 5);
  // the whole name first, then the parts it is made of; a source last, once nothing rests on it
  const inOrder = entries.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i).map((x) => x.e);
  /** The people whose name nobody else has changed since: only their parts are put back. */
  const named = new Set<string>();
  for (const e of entries) if (e.table_name === 'person-names') named.add(String(e.row_id));
  for (const e of entries.filter((x) => x.table_name === 'person')) {
    const id = String(e.row_id), after = e.after as Person, now = (await q.query<Row>('SELECT display_name FROM fh.person WHERE id = $1', [id]))[0];
    if (after?.name !== undefined && entries.find((x) => x.table_name === 'person' && x.row_id === id) === e && now?.display_name !== after.name) named.delete(id);
  }

  for (const e of inOrder) {
    const plan = new Plan(), id = String(e.row_id), undoes = String(e.id);
    if (e.table_name === 'person') {
      const current = (await loadPeopleFull(q, [id])).people.get(id);
      if (current && isPlainObject(e.before) && isPlainObject(e.after)) {
        const before = e.before as unknown as Person, after = e.after as unknown as Person, next = structuredClone(current);
        for (const k of new Set([...fieldValues(before).keys(), ...fieldValues(after).keys()])) if (!sameValue(fieldValue(before, k), fieldValue(after, k)) && sameValue(fieldValue(current, k), fieldValue(after, k))) setFieldValue(next, k, fieldValue(before, k));
        await planPeople(q, plan, [next], { action: 'undo', undoes, siteEdit: { by, at } });
      }
    } else if (e.table_name === 'person-profile') {
      const now = (await q.query<Row>('SELECT about, about_by, birth_surname FROM fh.person WHERE id = $1', [id]))[0], before = isPlainObject(e.before) ? e.before : {}, after = isPlainObject(e.after) ? e.after : {};
      const changed = ['about', 'about_by', 'birth_surname'].filter((c) => (before[c] ?? null) !== (after[c] ?? null));
      if (now && changed.length && changed.every((c) => (now[c] ?? null) === (after[c] ?? null))) {
        const back = Object.fromEntries(changed.map((c) => [c, before[c] ?? null]));
        plan.set('fh.person', { id }, { ...back, updated_at: at });
        plan.log({ table: 'person-profile', rowId: id, action: 'undo', before: Object.fromEntries(changed.map((c) => [c, now[c] ?? null])), after: back, undoes });
      }
    } else if (e.table_name === 'person-names') {
      if (named.has(id)) await planNamesUndo(q, plan, e, undoes);
    } else if (isPlainObject(e.detail) && isFactType(e.detail.type) && e.reason === SIGN_UP) {
      try {
        await planFactUndo(q, plan, e, undoes);
      } catch (x) {
        // (an administrator has taken it out already)
        if (!(x instanceof FactAdminError)) throw x;
      }
    } else if (e.table_name === 'citation' && isPlainObject(e.detail) && 'made' in e.detail) {
      const had = (Array.isArray(e.detail.citations) ? e.detail.citations : []) as Row[], made = (Array.isArray(e.detail.made) ? e.detail.made : []) as string[];
      for (const c of made) if (!had.some((h) => h.id === c)) await q.execute('DELETE FROM fh.citation WHERE id = $1', [c]);
      for (const c of had) {
        if (await q.execute('UPDATE fh.citation SET note = $2, position = $3 WHERE id = $1', [c.id, c.note ?? null, c.position ?? 0])) continue;
        if (!(await q.query('SELECT 1 FROM fh.source WHERE id = $1', [c.source_id])).length || !(await q.query('SELECT 1 FROM fh.person WHERE id = $1', [c.person_id])).length) continue;
        await q.execute('INSERT INTO fh.citation (id, source_id, person_id, field, note, position) VALUES ($1, $2, $3, $4, $5, $6)', [c.id, c.source_id, c.person_id, c.field, c.note ?? null, c.position ?? 0]);
      }
    } else if (e.table_name === 'source' && e.before === null) {
      // their statement of the day, unless something else they were let in with rests on it
      const rests = await q.query("SELECT 1 FROM fh.citation WHERE source_id = $1 UNION ALL SELECT 1 FROM fh.alternate_fact WHERE source_id = $1 UNION ALL SELECT 1 FROM fh.person_name WHERE source_id = $1 UNION ALL SELECT 1 FROM fh.association WHERE source_id = $1 LIMIT 1", [id]);
      if (rests.length) continue;
      plan.statement('DELETE FROM fh.source_fetch WHERE source_id = $1', [id], 1);
      plan.statement('DELETE FROM fh.source WHERE id = $1', [id], 1);
      plan.log({ table: 'source', rowId: id, action: 'undo', before: e.after, after: null, undoes });
    } else {
      // the records of a life, names on pictures, a portrait, what was taken off the page. (Their own homes, events and pictures have gone with them: core/undo.ts `reopenOwn`)
      if (!isLine(e) && !(e.table_name === 'media' && e.before === null && e.action !== 'hidden')) await undoIfStands(q, by, e, 'The member who changed this is not this person.', nowMs);
      continue;
    }
    await q.execute('UPDATE fh.change_log SET undone_at = $2, undone_by = $3, updated_at = $2 WHERE id = $1 AND undone_at IS NULL', [undoes, at, by]);
    await plan.applyIn(q, { actor, nowMs });
  }
}
