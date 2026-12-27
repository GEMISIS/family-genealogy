/**
 * Everyone as seen from one starting person, ready to send: the relationship words, generation
 * numbers and sides of core/tree.ts `relativesOf`, worked out once for each starting person and
 * kept for as long as the record in memory does not change. The site's pages send the whole view;
 * the server's own answers about people read it through `viewerOf`.
 */
import type { PersonBrief, Snapshot } from './snapshot';
import { personBrief } from './snapshot';
import type { Relative, SearchFrom, TreeIndex } from './tree';
import { ancestorDepths, directGenerations, nearestFirst, relativesOf } from './tree';

export interface RelativeView {
  from: PersonBrief;
  /** How many people are connected to the starting person (the starting person included). */
  count: number;
  /** By person id. Someone who is not connected is not in it. */
  people: Record<string, Relative>;
}

interface Cached {
  etag: string;
  /** Serialized when it is first sent, and only then. */
  readonly body: string;
  view: RelativeView;
  viewer?: Viewer;
}

const KEPT_PER_RECORD = 60;
const cache = new WeakMap<Snapshot, Map<string, Cached>>();

/** The view from `fromId`, worked out once. Null for an id that is not in the record. */
export function relativeView(snap: Snapshot, fromId: string): Cached | null {
  let kept = cache.get(snap);
  if (!kept) cache.set(snap, (kept = new Map()));
  const had = kept.get(fromId);
  if (had) {
    // most recently used last
    kept.delete(fromId);
    kept.set(fromId, had);
    return had;
  }
  const found = relativesOf(snap.index, fromId);
  if (!found) return null;
  const people: Record<string, Relative> = {};
  for (const [id, r] of found) people[id] = r;
  const view: RelativeView = { from: personBrief(snap.index.light[snap.index.pos.get(fromId) as number]), count: found.size, people };
  const etag = `${snap.etag}-rel-${fromId}`;
  let body: string | undefined;
  const made: Cached = {
    etag,
    view,
    get body() {
      return (body ??= JSON.stringify({ etag, ...view }));
    },
  };
  kept.set(fromId, made);
  if (kept.size > KEPT_PER_RECORD) kept.delete(kept.keys().next().value as string);
  return made;
}

/** The record as one signed-in member sees it, for what the server says to them about people. */
export interface Viewer extends SearchFrom {
  /** The member's own person. */
  id: string;
  /** What someone is to them. Undefined: not connected, and then nothing is said (never the root's words instead). */
  relative(id: string): Relative | undefined;
  /**
   * The generation to say of someone: on their direct line only (they 0, ancestors above, descendants below),
   * not `Relative.gen`, which also numbers uncles and cousins. "gen above 0" means a direct ancestor everywhere.
   */
  gen(id: string): number | undefined;
  /** Generations up to a direct ancestor of theirs (possible parents counted unless `proven`); undefined for anyone else. */
  generationUp(position: number, proven?: boolean): number | undefined;
  /** Their direct ancestors through proven parents, by id. */
  provenAncestors(): ReadonlySet<string>;
}

function makeViewer(idx: TreeIndex, id: string, people: RelativeView['people']): Viewer {
  const start = idx.pos.get(id) as number;
  let any: Map<number, number> | undefined;
  let proven: Map<number, number> | undefined;
  let order: Int32Array | undefined;
  let line: Map<number, number> | undefined;
  let ids: Set<string> | undefined;
  const up = (sure: boolean) => (sure ? (proven ??= ancestorDepths(idx, start, false)) : (any ??= ancestorDepths(idx, start, true)));
  return {
    id,
    relative: (other) => (Object.prototype.hasOwnProperty.call(people, other) ? people[other] : undefined),
    gen: (other) => {
      const i = idx.pos.get(other);
      return i === undefined ? undefined : (line ??= directGenerations(idx, start)).get(i);
    },
    generationUp: (position, sure = false) => up(sure).get(position),
    provenAncestors: () => (ids ??= new Set([...up(true).keys()].map((i) => idx.people[i].id))),
    order: () => (order ??= nearestFirst(idx, start)),
    side: (position) => people[idx.people[position].id]?.side,
    ancestor: (position) => up(false).has(position),
  };
}

/**
 * The member's own starting point. Null for a member with no person in the record: the record's own
 * `rel`, `gen` and `side`, which are the root children's, are what is said to them.
 */
export function viewerOf(snap: Snapshot, personId: string | null | undefined): Viewer | null {
  const cached = personId ? relativeView(snap, personId) : null;
  return cached ? (cached.viewer ??= makeViewer(snap.index, cached.view.from.id, cached.view.people)) : null;
}
