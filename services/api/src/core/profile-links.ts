/**
 * "Edit profile", phase 3: a person's DIRECT family connections — their parents, partners and children —
 * changed from their page. The owner's words: "only allow direct connection updates to the person
 * (grandparents should be done on the parents page for example)"; "if adding an immediate connection and
 * it's a new person, the user can do a quick fill out for the new person to have them created, searching
 * for existing folks supported too"; rule 3: "a connection both members agree to applies without an
 * administrator"; a new person, or removing a connection, always waits for an administrator.
 *
 * Brothers and sisters are not a connection of their own: they are the people who share a parent. Adding one
 * on a person's own page (`relation: 'sibling'`) is planned as adding them as a child of that person's
 * parents, and a child may be added with both parents at once (`coParentId`): one change, the links it needs
 * (docs/spec.md, "Adding people, and ended marriages").
 *
 * Links are rows (fh.parent_link, fh.partnership) written here with `origin = 'site'`, so the import leaves
 * them alone. A link the research made is never deleted from the site: removing it grades it `rejected`
 * (the record cannot express a rejected link, so no writer brings it back).
 */
import type { HiddenFields } from '../db/hidden';
import { PARENT_FIELDS, hiddenFields, hiddenFieldsOf, hides, linkShown, partnershipShown, partnershipsShown } from '../db/hidden';
import type { LinkRow, PartnershipRow } from '../db/records';
import { LINK_COLUMNS, PARTNERSHIP_COLUMNS, parseDate, partnershipIdOf, sourceIdOf } from '../db/records';
import type { Plan, TableSpec } from '../db/sync';
import type { NewPersonProposal } from '../db/tag-writer';
import { TagError } from '../db/tag-writer';
import { selectIn } from '../db/sync';
import type { Queryable, Row } from '../db/types';
import { patchContext } from './overlays';
import { marriagePlaceOf } from './life';
import { ProfileError } from './profile-approvals';
import type { Snapshot } from './snapshot';
import { briefById } from './snapshot';
import { endedWord } from './tree';
import { planNewPerson, validateNewPerson } from './tag-people';
import { asText, isId, isPlainObject } from './validate';

export const CONNECTION_RELATIONS = ['parent', 'partner', 'child'] as const;
export type ConnectionRelation = (typeof CONNECTION_RELATIONS)[number];
/** The kinds of parent link the record has (a step-parent is usually a parent's partner, but may be recorded directly). */
export const PARENT_KINDS = ['birth', 'adoptive', 'step', 'foster'] as const;
export const PARTNER_KINDS = ['marriage', 'partnership'] as const;
export const END_REASONS = ['divorce', 'death', 'separation', 'annulment', 'other'] as const;
/** What `kind` says for `relation: 'sibling'`: every parent on record shared, or one of them. */
export const SIBLING_KINDS = ['full', 'half'] as const;
/** What `connection-add` may add: a direct connection, or a brother or sister (planned as parent links). */
export type AddRelation = ConnectionRelation | 'sibling';

/** How a partnership began and ended (a parent link has no dates of its own). */
export interface LinkDetails {
  kind?: string;
  start?: { d?: string | null; p?: string | null };
  end?: { d?: string | null; reason?: string | null; p?: string | null };
}

export type ConnectionAdd = {
  op: 'connection-add';
  relation: AddRelation;
  other: { personId: string } | { newPerson: NewPersonProposal };
  /** `child` only: the child's other parent, linked in the same change. */
  coParentId?: string;
  /** `sibling` only: the parents they share (filled in when the change is sent, `prepareConnection`). */
  sharedParentIds?: string[];
  allowUnusual?: true;
  allowDuplicate?: true;
} & LinkDetails;

export type ConnectionOp =
  | ConnectionAdd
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
  if (raw.start === null) out.start = { d: null, p: null };
  else if (raw.start !== undefined) {
    if (!isPlainObject(raw.start)) invalid('start is {d, p}: when and where it began.');
    const s = raw.start as Record<string, unknown>;
    out.start = {};
    if ('d' in s) out.start.d = text(s.d, 120, 'start.d');
    if ('p' in s) out.start.p = text(s.p, 200, 'start.p');
  }
  // null: it has not ended after all
  if (raw.end === null) out.end = { d: null, reason: null, p: null };
  else if (raw.end !== undefined) {
    if (!isPlainObject(raw.end)) invalid('end is {d, reason, p}: when, how and where it ended.');
    const e = raw.end as Record<string, unknown>;
    out.end = {};
    if ('d' in e) out.end.d = text(e.d, 120, 'end.d');
    if ('p' in e) out.end.p = text(e.p, 200, 'end.p');
    if ('reason' in e) {
      if (present(e.reason) && !(END_REASONS as readonly unknown[]).includes(e.reason)) invalid(`end.reason must be one of ${END_REASONS.join(', ')}.`);
      out.end.reason = present(e.reason) ? (e.reason as string) : null;
    }
  }
  return out;
}

/** Reads a connection op. Only the person's own parents, partners and children (and, adding, a brother or sister): anything else is refused. */
export function readConnectionOp(raw: Record<string, unknown>, reason: (v: unknown) => string): ConnectionOp {
  const sibling = raw.relation === 'sibling';
  if (sibling && raw.op !== 'connection-add') return invalid('A brother or sister is someone who shares a parent: change or remove the link to that parent, on their page or on the parent\'s.');
  if (!sibling && !(CONNECTION_RELATIONS as readonly unknown[]).includes(raw.relation)) return invalid('Only a direct connection can be changed here: a parent, a partner or a child (or a brother or sister added). For a grandparent, an in-law or a cousin, open that person\'s page (a parent\'s, a partner\'s, a child\'s) and change it there.');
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
  const more: Pick<ConnectionAdd, 'coParentId' | 'sharedParentIds'> = {};
  if (present(raw.coParentId)) {
    if (raw.relation !== 'child') invalid('coParentId is a child\'s other parent: send it with relation "child".');
    if (!isId(raw.coParentId)) invalid('coParentId must be a person in the tree.');
    more.coParentId = raw.coParentId as string;
  }
  if (raw.sharedParentIds !== undefined && raw.sharedParentIds !== null) {
    const ids = raw.sharedParentIds;
    if (!sibling) invalid('sharedParentIds says which parents a brother or sister shares: send it with relation "sibling".');
    if (!Array.isArray(ids) || !ids.length || ids.length > 4 || !ids.every(isId)) invalid('sharedParentIds is a list of the parents they share.');
    more.sharedParentIds = [...new Set(ids as string[])];
  }
  let d: LinkDetails;
  if (sibling) {
    if (present(raw.kind) && !(SIBLING_KINDS as readonly unknown[]).includes(raw.kind)) invalid(`kind must be one of ${SIBLING_KINDS.join(', ')}.`);
    if (raw.start !== undefined || raw.end !== undefined) invalid('A brother or sister has no dates of their own here: the dates are the people\'s.');
    d = { kind: present(raw.kind) ? (raw.kind as string) : 'full' };
  } else d = details(raw, relation);
  return { op: 'connection-add', relation: raw.relation as AddRelation, other: target, ...more, ...d, ...(raw.allowUnusual === true ? { allowUnusual: true as const } : {}), ...(raw.allowDuplicate === true ? { allowDuplicate: true as const } : {}) };
}

const birthParentsOf = async (q: Queryable, childId: string): Promise<string[]> =>
  // (a child whose parents are hidden has none that can be named here)
  (await hiddenFieldsOf(q, childId)).has('parents') ? [] : (await q.query<Row>("SELECT l.parent_id FROM fh.parent_link l JOIN fh.person p ON p.id = l.parent_id WHERE l.child_id = $1 AND l.kind = 'birth' AND l.is_possible = false AND l.grade <> 'rejected' AND p.hidden_at IS NULL ORDER BY l.position, l.parent_id", [childId])).map((r) => String(r.parent_id));

/**
 * What is settled when a change is sent: for a brother or sister, the parents they share (the birth parents on
 * record: all of them for `full`, the one named for `half`), kept with the change so that whoever answers it
 * answers for the same links.
 */
export async function prepareConnection(q: Queryable, snap: Snapshot, personId: string, op: ConnectionOp): Promise<ConnectionOp> {
  if (op.op !== 'connection-add' || op.relation !== 'sibling') return op;
  const birth = await birthParentsOf(q, personId);
  if (!birth.length) refuse(409, 'no_parents', `${briefById(snap, personId)?.name ?? 'This person'} has no parent on record. Add a parent first, then the brother or sister: they are the people who share a parent.`);
  const half = op.kind === 'half';
  let shared = op.sharedParentIds;
  if (shared && shared.some((id) => !birth.includes(id))) invalid('sharedParentIds must be parents by birth on record for this person. For a step or adoptive family, add the child on that parent\'s page.');
  if (!shared) {
    if (half && birth.length > 1) invalid('Say which parent they share (sharedParentIds).');
    shared = birth;
  }
  if (half && shared.length !== 1) invalid('A half-brother or half-sister shares one parent.');
  if (!half && birth.some((id) => !(shared as string[]).includes(id))) invalid('A full brother or sister shares every parent on record: send kind "half" for one who shares only one.');
  return { ...op, kind: half ? 'half' : 'full', sharedParentIds: shared };
}

/** One parent link a change asks for; a null end is the new person. */
export interface PlannedLink {
  childId: string | null;
  parentId: string | null;
  kind: string;
}

/** The parent links an add asks for (none for a partner). */
export function linksAsked(personId: string, op: ConnectionAdd): PlannedLink[] {
  const other = 'personId' in op.other ? op.other.personId : null;
  if (op.relation === 'partner') return [];
  if (op.relation === 'sibling') return (op.sharedParentIds ?? []).map((parentId) => ({ childId: other, parentId, kind: 'birth' }));
  const kind = op.kind ?? 'birth';
  if (op.relation === 'parent') return [{ childId: personId, parentId: other, kind }];
  return [{ childId: other, parentId: personId, kind }, ...(op.coParentId ? [{ childId: other, parentId: op.coParentId, kind }] : [])];
}

/** A step relation the research derived from a marriage: not a link the page shows, and one the site may say otherwise about. */
const derivedStep = (l: Row): boolean => l.kind === 'step' && l.origin !== 'site';

/** The parent link between two people, if it stands. `unsaid`: one an administrator has hidden is as none. */
async function standingLink(q: Queryable, childId: string | null, parentId: string | null, unsaid: boolean): Promise<Row | null> {
  const had = childId && parentId ? (await q.query<Row>('SELECT child_id, parent_id, grade, kind, is_possible, origin FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2', [childId, parentId]))[0] : undefined;
  return !had || had.grade === 'rejected' || (unsaid && !linkShown(await hiddenFields(q), had)) ? null : had;
}
/** The same of a partnership. */
async function standingPartnership(q: Queryable, a: string, b: string, unsaid: boolean): Promise<Row | null> {
  const had = (await q.query<Row>('SELECT person_a_id, person_b_id, grade FROM fh.partnership WHERE id = $1', [partnershipIdOf(a, b)]))[0];
  return !had || had.grade === 'rejected' || (unsaid && !partnershipShown(await hiddenFields(q), had)) ? null : had;
}
/** How many birth parents someone has on record. */
async function birthParentCount(q: Queryable, childId: string, unsaid: boolean): Promise<number> {
  return unsaid ? (await birthParentsOf(q, childId)).length : Number((await q.query<{ n: number | string }>("SELECT count(*) AS n FROM fh.parent_link WHERE child_id = $1 AND kind = 'birth' AND is_possible = false AND grade <> 'rejected'", [childId]))[0]?.n ?? 0);
}

/** The links asked for that are not there yet. */
async function missingLinks(q: Queryable, personId: string, op: ConnectionAdd, unsaid: boolean): Promise<PlannedLink[]> {
  const out: PlannedLink[] = [];
  for (const l of linksAsked(personId, op)) {
    const had = await standingLink(q, l.childId, l.parentId, unsaid);
    if (!had || derivedStep(had)) out.push(l);
  }
  return out;
}

/**
 * What is hidden and stands in the way of a change to a family link, in words for an administrator: the link itself,
 * another between the same two, or a birth parent that makes one too many. Whoever proposes the change is not told of
 * it (their proposal is looked at as if it were not there, `unsaid`), and it is never applied without an administrator.
 */
export async function hiddenInTheWay(q: Queryable, snap: Snapshot, personId: string, op: ConnectionOp): Promise<string[]> {
  if (op.op === 'connection-remove' || (op.op === 'connection-edit' && op.kind !== 'birth')) return [];
  const names = new Map<string, string>();
  const name = async (id: string): Promise<string> => names.get(id) ?? names.set(id, briefById(snap, id)?.name ?? String((await q.query<Row>('SELECT display_name FROM fh.person WHERE id = $1', [id]))[0]?.display_name ?? id)).get(id)!;
  const out: string[] = [];
  const parentOf = async (child: string | null, parent: string | null) => {
    const had = await standingLink(q, child, parent, false);
    if (had && !derivedStep(had) && !(await standingLink(q, child, parent, true))) out.push(`${await name(parent as string)} is recorded as a parent of ${await name(child as string)}, and that link is hidden.`);
  };
  const partners = async (a: string | null, b: string | null) => {
    if (a && b && (await standingPartnership(q, a, b, false)) && !(await standingPartnership(q, a, b, true))) out.push(`${await name(a)} and ${await name(b)} are recorded as partners, and that link is hidden.`);
  };
  const other = otherOf(op);
  if (op.relation === 'partner') {
    await partners(personId, other);
    await parentOf(personId, other);
    await parentOf(other, personId);
    return out;
  }
  const links: PlannedLink[] = op.op === 'connection-add' ? linksAsked(personId, op) : [op.relation === 'parent' ? { childId: personId, parentId: op.otherId, kind: 'birth' } : { childId: op.otherId, parentId: personId, kind: 'birth' }];
  for (const l of links) {
    if (op.op === 'connection-add') await parentOf(l.childId, l.parentId);
    await partners(l.childId, l.parentId);
  }
  for (const child of new Set(links.flatMap((l) => (l.kind === 'birth' && l.childId ? [l.childId] : [])))) {
    const all = await birthParentCount(q, child, false);
    if (all >= 2 && (await birthParentCount(q, child, true)) < all) out.push(`${await name(child)} has ${all} birth parents on record, not all of whom are shown.`);
  }
  return out;
}

/** Whether a link is asked for where such links are hidden, on either page: then nobody but an administrator is asked, whether there is one or not. */
export function linksHiddenThere(hidden: HiddenFields, personId: string, op: ConnectionOp): boolean {
  if (op.op !== 'connection-add') return false;
  if (op.relation === 'partner') return [personId, otherOf(op)].some((id) => hides(hidden, id, 'spouses'));
  return linksAsked(personId, op).some((l) => PARENT_FIELDS.some((f) => hides(hidden, l.childId, f)));
}

/**
 * The same asked of everything a link of a member's own hand touches (core/hand.ts): it would apply at once, so it waits
 * wherever links of any kind are hidden on one of the pages, and its sender cannot tell from that whether there is one.
 */
export function linksHiddenNear(hidden: HiddenFields, personId: string, op: ConnectionOp): boolean {
  const near = op.op === 'connection-add' ? [personId, otherOf(op), op.coParentId, ...(op.sharedParentIds ?? [])] : [personId, op.otherId];
  return near.some((id) => ['spouses', ...PARENT_FIELDS].some((f) => hides(hidden, id, f)));
}

/**
 * The people a connection change is between, each of whom (or whoever answers for them) is asked: the two
 * people of each link it makes. A new person is nobody's side. For a brother or sister the parents and, when
 * they are in the tree, the brother or sister: not the person whose page it is, unless they answer for one of those.
 */
export async function connectionSides(q: Queryable, personId: string, op: ConnectionOp): Promise<string[]> {
  if (op.op !== 'connection-add') return [personId, op.otherId];
  if (op.relation === 'partner') return [personId, ...('personId' in op.other ? [op.other.personId] : [])];
  const links = await missingLinks(q, personId, op, true);
  const ids = [...new Set([...links.map((l) => l.parentId), ...links.map((l) => l.childId)].filter((x): x is string => x !== null))];
  return op.relation !== 'sibling' && ids.includes(personId) ? [personId, ...ids.filter((x) => x !== personId)] : ids;
}

/** The two ends of a link as the tables hold them. */
export function endsOf(personId: string, relation: ConnectionRelation, otherId: string): { childId: string; parentId: string } | { partnershipId: string } {
  if (relation === 'partner') return { partnershipId: partnershipIdOf(personId, otherId) };
  return relation === 'parent' ? { childId: personId, parentId: otherId } : { childId: otherId, parentId: personId };
}

export const connectionKey = (relation: AddRelation, otherId: string): string => `connection:${relation}:${otherId}`;

/** A link of the person's as the page shows it, and as `was` compares it. */
export interface ConnectionRow {
  relation: ConnectionRelation;
  otherId: string;
  kind: string;
  grade: string;
  start: { d: string | null; p: string | null } | null;
  end: { d: string | null; reason: string | null; p?: string } | null;
  origin: 'research' | 'site';
  sources: number[];
  possible: boolean;
}

/** The person's parents, partners and children (links graded `rejected`, those an administrator has hidden from either end, and those to someone hidden, left out), each with its sources. */
export async function connectionsOf(q: Queryable, personId: string): Promise<ConnectionRow[]> {
  const hidden = await hiddenFields(q);
  const links = (await q.query<LinkRow>(`SELECT ${LINK_COLUMNS.join(', ')}, origin FROM fh.parent_link WHERE (child_id = $1 OR parent_id = $1) AND grade <> 'rejected' ORDER BY position, child_id, parent_id`, [personId])).filter((l) => linkShown(hidden, l));
  const partners = partnershipsShown(hidden, await q.query<PartnershipRow>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')}, origin FROM fh.partnership WHERE (person_a_id = $1 OR person_b_id = $1) AND grade <> 'rejected' ORDER BY id`, [personId]));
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
      // a place the research kept only in the marriage's words is the link's place all the same
      start: { d: s.start_date ?? null, p: s.start_place ?? marriagePlaceOf(s.person_a_id === personId ? (s.text_a ?? s.text_b) : (s.text_b ?? s.text_a)) },
      end: { d: s.end_date ?? null, reason: s.end_reason ?? null, ...(typeof s.end_place === 'string' ? { p: s.end_place } : {}) },
      origin: s.origin === 'site' ? 'site' : 'research',
      sources: cites.filter((c) => c.partnership_id === s.id).map(n),
      possible: false,
    });
  }
  // (someone hidden is linked to nobody: a change that names them is answered as one that names nobody)
  const gone = new Set(out.length ? (await selectIn<{ id: string }>(q, 'SELECT id FROM fh.person', 'id', out.map((c) => c.otherId), 'AND hidden_at IS NOT NULL')).map((r) => r.id) : []);
  return out.filter((c) => !gone.has(c.otherId));
}

/** What `was` and before/after compare of a link. */
export const linkValue = (c: ConnectionRow): Record<string, unknown> => ({ kind: c.kind, ...(c.relation === 'partner' ? { start: c.start, end: c.end } : {}) });

/** The words for the other person: "mother", "adoptive father", "wife", "former husband", "late partner", "son" (`ended`: `endedWord`). */
export function roleWord(relation: ConnectionRelation, sex: string | undefined, kind?: string, ended = ''): string {
  const pick = (f: string, m: string, x: string) => (sex === 'F' ? f : sex === 'M' ? m : x);
  if (relation === 'partner') return `${ended}${kind === 'partnership' ? 'partner' : pick('wife', 'husband', 'spouse')}`;
  const base = relation === 'parent' ? pick('mother', 'father', 'parent') : pick('daughter', 'son', 'child');
  return kind && kind !== 'birth' ? `${kind === 'step' ? 'step' : `${kind} `}${base}` : base;
}

/** "a sister", "a half-brother", "a brother or sister". */
function siblingWord(kind: string | undefined, sex: string | undefined): string {
  const half = kind === 'half' ? 'half-' : '';
  return sex === 'F' ? `${half}sister` : sex === 'M' ? `${half}brother` : `${half}brother or ${half}sister`;
}

/** One line saying what a connection change does ("Add a parent: Greta Voss (mother)"). */
export function connectionSummary(op: ConnectionOp, pageName: string, who: (id: string) => { name: string; sex?: string; died?: unknown; living?: unknown } | null, page: { died?: unknown } = {}): string {
  const name = (id: string) => who(id)?.name ?? id;
  if (op.op === 'connection-add') {
    const isNew = 'newPerson' in op.other;
    const otherName = 'newPerson' in op.other ? op.other.newPerson.name : name(op.other.personId);
    const sex = 'newPerson' in op.other ? op.other.newPerson.sex : who(op.other.personId)?.sex;
    if (op.relation === 'sibling') return `Add a ${siblingWord(op.kind, sex)}: ${otherName} (a child of ${(op.sharedParentIds ?? []).map(name).join(' and ')})`;
    const noun = op.relation === 'partner' ? 'partner' : op.relation;
    const both = op.coParentId ? `${pageName} and ${name(op.coParentId)}` : pageName;
    // a partner added as a former or a late one is called so
    let ended = '';
    if (op.relation === 'partner') {
      const them = 'newPerson' in op.other ? { died: op.other.newPerson.died, living: op.other.newPerson.living ? 1 : undefined } : (who(op.other.personId) ?? {});
      const recorded = op.end && (op.end.d || op.end.reason || op.end.p) ? { reason: op.end.reason ?? null, by: 'link' } : them.died || page.died ? { reason: 'death', by: 'death' } : null;
      ended = endedWord(recorded, them, page);
    }
    if (isNew) return `New person: ${otherName}, as ${op.relation === 'partner' ? `the ${ended}partner` : `a ${noun}`} of ${both}`;
    return `Add a ${noun}: ${otherName} (${roleWord(op.relation, sex, op.kind, ended)}${op.coParentId ? ` of ${both}` : ''})`;
  }
  const o = who(op.otherId);
  if (op.op === 'connection-edit') {
    const ended = op.end && op.end.d === null && op.end.reason === null ? 'not ended' : '';
    const what = [op.kind, op.start?.d ? `from ${op.start.d}` : '', op.end?.d ? `to ${op.end.d}` : '', op.end?.reason ?? '', ended].filter(Boolean).join(', ');
    return `Change the link to ${o?.name ?? op.otherId}${what ? `: ${what}` : ''}`;
  }
  return `Remove the link to ${o?.name ?? op.otherId}${op.reason ? `: ${op.reason}` : ''}`;
}

/** The before and after of a connection change, as the inbox and the queue show them. */
export async function connectionBeforeAfter(q: Queryable, snap: Snapshot, personId: string, op: ConnectionOp): Promise<{ before: unknown; after: unknown }> {
  if (op.op === 'connection-add') {
    const other = 'personId' in op.other ? { person: briefById(snap, op.other.personId) } : { newPerson: op.other.newPerson };
    const also = {
      ...(op.coParentId ? { coParent: briefById(snap, op.coParentId) } : {}),
      ...(op.sharedParentIds ? { sharedParents: op.sharedParentIds.map((id) => briefById(snap, id)) } : {}),
    };
    return { before: null, after: { relation: op.relation, ...other, ...also, kind: op.kind ?? (op.relation === 'partner' ? 'marriage' : 'birth'), ...(op.start ? { start: op.start } : {}), ...(op.end ? { end: op.end } : {}) } };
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
  // a hidden date of birth is not told by a refusal either
  if ((await hiddenFieldsOf(q, id)).has('born')) return { year: null, exact: false };
  const r = (await q.query<Row>('SELECT birth_year, birth_qualifier FROM fh.person WHERE id = $1', [id]))[0];
  return { year: r?.birth_year === null || r?.birth_year === undefined ? null : Number(r.birth_year), exact: r?.birth_qualifier === 'exact' };
}

/**
 * The checks a new parent link must pass: nobody their own parent, no circle of descent, at most two birth
 * parents (`births`: birth links the same change adds before this one), not both parent and partner of the
 * same person, and dates that fit. By birth, a parent born after the child (both dates exact) is refused; a
 * parent under 12 or over 75 at the birth, or born after the child where either date is uncertain, is a
 * warning the caller confirms (`allowUnusual`), and so for adoptive and foster parents. A step-parent has
 * only to be confirmed when not older than the child.
 */
async function checkParentLink(q: Queryable, snap: Snapshot, childId: string | null, parentId: string | null, kind: string, allowUnusual: boolean, proposed?: NewPersonProposal, births = 0, who = 'The parent', unsaid = false): Promise<void> {
  if (childId && parentId && childId === parentId) invalid('Nobody is their own parent.');
  if (childId && parentId) {
    if (patchContext(snap).isDescendant?.(childId, parentId)) refuse(409, 'would_loop', 'That would make someone a parent of their own ancestor.');
    if (await standingPartnership(q, childId, parentId, unsaid)) refuse(409, 'conflict', 'These two are recorded as partners: one cannot also be the other\'s parent.');
  }
  if (kind === 'birth' && childId) {
    if ((await birthParentCount(q, childId, unsaid)) + births >= 2) refuse(409, 'too_many_parents', 'This person has two birth parents on record already. Choose another kind: adoptive, step or foster.');
  }
  const child = await birthOf(q, childId, childId ? undefined : proposed);
  const parent = await birthOf(q, parentId, parentId ? undefined : proposed);
  if (child.year === null || parent.year === null) return;
  const gap = child.year - parent.year;
  if (kind === 'birth' && gap <= 0 && child.exact && parent.exact) refuse(400, 'implausible_dates', `${who} would be born ${-gap === 0 ? 'the same year as' : 'after'} the child (${parent.year}, ${child.year}).`);
  const unusual = kind === 'step' ? gap <= 0 : gap < 12 || gap > 75;
  if (unusual && !allowUnusual) refuse(409, 'unusual_dates', `${who} would be ${gap} at the child's birth (${parent.year}, ${child.year}). If that is right, send it again with allowUnusual: true.`, { parentBorn: parent.year, childBorn: child.year, ...(parentId ? { parentId } : {}) });
}

/** Whether a death is recorded for someone (the date, the year or the place). */
const hasDied = async (q: Queryable, id: string): Promise<boolean> => (await q.query('SELECT 1 FROM fh.person WHERE id = $1 AND (death_date IS NOT NULL OR death_year IS NOT NULL OR death_place IS NOT NULL)', [id])).length > 0;

/**
 * A second marriage while one is open is confirmed first (`allowUnusual`). A marriage is open when the link
 * records no end and neither of its two people has a recorded death (people remarry after a death that is
 * written on the person and not on the link). Met only when a waiting change is decided, it reads as the page
 * having changed (`changed_since`), which whoever decides can apply all the same (`acceptCurrent`).
 */
async function checkOpenMarriage(q: Queryable, snap: Snapshot, personId: string, otherId: string | null, code: 'already_married' | 'changed_since'): Promise<void> {
  for (const [id, adding] of [[personId, otherId], [otherId, personId]]) {
    if (!id || (await hasDied(q, id))) continue;
    const rows = (await q.query<Row>("SELECT person_a_id, person_b_id FROM fh.partnership WHERE (person_a_id = $1 OR person_b_id = $1) AND kind = 'marriage' AND grade <> 'rejected' AND end_date IS NULL AND end_reason IS NULL ORDER BY id", [id])).filter((s) => partnershipShown(snap.hidden, s));
    const open: string[] = [];
    for (const r of rows) {
      const partner = String(r.person_a_id === id ? r.person_b_id : r.person_a_id);
      // someone hidden or merged away is not in the record
      if (partner !== adding && briefById(snap, partner) && !(await hasDied(q, partner))) open.push(partner);
    }
    if (open.length) refuse(409, code, `${briefById(snap, id)?.name ?? id} is recorded as married to ${open.map((p) => briefById(snap, p)?.name ?? p).join(' and ')}, and that marriage has no end. If it ended, record how on that link; to add this one all the same, send it again with allowUnusual: true.`, { personId: id, partners: open.map((p) => briefById(snap, p)) });
  }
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
  /** It is only looked at, for a member: what is hidden is as if it were not there (`hiddenInTheWay` says it to an administrator). */
  unsaid?: boolean;
}

/**
 * Plans one connection change on `personId`'s page: the link (and the new person first, when there is one),
 * its citations and change-log entries. Returns the person made, if any. Throws ProfileError.
 */
export async function planConnection(q: Queryable, plan: Plan, snap: Snapshot, personId: string, op: ConnectionOp, ctx: PlanConnectionContext): Promise<{ made: string | null; noop: boolean }> {
  const exists = async (id: string) => (await q.query('SELECT 1 FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [id])).length > 0;
  if (!(await exists(personId))) refuse(404, 'unknown_person', 'That person is not in the record.');
  const log = (table: string, rowId: string, action: string, before: unknown, after: unknown, detail?: Record<string, unknown>) => plan.log({ table, rowId, action, before, after, suggestionId: ctx.suggestionId, reason: ctx.reason ?? null, ...(detail ? { detail } : {}) });

  const unsaid = ctx.unsaid === true;
  // (only an administrator gets as far as being told of what is hidden)
  const already = async (words: string): Promise<never> => {
    const why = await hiddenInTheWay(q, snap, personId, op);
    return refuse(409, 'already_connected', why.length ? `${why.join(' ')} Show it again (Admin, “Hidden”) or turn this down.` : words);
  };

  if (op.op === 'connection-add') {
    let otherId: string | null = 'personId' in op.other ? op.other.personId : null;
    const proposed = 'newPerson' in op.other ? op.other.newPerson : undefined;
    const gone = 'The other person is not in the record (they may have been removed or merged into someone else).';
    if (otherId !== null) {
      if (otherId === personId) invalid(op.relation === 'partner' ? 'Nobody is their own partner.' : op.relation === 'sibling' ? 'Nobody is their own brother or sister.' : 'Nobody is their own parent.');
      // someone removed, or merged into another, is not in the record any more
      if (!(await exists(otherId))) refuse(404, 'unknown_person', gone);
    }
    if (op.coParentId) {
      if (op.coParentId === personId) invalid('The other parent is someone else than the person of this page.');
      if (op.coParentId === otherId) invalid('Nobody is their own parent.');
      if (!(await exists(op.coParentId))) refuse(404, 'unknown_person', gone);
    }
    if (op.relation === 'sibling') {
      const birth = await birthParentsOf(q, personId);
      const shared = op.sharedParentIds ?? [];
      if (!shared.length || shared.some((id) => !birth.includes(id))) refuse(409, 'changed_since', 'The parents on record have changed since this was sent. Look at the page again.', { now: { parents: birth } });
      if (otherId !== null && shared.includes(otherId)) invalid('A parent is not their own child\'s brother or sister.');
    }
    const links: PlannedLink[] = [];
    if (op.relation === 'partner') {
      const kind = op.kind ?? 'marriage';
      if (otherId) {
        if (await standingPartnership(q, personId, otherId, unsaid)) await already('These two are recorded as partners already. Change that link instead.');
        if ((await standingLink(q, personId, otherId, unsaid)) || (await standingLink(q, otherId, personId, unsaid))) refuse(409, 'conflict', 'One of these two is recorded as the other\'s parent: they cannot also be partners.');
      }
      // a marriage added with its end is over; an administrator applying a change over a page that has moved on has looked
      if (kind === 'marriage' && !op.end?.d && !op.end?.reason && op.allowUnusual !== true && !ctx.acceptCurrent) await checkOpenMarriage(q, snap, personId, otherId, ctx.acceptCurrent === false ? 'changed_since' : 'already_married');
    } else {
      links.push(...(await missingLinks(q, personId, op, unsaid)));
      if (!links.length) await already(op.relation === 'sibling' ? 'These two are recorded as brother or sister already.' : 'These two are linked as parent and child already. Change that link instead.');
      let births = 0;
      for (const l of links) {
        const named = links.length > 1 && l.parentId ? (briefById(snap, l.parentId)?.name ?? 'The parent') : 'The parent';
        await checkParentLink(q, snap, l.childId, l.parentId, l.kind, op.allowUnusual === true, proposed, births, named, unsaid);
        if (l.kind === 'birth') births++;
      }
    }
    // the new person is made as an approved tag makes one: graded probable, with the change log, unattached; the link follows
    if (proposed) {
      const made = await planNewPerson(q, plan, snap, proposed, { suggestionId: ctx.suggestionId, reason: `Named on a page by ${ctx.authorName || 'a member'} (account ${ctx.accountId})`, evidence: `Named on a page by a relative; no document yet.${proposed.note ? ` In their words: “${proposed.note}”` : ''}`, by: ctx.accountId });
      otherId = made.personId;
    }
    const other = otherId as string;
    if (op.relation === 'partner') {
      const kind = op.kind ?? 'marriage';
      const id = partnershipIdOf(personId, other);
      const [a, b] = personId < other ? [personId, other] : [other, personId];
      const count = async (p: string) => (p === other && proposed ? 0 : Number((await q.query<{ n: number | string }>('SELECT count(*) AS n FROM fh.partnership WHERE person_a_id = $1 OR person_b_id = $1', [p]))[0].n));
      const start = parseDate(op.start?.d ?? null);
      const end = parseDate(op.end?.d ?? null);
      const row: PartnershipRow & Row = { id, person_a_id: a, person_b_id: b, kind, start_date: op.start?.d ?? null, start_year: start.year, start_place: op.start?.p ?? null, end_date: op.end?.d ?? null, end_reason: op.end?.reason ?? null, grade: 'probable', evidence: null, text_a: null, text_b: null, position_a: await count(a), position_b: await count(b), start_qualifier: start.qualifier, start_year_to: start.yearTo, end_year: end.year, end_qualifier: end.qualifier, end_place: op.end?.p ?? null };
      // a link taken off before, put back
      const had = (await q.query<Row>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')}, origin FROM fh.partnership WHERE id = $1`, [id]))[0];
      if (had) plan.update(PARTNERSHIP_SPEC, row, { origin: 'site' });
      else plan.insert(PARTNERSHIP_SPEC, row, { origin: 'site' });
      log('partnership', id, had ? 'update' : 'create', had ?? null, row);
      const cited = had ? new Set((await q.query<Row>('SELECT id FROM fh.citation WHERE partnership_id = $1', [id])).map((c) => String(c.id))) : new Set<string>();
      ctx.sources.numbers.forEach((n, i) => !cited.has(`ps:${id}:${n}`) && plan.insert(CITE_PARTNERSHIP_SPEC, { id: `ps:${id}:${n}`, source_id: sourceIdOf(n), partnership_id: id, note: ctx.sources.notes.get(n) ?? null, position: i }));
    } else {
      // a new child of two: the father is written first, as the research writes parents
      if (proposed && links.length > 1 && links.every((l) => l.childId === null)) {
        const sex = new Map((await selectIn<Row>(q, 'SELECT id, sex FROM fh.person', 'id', links.map((l) => l.parentId as string))).map((r) => [String(r.id), String(r.sex)]));
        links.sort((x, y) => Number(sex.get(x.parentId as string) !== 'M') - Number(sex.get(y.parentId as string) !== 'M'));
      }
      const added = new Map<string, number>();
      for (const l of links) {
        const childId = l.childId ?? other;
        const parentId = l.parentId ?? other;
        const newChild = !!proposed && l.childId === null;
        const had = proposed ? undefined : (await q.query<Row>(`SELECT ${LINK_COLUMNS.join(', ')}, origin FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2`, [childId, parentId]))[0];
        const mine = newChild ? [] : await q.query<Row>('SELECT step_position FROM fh.parent_link WHERE child_id = $1', [childId]);
        const n = added.get(childId) ?? 0;
        added.set(childId, n + 1);
        // a step-parent added here is one who married in after the child was born, as the research says "step"; the marriage is found when the page is read
        const step = l.kind === 'step';
        const row: LinkRow = { child_id: childId, parent_id: parentId, kind: l.kind, grade: 'probable', evidence: null, is_possible: false, step_timing: step ? 'after-birth' : null, via_parent_id: step ? ((had?.via_parent_id as string | null | undefined) ?? null) : null, position: had ? Number(had.position) : mine.length + n, step_position: step ? Number(had?.step_position ?? mine.filter((r) => r.step_position !== null).length) : null };
        if (had) plan.update(LINK_SPEC, row, { origin: 'site' });
        else plan.insert(LINK_SPEC, row, { origin: 'site' });
        log('parent_link', `${childId}|${parentId}`, had ? 'update' : 'create', had ?? null, row);
        const cited = had ? new Set((await q.query<Row>('SELECT id FROM fh.citation WHERE child_id = $1 AND parent_id = $2', [childId, parentId])).map((c) => String(c.id))) : new Set<string>();
        ctx.sources.numbers.forEach((num, i) => !cited.has(`pl:${childId}:${parentId}:${num}`) && plan.insert(CITE_LINK_SPEC, { id: `pl:${childId}:${parentId}:${num}`, source_id: sourceIdOf(num), child_id: childId, parent_id: parentId, note: ctx.sources.notes.get(num) ?? null, position: i }));
      }
    }
    return { made: proposed ? other : null, noop: false };
  }

  // an existing link of the person's
  const row = (await connectionsOf(q, personId)).find((c) => c.relation === op.relation && c.otherId === op.otherId);
  if (!row) return refuse(404, 'not_found', 'There is no such link on this page.');
  const ends = endsOf(personId, op.relation, op.otherId);
  if (op.op === 'connection-remove') {
    // only a link the site itself made is deleted: one of the research's changed here carries origin 'site' too, and deleted would come back
    const madeHere = async (table: string, rowId: string) => (await q.query("SELECT 1 FROM fh.change_log WHERE table_name = $1 AND row_id = $2 AND action = 'create' LIMIT 1", [table, rowId])).length > 0;
    if ('partnershipId' in ends) {
      const before = (await q.query<Row>(`SELECT ${PARTNERSHIP_COLUMNS.join(', ')}, origin FROM fh.partnership WHERE id = $1`, [ends.partnershipId]))[0];
      if (row.origin === 'site' && (await madeHere('partnership', ends.partnershipId))) {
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
      if (row.origin === 'site' && (await madeHere('parent_link', `${ends.childId}|${ends.parentId}`))) {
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
  // a part of start or end the page did not send back (a place) is not compared
  const differs = (have: unknown, was: unknown): boolean => (isPlainObject(have) && isPlainObject(was) ? Object.keys(was).some((k) => (have[k] ?? null) !== (was[k] ?? null)) : JSON.stringify(have ?? null) !== JSON.stringify(was ?? null));
  if (!ctx.acceptCurrent && Object.keys(op.was).some((k) => k in now && differs(now[k], op.was[k]))) refuse(409, 'changed_since', 'This link has changed since you opened the page. Look at it again.', { now });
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
    if (op.end && 'p' in op.end) next.end_place = op.end.p ?? null;
    // The record's "Married" row is drawn from the marriage's own words: they are written again from the date and
    // place as they are now (a place kept only in the old words is carried over first), so nothing old shows.
    if ((op.start && ('d' in op.start || 'p' in op.start)) && (before.text_a !== null || before.text_b !== null)) {
      if (!('p' in op.start)) next.start_place = before.start_place ?? marriagePlaceOf(before.text_a ?? before.text_b);
      const written = [next.start_date, next.start_place].filter(Boolean).join(', ') || null;
      Object.assign(next, { text_a: written, text_b: written });
    }
    plan.update(PARTNERSHIP_SPEC, next, { origin: 'site' });
    log('partnership', ends.partnershipId, 'update', before, next);
    ctx.sources.numbers.filter((n) => !row.sources.includes(n)).forEach((n, i) => plan.insert(CITE_PARTNERSHIP_SPEC, { id: `ps:${ends.partnershipId}:${n}`, source_id: sourceIdOf(n), partnership_id: ends.partnershipId, note: ctx.sources.notes.get(n) ?? null, position: row.sources.length + i }));
  } else {
    const before = (await q.query<LinkRow>(`SELECT ${LINK_COLUMNS.join(', ')} FROM fh.parent_link WHERE child_id = $1 AND parent_id = $2`, [ends.childId, ends.parentId]))[0];
    const kind = op.kind ?? before.kind;
    if (kind === 'birth' && before.kind !== 'birth') {
      if ((await birthParentCount(q, ends.childId, unsaid)) >= 2) refuse(409, 'too_many_parents', 'This person has two birth parents on record already. Choose another kind: adoptive, step or foster.');
      if (patchContext(snap).isDescendant?.(ends.childId, ends.parentId)) refuse(409, 'would_loop', 'That would make someone a parent of their own ancestor.');
    }
    const next: LinkRow = { ...before, kind, step_timing: kind !== 'step' ? null : before.kind === 'step' ? before.step_timing : 'after-birth', step_position: kind === 'step' ? (before.step_position ?? 0) : null, via_parent_id: kind === 'step' ? before.via_parent_id : null };
    plan.update(LINK_SPEC, next, { origin: 'site' });
    log('parent_link', `${ends.childId}|${ends.parentId}`, 'update', before, next);
    ctx.sources.numbers.filter((n) => !row.sources.includes(n)).forEach((n, i) => plan.insert(CITE_LINK_SPEC, { id: `pl:${ends.childId}:${ends.parentId}:${n}`, source_id: sourceIdOf(n), child_id: ends.childId, parent_id: ends.parentId, note: ctx.sources.notes.get(n) ?? null, position: row.sources.length + i }));
  }
  return { made: null, noop: false };
}

/** The person at the other end of a connection change (null: a new person). */
export const otherOf = (op: ConnectionOp): string | null => (op.op === 'connection-add' ? ('personId' in op.other ? op.other.personId : null) : op.otherId);
