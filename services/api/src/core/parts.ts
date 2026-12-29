/**
 * The long lists of the record answered in parts (`?part=N`: the index, the pictures, their marks), so
 * that no one answer grows with the family past what a Lambda may send (6 MB once gzipped and base64).
 */

/**
 * The shape of an answer in parts, written into every part's ETag. The record's own tag says only what
 * the record is: raise this when the fields of a part, or the size of one, change, so that a browser
 * holding the old shape is not told 304.
 */
export const SHAPE = 2;

/** How many entries a part holds: people, pictures, and pictures with their marks. Each keeps a part under about 1 MB of JSON. */
export const PART_SIZES = { index: 1000, media: 1000, tags: 500 };
export type PartSizes = typeof PART_SIZES;

export interface Parts {
  /** At least 1: an empty list is one empty part. */
  readonly count: number;
  /** The body of part `n` (from 0), serialized the first time it is asked for; null past the last. */
  body(n: number): string | null;
}

/** `list` cut every `size` entries, each part `{etag, rev, part, parts, total, <key>}` with its entries held as `hold` gives them. */
export function inParts<T>(head: { etag: string; rev: number }, key: string, list: () => readonly T[], size: number, hold: (some: T[]) => unknown = (some) => some): Parts {
  let all: readonly T[] | null = null;
  const made: string[] = [];
  const items = () => (all ??= list());
  const count = () => Math.max(1, Math.ceil(items().length / size));
  return {
    get count() {
      return count();
    },
    body(n) {
      if (!Number.isInteger(n) || n < 0 || n >= count()) return null;
      return (made[n] ??= JSON.stringify({ etag: head.etag, rev: head.rev, part: n, parts: count(), total: items().length, [key]: hold(items().slice(n * size, (n + 1) * size)) }));
    },
  };
}
