/**
 * What an administrator has hidden from a person's page, field by field, and what each field covers.
 *
 * A field is kept in more than one place: "Other names" are rows of their own, a birth date has rival values
 * beside it, "Where they lived" is also what the map of homes draws, a parent link is also on the parent's page.
 * Every read asks here what a hidden field covers, so that a second way to the same thing cannot forget it;
 * removing a field for good (core/removed.ts) takes away exactly what hiding it hides.
 *
 * `fh.hidden_field` has one row for each hidden field. The record in memory carries them (`Snapshot.hidden`).
 * Words written elsewhere that happen to say the same (a biography that names the birth year) are fields of
 * their own and are hidden on their own.
 */
import type { Person } from '../core/types';
import { isPlainObject } from '../core/validate';
import type { Queryable, Row } from './types';

/** Person id → the names of their hidden fields (core/admin.ts PERSON_FIELDS). */
export type HiddenFields = ReadonlyMap<string, ReadonlySet<string>>;

const NONE: ReadonlySet<string> = new Set();

/** Every hidden field of everyone. */
export async function hiddenFields(q: Queryable): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const r of await q.query<{ person_id: string; field: string }>('SELECT person_id, field FROM fh.hidden_field')) (out.get(r.person_id) ?? out.set(r.person_id, new Set()).get(r.person_id)!).add(r.field);
  return out;
}

/** The hidden fields of one person. */
export async function hiddenFieldsOf(q: Queryable, personId: string): Promise<Set<string>> {
  return new Set((await q.query<{ field: string }>('SELECT field FROM fh.hidden_field WHERE person_id = $1', [personId])).map((r) => r.field));
}

export const hiddenOf = (hidden: HiddenFields, personId: string): ReadonlySet<string> => hidden.get(personId) ?? NONE;
export const hides = (hidden: HiddenFields, personId: unknown, field: string): boolean => typeof personId === 'string' && hiddenOf(hidden, personId).has(field);

/** The fields a person's parents are in, by the kind of link. */
export const PARENT_FIELDS = ['parents', 'leadParents', 'adoptive', 'steps'] as const;
export const parentField = (l: { kind?: unknown; is_possible?: unknown }): (typeof PARENT_FIELDS)[number] => (l.is_possible === true ? 'leadParents' : l.kind === 'adoptive' ? 'adoptive' : l.kind === 'step' ? 'steps' : 'parents');

/** A parent link is the child's: hidden with the child's field, on the parent's page too. */
export const linkShown = (hidden: HiddenFields, l: { child_id?: unknown; kind?: unknown; is_possible?: unknown }): boolean => !hides(hidden, l.child_id, parentField(l));
/** A partnership is both partners': hidden when either has their partners hidden. */
export const partnershipShown = (hidden: HiddenFields, s: { person_a_id?: unknown; person_b_id?: unknown }): boolean => !hides(hidden, s.person_a_id, 'spouses') && !hides(hidden, s.person_b_id, 'spouses');

/** A partnership that ended by a death says when that was: such an end is hidden with the death of either partner. */
const endHidden = (hidden: HiddenFields, s: Row): boolean => s.end_reason === 'death' && (hides(hidden, s.person_a_id, 'died') || hides(hidden, s.person_b_id, 'died'));
export const NO_END = { end_date: null, end_year: null, end_qualifier: null, end_reason: null, end_place: null } as const;
/** Partnerships as they may be read: the hidden ones left out, and of the others an end that is hidden. */
export const partnershipsShown = <T extends Row>(hidden: HiddenFields, rows: readonly T[]): T[] => rows.filter((s) => partnershipShown(hidden, s)).map((s) => (endHidden(hidden, s) ? { ...s, ...NO_END } : s));

/**
 * Everyone joined to the root children by these links: their ancestors, all the descendants of those, and the
 * partners of either. The research wrote what each person is to the root children (`rel`, `gen`, `side`,
 * `possible`, `stepGen`) with every link in view; for someone who is joined to them only by a link that is hidden
 * or removed, those words tell of it, and go (`forgetPlace`).
 */
export function joinedTo(roots: readonly string[], links: readonly Row[], partnerships: readonly Row[]): Set<string> {
  const [parents, children, partners] = [new Map<string, string[]>(), new Map<string, string[]>(), new Map<string, string[]>()];
  const add = (to: Map<string, string[]>, a: unknown, b: unknown) => void (to.get(String(a)) ?? to.set(String(a), []).get(String(a))!).push(String(b));
  for (const l of links) {
    // a step-parent the research has by a marriage is reached through that marriage
    if (l.grade === 'rejected' || (l.kind === 'step' && l.origin !== 'site')) continue;
    add(parents, l.child_id, l.parent_id);
    add(children, l.parent_id, l.child_id);
  }
  for (const s of partnerships) {
    if (s.grade === 'rejected') continue;
    add(partners, s.person_a_id, s.person_b_id);
    add(partners, s.person_b_id, s.person_a_id);
  }
  // (a set takes what is added to it while it is walked)
  const walk = (from: Iterable<string>, by: Map<string, string[]>): Set<string> => {
    const seen = new Set(from);
    for (const id of seen) for (const x of by.get(id) ?? []) seen.add(x);
    return seen;
  };
  const family = walk(walk(roots, parents), children);
  return new Set([...family].flatMap((id) => [id, ...(partners.get(id) ?? [])]));
}
export function forgetPlace(p: Person): void {
  for (const k of ['rel', 'side', 'possible', 'stepGen'] as const) delete p[k];
  p.gen = null;
}

/** The field a line of a life (a row of fh.event) is part of; null for a milestone, which is hidden on its own. */
export const lineField = (e: { origin?: unknown; kind?: unknown }): 'lived' | 'timeline' | null => (e.origin === 'milestone' ? null : e.origin === 'lived' || e.kind === 'residence' ? 'lived' : 'timeline');
export function lineShown(fields: ReadonlySet<string>, e: { origin?: unknown; kind?: unknown }): boolean {
  const field = lineField(e);
  return field === null || !fields.has(field);
}

const ALTERNATE_OF: Record<string, string> = { birth_date: 'born', birth_place: 'born', age: 'born', death_date: 'died', death_place: 'died', burial_place: 'buried', marriage_date: 'spouses', marriage_place: 'spouses' };
/** The field a rival value (`fh.alternate_fact.field`) is about. */
export const alternateField = (name: unknown): string => ALTERNATE_OF[String(name)] ?? String(name);

/** Whether a citation of one field (`fh.citation.field`) may be shown: the life story is hidden with either of its parts. */
export const citationShown = (fields: ReadonlySet<string>, field: string): boolean => (field === 'narrative' ? !fields.has('summary') && !fields.has('bio') : !fields.has(field));

// ---------------------------------------------------------------------------------------------
// removed for good
// ---------------------------------------------------------------------------------------------

/** What was removed for good. Nothing is left of it but the audit entry, which is how the import knows not to bring it back. */
export interface Removed {
  people: ReadonlySet<string>;
  fields: HiddenFields;
  media: ReadonlySet<string>;
  journeys: ReadonlySet<string>;
  events: ReadonlySet<string>;
  files: ReadonlySet<string>;
  /** Records of the structured file an administrator deleted, by table and id (`event|ms-…`): one taken back is not among them. */
  records: ReadonlySet<string>;
  /** What is kept of such records, and of milestones removed for good, to know them again in other words (db/likeness.ts). */
  likes: readonly string[];
}

/** Nothing was removed. */
export const NOTHING_REMOVED: Removed = { people: new Set(), fields: new Map(), media: new Set(), journeys: new Set(), events: new Set(), files: new Set(), records: new Set(), likes: [] };

export async function removedForGood(q: Queryable): Promise<Removed> {
  const rows = await q.query<Row>("SELECT table_name, row_id, detail FROM fh.change_log WHERE action = 'removed'");
  const deleted = (await q.query<Row>("SELECT table_name, row_id, detail FROM fh.change_log WHERE action = 'delete' AND actor = 'account' AND undone_at IS NULL AND detail IS NOT NULL")).filter((r) => isPlainObject(r.detail) && typeof r.detail.type === 'string');
  const of = (kind: string) => new Set(rows.filter((r) => r.table_name === kind).map((r) => String(r.row_id)));
  const fields = new Map<string, Set<string>>();
  for (const target of of('field')) {
    const at = target.lastIndexOf('/');
    const id = target.slice(0, at);
    (fields.get(id) ?? fields.set(id, new Set()).get(id)!).add(target.slice(at + 1));
  }
  return { people: of('person'), fields, media: of('media'), journeys: of('journey'), events: of('event'), files: of('source-file'), records: new Set(deleted.map((r) => `${String(r.table_name)}|${String(r.row_id)}`)), likes: [...rows, ...deleted].flatMap((r) => (isPlainObject(r.detail) && typeof r.detail.like === 'string' ? [r.detail.like] : [])) };
}
