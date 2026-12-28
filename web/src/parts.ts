/* A long list of the record read in pages, so that no one answer grows with the family past what the server may send.
   No DOM and no fetch here: the store hands in the request, and parts.test.ts a stand-in. */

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
