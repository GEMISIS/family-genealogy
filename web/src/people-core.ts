/* The people the browser holds: those it has asked for, or everyone. Pure (no DOM, no fetch: people-core.test.ts);
   people-cache.ts ties it to the store, the shared state and the pages.

   - `P` and `KIDS` are what the pages read as `st.P` and `st.KIDS`. A person is in `P` once the server has sent them,
     and a missing one means "not asked for" as often as "not in the record": a page asks (`need`) before it looks.
   - What a person is to somebody (the words, the side, the generation, how they are tied) belongs to whoever is
     looking, so it is kept by `as` and never on the person: the Tree page can look from someone else without
     another page saying their words.
   - Every answer names the version of the record it was read from (`rev`). Once a newer one has been seen, or a page
     says the record changed (`stale`), what is held is still shown, and is asked for again at the next `need`. */
import type { Tie } from './kinship.ts';
import { kinTables } from './local-people.ts';
import type { KinTables } from './local-people.ts';
import { buildSlugs } from './nav-core.ts';
import type { HeldNames } from './nav-core.ts';
import type { LightPerson, Media, PeopleAnswer, PersonView } from './types.ts';

/** The words of one request, at most: the server's own limit. */
export const WORDS_AT_ONCE = 100;
/** …and their length together: the gateway in front of the API takes about 10 kB of address and headers. */
export const WORDS_LENGTH = 4000;
const REQUESTS_AT_ONCE = 4;
/** More people than this, asked for a few at a time, are not kept from page to page. */
export const PEOPLE_KEPT = 5000;

/** What one person is to whoever is looking. */
export type Seen = Pick<PersonView, 'rel' | 'gen' | 'side' | 'ahn' | 'proven'>;
/** An answer that may carry people: whatever of these it has is learnt. */
export type Teaching = Partial<Omit<PeopleAnswer, 'people'>> & { people?: unknown; cast?: unknown; you?: unknown; roots?: unknown; tie?: Tie | null };
export interface Everyone { people: LightPerson[]; media: Media[]; rev: number }

interface Stamp {
  rev: number;
  /** how many times the record had been called stale when it was asked for */
  at: number;
}
interface Held extends Stamp { page: number; lead: string[]; step: string[] }

export interface People {
  P: Record<string, LightPerson>;
  KIDS: Record<string, string[]>;
  /** everyone, in the record's order; empty while only some are held */
  index: LightPerson[];
  /** the newest version of the record seen */
  rev(): number;
  /** what an answer is stamped with: taken when it is asked for */
  mark(): number;
  learn(answer: Teaching, at?: number): void;
  need(words: readonly string[], as?: string | null): Promise<void>;
  /** nothing would have to be fetched for these */
  ready(words: readonly string[], as?: string | null): boolean;
  absent(word: string): boolean;
  everyone(load: () => Promise<Everyone>): Promise<void>;
  /** everyone is held: 'fresh', 'behind' (a newer record has been seen since), 'stale' (a page said it changed), or not at all */
  whole(): '' | 'fresh' | 'behind' | 'stale';
  /** the record changed: everything is asked for again on its next need */
  stale(): void;
  /** What someone is to `as` as the server said it; undefined when it has not, or when everyone, read later, says it better. */
  seen(id: string, as: string | null): Seen | undefined;
  tie(id: string, as: string | null): Tie | null | undefined;
  learnTie(id: string, as: string | null, tie: Tie | null, a: Stamp): void;
  /** Those who name someone only as a possible parent; the stepchildren someone's page lists. (Their children are in `KIDS`.) */
  leadKids(id: string): string[];
  stepKids(id: string): string[];
  /** another page is being opened */
  turn(): void;
  /** the session is over: nothing is kept, and answers still on their way are not learnt */
  forget(): void;
  /** the person has been asked for one by one (development: dev-reads.ts) */
  asked(id: string): boolean;
}

export function people(ask: (words: string[], as: string | null) => Promise<Teaching>, names: HeldNames, changed: (all?: Everyone) => void): People {
  let newest = 0, stales = 0, floor = 0, page = 0, whole: Stamp | null = null;
  /* whose view an answer is when the request did not say (`GET /api/meta` tells) */
  let usual: string | null = null;
  let pinned: string[] = [];
  let held = new Map<string, Held>(), gone = new Map<string, Stamp>();
  let views = new Map<string, Map<string, Seen & Stamp>>(), ties = new Map<string, Map<string, { tie: Tie | null } & Stamp>>();
  let loading: { at: number; p: Promise<void> } | null = null;
  let kin: KinTables | null = null;
  const flying = new Map<string, { at: number; p: Promise<void> }>(), taught = new WeakSet<object>();

  const fresh = (x: Stamp | null | undefined): boolean => !!x && x.at === stales && x.rev >= newest;
  const older = (x: Stamp | undefined, than: Stamp): boolean => !x || x.at < than.at || (x.at === than.at && x.rev <= than.rev);
  const shelf = <T>(m: Map<string, Map<string, T>>, as: string | null): Map<string, T> => { const k = as || ''; let l = m.get(k); if (!l) m.set(k, (l = new Map())); return l; };
  const isView = (x: unknown): x is PersonView => typeof x === 'object' && x !== null && typeof (x as PersonView).id === 'string' && typeof (x as PersonView).slug === 'string';

  const me: People = {
    P: {}, KIDS: {}, index: [],
    rev: () => newest,
    mark: () => stales,
    learn(answer, at = stales) {
      if (typeof answer.rev !== 'number' || at < floor || taught.has(answer)) return;
      taught.add(answer);
      const rev = answer.rev, as = answer.as ?? null, from: Stamp = { rev, at };
      newest = Math.max(newest, rev);
      const list = [answer.people, answer.cast, [answer.you], answer.roots].flatMap((l) => (Array.isArray(l) ? l as unknown[] : [])).filter(isView);
      if ('roots' in answer) { usual = as; pinned = list.map((p) => p.id); }
      /* everyone was read from this very record: nothing here is news */
      const news = !(whole && fresh(whole) && rev === whole.rev);
      if (news) list.forEach((p) => { put(p, as, from); });
      if (answer.tie !== undefined && list.length && Array.isArray(answer.cast)) me.learnTie(list[0].id, as, answer.tie, from);
      (Array.isArray(answer.missing) ? answer.missing : []).forEach((w) => { lose(w, from); });
      if (news && list.length) changed();
    },
    learnTie(id, as, tie, a) { const l = shelf(ties, as); if (a.at >= floor && older(l.get(id), a)) l.set(id, { tie, rev: a.rev, at: a.at }); },
    need(words, as) {
      const from = as === undefined ? null : as === usual ? null : as, waits = new Set<Promise<void>>();
      for (const w of wanted(words, from)) {
        const k = (from || '') + ' ' + w, had = flying.get(k);
        if (had && had.at === stales) { waits.add(had.p); continue; }
        const p = gather(from).add(w);
        flying.set(k, { at: stales, p });
        waits.add(p);
      }
      return waits.size ? Promise.all(waits).then(() => undefined) : Promise.resolve();
    },
    ready: (words, as) => !wanted(words, as === undefined || as === usual ? null : as).length,
    /* everyone held: whoever is not among them is not in the record */
    /* everyone held, and nothing newer seen: whoever is not among them is not in the record */
    absent: (word) => { const id = idOf(word); return !me.P[id] && (fresh(whole) || gone.has(id)); },
    everyone(load) {
      if (fresh(whole)) return Promise.resolve();
      if (loading && loading.at === stales) return loading.p;
      const at = stales;
      const p = load().then((all) => {
        /* signed out meanwhile, or a later reading is here already */
        if (at < floor || (whole && whole.at > at)) return;
        newest = Math.max(newest, all.rev);
        whole = { rev: all.rev, at };
        const P: Record<string, LightPerson> = {}, KIDS: Record<string, string[]> = {};
        all.people.forEach((x) => { P[x.id] = x; KIDS[x.id] = []; if (!x.parents) x.parents = []; if (!x.spouses) x.spouses = []; });
        all.people.forEach((x) => { x.parents.forEach((id) => { if (KIDS[id]) KIDS[id].push(x.id); }); });
        held = new Map(); gone = new Map();
        me.P = P; me.KIDS = KIDS; me.index = all.people; kin = null;
        names.all(buildSlugs(all.people));
        changed(all);
      });
      const mine = loading = { at, p };
      const over = (): void => { if (loading === mine) loading = null; };
      p.then(over, over);
      return p;
    },
    whole: () => (!whole ? '' : fresh(whole) ? 'fresh' : whole.at === stales ? 'behind' : 'stale'),
    stale() { stales++; },
    seen(id, as) { const x = views.get(as || '')?.get(id); return x && !(whole && older(x, whole)) ? x : undefined; },
    tie(id, as) { const x = ties.get(as || '')?.get(id); return x && !(whole && older(x, whole)) ? x.tie : undefined; },
    leadKids: (id) => held.get(id)?.lead || (whole ? (kin ||= kinTables(me.index, me.P, me.KIDS)).leadKids(id) : []),
    stepKids: (id) => held.get(id)?.step || (whole ? (kin ||= kinTables(me.index, me.P, me.KIDS)).stepKids(id) : []),
    turn() {
      page++;
      if (held.size <= PEOPLE_KEPT) return;
      /* the people of the page being left stay: a page in tabs is not drawn again when only its tab changes, and one
         that is still drawing may read them */
      let any = false;
      held.forEach((x, id) => {
        if (x.page >= page - 1 || pinned.includes(id)) return;
        any = true;
        held.delete(id);
        if (!whole) { delete me.P[id]; delete me.KIDS[id]; names.drop(id); }
        [views, ties].forEach((m) => { m.forEach((l) => { l.delete(id); }); });
      });
      gone.clear();
      if (any) changed();
    },
    forget() {
      stales++; floor = stales; newest = 0; whole = null; kin = null; usual = null; pinned = []; loading = null;
      held = new Map(); gone = new Map(); views = new Map(); ties = new Map(); flying.clear();
      names.all(new Map());
      me.P = {}; me.KIDS = {}; me.index = [];
      changed();
    },
    asked: (id) => held.has(id) || gone.has(id),
  };

  function put(p: PersonView, as: string | null, from: Stamp): void {
    const { slug, children, leadChildren: lead = [], stepChildren: step = [], rel, gen, side, ahn, proven, ...light } = p;
    const had = held.get(p.id);
    if (had ? older(had, from) : !whole || older(whole, from)) {
      const was = whole ? me.P[p.id] : undefined;
      /* an entry of the whole index keeps what only the index has: its search text and what it is to the roots */
      me.P[p.id] = Object.assign({ q: '', nsrc: 0 }, was && { q: was.q, nsrc: was.nsrc, rel: was.rel, gen: was.gen, side: was.side }, light);
      me.KIDS[p.id] = children;
      held.set(p.id, { ...from, page, lead, step });
      gone.delete(p.id); gone.delete(slug);
      names.put(p.id, slug);
    } else if (had) had.page = page;
    const l = shelf(views, as);
    if (older(l.get(p.id), from)) l.set(p.id, { rel, gen, side, ahn, proven, ...from });
  }
  function lose(word: string, from: Stamp): void {
    const id = idOf(word), had = held.get(id);
    if (had ? !older(had, from) : whole && !older(whole, from)) return;
    gone.set(word, from); gone.set(id, from);
    if (!me.P[id]) return;
    held.delete(id); names.drop(id);
    delete me.P[id]; delete me.KIDS[id];
    changed();
  }
  function idOf(word: string): string { return me.P[word] ? word : names.id(word); }
  /* of these words, those there is something to ask about: each once */
  function wanted(words: readonly string[], from: string | null): string[] {
    if (fresh(whole)) return [];
    const view = views.get((from === null ? usual : from) || ''), out = new Set<string>();
    for (const word of words) {
      if (!word) continue;
      const id = idOf(word), x = held.get(id);
      if (x && fresh(x) && (from === null && usual === null ? true : fresh(view?.get(id)))) { x.page = page; continue; }
      if (fresh(gone.get(id))) continue;
      /* no id and no address has a comma or a space in it: nobody is called that */
      if (/[\s,]/.test(id)) { lose(id, { rev: newest, at: stales }); continue; }
      out.add(id);
    }
    return [...out];
  }

  /* the words asked for within one microtask, by whose view it is: they go out together */
  interface Batch { add(word: string): Promise<void> }
  const open = new Map<string, Batch>();
  function gather(as: string | null): Batch {
    const k = as || '', had = open.get(k);
    if (had) return had;
    const words = new Set<string>();
    const sent = Promise.resolve().then(() => { open.delete(k); return send([...words], as, stales); });
    const b: Batch = { add: (w) => { words.add(w); return sent; } };
    open.set(k, b);
    /* whoever asked is told of a failure; here only the note of what is on its way is cleared */
    const over = (): void => { words.forEach((w) => { const f = flying.get(k + ' ' + w); if (f && f.p === sent) flying.delete(k + ' ' + w); }); };
    sent.then(over, over);
    return b;
  }
  async function send(words: string[], as: string | null, at: number): Promise<void> {
    const parts: string[][] = [];
    let part: string[] = [], length = 0;
    for (const w of words) {
      if (part.length && (part.length >= WORDS_AT_ONCE || length + w.length + 1 > WORDS_LENGTH)) { parts.push(part); part = []; length = 0; }
      part.push(w); length += w.length + 1;
    }
    if (part.length) parts.push(part);
    let next = 0;
    const run = async (): Promise<void> => {
      while (next < parts.length) {
        const list = parts[next++], answer = await ask(list, as);
        me.learn(answer, at);
        const found = answer.found || {}, rev = answer.rev ?? newest;
        if (at >= floor) list.forEach((w) => { if (!Object.prototype.hasOwnProperty.call(found, w)) lose(w, { rev, at }); });
      }
    };
    await Promise.all(Array.from({ length: Math.min(REQUESTS_AT_ONCE, parts.length) }, run));
  }
  return me;
}
