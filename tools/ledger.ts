/* Source numbers that never move (docs/spec.md "Source numbers"). The database keys a source by its number, and
   all that is written on the site cites it by that number. So research/_source-numbers.json keeps the number every
   research source was given, and no number is ever given to a second source. Called from tools/build.ts.

   A source is known by the research file that lists it and its key there, "<folder>/<name>:<key>" (the ids a
   chapter cites by, tools/cite.ts). The first tree's sources are "_baseline/sources:<position>", and their number
   is the position. What the ledger remembers of each (title, link, a hash of `says`) is how a key that now names
   something else is told from a source that was corrected.

   With no ledger the numbers are the ones a build without one has always given: the first tree's positions, then
   one more for each source in the order it is met, one source listed twice with one link and title having one. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import type { BaseSource, FindingsSource, LedgerEntry, LedgerFile, LedgerIdentity } from './lib/types.ts';

export const LEDGER_FILE = 'research/_source-numbers.json';
/** research numbers stay below this; the site's own sources, and the journeys file's own, are numbered above it */
export const SITE_BASE = 100_000;
const BASE = '_baseline/sources';

/** What is compared of a source. `long`: its `says` is wordy enough to prove by itself that two are the same. */
interface Content { title: string; url: string; says: string; long: boolean }
const content = (title: unknown, url: unknown, says: unknown): Content => {
  const said = String(says || '').trim();
  return { title: String(title || ''), url: String(url || ''), says: said ? createHash('sha256').update(said).digest('hex').slice(0, 12) : '', long: said.length >= 30 };
};
const normUrl = (u: string): string => u.trim().replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').toLowerCase();
const link = (c: { url: string }): string => (c.url ? normUrl(c.url) : '');
const name = (c: { title: string }): string => c.title.trim().replace(/\s+/g, ' ').toLowerCase();
/* one source listed by several files: the same link and the same start of the title. Without a link nothing is merged. */
const mergeKey = (c: { title: string; url: string }): string => (c.url ? normUrl(c.url) + '|' + c.title.slice(0, 40).toLowerCase() : '');
const exact = (a: LedgerEntry, b: Content): boolean => link(a) === link(b) && name(a) === name(b) && (a.says || '') === b.says;

/* a slip put right: a few letters, and the same years, volumes and pages */
function nearTitle(a: string, b: string): boolean {
  const numbers = (s: string): string => (s.match(/\d+/g) || []).join(' ');
  if (!a || !b || numbers(a) !== numbers(b)) return false;
  const most = Math.max(2, Math.floor(Math.max(a.length, b.length) * 0.15));
  if (Math.abs(a.length - b.length) > most) return false;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length] <= most;
}
/* is this the source the number was given to, perhaps with its title or its link put right? The same link or the
   same title says so; so does what it says, word for word, when that is wordy; and, where there are not two
   different links to tell them apart, a slip in the title of a source that says what it said. */
function sameSource(was: LedgerEntry, now: Content): boolean {
  if (link(was) && link(was) === link(now)) return true;
  if (name(now) && name(was) === name(now)) return true;
  if ((was.says || '') !== now.says) return false;
  return now.long || (!(link(was) && link(now)) && nearTitle(name(was), name(now)));
}

const entryOf = (n: number, c: Content): LedgerEntry => ({ n, title: c.title, url: c.url, ...(c.says ? { says: c.says } : {}) });
const list = (ns: number[]): string => (ns.length === 1 ? `source ${ns[0]}` : `sources ${ns.join(', ')}`);

/* a record the ledger held when the build began; `current`: what its identity named last */
interface Rec extends LedgerEntry { id: string; current: boolean }

export class Ledger {
  /** there was no ledger when the build began */
  readonly fresh: boolean;
  private readonly path: string;
  private readonly was: Record<string, LedgerIdentity>;
  private readonly now: Record<string, LedgerIdentity>;
  private readonly gone: number[];
  private highest: number;
  private highestJourney: number;
  /* the research records of `was`, by the file of their identity, and by merge key */
  private readonly inFile = new Map<string, Rec[]>();
  private readonly known = new Map<string, number>();
  private readonly journeyRecs: Rec[] = [];
  /* this build: the merge keys met, the numbers that have a source, the numbers given, how often an id was met */
  private readonly met = new Map<string, number>();
  private readonly present = new Set<number>();
  private readonly given: number[] = [];
  private readonly count = new Map<string, number>();
  private readonly reused: string[] = [];
  private broken = false;

  /** Reads the ledger of a workspace, or starts one. A ledger that cannot be read stops the build: numbering
      again from nothing would move the numbers that the site's writing cites. */
  constructor(path: string) {
    this.path = path;
    this.fresh = !fs.existsSync(path);
    let f: LedgerFile = { v: 1, highest: 0, highestJourney: SITE_BASE, gone: [], sources: {} };
    if (!this.fresh) {
      const refuse = (why: string): never => { throw new Error(`${path} ${why}. Put back the last good copy (version control, a backup). Do not delete it: a build without it numbers the sources anew, and everything on the site that cites one by number would point elsewhere.`); };
      try { f = JSON.parse(fs.readFileSync(path, 'utf8')) as LedgerFile; } catch { refuse('is not valid JSON'); }
      const number = (e: LedgerEntry | undefined): boolean => !!e && Number.isInteger(e.n) && e.n > 0 && typeof e.title === 'string' && typeof e.url === 'string';
      if (!f || f.v !== 1 || !Number.isInteger(f.highest) || !f.sources || typeof f.sources !== 'object' || !Object.values(f.sources).every((e) => number(e) && (e.before || []).every(number))) refuse('is not a ledger of source numbers this build can read');
    }
    this.was = f.sources;
    this.now = { ...f.sources };
    this.gone = f.gone || [];
    this.highest = f.highest;
    this.highestJourney = Math.max(SITE_BASE, f.highestJourney || 0);
    const recs: Rec[] = [];
    for (const [id, e] of Object.entries(this.was)) { recs.push({ ...e, id, current: true }); for (const b of e.before || []) recs.push({ ...b, id, current: false }); }
    recs.sort((a, b) => Number(b.current) - Number(a.current) || a.n - b.n);
    for (const r of recs) {
      /* (a hand may raise `highest` above every record; it is never lower than one) */
      if (r.n > SITE_BASE) { this.highestJourney = Math.max(this.highestJourney, r.n); this.journeyRecs.push(r); continue; }
      this.highest = Math.max(this.highest, r.n);
      if (r.id.startsWith(BASE + ':')) continue; /* the first tree's sources are never merged with the research's */
      const file = r.id.slice(0, r.id.indexOf(':'));
      this.inFile.set(file, [...(this.inFile.get(file) || []), r]);
      const key = mergeKey(r);
      if (key && !this.known.has(key)) this.known.set(key, r.n);
    }
  }

  private identity(file: string, key: string): string {
    const id = `${file}:${key}`, times = (this.count.get(id) || 0) + 1;
    this.count.set(id, times);
    return times === 1 ? id : `${id}#${times}`; /* a key written twice in one file */
  }

  private set(id: string, n: number, c: Content): void {
    const old = this.now[id];
    const before = [...(old?.before || []), ...(old && old.n !== n ? [entryOf(old.n, { title: old.title, url: old.url, says: old.says || '', long: false })] : [])].filter((b) => b.n !== n);
    this.now[id] = { ...entryOf(n, c), ...(before.length ? { before } : {}) };
    this.present.add(n);
  }

  /** The first tree's sources keep their positions. Throws when the list was reordered, or has grown into numbers
      that research sources already have. */
  baseline(sources: BaseSource[]): void {
    const stop = (why: string): never => { throw new Error(`research/_baseline/sources.json: ${why} The first tree's sources are numbered by their position: keep them where they are, add new sources to a research file, and correct wording with "sourcePatch" in research/_overrides.json.`); };
    const taken = new Set([...this.inFile.values()].flat().map((r) => r.n));
    const first = Object.entries(this.was).filter(([id]) => id.startsWith(BASE + ':'));
    for (let i = 1; i < sources.length; i++) {
      const s = sources[i];
      if (!s) continue;
      const id = `${BASE}:${i}`, c = content(s[0], s[2], s[1]), mine = this.was[id];
      if (taken.has(i)) stop(`entry ${i} is at a number a research source already has.`);
      if (!(mine && exact(mine, c)) && (first.some(([, e]) => e.n !== i && exact(e, c)) || (mine && !sameSource(mine, c)))) stop(`entry ${i} is not the source number ${i} was given to (entries moved, or one was replaced).`);
      this.set(id, i, c);
    }
    this.highest = Math.max(this.highest, sources.length - 1);
  }

  /** The number of every source a research file lists, in its order. */
  file(file: string, sources: FindingsSource[]): number[] {
    const entries = sources.map((s) => {
      const c = content(s.title, s.url, s.says);
      return { id: this.identity(file, s.key === undefined || s.key === null ? `~${c.url || c.title}` : String(s.key)), c, key: mergeKey(c), n: 0 };
    });
    /* who is who, among what this file listed before: the surest ties first, each record taken once, so that
       entries that were moved, swapped or given other keys take their numbers with them */
    type Entry = (typeof entries)[number];
    const records = this.inFile.get(file) || [], taken = new Set<Rec>();
    const ties: ((e: Entry, r: Rec) => boolean)[] = [
      (e, r) => r.id === e.id && exact(r, e.c),
      (e, r) => exact(r, e.c),
      (e, r) => r.id === e.id && !!e.key && mergeKey(r) === e.key,
      (e, r) => !!e.key && mergeKey(r) === e.key,
      (e, r) => r.id === e.id && r.current && sameSource(r, e.c),
    ];
    for (const tie of ties) {
      for (const e of entries) {
        if (e.n) continue;
        const r = records.find((x) => !taken.has(x) && tie(e, x));
        if (r) { taken.add(r); e.n = r.n; }
      }
    }
    for (const e of entries) {
      /* not listed here before: the number this link and title already have, else the next never used */
      if (!e.n) e.n = (e.key ? this.known.get(e.key) ?? this.met.get(e.key) : undefined) ?? 0;
      if (!e.n) {
        e.n = ++this.highest;
        if (e.n >= SITE_BASE) throw new Error(`research sources must be numbered below ${SITE_BASE}`);
        this.given.push(e.n);
        const old = this.was[e.id];
        if (old) this.reused.push(`${e.id} was source ${old.n} and now names a different source (neither its title nor its link is the same): numbered ${e.n}. Source ${old.n} keeps its number; give a new source a new key.`);
      }
      if (e.key && !this.met.has(e.key)) this.met.set(e.key, e.n);
      this.set(e.id, e.n, e.c);
    }
    return entries.map((e) => e.n);
  }

  /** The number of a source only the journeys file gives (above SITE_BASE). */
  journey(file: string, key: string, s: { title: string; url: string; says?: unknown }): number {
    const id = this.identity(file, key), c = content(s.title, s.url, s.says);
    const free = this.journeyRecs.filter((r) => !this.present.has(r.n));
    const match = (r: Rec): boolean => (c.url ? link(r) === link(c) : !r.url && name(r) === name(c));
    const found = free.find((r) => r.id === id && match(r)) ?? free.find(match) ?? free.find((r) => r.id === id && r.current && sameSource(r, c));
    const n = found ? found.n : ++this.highestJourney;
    if (!found) this.given.push(n);
    this.set(id, n, c);
    return n;
  }

  /** A research file could not be read. A first ledger is then not written: it would hold the numbers of a build
      that did not see every source. */
  unreadable(): void { this.broken = true; }

  private numbers(of: Record<string, LedgerIdentity>): number[] {
    return [...new Set(Object.values(of).flatMap((e) => [e.n, ...(e.before || []).map((b) => b.n)]))];
  }

  /* the numbers without a source; before the journeys are read, theirs stay as they were */
  private missing(journeys: boolean): number[] {
    return this.numbers(this.now).filter((n) => (n > SITE_BASE && !journeys ? this.gone.includes(n) : !this.present.has(n))).sort((a, b) => a - b);
  }

  /** Writes the ledger when it changed: one line for each source, in the order of the identities. */
  save(journeys: boolean): void {
    if (this.fresh && this.broken) return;
    const rows = Object.keys(this.now).sort().map((id) => `  ${JSON.stringify(id)}: ${JSON.stringify(this.now[id])}`);
    const text = `{\n "v": 1,\n "highest": ${this.highest},\n "highestJourney": ${this.highestJourney},\n "gone": ${JSON.stringify(this.missing(journeys))},\n "sources": {${rows.length ? `\n${rows.join(',\n')}\n ` : ''}}\n}\n`;
    if (fs.existsSync(this.path) && fs.readFileSync(this.path, 'utf8') === text) return;
    /* written whole or not at all */
    fs.writeFileSync(this.path + '.tmp', text);
    fs.renameSync(this.path + '.tmp', this.path);
  }

  /** What the build report says about the numbers: given, retired, back. Nothing when nothing changed. */
  lines(): string[] {
    if (this.fresh && this.broken) return [`source numbers: ${LEDGER_FILE} was NOT written, because a research file could not be read. Put that file right and build again.`];
    const out: string[] = [];
    if (this.fresh) out.push(`source numbers: there was no ${LEDGER_FILE}: numbered as a build without one numbers them, and written there (highest ${this.highest}). Keep that file with the research.`);
    else {
      for (const [what, ns] of [['source', this.given.filter((n) => n < SITE_BASE)], ['journey source', this.given.filter((n) => n > SITE_BASE)]] as const) {
        if (ns.length) out.push(`source numbers: ${ns.length === 1 ? `1 new ${what} numbered ${ns[0]}` : `${ns.length} new ${what}s numbered ${ns[0]} to ${ns[ns.length - 1]}`}`);
      }
    }
    out.push(...this.reused.map((r) => `source numbers: ${r}`));
    const missing = this.missing(true), retired = missing.filter((n) => !this.gone.includes(n)), back = this.gone.filter((n) => this.present.has(n));
    if (retired.length) out.push(`source numbers: ${list(retired)} ${retired.length === 1 ? 'is no longer in the research; its number is' : 'are no longer in the research; their numbers are'} kept free`);
    if (back.length) out.push(`source numbers: ${list(back)} ${back.length === 1 ? 'is in the research again, under the same number' : 'are in the research again, under the same numbers'}`);
    return out;
  }
}
