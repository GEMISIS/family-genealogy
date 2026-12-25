/**
 * Everyone as seen from one starting person, ready to send: the relationship words, generation
 * numbers and sides of core/tree.ts `relativesOf`, worked out once for each starting person and
 * kept for as long as the record in memory does not change.
 */
import type { PersonBrief, Snapshot } from './snapshot';
import { personBrief } from './snapshot';
import type { Relative } from './tree';
import { relativesOf } from './tree';

export interface RelativeView {
  from: PersonBrief;
  /** How many people are connected to the starting person (the starting person included). */
  count: number;
  /** By person id. Someone who is not connected is not in it. */
  people: Record<string, Relative>;
}

interface Cached {
  etag: string;
  body: string;
  view: RelativeView;
}

const KEPT_PER_RECORD = 60;
const cache = new WeakMap<Snapshot, Map<string, Cached>>();

/** The view from `fromId`, serialized once. Null for an id that is not in the record. */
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
  const made: Cached = { etag, view, body: JSON.stringify({ etag, ...view }) };
  kept.set(fromId, made);
  if (kept.size > KEPT_PER_RECORD) kept.delete(kept.keys().next().value as string);
  return made;
}
