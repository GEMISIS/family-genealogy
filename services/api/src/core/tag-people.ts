/**
 * Someone who is not in the tree yet, named in a picture; and applying any tag request in a plan.
 *
 * A tag request may name a new person instead of a person id (`newPerson`, db/tag-writer.ts). This
 * module checks the proposal, and makes the person when the tag is applied: at once for an
 * administrator, or when an administrator approves a member's request by creating the person.
 *
 * The person is made exactly as an administrator's own new person or an approved suggestion's
 * `addPerson` is (core/overlays.ts `validatePatch`, core/patch.ts `applyOps`, db/people-writer.ts
 * `planPeople`), so every rule about parent links and partnerships holds and the change log has an
 * entry for each record written, linked to the suggestion and naming who proposed it.
 *  - grade (`status`): `probable`. A relative's word without a document is not `confirmed` (the
 *    research reserves that for a record that states it), and the administrator's own add-person form
 *    starts at `probable` too. Not `lead`: a lead is left out of counts and never shown as an ancestor.
 *  - living: only when the proposal says so (`living: true`), as the administrator's form has a
 *    "Living" box; nothing is concluded from a missing date of death.
 *  - attached to the relative named, when one is: `child` (the relative is their parent), `parent`
 *    (they become a parent of the relative, who must have fewer than two), `spouse` (a partnership),
 *    `sibling` (the relative's parents become theirs; unattached when the relative has none on record),
 *    `other` (unattached; the words say how). A parent link made from the relative's record would carry
 *    the relative's grade; it is graded `probable` instead, like the person.
 *
 * Nothing here guesses who anybody is: the person is the one a member named, and an administrator
 * decides.
 */
import { randomBytes } from 'node:crypto';
import { PART_COLUMNS, nextParts } from '../db/name-parts';
import { planPeople } from '../db/people-writer';
import type { Plan } from '../db/sync';
import type { NewPersonProposal, NewPersonRelation, TagRequest } from '../db/tag-writer';
import { NEW_PERSON_RELATIONS, TagError, planReplace, planTag } from '../db/tag-writer';
import { loadPeopleFull } from '../db/tree-store';
import type { Queryable, Row } from '../db/types';
import { readNameFields } from './name-fields';
import { ALL_NAME_PARTS, composeName } from './name-parts';
import { patchContext, validatePatch } from './overlays';
import { PatchError, applyOps, peopleOfPatch } from './patch';
import type { LikelyPerson } from './setup';
import { namesakeCandidates, namesakeSaid } from './setup';
import type { Snapshot } from './snapshot';
import { asText, isId, isPlainObject } from './validate';

export { NEW_PERSON_RELATIONS };
export type { NewPersonProposal, NewPersonRelation };

/** The grade a person named in a picture is made with (see above). */
export const NEW_PERSON_STATUS = 'probable';

const invalid = (message: string): never => {
  throw new TagError(400, 'invalid_tag', message);
};

/** Checks a proposed new person. Throws TagError(400, invalid_tag). Whether the relative exists is `checkRelative`'s. */
export function validateNewPerson(v: unknown): NewPersonProposal {
  if (!isPlainObject(v)) return invalid('newPerson must be {name, born?, died?, sex?, living?, relative?, note?}.');
  const parts = readNameFields(v, invalid);
  const given: Partial<NewPersonProposal> = Object.fromEntries(ALL_NAME_PARTS.flatMap((k) => (parts[k] ? [[k, parts[k]]] : [])));
  if (v.birthSurname !== undefined && v.birthSurname !== null && v.birthSurname !== '') given.birthSurname = asText(v.birthSurname, { min: 1, max: 200, noAngles: true }) ?? invalid('newPerson.birthSurname: at most 200 characters of plain text.');
  // a name given in parts alone is put together from them
  const said = v.name === undefined || v.name === null || v.name === '' ? (given.given || given.surname ? composeName(given) : v.name) : v.name;
  const name = asText(said, { min: 2, max: 120, noAngles: true }) ?? invalid('newPerson.name: their name, 2 to 120 characters of plain text (or their first name and surname).');
  const out: NewPersonProposal = { name, ...given };
  for (const k of ['born', 'died'] as const) {
    const x = v[k];
    if (x === undefined || x === null || x === '') continue;
    out[k] = asText(x, { min: 1, max: 120, noAngles: true }) ?? invalid(`newPerson.${k}: date text of at most 120 characters ("about 1920", "1924", "14 March 1924").`);
  }
  if (v.sex !== undefined && v.sex !== null && v.sex !== '') {
    if (v.sex !== 'M' && v.sex !== 'F' && v.sex !== 'U') return invalid('newPerson.sex must be M, F or U.');
    out.sex = v.sex;
  }
  if (v.living !== undefined && v.living !== null && v.living !== false) {
    if (v.living !== true) return invalid('newPerson.living is true, or left out.');
    if (out.died) return invalid('Someone with a date of death is not living: leave out living or died.');
    out.living = true;
  }
  if (v.relative !== undefined && v.relative !== null) {
    const r = v.relative;
    if (!isPlainObject(r) || !isId(r.relativeId) || !(NEW_PERSON_RELATIONS as readonly unknown[]).includes(r.relation)) {
      return invalid(`newPerson.relative is {relativeId, relation}: a person in the record, and relation one of ${NEW_PERSON_RELATIONS.join(', ')}.`);
    }
    out.relative = { relativeId: r.relativeId as string, relation: r.relation as NewPersonRelation };
  }
  if (v.note !== undefined && v.note !== null && v.note !== '') {
    out.note = asText(v.note, { min: 1, max: 300, noAngles: true }) ?? invalid('newPerson.note: how you know, plain text of at most 300 characters.');
  }
  return out;
}

/**
 * The relative named still fits: in the record, and able to take a new parent when that is the relation.
 * Throws TagError with `status` (404 for a request, 409 for an approval: the record moved).
 */
export function checkRelative(snap: Snapshot, p: NewPersonProposal, status: 404 | 409 = 404): void {
  if (!p.relative) return;
  const i = snap.index.pos.get(p.relative.relativeId);
  if (i === undefined) throw new TagError(status, status === 404 ? 'not_found' : 'conflict', 'The relative named is not in the record.');
  const relative = snap.index.people[i];
  if (p.relative.relation === 'parent' && (relative.parents ?? []).length >= 2) {
    throw new TagError(status === 404 ? 400 : 409, status === 404 ? 'invalid_tag' : 'conflict', `${relative.name} already has two parents in the record. Choose another relation, or "other".`);
  }
}

/** The person ids that have an account (the candidate list says which can be linked to one). */
export async function linkedPeople(q: Queryable): Promise<Set<string>> {
  return new Set((await q.query<Row>('SELECT person_id FROM fh.account WHERE person_id IS NOT NULL')).map((r) => String(r.person_id)));
}

/** The entries already in the record that a proposed person may be: namesakes first, then other likely ones. */
export function candidatesFor(snap: Snapshot, p: NewPersonProposal, accounts: Set<string>): { namesakes: LikelyPerson[]; candidates: LikelyPerson[] } {
  return namesakeCandidates(snap, { name: p.name, born: p.born ?? '' }, accounts);
}

/** Throws TagError(409, namesake_exists, {candidates}) when someone of exactly that name is in the record already. */
export async function refuseNamesake(q: Queryable, snap: Snapshot, p: NewPersonProposal): Promise<void> {
  const { namesakes, candidates } = candidatesFor(snap, p, await linkedPeople(q));
  if (namesakes.length) {
    throw new TagError(409, 'namesake_exists', `${namesakeSaid(namesakes[0])} Tag that person instead, or send {allowDuplicate: true} to add a second person of that name.`, { candidates });
  }
}

function slug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/** A readable id that nobody has (the same form an administrator's new person gets). */
export async function newPersonId(q: Queryable, snap: Snapshot, name: string, taken?: string): Promise<string> {
  const base = slug(name) || 'person';
  let id = base;
  while (id === taken || snap.index.pos.has(id) || (await q.query('SELECT 1 FROM fh.person WHERE id = $1', [id])).length) id = `${base}-${randomBytes(2).toString('hex')}`;
  return id;
}

const RELATION_WORDS: Record<NewPersonRelation, string> = { parent: 'a parent of', child: 'a child of', spouse: 'the husband, wife or partner of', sibling: 'a brother or sister of', other: 'related to' };

/**
 * Plans the new person (and the relative's record when they become its parent). Returns their id and
 * whether they were attached to the relative. Throws TagError: 400 invalid_tag, 409 conflict.
 */
export async function planNewPerson(q: Queryable, plan: Plan, snap: Snapshot, p: NewPersonProposal, opts: { suggestionId?: string | null; reason: string; evidence?: string; by?: string | null; at?: string | null }): Promise<{ personId: string; attached: boolean }> {
  checkRelative(snap, p, 409);
  const id = await newPersonId(q, snap, p.name);
  const person: Record<string, unknown> = { id, name: p.name, status: NEW_PERSON_STATUS };
  if (p.sex) person.sex = p.sex;
  if (p.born) person.born = { d: p.born };
  if (p.died) person.died = { d: p.died };
  if (p.living) person.living = 1;
  const ops: Record<string, unknown>[] = [{ op: 'addPerson', person }];
  let attached = false;
  let relativeName = '';
  if (p.relative) {
    const relative = snap.index.people[snap.index.pos.get(p.relative.relativeId) as number];
    relativeName = relative.name;
    const parents = Array.isArray(relative.parents) ? relative.parents : [];
    switch (p.relative.relation) {
      case 'child':
        person.parents = [relative.id];
        attached = true;
        break;
      case 'spouse':
        person.spouses = [{ id: relative.id }];
        attached = true;
        break;
      case 'sibling':
        if (parents.length) {
          person.parents = [...parents];
          attached = true;
        }
        break;
      case 'parent':
        ops.push({ op: 'set', personId: relative.id, fields: { parents: [...parents, id] } });
        attached = true;
        break;
      case 'other':
        break;
    }
  }
  const said = p.relative ? ` They are said to be ${RELATION_WORDS[p.relative.relation]} ${relativeName}.` : '';
  person.evidence = (opts.evidence ?? `Named in a picture by a relative; no document yet.${said}${p.note ? ` In their words: “${p.note}”` : ''}`).slice(0, 4000);

  const check = validatePatch(ops, patchContext(snap));
  if (!check.ok) throw new TagError(400, 'invalid_tag', check.message);
  try {
    const { people } = await loadPeopleFull(q, peopleOfPatch(check.ops));
    const result = applyOps(check.ops, people, 0);
    await planPeople(q, plan, result.people, { suggestionId: opts.suggestionId ?? null, reason: opts.reason });
  } catch (e) {
    if (e instanceof PatchError) throw new TagError(409, 'conflict', `${e.message} Reload and look again.`);
    throw e;
  }
  // the link is written from the relative's record, so it would carry the relative's grade; it is as sure as the person
  if (p.relative?.relation === 'parent') plan.statement("UPDATE fh.parent_link SET grade = $3 WHERE child_id = $1 AND parent_id = $2 AND grade = 'confirmed'", [p.relative.relativeId, id, NEW_PERSON_STATUS], 1, { keeps: true });
  // parts given as parts are kept as given (the record's writer read them from the name)
  const set = Object.fromEntries(ALL_NAME_PARTS.flatMap((k) => (p[k] ? [[k, p[k] as string]] : [])));
  if (Object.keys(set).length || p.birthSurname) planGivenParts(plan, id, { name: p.name, birthSurname: p.birthSurname, set }, opts);
  return { personId: id, attached };
}
/** The parts of a new person's name, and the surname they were born with, as somebody gave them. */
export function planGivenParts(plan: Plan, id: string, p: { name: string; birthSurname?: string; set?: Record<string, string> }, opts: { by?: string | null; at?: string | null }): void {
  const next = nextParts({ name: p.name, birthSurname: p.birthSurname ?? null, marks: {}, set: p.set ?? {}, keepMarks: true, by: opts.by ?? null, at: opts.at ?? null });
  const columns = Object.values(PART_COLUMNS);
  plan.statement(
    `UPDATE fh.person SET ${columns.map((c, i) => `${c} = $${i + 2}`).join(', ')}, birth_surname = $${columns.length + 2}, site_fields = $${columns.length + 3} WHERE id = $1`,
    [id, ...columns.map((c) => next.columns[c]), p.birthSurname ?? null, Object.keys(next.marks).length ? next.marks : null],
    1,
    { keeps: true },
  );
}

/**
 * Plans what a tag request asks for: a plain add, move or removal; a replace; with a new person made
 * first when the request names one (unless `personId` links someone already in the record instead).
 * Returns the person the tag is now for and whether they were made. Throws TagError.
 */
export async function planTagRequest(
  q: Queryable,
  plan: Plan,
  snap: Snapshot,
  req: TagRequest,
  opts: { accountId: string; suggestionId?: string | null; personReason: string; personId?: string; newPerson?: NewPersonProposal },
): Promise<{ personId: string; created: boolean; attached?: boolean }> {
  let personId = opts.personId ?? req.personId;
  let created = false;
  let attached: boolean | undefined;
  if (personId === undefined) {
    const proposal = opts.newPerson ?? req.newPerson;
    if (!proposal) throw new TagError(400, 'invalid_tag', 'Say who it is: personId, or newPerson for someone not in the tree yet.');
    ({ personId, attached } = await planNewPerson(q, plan, snap, proposal, { suggestionId: opts.suggestionId, reason: opts.personReason }));
    created = true;
  }
  const where = { ...(req.region !== undefined ? { region: req.region } : {}), ...(req.label !== undefined ? { label: req.label } : {}), ...(req.order !== undefined ? { order: req.order } : {}) };
  const tagOpts = { accountId: opts.accountId, suggestionId: opts.suggestionId ?? null, planned: created };
  if (req.op === 'replace') {
    if (!req.replacesId) throw new TagError(400, 'invalid_tag', 'Say whose box this is now.');
    await planReplace(q, plan, { mediaId: req.mediaId, fromId: req.replacesId, toId: personId, ...where, ...(req.reason ? { reason: req.reason } : {}) }, tagOpts);
  } else {
    await planTag(q, plan, { op: req.op, mediaId: req.mediaId, personId, ...where, ...(req.reason ? { reason: req.reason } : {}) }, tagOpts);
  }
  return { personId, created, ...(attached !== undefined ? { attached } : {}) };
}
