/* A list of pictures of which only some are held: the Photos page's grid, one person's pictures, and what the viewer
   steps through. The server gives it a page at a time (`GET /api/pictures`) and says how long all of it is, so the
   count is right from the first page. Pure (picture-list.test.ts): the asking comes in as a function.

   The record can change between two pages. Every page after the first therefore brings a picture that is held already
   beside the ones asked for; when it is not the one expected there, or the list is not as long as it was, the
   positions have moved: what was held is dropped and read again, and whoever asked is told (`load` answers false). */

/** One page as the server gives it: where in the list it starts, and how long the list is. */
export interface PicturePage<M> { rev: number; total: number; offset: number; inRecord: number; pictures: M[] }
/** `offset`: from there; `around`: with no offset, the page that has this picture (it fails with 404 when none has). */
export type AskPictures<M> = (o: { offset?: number; around?: string; limit: number }) => Promise<PicturePage<M>>;

/** The server's own limit for one page. */
export const PAGE_MOST = 200;
const AGAIN = 3;

export interface PictureList<M extends { id: string }> {
  /** how long the list is; 0 until the first page is here */
  total(): number;
  /** how many pictures the record has at all */
  inRecord(): number;
  /** the version of the record it was read from: the oldest, when its pages are of several */
  rev(): number;
  /** the picture at a position, when it is held */
  at(i: number): M | undefined;
  /** where a picture is, when it is held; -1 otherwise */
  indexOf(id: string): number;
  /** Resolves once the pictures from `from` up to `to` (not included, and no further than the end) are held: false when
      the list had changed, so that positions known from before no longer hold. */
  load(from: number, to: number): Promise<boolean>;
  /** Reads the page a picture is on. → its position, or -1 when the list does not have it. */
  find(id: string, limit: number): Promise<number>;
}

export function pictureList<M extends { id: string }>(ask: AskPictures<M>): PictureList<M> {
  let held = new Map<number, M>(), at = new Map<string, number>(), total = -1, inRecord = 0, rev = 0;
  /* one after another: a second reader finds what the first one brought */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => { const p = last.then(fn, fn); last = p.catch(() => undefined); return p; };

  const agrees = (p: PicturePage<M>): boolean => total < 0 || (p.total === total && p.pictures.every((m, k) => {
    const there = held.get(p.offset + k), where = at.get(m.id);
    return (!there || there.id === m.id) && (where === undefined || where === p.offset + k);
  }));
  /* → whether it goes with what was held */
  function put(p: PicturePage<M>): boolean {
    const same = agrees(p);
    if (!same) { held = new Map(); at = new Map(); }
    rev = same && total >= 0 ? Math.min(rev, p.rev) : p.rev; total = p.total; inRecord = p.inRecord;
    p.pictures.forEach((m, k) => { if (!held.has(p.offset + k)) { held.set(p.offset + k, m); at.set(m.id, p.offset + k); } });
    return same;
  }
  async function load(from: number, to: number): Promise<boolean> {
    let same = true, changes = 0, alone = false;
    for (;;) {
      const end = total < 0 ? to : Math.min(to, total);
      let a = from;
      while (a < end && held.has(a)) a++;
      if (a >= end && total >= 0) return same;
      let b = a + 1;
      while (b < end && !held.has(b)) b++;
      /* with the pictures held on either side, which say whether the list is still the same */
      const start = held.has(a - 1) ? a - 1 : a, stop = held.has(b) ? b + 1 : b;
      const had = held.size;
      if (put(await ask({ offset: alone ? a : start, limit: Math.min(PAGE_MOST, stop - (alone ? a : start)) }))) {
        /* nothing new: a page cut short after the one held already is asked for without it, once */
        if (held.size === had) { if (alone || start === a) return same; alone = true; } else alone = false;
        continue;
      }
      same = false;
      if (++changes > AGAIN) throw Object.assign(new Error('The pictures kept changing while they were being read. Try again in a moment.'), { status: 503, code: 'changing' });
    }
  }
  return {
    total: () => Math.max(0, total), inRecord: () => inRecord, rev: () => rev,
    at: (i) => held.get(i),
    indexOf: (id) => at.get(id) ?? -1,
    load: (from, to) => inTurn(() => load(Math.max(0, from), to)),
    find: (id, limit) => inTurn(async () => {
      const here = at.get(id);
      if (here !== undefined) return here;
      try { put(await ask({ around: id, limit })); } catch (e) { if ((e as { status?: number }).status === 404) return -1; throw e; }
      return at.get(id) ?? -1;
    }),
  };
}

/** A list that is all there already (the pictures of a story or of a life). */
export function wholeList<M extends { id: string }>(all: readonly M[]): PictureList<M> {
  return { total: () => all.length, inRecord: () => all.length, rev: () => 0, at: (i) => all[i], indexOf: (id) => all.findIndex((m) => m.id === id), load: () => Promise.resolve(true), find: (id) => Promise.resolve(all.findIndex((m) => m.id === id)) };
}
