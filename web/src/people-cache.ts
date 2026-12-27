/* The people the browser holds, for the pages (people-core.ts has the rules; the store asks, this file keeps).

   Online, nobody is loaded until a page needs them. A page says which people it is about to draw and draws them when
   they are here:
     store.walls().then((w) => A.need(w.walls.map((x) => x.id)).then(() => { draw(w); }));
   Until `A.need` has resolved, `st.P[id]` being undefined means "not asked for", not "not in the record"; after it,
   `A.absent(id)` says whether the server knows nobody by that name. Most answers carry the people they name (a search,
   a profile's `cast`, a relationship): the store has shown them to `A.learn` by the time a page sees the answer.

   A page that still reads the whole index, every picture, or counts over the family says so in its own module with
   `A.wholePage(…)`: the router then loads everyone before it calls the page, once for the visit. The read-only build
   always has everyone, and `A.need` resolves at once there. */
import './ui.ts';
import { A, st } from './core.ts';
import { missed, watched } from './dev-reads.ts';
import { heldNames, peopleIn } from './nav-core.ts';
import { nav } from './nav.ts';
import { people } from './people-core.ts';
import type { Teaching } from './people-core.ts';
import { store, teach } from './store.ts';
import type { LightPerson, Media, Meta } from './types.ts';

declare module './core.ts' {
  interface App {
    /** Keeps the people an answer of the API carries (`people`, `cast`, `you`, `roots`, `tie`). store.ts does this for
        every answer that has a `rev`; a page has no need to. */
    learn(answer: Teaching): void;
    /** Resolves when these people (ids, or the words of their addresses) are in `st.P`, their children's ids in
        `st.KIDS`, and `A.rel` and `A.side` know them as seen from `as` (default: whoever the page looks from), or when
        the server has said there is nobody by that name (`A.absent`). Asks only for what is missing or out of date,
        and calls made together go out together. Rejects as the store does. */
    need(words: readonly (string | null | undefined)[], as?: string | null): Promise<void>;
    /** true only when the server has said that nobody has this id or address: ask with `A.need` first */
    absent(word: string): boolean;
    /** Everyone (`st.index`, `st.P`) and every picture (`st.media`, `st.M`): for pages not converted yet. */
    everyone(): Promise<void>;
    /** Everyone is held, so `st.index` and `st.media` may be read. */
    hasEveryone(): boolean;
    /** Says that the pages of these routes still need everyone (the router's words: `tree`, `/^p-/`). */
    wholePage(match: string | RegExp): void;
    /** Those who name this person only as a possible parent, and the stepchildren their page lists, by id (their
        children are in `st.KIDS`). Like it, they may name people still to be asked for. */
    leadKids(id: string): string[];
    stepKids(id: string): string[];
  }
}
/* a constant of the build (web/build.ts --dev): the deployed bundle leaves out whatever hangs on it, which only holds
   while it is written out at each place (dev-reads.test.ts looks) */
declare const __FH_DEV__: boolean;

const names = heldNames();
nav.people(names);
/* goes up when the people held change: what start.ts works out from them is then worked out again */
let version = 0;
export const held = people((words, as) => store.people(words, as) as Promise<Teaching>, names, (all) => {
  version++;
  if (all) { pictures(all.media); roots(); }
  share();
});
export const heldVersion = (): number => version;
/* whom the page looks from, when it is not the member's own person (start.ts `A.lookFrom`) */
export const looking: { as: string | null } = { as: null };

/* `st.P`, `st.KIDS` and `st.index` are these, and nobody else's to replace */
let P: Record<string, LightPerson> = held.P, KIDS: Record<string, string[]> = held.KIDS, index: LightPerson[] = held.index;
let media: Media[] = [], M: Record<string, Media> = {};
let share = (): void => { P = held.P; KIDS = held.KIDS; index = held.index; };
function pictures(list: Media[]): void { media = list; M = {}; media.forEach((m) => { M[m.id] = m; }); }
let watch: ((what: string, key: string) => void) | null = null;
if (__FH_DEV__) {
  watch = (what, key) => { if (st.loaded && !held.whole() && (!key || !held.asked(key))) missed(nav.route(), what, key); };
  const over = watch, everybody = (): void => { over('everyone', ''); };
  let p = watched(P, (k) => { over('person', k); }, everybody), k = watched(KIDS, (x) => { over('children', x); }, everybody), of = P;
  share = () => {
    KIDS = held.KIDS; index = held.index;
    if (held.P !== of) { of = held.P; p = watched(held.P, (x) => { over('person', x); }, everybody); k = watched(held.KIDS, (x) => { over('children', x); }, everybody); }
    P = p; KIDS = k;
  };
  share();
}
const reads = <T>(what: string, get: () => T) => (): T => { if (watch) watch(what, ''); return get(); };
Object.defineProperties(st, {
  P: { enumerable: true, get: () => P },
  KIDS: { enumerable: true, get: () => KIDS },
  index: { enumerable: true, get: reads('everyone', () => index) },
  media: { enumerable: true, get: reads('pictures', () => media) },
  M: { enumerable: true, get: reads('pictures', () => M) },
});
/** Something read of a person who is held, but not as seen by whoever is looking. */
export function unseen(what: string, id: string): void { if (__FH_DEV__ && st.loaded && !held.absent(id)) missed(nav.route(), what, id); }

teach({
  mark: held.mark, rev: held.rev,
  learn: (answer, mark) => { held.learn(answer, mark); },
  tie: (a, b, answer, mark) => { if (answer.tie !== undefined && typeof answer.rev === 'number') held.learnTie(a, b, answer.tie, { rev: answer.rev, at: mark }); },
});
A.learn = (answer) => { held.learn(answer); };
A.need = (words, as) => held.need(words.filter((w): w is string => !!w), as === undefined ? looking.as : as);
A.absent = held.absent;
A.everyone = () => held.everyone(() => store.everyone(held.rev()));
A.hasEveryone = () => !!held.whole();
A.leadKids = held.leadKids;
A.stepKids = held.stepKids;

const wholePages: (string | RegExp)[] = [];
A.wholePage = (match) => { wholePages.push(match); };
/** Whether the page of a route still needs everyone. */
export function needsEveryone(route: string): boolean { return wholePages.some((m) => (typeof m === 'string' ? m === route : m.test(route))); }
/** What a page has to wait for before it is drawn; null when it can be drawn now. Everyone who is held but read from
    an older record than the newest seen is no reason to wait: the page is drawn, and they are read again behind it.
    Once the page itself knows the record changed (`A.reloadIndex`), it waits. */
export function before(route: string): Promise<void> | null {
  if (needsEveryone(route)) {
    const has = held.whole();
    if (has === 'behind') A.everyone().catch(() => { /* asked again on the next page */ });
    return has === 'fresh' || has === 'behind' ? null : A.everyone();
  }
  const words = peopleIn(route);
  return held.ready(words) ? null : held.need(words);
}

/* ---------- the record's own description ---------- */
/* The people at the centre: the API names them; the read-only build finds them in the index. */
function roots(): void {
  if (st.meta.roots) { st.ROOTS = st.meta.roots.map((p) => p.id); return; }
  let at = held.index.filter((p) => p.gen === 0);
  if (!at.length) at = held.index.filter((p) => p.side === 'r');
  st.ROOTS = at.map((p) => p.id);
}
export function metaLoaded(meta: Meta | null | undefined): void {
  st.meta = meta || {}; st.GROUP = {};
  (st.meta.branches || []).forEach((b) => { st.GROUP[b.id] = b; });
  roots();
}
/** Nothing of the record is kept (signed out, or identity no longer settled). */
export function forgetEveryone(): void { held.forget(); pictures([]); st.meta = {}; st.GROUP = {}; st.ROOTS = []; }
