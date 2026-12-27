/**
 * Everyone as seen from one starting person: the relationship words, generation numbers and sides of
 * core/tree.ts `relativesOf`, worked out once for each starting person and kept for as long as the record
 * in memory does not change. `GET /api/tree/relative` sends the whole view; the server's own answers about
 * people read it through `viewerOf`.
 *
 * What is kept is small, because it is kept for many people: two bytes a person that point into one table
 * of everything said so far ("Great-uncle, 2 generations up, the father's side, proven"), shared by all the
 * views of a record, and typed arrays for the rest. Under 1 MB a view at 50,000 people
 * (test/viewer-scale.test.ts).
 */
import { ancestorsOf } from '../../../../web/src/ancestry.ts';
import type { PersonBrief, Snapshot } from './snapshot';
import { personBrief } from './snapshot';
import type { Relative, SearchFrom, TreeIndex } from './tree';
import { ancestorDepths, directGenerations, eachRelative, nearestFirst } from './tree';

export interface RelativeView {
  from: PersonBrief;
  /** How many people are connected to the starting person (the starting person included). */
  count: number;
  /** By person id. Someone who is not connected is not in it. */
  people: Record<string, Relative>;
}

interface Cached {
  etag: string;
  /** Written out each time it is sent: megabytes for a large family, and no page asks for it any more. */
  readonly body: string;
  viewer: Viewer;
}

/** Everything any view of a record has said of anyone, each once. Entry 0 is "not connected". */
interface Sayings {
  list: (Relative | undefined)[];
  at: Map<string, number>;
}

interface Kept {
  sayings: Sayings;
  views: Map<string, Cached>;
}

const KEPT_PER_RECORD = 60;
const cache = new WeakMap<Snapshot, Kept>();

/** The view from `fromId`, worked out once. Null for an id that is not in the record. */
export function relativeView(snap: Snapshot, fromId: string): Cached | null {
  let kept = cache.get(snap);
  if (!kept) cache.set(snap, (kept = { sayings: { list: [undefined], at: new Map() }, views: new Map() }));
  const { views, sayings } = kept;
  const had = views.get(fromId);
  if (had) {
    // most recently used last
    views.delete(fromId);
    views.set(fromId, had);
    return had;
  }
  const idx = snap.index;
  const start = idx.pos.get(fromId);
  if (start === undefined) return null;
  const said = saidOf(idx, start, sayings);
  const etag = `${snap.etag}-rel-${fromId}`;
  const made: Cached = {
    etag,
    viewer: makeViewer(idx, start, said, sayings.list),
    get body() {
      const people: Record<string, Relative> = {};
      let count = 0;
      for (let i = 0; i < said.length; i++) {
        const r = sayings.list[said[i]];
        if (!r) continue;
        people[idx.people[i].id] = r;
        count++;
      }
      const view: RelativeView = { from: personBrief(idx.light[start]), count, people };
      return JSON.stringify({ etag, ...view });
    },
  };
  views.set(fromId, made);
  if (views.size > KEPT_PER_RECORD) views.delete(views.keys().next().value as string);
  return made;
}

/** What each person is to `start`, as entries of the shared table. */
function saidOf(idx: TreeIndex, start: number, sayings: Sayings): Uint16Array | Uint32Array {
  const said = new Uint32Array(idx.people.length);
  eachRelative(idx, start, (i, r) => {
    const key = `${r.gen}|${r.side}|${r.proven}|${r.label}`;
    let n = sayings.at.get(key);
    if (n === undefined) {
      n = sayings.list.push(Object.freeze(r)) - 1;
      sayings.at.set(key, n);
    }
    said[i] = n;
  });
  // a family says a few hundred different things, whatever its size
  return sayings.list.length <= 0xffff ? Uint16Array.from(said) : said;
}

/** The record as one person sees it, for what the server says about people. */
export interface Viewer extends SearchFrom {
  /** The person it is seen from: a member's own, or one they look from. */
  id: string;
  /** What someone is to them. Undefined: not connected, and then nothing is said (never the root's words instead). */
  relative(id: string): Relative | undefined;
  /** The same by position in the index. */
  relativeAt(position: number): Relative | undefined;
  /**
   * The generation to say of someone: on their direct line only (they 0, ancestors above, descendants below),
   * not `Relative.gen`, which also numbers uncles and cousins. "gen above 0" means a direct ancestor everywhere.
   */
  gen(id: string): number | undefined;
  genAt(position: number): number | undefined;
  /** The Ahnentafel number of a direct ancestor through proven parents (themselves 1); undefined for anyone else. */
  ahnAt(position: number): number | undefined;
  /** Generations up to a direct ancestor of theirs (possible parents counted unless `proven`); undefined for anyone else. */
  generationUp(position: number, proven?: boolean): number | undefined;
  /** Whether someone is their direct ancestor through proven parents, by id. */
  provenAncestors(): Pick<ReadonlySet<string>, 'has'>;
}

/** Position → generations, two bytes each, for the positions a walk reached. */
const NOBODY = -32768;
function byPosition(n: number, depths: Map<number, number>): Int16Array {
  const out = new Int16Array(n).fill(NOBODY);
  for (const [i, d] of depths) out[i] = d;
  return out;
}

function makeViewer(idx: TreeIndex, start: number, said: Uint16Array | Uint32Array, sayings: readonly (Relative | undefined)[]): Viewer {
  const n = idx.people.length;
  let line: Int16Array | undefined;
  let proven: Int16Array | undefined;
  let order: Int32Array | undefined;
  let numbers: { at: Int32Array; ahn: Float64Array } | undefined;
  const at = (a: Int16Array, i: number): number | undefined => (a[i] === NOBODY ? undefined : a[i]);
  const genAt = (i: number) => at((line ??= byPosition(n, directGenerations(idx, start))), i);
  // the direct line counts possible parents too: above 0 on it is every ancestor `ancestorDepths(…, true)` finds
  const up = (i: number, sure: boolean): number | undefined => {
    if (sure) return at((proven ??= byPosition(n, ancestorDepths(idx, start, false))), i);
    const g = genAt(i);
    return g !== undefined && g > 0 ? g : undefined;
  };
  const relativeAt = (i: number) => sayings[said[i]];
  return {
    id: idx.people[start].id,
    relativeAt,
    relative: (id) => {
      const i = idx.pos.get(id);
      return i === undefined ? undefined : relativeAt(i);
    },
    genAt,
    gen: (id) => {
      const i = idx.pos.get(id);
      return i === undefined ? undefined : genAt(i);
    },
    ahnAt: (position) => {
      if (position === start) return 1;
      numbers ??= ahnentafel(idx, start);
      let lo = 0;
      let hi = numbers.at.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const here = numbers.at[mid];
        if (here === position) return numbers.ahn[mid];
        if (here < position) lo = mid + 1;
        else hi = mid - 1;
      }
      return undefined;
    },
    generationUp: (position, sure = false) => up(position, sure),
    provenAncestors: () => ({
      has: (id) => {
        const i = idx.pos.get(id);
        return i !== undefined && up(i, true) !== undefined;
      },
    }),
    order: () => (order ??= nearestFirst(idx, start)),
    side: (position) => relativeAt(position)?.side,
    ancestor: (position) => up(position, false) !== undefined,
  };
}

/** The Ahnentafel numbers the pages give one person's ancestors by proven links, in order of position. */
function ahnentafel(idx: TreeIndex, start: number): { at: Int32Array; ahn: Float64Array } {
  const list = ancestorsOf(idx.people[start].id, false, (id) => lightOf(idx, id)).map((a) => [idx.pos.get(a.id) as number, a.ahn] as const);
  list.sort((a, b) => a[0] - b[0]);
  return { at: Int32Array.from(list, (x) => x[0]), ahn: Float64Array.from(list, (x) => x[1]) };
}

/** One light record by id, for the code shared with the pages. */
export function lightOf(idx: TreeIndex, id: string): TreeIndex['light'][number] | undefined {
  const i = idx.pos.get(id);
  return i === undefined ? undefined : idx.light[i];
}

/**
 * The record from one person's place in it. Null for a member with no person in the record: the record's own
 * `rel`, `gen` and `side`, which are the root children's, are what the assistant tools say to them.
 */
export function viewerOf(snap: Snapshot, personId: string | null | undefined): Viewer | null {
  return (personId && relativeView(snap, personId)?.viewer) || null;
}
