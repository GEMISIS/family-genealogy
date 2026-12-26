/**
 * "Edit profile", phase 3: a person's DIRECT family connections — their parents, partners and children —
 * changed from their page. The owner's words: "only allow direct connection updates to the person
 * (grandparents should be done on the parents page for example)"; "if adding an immediate connection and
 * it's a new person, the user can do a quick fill out for the new person to have them created, searching
 * for existing folks supported too"; rule 3: "a connection both members agree to applies without an
 * administrator"; a new person, or removing a connection, always waits for an administrator.
 *
 * Brothers and sisters are not a connection of their own: they are the people who share a parent, and
 * they are added on a parent's page as that parent's child (docs/spec.md).
 *
 * Links are rows (fh.parent_link, fh.partnership) written here with `origin = 'site'`, so the import leaves
 * them alone. A link the research made is never deleted from the site: removing it grades it `rejected`
 * (the record cannot express a rejected link, so no writer brings it back).
 */
import type { LinkRow, PartnershipRow } from '../db/records';
import { LINK_COLUMNS, PARTNERSHIP_COLUMNS, parseDate, partnershipIdOf, sourceIdOf } from '../db/records';
import type { Plan, TableSpec } from '../db/sync';
import type { NewPersonProposal } from '../db/tag-writer';
import { TagError } from '../db/tag-writer';
import type { Queryable, Row } from '../db/types';
import { patchContext } from './overlays';
import { ProfileError } from './profile-approvals';
import type { Snapshot } from './snapshot';
import { briefById } from './snapshot';
import { planNewPerson, validateNewPerson } from './tag-people';
import { asText, isId, isPlainObject } from './validate';

export const CONNECTION_RELATIONS = ['parent', 'partner', 'child'] as const;
export type ConnectionRelation = (typeof CONNECTION_RELATIONS)[number];
/** The kinds of parent link the record has (a step-parent is usually a parent's partner, but may be recorded directly). */
export const PARENT_KINDS = ['birth', 'adoptive', 'step', 'foster'] as const;
export const PARTNER_KINDS = ['marriage', 'partnership'] as const;
export const END_REASONS = ['divorce', 'death', 'separation', 'annulment', 'other'] as const;

/** How a partnership began and ended (a parent link has no dates of its own). */
export interface LinkDetails {
  kind?: string;
  start?: { d?: string | null; p?: string | null };
  end?: { d?: string | null; reason?: string | null };
}

export type ConnectionOp =
  | ({ op: 'connection-add'; relation: ConnectionRelation; other: { personId: string } | { newPerson: NewPersonProposal }; allowUnusual?: true; allowDuplicate?: true } & LinkDetails)
  | ({ op: 'connection-edit'; relation: ConnectionRelation; otherId: string; was: Record<string, unknown>; allowUnusual?: true } & LinkDetails)
  | { op: 'connection-remove'; relation: ConnectionRelation; otherId: string; reason: string };

const refuse = (status: number, code: string, message: string, extra?: Record<string, unknown>): never => {
  throw new ProfileError(status, code, message, extra);
};
const invalid = (message: string): never => refuse(400, 'invalid_change', message);
const present = (v: unknown) => v !== undefined && v !== null && v !== '';

function details(raw: Record<string, unknown>, relation: ConnectionRelation): LinkDetails {
  const out: LinkDetails = {};
  if (present(raw.kind)) {
    const kinds: readonly string[] = relation === 'partner' ? PARTNER_KINDS : PARENT_KINDS;
    if (typeof raw.kind !== 'string' || !kinds.includes(raw.kind)) invalid(`kind must be one of ${kinds.join(', ')}.`);
    out.kind = raw.kind as string;
  }
  if (relation !== 'partner') {
    if (raw.start !== undefined || raw.end !== undefined) invalid('A parent link has no dates of its own: the dates are the people\'s.');
    return out;
  }
  const text = (v: unknown, max: number, what: string): string | null => (present(v) ? (asText(v, { min: 1, max, noAngles: true }) ?? invalid(`${what} must be plain text of at most ${max} characters.`)) : null);
  if (raw.start !== undefined) {
    if (!isPlainObject(raw.start)) invalid('start is {d, p}: when and where it began.');
    const s = raw.start as Record<string, unknown>;
    out.start = {};
    if ('d' in s) out.start.d = text(s.d, 120, 'start.d');
    if ('p' in s) out.start.p = text(s.p, 200, 'start.p');
  }
  if (raw.end !== undefined) {
    if (!isPlainObject(raw.end)) invalid('end is {d, reason}: when and how it ended.');
    const e = raw.end as Record<string, unknown>;
    out.end = {};
    if ('d' in e) out.end.d = text(e.d, 120, 'end.d');
    if ('reason' in e) {
      if (present(e.reason) && !(END_REASONS as readonly unknown[]).includes(e.reason)) invalid(`end.reason must be one of ${END_REASONS.join(', ')}.`);
      out.end.reason = present(e.reason) ? (e.reason as string) : null;
    }
  }
  return out;
}

/** Reads a connection op. Only the person's own parents, partners and children: anything else is refused. */
export function readConnectionOp(raw: Record<string, unknown>, reason: (v: unknown) => string): ConnectionOp {
  if (raw.relation === 'sibling') return invalid('A brother or sister is added on a parent\'s page, as that parent\'s child: they appear here because they share a parent.');
  if (!(CONNECTION_RELATIONS as readonly unknown[]).includes(raw.relation)) return invalid('Only a direct connection can be changed here: a parent, a partner or a child. For a grandparent, an in-law or a cousin, open that person\'s page (a parent\'s, a partner\'s, a child\'s) and change it there.');
  const relation = raw.relation as ConnectionRelation;
  if (raw.op === 'connection-remove') {
    if (!isId(raw.otherId)) return invalid('otherId must be the person at the other end of the link.');
    return { op: 'connection-remove', relation, otherId: raw.otherId, reason: reason(raw.reason) };
  }
  if (raw.op === 'connection-edit') {
    if (!isId(raw.otherId)) return invalid('otherId must be the person at the other end of the link.');
    if (!isPlainObject(raw.was)) return invalid('was must be the link as the page showed it ({kind, start, end}).');
    const d = details(raw, relation);
    if (!d.kind && !d.start && !d.end) invalid('Say what changes: kind, start or end.');
    return { op: 'connection-edit', relation, otherId: raw.otherId, was: raw.was, ...d, ...(raw.allowUnusual === true ? { allowUnusual: true as const } : {}) };
  }
  const other = raw.other;
  if (!isPlainObject(other) || (isId(other.personId) === isPlainObject(other.newPerson))) return invalid('other is {personId} (someone in the tree) or {newPerson: {name, born?, died?, sex?, living?, note?}} (someone not in it yet).');
  let target: { personId: string } | { newPerson: NewPersonProposal };
  if (isId(other.personId)) target = { personId: other.personId };
  else {
    try {
      const { relative: _r, ...np } = validateNewPerson(other.newPerson);
      target = { newPerson: np };
    } catch (e) {
      if (e instanceof TagError) return invalid(e.message);
      throw e;
    }
  }
  return { op: 'connection-add', relation, other: target, ...details(raw, relation), ...(raw.allowUnusual === true ? { allowUnusual: true as const } : {}), ...(raw.allowDuplicate === true ? { allowDuplicate: true as const } : {}) };
}

/** The two ends of a link as the tables hold them. */
export function endsOf(personId: string, relation: ConnectionRelation, otherId: string): { childId: string; parentId: string } | { partnershipId: string } {
  if (relation === 'partner') return { partnershipId: partnershipIdOf(personId, otherId) };
  return relation === 'parent' ? { childId: personId, parentId: otherId } : { childId: otherId, parentId: personId };
}

export const connectionKey = (relation: ConnectionRelation, otherId: string): string => `connection:${relation}:${otherId}`;

/** A link of the person's as the page shows it, and as `was` compares it. */
export interface ConnectionRow {
  relation: ConnectionRelation;
  otherId: string;
  kind: string;
  grade: string;
  start: { d: string | null; p: string | null } | null;
  end: { d: string | null; reason: string | null } | null;
  origin: 'research' | 'site';
  sources: number[];
  possible: boolean;
}

/** The person's parents, partners and children (links graded `rejected` left out), each with its sources. */
export async function connectionsOf(q: Queryable, personId: string): Promise<ConnectionRow[]> {
  const links = await q.query<LinkRow>(`SELECT ${LINK_COLUMNS.join(', ')}, origin FROM fh.parent_link WHERE (child_id = $1 OR parent_id = $1) AND grade <> 'rejected' ORDER BY position, child_id, parent_id`, [personId]);
  const partners = await q.query<PartnershipRow>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')}, origin FROM fh.partnership WHERE (person_a_id = $1 OR person_b_id = $1) AND grade <> 'rejected' ORDER BY id`, [personId]);
  const cites = await q.query<Row>(
    `SELECT source_id, child_id, parent_id, partnership_id FROM fh.citation WHERE (child_id = $1 OR parent_id = $1)
        OR partnership_id IN (SELECT id FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1) ORDER BY position`,
    [personId],
  );
  const n = (c: Row) => Number(String(c.source_id).slice(1));
  const out: ConnectionRow[] = [];
  for (const l of links) {
    // a step relation the research derived from a marriage is shown with the marriage, not as a link of its own
    if (l.kind === 'step' && l.origin !== 'site') continue;
    const asChild = l.child_id === personId;
    out.push({ relation: asChild ? 'parent' : 'child', otherId: asChild ? l.parent_id : l.child_id, kind: l.kind, grade: l.grade, start: null, end: null, origin: l.origin === 'site' ? 'site' : 'research', sources: cites.filter((c) => c.child_id === l.child_id && c.parent_id === l.parent_id).map(n), possible: l.is_possible });
  }
  for (const s of partners) {
    out.push({
      relation: 'partner',
      otherId: s.person_a_id === personId ? s.person_b_id : s.person_a_id,
      kind: s.kind,
      grade: s.grade,
      start: { d: s.start_date ?? null, p: s.start_place ?? null },
      end: { d: s.end_date ?? null, reason: s.end_reason ?? null },
      origin: s.origin === 'site' ? 'site' : 'research',
      sources: cites.filter((c) => c.partnership_id === s.id).map(n),
      possible: false,
    });
  }
  return out;
}

/** What `was` and before/after compare of a link. */
export const linkValue = (c: ConnectionRow): Record<string, unknown> => ({ kind: c.kind, ...(c.relation === 'partner' ? { start: c.start, end: c.end } : {}) });

/** The words for the other person: "mother", "adoptive father", "wife", "partner", "son". */
export function roleWord(relation: ConnectionRelation, sex: string | undefined, kind?: string): string {
  const pick = (f: string, m: string, x: string) => (sex === 'F' ? f : sex === 'M' ? m : x);
  if (relation === 'partner') return kind === 'partnership' ? 'partner' : pick('wife', 'husband', 'spouse');
  const base = relation === 'parent' ? pick('mother', 'father', 'parent') : pick('daughter', 'son', 'child');
  return kind && kind !== 'birth' ? `${kind === 'step' ? 'step' : `${kind} `}${base}` : base;
}

/** One line saying what a connection change does ("Add a parent: Greta Voss (mother)"). */
export function connectionSummary(op: ConnectionOp, pageName: string, who: (id: string) => { name: string; sex?: string } | null): string {
  const noun = op.relation === 'partner' ? 'partner' : op.relation;
  if (op.op === 'connection-add') {
    if ('newPerson' in op.other) return `New person: ${op.other.newPerson.name}, as ${op.relation === 'partner' ? 'the partner' : `a ${noun}`} of ${pageName}`;
    const o = who(op.other.personId);
    return `Add a ${noun}: ${o?.name ?? op.other.personId} (${roleWord(op.relation, o?.sex, op.kind)})`;
  }
  const o = who(op.otherId);
  if (op.op === 'connection-edit') {
    const what = [op.kind, op.start?.d ? `from ${op.start.d}` : '', op.end?.d ? `to ${op.end.d}` : '', op.end?.reason ?? ''].filter(Boolean).join(', ');
    return `Change the link to ${o?.name ?? op.otherId}${what ? `: ${what}` : ''}`;
  }
  return `Remove the link to ${o?.name ?? op.otherId}${op.reason ? `: ${op.reason}` : ''}`;
}

/** The before and after of a connection change, as the inbox and the queue show them. */
export async function connectionBeforeAfter(q: Queryable, snap: Snapshot, personId: string, op: ConnectionOp): Promise<{ before: unknown; after: unknown }> {
  if (op.op === 'connection-add') {
    const other = 'personId' in op.other ? { person: briefById(snap, op.other.personId) } : { newPerson: op.other.newPerson };
    return { before: null, after: { relation: op.relation, ...other, kind: op.kind ?? (op.relation === 'partner' ? 'marriage' : 'birth'), ...(op.start ? { start: op.start } : {}), ...(op.end ? { end: op.end } : {}) } };
  }
  const row = (await connectionsOf(q, personId)).find((c) => c.relation === op.relation && c.otherId === op.otherId);
  const before = row ? { relation: op.relation, person: briefById(snap, op.otherId), ...linkValue(row) } : null;
  if (op.op === 'connection-remove') return { before, after: null };
  return { before, after: { relation: op.relation, person: briefById(snap, op.otherId), ...(op.kind ? { kind: op.kind } : {}), ...(op.start ? { start: op.start } : {}), ...(op.end ? { end: op.end } : {}) } };
}

const LINK_SPEC: TableSpec = { table: 'fh.parent_link', key: ['child_id', 'parent_id'], columns: LINK_COLUMNS };
const PARTNERSHIP_SPEC: TableSpec = { table: 'fh.partnership', key: ['id'], columns: PARTNERSHIP_COLUMNS };
const CITE_LINK_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'child_id', 'parent_id', 'note', 'position'] };
const CITE_PARTNERSHIP_SPEC: TableSpec = { table: 'fh.citation', key: ['id'], columns: ['id', 'source_id', 'partnership_id', 'note', 'position'] };
const CITATION_FIELDS = 'id, source_id, person_id, event_id, partnership_id, child_id, parent_id, note, position';

/** The birth year of a person in the database (with how sure it is), or of a proposed one. */
async function birthOf(q: Queryable, id: string | null, proposed?: NewPersonProposal): Promise<{ year: number | null; exact: boolean }> {
  if (!id) {
    const when = parseDate(proposed?.born);
    return { year: when.year, exact: when.qualifier === 'exact' };
  }
  const r = (await q.query<Row>('SELECT birth_year, birth_qualifier FROM fh.person WHERE id = $1', [id]))[0];
  return { year: r?.birth_year === null || r?.birth_year === undefined ? null : Number(r.birth_year), exact: r?.birth_qualifier === 'exact' };
}

/**
 * The checks a new parent link must pass: nobody their own parent, no circle of descent, at most two birth
 * parents, not both parent and partner of the same person, and dates that fit — a parent born after the
 * child (both dates exact) is refused; a parent under 12 or over 75 at the birth, or born after the child
 * where either date is uncertain, is a warning the caller confirms (`allowUnusual`).
 */
async function checkParentLink(q: Queryable, snap: Snapshot, childId: string | null, parentId: string | null, kind: string, allowUnusual: boolean, proposed?: NewPersonProposal): Promise<void> {
  if (childId && parentId && childId === parentId) invalid('Nobody is their own parent.');
  if (childId && parentId) {
    if (patchContext(snap).isDescendant?.(childId, parentId)) refuse(409, 'would_loop', 'That would make someone a parent of their own ancestor.');
    const partners = await q.query('SELECT 1 FROM fh.partnership WHERE id = $1 AND grade <> \'rejected\'', [partnershipIdOf(childId, parentId)]);
    if (partners.length) refuse(409, 'conflict', 'These two are recorded as partners: one cannot also be the other\'s parent.');
  }
  if (kind === 'birth' && childId) {
    const n = Number((await q.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.parent_link WHERE child_id = $1 AND kind = 'birth' AND is_possible = false AND grade <> 'rejected'", [childId]))[0]?.n ?? 0);
    if (n >= 2) refuse(409, 'too_many_parents', 'This person has two birth parents on record already. Choose another kind: adoptive, step or foster.');
  }
  const child = await birthOf(q, childId, childId ? undefined : proposed);
  const parent = await birthOf(q, parentId, parentId ? undefined : proposed);
  if (child.year === null || parent.year === null) return;
  const gap = child.year - parent.year;
  if (gap <= 0 && child.exact && parent.exact) refuse(400, 'implausible_dates', `The parent would be born ${-gap === 0 ? 'the same year as' : 'after'} the child (${parent.year}, ${child.year}).`);
  if ((gap < 12 || gap > 75) && !allowUnusual) refuse(409, 'unusual_dates', `The parent would be ${gap} at the child's birth (${parent.year}, ${child.year}). If that is right, send it again with allowUnusual: true.`, { parentBorn: parent.year, childBorn: child.year });
}

export interface PlanConnectionContext {
  suggestionId: string | null;
  /** The account the change is made for (the proposer). */
  accountId: string;
  reason?: string | null;
  sources: { numbers: number[]; notes: Map<number, string> };
  acceptCurrent?: boolean;
  /** Who proposed it, for the new person's evidence. */
  authorName: string;
}

/**
 * Plans one connection change on `personId`'s page: the link (and the new person first, when there is one),
 * its citations and change-log entries. Returns the person made, if any. Throws ProfileError.
 */
export async function planConnection(q: Queryable, plan: Plan, snap: Snapshot, personId: string, op: ConnectionOp, ctx: PlanConnectionContext): Promise<{ made: string | null; noop: boolean }> {
  const exists = async (id: string) => (await q.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [id])).length > 0;
  if (!(await exists(personId))) refuse(404, 'unknown_person', 'That person is not in the record.');
  const log = (table: string, rowId: string, action: string, before: unknown, after: unknown, detail?: Record<string, unknown>) => plan.log({ table, rowId, action, before, after, suggestionId: ctx.suggestionId, reason: ctx.reason ?? null, ...(detail ? { detail } : {}) });

  if (op.op === 'connection-add') {
    let otherId: string | null = 'personId' in op.other ? op.other.personId : null;
    const proposed = 'newPerson' in op.other ? op.other.newPerson : undefined;
    if (otherId !== null) {
      if (otherId === personId) invalid(op.relation === 'partner' ? 'Nobody is their own partner.' : 'Nobody is their own parent.');
      // someone removed, or merged into another, is not in the record any more
      if (!(await exists(otherId))) refuse(404, 'unknown_person', 'The other person is not in the record (they may have been removed or merged into someone else).');
    }
    const kind = op.kind ?? (op.relation === 'partner' ? 'marriage' : 'birth');
    if (op.relation === 'partner') {
      if (otherId) {
        const id = partnershipIdOf(personId, otherId);
        const had = (await q.query<Row>('SELECT grade FROM fh.partnership WHERE id = $1', [id]))[0];
        if (had && had.grade !== 'rejected') refuse(409, 'already_connected', 'These two are recorded as partners already. Change that link instead.');
        if ((await q.query("SELECT 1 FROM fh.parent_link WHERE ((child_id = $1 AND parent_id = $2) OR (child_id = $2 AND parent_id = $1)) AND grade <> 'rejected'", [personId, otherId])).length) refuse(409, 'conflict', 'One of these two is recorded as the other\'s parent: they cannot also be partners.');
      }
    } else {
      const childId = op.relation === 'parent' ? personId : otherId;
      const parentId = op.relation === 'parent' ? otherId : personId;
      if (otherId) {
        const had = (await q.query<Row>('SELECT grade FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2', [childId, parentId]))[0];
        if (had && had.grade !== 'rejected') refuse(409, 'already_connected', 'These two are linked as parent and child already. Change that link instead.');
      }
      await checkParentLink(q, snap, childId, parentId, kind, op.allowUnusual === true, proposed);
    }
    // the new person is made as an approved tag makes one: graded probable, with the change log, unattached; the link follows
    if (proposed) {
      const made = await planNewPerson(q, plan, snap, proposed, { suggestionId: ctx.suggestionId, reason: `Named on a page by ${ctx.authorName || 'a member'} (account ${ctx.accountId})`, evidence: `Named on a page by a relative; no document yet.${proposed.note ? ` In their words: “${proposed.note}”` : ''}` });
      otherId = made.personId;
    }
    const other = otherId as string;
    if (op.relation === 'partner') {
      const id = partnershipIdOf(personId, other);
      const [a, b] = personId < other ? [personId, other] : [other, personId];
      const count = async (p: string) => (p === other && proposed ? 0 : Number((await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', [p]))[0].n));
      const start = parseDate(op.start?.d ?? null);
      const end = parseDate(op.end?.d ?? null);
      const row: PartnershipRow & Row = { id, person_a_id: a, person_b_id: b, kind, start_date: op.start?.d ?? null, start_year: start.year, start_place: op.start?.p ?? null, end_date: op.end?.d ?? null, end_reason: op.end?.reason ?? null, grade: 'probable', evidence: null, text_a: null, text_b: null, position_a: await count(a), position_b: await count(b), start_qualifier: start.qualifier, start_year_to: start.yearTo, end_year: end.year, end_qualifier: end.qualifier };
      const had = (await q.query<Row>('SELECT id FROM fh.partnership WHERE id = $1', [id]))[0];
      if (had) plan.update(PARTNERSHIP_SPEC, row, { origin: 'site' });
      else plan.insert(PARTNERSHIP_SPEC, row, { origin: 'site' });
      log('partnership', id, had ? 'update' : 'create', null, row);
      ctx.sources.numbers.forEach((n, i) => plan.insert(CITE_PARTNERSHIP_SPEC, { id: `ps:${id}:${n}`, source_id: sourceIdOf(n), partnership_id: id, note: ctx.sources.notes.get(n) ?? null, position: i }));
    } else {
      const childId = op.relation === 'parent' ? personId : other;
      const parentId = op.relation === 'parent' ? other : personId;
      const position = proposed && op.relation === 'child' ? 0 : Number((await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.parent_link WHERE child_id = $1', [childId]))[0].n);
      const row: LinkRow = { child_id: childId, parent_id: parentId, kind, grade: 'probable', evidence: null, is_possible: false, step_timing: kind === 'step' ? 'unknown' : null, via_parent_id: null, position, step_position: kind === 'step' ? 0 : null };
      const had = proposed ? undefined : (await q.query<Row>('SELECT 1 FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2', [childId, parentId]))[0];
      if (had) plan.update(LINK_SPEC, row, { origin: 'site' });
      else plan.insert(LINK_SPEC, row, { origin: 'site' });
      log('parent_link', `${childId}|${parentId}`, had ? 'update' : 'create', null, row);
      ctx.sources.numbers.forEach((n, i) => plan.insert(CITE_LINK_SPEC, { id: `pl:${childId}:${parentId}:${n}`, source_id: sourceIdOf(n), child_id: childId, parent_id: parentId, note: ctx.sources.notes.get(n) ?? null, position: i }));
    }
    return { made: proposed ? other : null, noop: false };
  }

  // an existing link of the person's
  const row = (await connectionsOf(q, personId)).find((c) => c.relation === op.relation && c.otherId === op.otherId);
  if (!row) return refuse(404, 'not_found', 'There is no such link on this page.');
  const ends = endsOf(personId, op.relation, op.otherId);
  if (op.op === 'connection-remove') {
    if ('partnershipId' in ends) {
      const before = (await q.query<Row>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')}, origin FROM fh.partnership WHERE id = $1`, [ends.partnershipId]))[0];
      if (row.origin === 'site') {
        const citations = await q.query<Row>(`SELECT ${CITATION_FIELDS} FROM fh.citation WHERE partnership_id = $1 ORDER BY position`, [ends.partnershipId]);
        plan.statement('DELETE FROM fh.citation WHERE partnership_id = $1', [ends.partnershipId], 2);
        plan.statement('DELETE FROM fh.partnership WHERE id = $1', [ends.partnershipId], 1);
        log('partnership', ends.partnershipId, 'delete', before, null, { citations });
      } else {
        // the research's link stays as a claim that was looked at and turned down: the import never brings it back
        plan.update(PARTNERSHIP_SPEC, { ...before, grade: 'rejected' }, { origin: 'site' });
        log('partnership', ends.partnershipId, 'update', before, { ...before, grade: 'rejected' });
      }
    } else {
      const before = (await q.query<Row>(`SELECT ${LINK_COLUMNS.join(', ')}, origin FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2`, [ends.childId, ends.parentId]))[0];
      if (row.origin === 'site') {
        const citations = await q.query<Row>(`SELECT ${CITATION_FIELDS} FROM fh.citation WHERE child_id = $1 AND parent_id = $2 ORDER BY position`, [ends.childId, ends.parentId]);
        plan.statement('DELETE FROM fh.citation WHERE child_id = $1 AND parent_id = $2', [ends.childId, ends.parentId], 2);
        plan.statement('DELETE FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2', [ends.childId, ends.parentId], 1);
        log('parent_link', `${ends.childId}|${ends.parentId}`, 'delete', before, null, { citations });
      } else {
        plan.update(LINK_SPEC, { ...before, grade: 'rejected' }, { origin: 'site' });
        log('parent_link', `${ends.childId}|${ends.parentId}`, 'update', before, { ...before, grade: 'rejected' });
      }
    }
    return { made: null, noop: false };
  }
  // connection-edit: against the link as the page showed it
  const now = linkValue(row);
  if (!ctx.acceptCurrent && Object.keys(op.was).some((k) => k in now && JSON.stringify(now[k] ?? null) !== JSON.stringify(op.was[k] ?? null))) refuse(409, 'changed_since', 'This link has changed since you opened the page. Look at it again.', { now });
  if ('partnershipId' in ends) {
    const before = (await q.query<Row>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')} FROM fh.partnership WHERE id = $1`, [ends.partnershipId]))[0];
    const next: Row = { ...before };
    if (op.kind) next.kind = op.kind;
    if (op.start && 'd' in op.start) {
      const w = parseDate(op.start.d ?? null);
      Object.assign(next, { start_date: op.start.d ?? null, start_year: w.year, start_qualifier: w.qualifier, start_year_to: w.yearTo });
    }
    if (op.start && 'p' in op.start) next.start_place = op.start.p ?? null;
    if (op.end && 'd' in op.end) {
      const w = parseDate(op.end.d ?? null);
      Object.assign(next, { end_date: op.end.d ?? null, end_year: w.year, end_qualifier: w.qualifier });
    }
    if (op.end && 'reason' in op.end) next.end_reason = op.end.reason ?? null;
    plan.update(PARTNERSHIP_SPEC, next, { origin: 'site' });
    log('partnership', ends.partnershipId, 'update', before, next);
    ctx.sources.numbers.filter((n) => !row.sources.includes(n)).forEach((n, i) => plan.insert(CITE_PARTNERSHIP_SPEC, { id: `ps:${ends.partnershipId}:${n}`, source_id: sourceIdOf(n), partnership_id: ends.partnershipId, note: ctx.sources.notes.get(n) ?? null, position: row.sources.length + i }));
  } else {
    const before = (await q.query<LinkRow>(`SELECT ${LINK_COLUMNS.join(', ')} FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2`, [ends.childId, ends.parentId]))[0];
    const kind = op.kind ?? before.kind;
    if (kind === 'birth' && before.kind !== 'birth') {
      const n = Number((await q.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.parent_link WHERE child_id = $1 AND kind = 'birth' AND is_possible = false AND grade <> 'rejected'", [ends.childId]))[0]?.n ?? 0);
      if (n >= 2) refuse(409, 'too_many_parents', 'This person has two birth parents on record already. Choose another kind: adoptive, step or foster.');
      if (patchContext(snap).isDescendant?.(ends.childId, ends.parentId)) refuse(409, 'would_loop', 'That would make someone a parent of their own ancestor.');
    }
    const next: LinkRow = { ...before, kind, step_timing: kind === 'step' ? (before.step_timing ?? 'unknown') : null, step_position: kind === 'step' ? (before.step_position ?? 0) : null };
    plan.update(LINK_SPEC, next, { origin: 'site' });
    log('parent_link', `${ends.childId}|${ends.parentId}`, 'update', before, next);
    ctx.sources.numbers.filter((n) => !row.sources.includes(n)).forEach((n, i) => plan.insert(CITE_LINK_SPEC, { id: `pl:${ends.childId}:${ends.parentId}:${n}`, source_id: sourceIdOf(n), child_id: ends.childId, parent_id: ends.parentId, note: ctx.sources.notes.get(n) ?? null, position: row.sources.length + i }));
  }
  return { made: null, noop: false };
}

/** The person at the other end of a connection change (null: a new person). */
export const otherOf = (op: ConnectionOp): string | null => (op.op === 'connection-add' ? ('personId' in op.other ? op.other.personId : null) : op.otherId);
