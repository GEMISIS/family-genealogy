/* What the server has said about single pictures: the record's own entry of each (with its marks), or that the record
   has none of that id. Pure (picture-cache.test.ts); photos-api.ts asks and keeps the one the pages share, so that a
   picture one page learnt of is known to the next.

   A story, or a life story, comes with the pictures it shows, without who is marked where in them: enough to draw one,
   not to open it in the viewer. Such an entry (it has no `tags`) is kept only while nothing better is known, and the
   viewer asks for the rest (`marked`).

   Like the people held (people-core.ts), an entry of an older record is still shown and is asked for again the next
   time it is needed; `now` says which version of the record is the newest seen, and whose session it is. */
export interface Now { who: string; rev: number; mark: number }
/** More pictures than this are not kept: those heard of longest ago go first. */
export const PICTURES_KEPT = 5000;
interface Kept<M> { m: M | null; rev: number; mark: number }

export interface PictureCache<M extends { id: string; tags?: unknown }> {
  /** the record's picture, when the server has sent it */
  get(id: string): M | undefined;
  /** the server said that the record has no such picture */
  absent(id: string): boolean;
  /** pictures an answer brought, with the version of the record it was read from; `asked`: ids it was asked for, of which the rest are nobody's */
  put(list: readonly M[], from: { rev: number; mark: number }, asked?: readonly string[]): void;
  /** pictures that came with something else than an answer about pictures, without their marks: kept where nothing is known */
  hear(list: readonly M[]): void;
  /** of these ids, those there is something to ask about: each once. `marked`: to be known with their marks */
  wanted(ids: readonly string[], marked?: boolean): string[];
}
/** The form of a picture's id (they are made from file names); anything else names no picture, and is not asked for. */
const ID = /^[A-Za-z0-9_.-]{1,200}$/;
export function pictureCache<M extends { id: string; tags?: unknown }>(now: () => Now): PictureCache<M> {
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
    hear(list) { const k = all(), n = now(); list.forEach((m) => { if (!k.has(m.id)) k.set(m.id, { m, rev: n.rev, mark: n.mark }); }); },
    wanted(ids, marked) {
      const k = all(), n = now();
      return [...new Set(ids)].filter((id) => { const x = k.get(id); return ID.test(id) && !(x && x.mark === n.mark && x.rev >= n.rev && !(marked && x.m && !('tags' in x.m))); });
    },
  };
}

/** One request's ids: the server's own limit, and what the gateway in front of it takes of an address. */
export const PICTURES_AT_ONCE = 200, PICTURES_LENGTH = 4000;
/** Asks for pictures by id, whoever needs them: calls made together go out together, and a picture on its way is
    not asked for again. `ask` keeps what an answer says (`put`); an answer cut short is followed until all is said. */
export function pictureNeeds(wanted: PictureCache<{ id: string }>['wanted'], ask: (ids: string[]) => Promise<unknown>, mark: () => number): (ids: readonly string[], marked?: boolean) => Promise<void> {
  const flying = new Map<string, { at: number; p: Promise<void> }>();
  let open: { ids: string[]; p: Promise<void> } | null = null;
  async function part(ids: string[]): Promise<void> {
    for (let left = ids; left.length;) {
      await ask(left);
      const more = wanted(left, true);
      /* (one that said nothing new ends it) */
      if (more.length >= left.length) return;
      left = more;
    }
  }
  function send(ids: string[]): Promise<void> {
    const parts: string[][] = [];
    let length = 0;
    for (const id of ids) {
      if (!parts.length || parts[parts.length - 1].length >= PICTURES_AT_ONCE || length + id.length + 1 > PICTURES_LENGTH) { parts.push([]); length = 0; }
      parts[parts.length - 1].push(id); length += id.length + 1;
    }
    return Promise.all(parts.map(part)).then(() => undefined);
  }
  return (ids, marked) => {
    const waits = new Set<Promise<void>>();
    for (const id of wanted(ids, marked)) {
      const had = flying.get(id);
      if (had && had.at === mark()) { waits.add(had.p); continue; }
      if (!open) {
        const mine: string[] = [], p = Promise.resolve().then(() => { open = null; return send(mine); });
        const over = (): void => { mine.forEach((x) => { const f = flying.get(x); if (f && f.p === p) flying.delete(x); }); };
        p.then(over, over);
        open = { ids: mine, p };
      }
      open.ids.push(id);
      flying.set(id, { at: mark(), p: open.p });
      waits.add(open.p);
    }
    return waits.size ? Promise.all(waits).then(() => undefined) : Promise.resolve();
  };
}
