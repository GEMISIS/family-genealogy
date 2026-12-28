/* What the server has said about single pictures: the record's own entry of each (with its marks), or that the record
   has none of that id. Pure (picture-cache.test.ts); photos-api.ts asks and keeps the one the pages share.

   Like the people held (people-core.ts), an entry of an older record is still shown and is asked for again the next
   time it is needed; `now` says which version of the record is the newest seen, and whose session it is. */
export interface Now { who: string; rev: number; mark: number }
/** More pictures than this are not kept: those heard of longest ago go first. */
export const PICTURES_KEPT = 5000;
interface Kept<M> { m: M | null; rev: number; mark: number }

export interface PictureCache<M extends { id: string }> {
  /** the record's picture, when the server has sent it */
  get(id: string): M | undefined;
  /** the server said that the record has no such picture */
  absent(id: string): boolean;
  /** pictures an answer brought, with the version of the record it was read from; `asked`: ids it was asked for, of which the rest are nobody's */
  put(list: readonly M[], from: { rev: number; mark: number }, asked?: readonly string[]): void;
  /** of these ids, those there is something to ask about: each once */
  wanted(ids: readonly string[]): string[];
}
export function pictureCache<M extends { id: string }>(now: () => Now): PictureCache<M> {
  let kept = new Map<string, Kept<M>>(), who = '';
  const all = (): Map<string, Kept<M>> => { const n = now(); if (n.who !== who) { who = n.who; kept = new Map(); } return kept; };
  return {
    get: (id) => all().get(id)?.m || undefined,
    absent: (id) => all().get(id)?.m === null,
    put(list, from, asked = []) {
      const k = all(), here = new Set(list.map((m) => m.id));
      const set = (id: string, m: M | null): void => { k.delete(id); k.set(id, { m, ...from }); };
      asked.forEach((id) => { if (!here.has(id)) set(id, null); });
      list.forEach((m) => { set(m.id, m); });
      for (const id of k.keys()) { if (k.size <= PICTURES_KEPT) break; k.delete(id); }
    },
    wanted(ids) {
      const k = all(), n = now();
      return [...new Set(ids)].filter((id) => { const x = k.get(id); return !!id && !(x && x.mark === n.mark && x.rev >= n.rev); });
    },
  };
}
