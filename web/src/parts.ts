/* The long lists of the record read in pieces, so that no one answer grows with the family past what the
   server may send (docs/spec.md, "Lists read in parts"). No DOM and no fetch here: the store hands in the
   request, and parts.test.ts a stand-in. */

/** What every part says of itself. `etag` and `rev` name the record it was cut from. */
export interface PartHead { etag?: string; rev?: number; parts?: number }
/** One part as it was answered: its body, and the ETag it was answered with. */
export interface PartRead<B> { body: B & PartHead; tag: string }
/** Asks for part `n`, saying the newest record seen (0: none yet) and the ETag held; null is a 304. */
export type ReadPart<B> = (n: number, rev: number, tag: string) => Promise<PartRead<B> | null>;

const AT_ONCE = 4;
const AGAIN = 3;

/**
 * Every part of a list, in order: part 0, which says how many there are, then the rest four at a time.
 * A part cut from another record (something was written in between) starts the reading again, at most
 * three times. `held` is what was read before: its ETags are sent, a 304 keeps that part, and
 * `unchanged` says that every part is as it was.
 */
export async function readParts<B>(read: ReadPart<B>, held: PartRead<B>[] | null = null): Promise<{ parts: PartRead<B>[]; unchanged: boolean }> {
  let newest = held?.[0]?.body.rev ?? 0;
  for (let attempt = 0; attempt <= AGAIN; attempt++) {
    const got: PartRead<B>[] = [];
    let fresh = 0, torn = false, next = 1;
    const one = async (n: number): Promise<PartRead<B>> => {
      const before = held?.[n];
      let r = await read(n, newest, before ? before.tag : '');
      if (r) fresh++;
      else if (before) r = before;
      else throw new Error('Part ' + n + ' answered 304 to a request that named no ETag.');
      newest = Math.max(newest, r.body.rev ?? 0);
      return (got[n] = r);
    };
    const first = await one(0), count = first.body.parts ?? 1;
    const rest = async (): Promise<void> => {
      while (!torn && next < count) {
        const n = next++;
        try {
          const r = await one(n);
          if (r.body.etag !== first.body.etag || r.body.rev !== first.body.rev) torn = true;
        } catch (e) {
          /* the list has grown shorter since part 0: that too is a write in between */
          const gone = (e as { status?: number }).status === 404;
          torn = true;
          if (!gone) throw e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, count - 1) }, rest));
    if (!torn) return { parts: got, unchanged: !fresh && held?.length === count };
  }
  throw Object.assign(new Error('The record kept changing while it was being read. Try again in a moment.'), { status: 503, code: 'changing' });
}

/** One page of a list paged by `offset`. */
export interface Page<T> { total: number; rows: T[] }

/** The pages of such a list until `total` is reached, at most `most` of them: the caller says so when rows are left. */
export async function readPages<T>(page: (offset: number) => Promise<Page<T>>, most: number): Promise<Page<T>> {
  const first = await page(0), rows = first.rows.slice();
  let total = first.total;
  for (let n = 1; n < most && rows.length < total; n++) {
    const next = await page(rows.length);
    if (!next.rows.length) break;
    rows.push(...next.rows);
    total = next.total;
  }
  return { total, rows };
}
