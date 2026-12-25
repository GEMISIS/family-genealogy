/**
 * What an approved suggestion changes, applied to person records in memory. The operations are the
 * ones `validatePatch` (core/overlays.ts) lets through; the result is whole records, which
 * db/people-writer.ts then writes as rows in one transaction.
 *
 * The rules are those the read-time overlay had:
 *  - `set` replaces a field, `null` removes it; `born`, `died` and `buried` change part by part
 *    (`{born: {d}}` keeps the place); when the birth place changes, the build's reading of the old
 *    place (country, region, name then, quality) is dropped until research places it again, unless
 *    the change itself gives the country and region (`{born: {p, cc, rg}}`, from the place control);
 *  - `addPerson` creates a record; `addSource` creates a source with the next free number and
 *    cites it on the people named; `note` appends to the person's change notes.
 */
import type { PatchOp, Person, Source } from './types';
import { mergedPart } from './overlays';
import { isPlainObject } from './validate';

const MERGED_FIELDS = new Set(['born', 'died', 'buried']);
const BIRTHPLACE_DERIVED = ['cc', 'rg', 'then', 'q'] as const;

/** Ids of the existing people a patch reads or changes (the records to load before applying it). */
export function peopleOfPatch(ops: readonly PatchOp[]): string[] {
  const ids = new Set<string>();
  const created = new Set<string>();
  for (const op of ops) {
    if (op.op === 'addPerson') created.add(op.person.id);
    else if (op.op === 'addSource') for (const id of op.personIds) ids.add(id);
    else ids.add(op.personId);
  }
  return [...ids].filter((id) => !created.has(id));
}

export interface PatchResult {
  /** Every record the patch created or changed, whole. */
  people: Person[];
  /** Sources the patch created, numbered from `nextSourceNumber`. */
  sources: Source[];
}

/** Applies validated operations in order. `people` holds the records named by `peopleOfPatch`; it is not mutated. */
export function applyOps(ops: readonly PatchOp[], people: ReadonlyMap<string, Person>, nextSourceNumber: number): PatchResult {
  const work = new Map<string, Person>();
  const touched = new Set<string>();
  const touch = (id: string): Person => {
    let p = work.get(id);
    if (!p) {
      const base = people.get(id);
      if (!base) throw new PatchError(`Someone this change names is no longer in the record.`);
      p = structuredClone(base);
      work.set(id, p);
    }
    touched.add(id);
    return p;
  };
  const sources: Source[] = [];
  let n = nextSourceNumber;

  for (const op of ops) {
    if (op.op === 'set') {
      const p = touch(op.personId) as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(op.fields)) {
        if (v === null) delete p[k];
        else if (MERGED_FIELDS.has(k) && isPlainObject(v)) {
          // part by part; a part set to null goes (`{born: {p: null}}` keeps the date)
          const before = (isPlainObject(p[k]) ? p[k] : {}) as Record<string, unknown>;
          const next = mergedPart(before, v);
          // (a country and region sent with the new place, from the place control, are kept)
          if (next && k === 'born' && 'p' in v && v.p !== before.p) for (const x of BIRTHPLACE_DERIVED) if (!(x in v)) delete next[x];
          if (next && Object.keys(next).length) p[k] = next;
          else delete p[k];
        } else p[k] = v;
      }
    } else if (op.op === 'addPerson') {
      if (people.has(op.person.id) || work.has(op.person.id)) throw new PatchError('Someone with that id is already in the record.');
      const person = structuredClone(op.person) as unknown as Person;
      work.set(person.id, person);
      touched.add(person.id);
    } else if (op.op === 'addSource') {
      const { citation, ...rest } = op.source as Record<string, unknown> & { title: string };
      const source: Source = { kind: 'other', checked: 'suggested', from: 'suggestion', url: '', ...rest, n: n++ };
      if (typeof citation === 'string' && citation) source.says = source.says ? `${source.says}\n${citation}` : citation;
      sources.push(source);
      for (const id of op.personIds) {
        const p = touch(id);
        p.src = [...(Array.isArray(p.src) ? p.src : []), source.n];
      }
    } else {
      const p = touch(op.personId);
      p.changes = p.changes ? `${p.changes}\n${op.text}` : op.text;
    }
  }
  return { people: [...touched].map((id) => work.get(id) as Person), sources };
}

/** A patch that no longer fits the record it was written for. */
export class PatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PatchError';
  }
}
