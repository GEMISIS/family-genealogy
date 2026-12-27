// An invented family of any size, written as a workspace (tools/lib/workspace.ts) that tools/build.ts and the local
// server load as they load sample/. For trying the site with a large record. Nothing in it is real.
//
//   npx tsx scripts/invent-tree.ts [--people 20000] [--seed 1] [--out <dir>]
//   (--people 100 to 50000; --out: outside the repository or git-ignored, default <temp>/fh-invented-<people>-<seed>)
//
// The same --people and --seed give the same bytes. Then: npx tsx tools/rebuild.ts <dir>, and
// FH_WORKSPACE=<dir> FH_DEV_ADMIN_IS=root-father FH_DEV_INVITE_FOR=root-grandmother npm run dev
//
// The family: two children at the root; their direct ancestors up to 15 generations (far back shared between lines
// of descent); brothers and sisters of the ancestors and their descendants, who are most of the record; second
// marriages, cousin marriages, adoptions, possible parents ("leads"), namesakes, people without dates, and one branch
// that died out. What the research files cannot say (that a marriage ended, that a child was adopted) is in
// timeline text and in research/_supplements/structured.json.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import sharp from 'sharp';
import { arg, REPO } from '../tools/lib/workspace.ts';
import { FEMALE, MALE, SURNAMES, TOWN_ENDS, TOWN_STARTS } from './lib/invent-names.ts';

export const MIN_PEOPLE = 100;
export const MAX_PEOPLE = 50_000;
/** left in a folder this script wrote: only such a folder (or an empty one) is written over */
const MARKER = '.invented-tree';
const NOW = 2025;

type Sex = 'M' | 'F';
interface Region { cc: string; text: string; towns: string[] }
interface Place { region: Region; town: string }
interface Source { key: string; title: string; kind: string; url: string; says: string }
interface Line { id: string; label: string; side: 'p' | 'm'; sources: Source[] }
interface Marriage { other: Person; year: number; place: Place }
interface Event { date: string; text: string; src: Source[] }
export interface Person {
  n: number;
  /** set for the few whose id is fixed; every other id is made from the name when all names are settled */
  id: string;
  sex: Sex;
  given: string;
  surname: string;
  birth: number;
  death: number | null;
  /** no dates and no places are written for this person */
  undated: boolean;
  place: Place;
  homes: { year: number; place: Place }[];
  parents: Person[];
  spouses: Marriage[];
  children: Person[];
  line: Line;
  /** generations above the root's grandparents; -1 the root's parents, -2 the root's children; null off the line */
  up: number | null;
  status: 'confirmed' | 'probable' | 'lead' | 'rejected';
  aka: string[];
  timeline: Event[];
  src: Source[];
  altParents: Person[];
  evidence: string;
  /** died young, or set apart for one of the cases: given no further marriage */
  closed: boolean;
}
export interface Journey { year: number; from: Place; to: Place; people: Person[] }
export interface Report {
  people: number;
  direct: number;
  generations: number;
  sources: number;
  media: number;
  journeys: number;
  service: number;
  /** how often each hard case was made */
  cases: Record<string, number>;
}

/* ---------- a seeded generator (mulberry32): the same seed, the same family ---------- */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (from: number, to: number): number => from + Math.floor(next() * (to - from + 1)),
    chance: (p: number): boolean => next() < p,
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}

/* ---------- the gazetteer: real countries and regions (the words tools/places.ts reads), invented towns ---------- */
const REGIONS: [cc: string, text: string][] = [
  ['US', 'Ohio'], ['US', 'Pennsylvania'], ['US', 'New York'], ['US', 'Virginia'], ['US', 'Massachusetts'], ['US', 'Kentucky'], ['US', 'Indiana'], ['US', 'Illinois'],
  ['US', 'Iowa'], ['US', 'Wisconsin'], ['US', 'Kansas'], ['US', 'California'], ['US', 'Vermont'], ['US', 'Tennessee'],
  ['GB', 'Yorkshire, England'], ['GB', 'Devon, England'], ['GB', 'Norfolk, England'], ['GB', 'Lancashire, England'], ['GB', 'Fife, Scotland'], ['GB', 'Perthshire, Scotland'], ['GB', 'Glamorgan, Wales'],
  ['IE', 'County Cork, Ireland'], ['DE', 'Bavaria, Germany'], ['DE', 'Hesse, Germany'], ['DE', 'Saxony, Germany'], ['NL', 'Friesland, Netherlands'],
  ['CH', 'Bern, Switzerland'], ['FR', 'Brittany, France'], ['FR', 'Normandy, France'], ['CA', 'Ontario, Canada'], ['CA', 'Nova Scotia, Canada'], ['SE', 'Sweden'], ['NO', 'Norway'],
];
const written = (p: Place): string => `${p.town}, ${p.region.text}`;

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/* ====================================================================================== the family */
function family(total: number, seed: number) {
  const R = rng(seed);
  const starts = [...TOWN_STARTS];
  const regions: Region[] = REGIONS.map(([cc, text]) => {
    const towns = new Set<string>();
    while (towns.size < 12) towns.add(R.pick(starts) + R.pick(TOWN_ENDS));
    return { cc, text, towns: [...towns] };
  });
  const american = regions.filter((r) => r.cc === 'US'), old = regions.filter((r) => r.cc !== 'US');
  const town = (region: Region): Place => ({ region, town: R.pick(region.towns) });

  const lines: Line[] = (['paternal-east', 'paternal-west', 'maternal-east', 'maternal-west', 'far-side'] as const).map((id, i) => ({ id, label: id, side: i === 2 || i === 3 ? 'm' : 'p', sources: [] }));
  const extinct = lines[4]!;
  const people: Person[] = [];
  const journeys: Journey[] = [];
  const cases: Record<string, number> = {};
  const did = (what: string): void => { cases[what] = (cases[what] ?? 0) + 1; };
  const full = (): boolean => people.length >= total;
  const room = (n: number): boolean => people.length + n <= total;

  const source = (line: Line, kind: string, title: string, says: string): Source => {
    const n = line.sources.length + 1;
    const s = { key: `S${n}`, title: `${title} (invented, ${line.id} ${n})`, kind, url: `https://records.example/${kind}/${line.id}-${n}`, says };
    line.sources.push(s);
    return s;
  };

  function add(sex: Sex, surname: string, birth: number, place: Place, line: Line, extra: Partial<Person> = {}): Person {
    const p: Person = {
      n: people.length, id: '', sex, given: R.pick(sex === 'M' ? MALE : FEMALE), surname, birth, death: null, undated: false, place, homes: [], parents: [], spouses: [], children: [],
      line, up: null, status: R.chance(0.1) ? 'probable' : 'confirmed', aka: [], timeline: [], src: [], altParents: [], evidence: '', closed: false, ...extra,
    };
    people.push(p);
    return p;
  }
  const childOf = (child: Person, parents: Person[]): void => {
    child.parents = [...parents].sort((a, b) => (a.sex === b.sex ? 0 : a.sex === 'M' ? -1 : 1));
    for (const p of parents) p.children.push(child);
  };
  /** a child of this couple, born in `year`; the surname is the father's */
  function born(a: Person, b: Person, year: number, place: Place, extra: Partial<Person> = {}): Person {
    const [f, m] = a.sex === 'M' ? [a, b] : [b, a];
    const sex: Sex = R.chance(0.5) ? 'M' : 'F';
    const c = add(sex, f.surname, year, place, f.line, extra);
    /* named for a grandparent now and then: the namesakes every family has */
    const elder = [...f.parents, ...m.parents].find((g) => g.sex === sex);
    if (elder && R.chance(0.12)) c.given = elder.given;
    childOf(c, [f, m]);
    return c;
  }
  function marry(a: Person, b: Person, year: number, place: Place): void {
    a.spouses.push({ other: b, year, place });
    b.spouses.push({ other: a, year, place });
  }
  const married = (p: Person): boolean => p.spouses.length > 0;
  const areSiblings = (a: Person, b: Person): boolean => a.parents.some((x) => b.parents.includes(x));

  /** where a couple of a given home lives after `year`: mostly where they were; sometimes across the sea */
  function move(from: Place, year: number): Place {
    if (from.region.cc !== 'US' && year > 1640 && year < 1925 && R.chance(0.09)) return town(R.pick(american));
    if (R.chance(0.1)) return town(from.region.cc === 'US' ? R.pick(american) : R.pick(old));
    return R.chance(0.3) ? town(from.region) : from;
  }
  function record(from: Place, to: Place, year: number, travellers: Person[]): void {
    if (from.region !== to.region) journeys.push({ year, from, to, people: travellers });
  }

  /* ---- the root and the direct line ---- */
  const depth = total < 200 ? 3 : Math.max(4, Math.min(12, Math.floor(Math.log2(total)) - 2));
  const cap = Math.max(2, Math.round((total * 0.07) / (8 * depth)));
  const homes = [town(R.pick(american)), town(R.pick(american)), town(R.pick(american)), town(R.pick(american))];
  const hearth = town(regions[0]!);

  const fatherName = R.pick(SURNAMES), motherName = R.pick(SURNAMES);
  const rootFather = add('M', fatherName, 1981, homes[0]!, lines[0]!, { id: 'root-father', up: -1, status: 'confirmed' });
  const rootMother = add('F', motherName, 1983, homes[2]!, lines[2]!, { id: 'root-mother', up: -1, status: 'confirmed' });
  marry(rootFather, rootMother, 2011, hearth);
  const root = [2014, 2017].map((year, i) => born(rootFather, rootMother, year, hearth, { id: `root-child-${i + 1}`, up: -2, status: 'confirmed', closed: true }));
  const grand: Person[] = [
    add('M', fatherName, 1950, homes[0]!, lines[0]!, { id: 'root-grandfather', up: 0 }),
    add('F', R.pick(SURNAMES), 1952, homes[1]!, lines[1]!, { id: 'root-grandmother', up: 0 }),
    add('M', motherName, 1949, homes[2]!, lines[2]!, { up: 0 }),
    add('F', R.pick(SURNAMES), 1953, homes[3]!, lines[3]!, { up: 0 }),
  ];
  marry(grand[0]!, grand[1]!, 1975, homes[0]!);
  marry(grand[2]!, grand[3]!, 1976, homes[2]!);
  childOf(rootFather, [grand[0]!, grand[1]!]);
  childOf(rootMother, [grand[2]!, grand[3]!]);

  /** the ancestor couples of every line, with the level of their children */
  const couples: { f: Person; m: Person; level: number; line: Line }[] = [{ f: grand[0]!, m: grand[1]!, level: -1, line: lines[0]! }, { f: grand[2]!, m: grand[3]!, level: -1, line: lines[2]! }];
  grand.forEach((g, i) => {
    const line = lines[i]!;
    let level: Person[] = [g], home = homes[i]!;
    for (let k = 1; k <= depth; k++) {
      const count = Math.min(level.length, cap);
      /* further back the family was still across the sea */
      if (k === Math.max(2, depth - 6)) home = town(R.pick(old));
      const year = (): number => Math.round(1951 - 29.5 * k) + R.int(-4, 4);
      const made = Array.from({ length: count }, (_, j) => {
        const child = level[j]!;
        const where = R.chance(0.75) ? town(home.region) : move(home, year());
        const f = add('M', child.surname, year(), where, line, { up: k });
        const m = add('F', R.pick(SURNAMES), year(), R.chance(0.6) ? where : town(where.region), line, { up: k });
        marry(f, m, Math.max(f.birth, m.birth) + R.int(19, 24), where);
        couples.push({ f, m, level: k - 1, line });
        return { f, m };
      });
      /* every person of this level gets parents; with fewer couples than people the far ancestors are shared, and no
         two who married are given the same parents */
      const half = level.length / 2;
      const offset = count > half ? half : R.int(1, Math.max(1, count - 1));
      level.forEach((child, j) => {
        const at = level.length <= count ? j : j < half ? j % count : (j - half + offset) % count;
        childOf(child, [made[at]!.f, made[at]!.m]);
        if (made[at]!.f.children.length > 1) did('shared ancestors');
      });
      level = made.flatMap((x) => [x.f, x.m]);
    }
  });
  const direct = people.length;
  /* surnames come down from the fathers, the furthest back first */
  for (const p of [...people].sort((a, b) => b.up! - a.up!)) if (p.parents.length) p.surname = p.parents[0]!.surname;

  /* ---- brothers and sisters of the ancestors: the trunks the cousins grow from ---- */
  const pool: Person[] = [];
  const openTo = (p: Person): void => { if (!p.closed && p.birth <= NOW - 24) pool.push(p); };
  function sibling(c: { f: Person; m: Person; level: number }, extra: Partial<Person> = {}): Person {
    const near = c.f.children[0]!;
    /* born while both parents lived, and before either of them married again */
    const last = Math.min(NOW - 1, ...[c.f, c.m].flatMap((p) => [p.death ?? NOW, ...p.spouses.slice(1).map((m) => m.year - 1)]));
    const year = Math.min(last, Math.max(c.m.birth + 18, Math.min(c.m.birth + 44, near.birth + R.int(-7, 7))));
    const s = born(c.f, c.m, year, town(near.place.region), extra);
    did('sibling of an ancestor');
    if (s.birth < 1900 && R.chance(0.08)) { s.death = s.birth + R.int(0, 9); s.closed = true; }
    openTo(s);
    return s;
  }

  /* ---- leads: possible parents, never proven; some with ancestors reached only through them ---- */
  function lead(child: Person, further: number): void {
    const father = add('M', child.surname, child.birth - R.int(24, 36), town(child.place.region), child.line, { status: 'lead', evidence: 'Same surname in the same township, a generation older: nothing more.' });
    childOf(father, []);
    child.parents = [...child.parents, father];
    father.children.push(child);
    did('lead');
    let at = father;
    for (let i = 0; i < further && !full(); i++) {
      const elder = add('M', at.surname, at.birth - R.int(24, 36), town(at.place.region), at.line, { status: i ? 'probable' : 'lead' });
      childOf(at, [elder]);
      at = elder;
      did('ancestor behind a lead');
    }
  }
  const founders = people.filter((p) => p.up !== null && p.up > 0 && !p.parents.length && p.sex === 'M');
  const leads = Math.max(2, Math.round(total * 0.004));
  for (let i = 0; i < leads && founders.length && room(4); i++) {
    lead(founders.splice(R.int(0, founders.length - 1), 1)[0]!, i % 2 ? 0 : R.int(1, 2));
  }

  /* ---- the set cases, made once on purpose so that the smallest family has them too ---- */
  const divorceNote = (a: Person, b: Person, year: number): void => {
    a.timeline.push({ date: String(year), text: `Divorced from ${b.given} ${b.surname}`, src: [] });
    did('marriage ended by divorce');
  };
  /** another marriage: after a death (the first spouse dies) or a divorce; children of it are half-siblings */
  function remarry(p: Person, divorce: boolean, children: number): Person | null {
    const first = p.spouses[0];
    if (!first || p.spouses.length > 1 || first.other.spouses.length > 1) return null;
    const kids = p.children.filter((c) => first.other.children.includes(c));
    let ended = Math.max(first.year + 2, ...kids.map((c) => c.birth)) + R.int(1, 3);
    if (!divorce && first.other.death !== null) ended = first.other.death;
    const year = ended + R.int(1, 4);
    if (year > NOW - 2 || (p.death !== null && year >= p.death) || full()) return null;
    const sex: Sex = p.sex === 'M' ? 'F' : 'M';
    const next = add(sex, R.pick(SURNAMES), p.birth + R.int(-5, 8), town(first.place.region.cc === 'US' ? R.pick(american) : first.place.region), p.line, { closed: true });
    if (divorce) divorceNote(p, first.other, ended);
    else { first.other.death = ended; did('marriage ended by death'); }
    marry(p, next, year, first.place);
    did('second marriage');
    did('step-parent');
    const mother = sex === 'F' ? next : p;
    for (let i = 0; i < children && !full(); i++) {
      const y = year + 1 + i * 2;
      if (y > NOW - 1 || y > mother.birth + 45 || (p.death !== null && y > p.death)) break;
      openTo(born(p, next, y, first.place));
      did('half-sibling');
    }
    return next;
  }

  const byLevel = (k: number) => couples.filter((c) => c.level === k);
  /* a grandmother's parent and a grandparent marry again: step-grandparents of the people at the root */
  remarry(grand[2]!, true, 2);
  const widowed = byLevel(1)[0];
  if (widowed) remarry(widowed.f.sex === 'M' ? widowed.f : widowed.m, false, 2);

  /* a marriage of first cousins: the children of two brothers or sisters of an ancestor */
  if (room(10)) {
    const c = byLevel(1)[1] ?? byLevel(1)[0]!;
    const pair = [sibling(c), sibling(c)];
    const kids = pair.map((s, i) => {
      s.closed = true;
      const spouse = add(s.sex === 'M' ? 'F' : 'M', R.pick(SURNAMES), s.birth + R.int(-3, 3), town(s.place.region), s.line, { closed: true });
      const year = Math.max(s.birth, spouse.birth) + 22;
      marry(s, spouse, year, s.place);
      const child = born(s, spouse, year + 2, s.place, { closed: true });
      child.sex = i ? 'F' : 'M';
      child.given = R.pick(child.sex === 'M' ? MALE : FEMALE);
      return child;
    });
    const [a, b] = kids as [Person, Person];
    const year = Math.max(a.birth, b.birth) + 21;
    marry(a, b, year, a.place);
    openTo(born(a, b, Math.min(NOW - 1, year + 2), a.place));
    did('cousin marriage');
  }

  /* an adoption: the parents on record are the adoptive ones */
  function adopt(c: Person): void {
    const [f, m] = c.parents;
    if (!f || !m) return;
    c.timeline.push({ date: String(c.birth + 2), text: `Adopted by ${f.given} ${f.surname} and ${m.given} ${m.surname}`, src: [] });
    did('adoption');
  }
  adopt(sibling(byLevel(0)[0]!));

  /* ---- a branch nobody living belongs to: a brother of a far ancestor, and everyone after him ---- */
  {
    const top = byLevel(depth - 1).find((c) => c.line === lines[0]) ?? couples[couples.length - 1]!;
    const start = sibling(top, { closed: true, line: extinct });
    start.line = extinct;
    start.death = null;
    const latest = Math.max(start.birth + 32, Math.min(1880, start.birth + 260));
    const own = [start];
    const want = Math.max(6, Math.round(total * 0.03));
    let made = 1;
    for (let i = 0; i < own.length && made < want && room(3); i++) {
      const p = own[i]!;
      const spouse = add(p.sex === 'M' ? 'F' : 'M', R.pick(SURNAMES), p.birth + R.int(-4, 4), town(p.place.region), extinct, { closed: true });
      const year = Math.max(p.birth, spouse.birth) + R.int(20, 26);
      marry(p, spouse, year, p.place);
      made++;
      for (let k = 0; k < R.int(2, 4) && made < want && !full(); k++) {
        const y = year + 1 + k * 2;
        if (y > latest) break;
        const child = born(p, spouse, y, p.place, { closed: true });
        child.line = extinct;
        own.push(child);
        made++;
      }
    }
    did('branch with nobody living');
  }

  /* one or two siblings beside every ancestor couple, as far as a fifth of the record allows */
  const shuffled = <T>(list: T[]): T[] => { for (let i = list.length - 1; i > 0; i--) { const j = R.int(0, i); [list[i], list[j]] = [list[j]!, list[i]!]; } return list; };
  const siblingsUpTo = Math.min(total, people.length + Math.round(total * 0.14));
  for (let round = 0; round < 3; round++) {
    for (const c of shuffled([...couples])) if (people.length < siblingsUpTo) sibling(c);
  }

  /* ---- the cousins: collateral relatives marry and have children until the record is the size asked for ---- */
  /** single people of the other sex who share a grandparent with p, and are not p's own brothers and sisters */
  function cousinFor(p: Person): Person | null {
    for (const parent of p.parents) for (const g of parent.parents) for (const aunt of g.children) {
      if (aunt === parent) continue;
      const c = aunt.children.find((x) => x.sex !== p.sex && !x.closed && !married(x) && Math.abs(x.birth - p.birth) < 9 && !areSiblings(p, x));
      if (c) return c;
    }
    return null;
  }
  function expand(p: Person): void {
    if (p.closed || married(p) || full()) return;
    const cousin = R.chance(0.03) ? cousinFor(p) : null;
    const theirs = cousin ? cousin.birth : Math.min(NOW - 22, p.birth + R.int(-5, 5));
    const year = Math.max(p.birth, theirs) + R.int(19, 29);
    if (year > NOW - 1 || (p.death !== null && year >= p.death) || (cousin && cousin.death !== null && year >= cousin.death)) return;
    const spouse = cousin ?? add(p.sex === 'M' ? 'F' : 'M', R.pick(SURNAMES), theirs, town(p.place.region), p.line, { closed: true });
    if (cousin) did('cousin marriage');
    const home = move(p.place, year);
    marry(p, spouse, year, p.place);
    const mother = p.sex === 'F' ? p : spouse;
    const count = year < 1950 ? R.int(1, 7) : R.int(1, 4);
    const kids: Person[] = [];
    let at = year + 1;
    for (let i = 0; i < count && !full(); i++, at += R.int(1, 4)) {
      if (at > NOW - 1 || at > mother.birth + 45 || (p.death !== null && at > p.death)) break;
      const c = born(p, spouse, at, i === 0 ? p.place : home);
      if (c.birth < 1900 && R.chance(0.09)) { c.death = c.birth + R.int(0, 12); c.closed = true; }
      if (R.chance(0.006)) adopt(c);
      kids.push(c);
      openTo(c);
    }
    if (home !== p.place) {
      const moved = Math.min(NOW - 1, year + R.int(2, 8));
      p.homes.push({ year: moved, place: home });
      spouse.homes.push({ year: moved, place: home });
      record(p.place, home, moved, [p, spouse, ...kids.filter((c) => c.birth <= moved)]);
    }
    if (R.chance(0.11)) remarry(p, p.birth > 1900 && R.chance(0.6), R.int(0, 3));
  }
  while (!full()) {
    if (!pool.length) { sibling(R.pick(couples)); continue; }
    const at = R.int(0, pool.length - 1);
    const p = pool[at]!;
    pool[at] = pool[pool.length - 1]!;
    pool.pop();
    expand(p);
  }

  /* ---- who has died ---- */
  for (const p of people) {
    const after = Math.max(p.birth, ...p.children.map((c) => c.birth), ...p.spouses.map((m) => m.year));
    if (p.id.startsWith('root-')) continue; /* the people at the root, their parents and two grandparents are living */
    if (p.death === null) {
      const age = R.int(38, 93);
      if (p.birth < 1931 || p.line === extinct || p.birth + age < NOW - 8) p.death = Math.max(after + (p.birth < 1931 ? R.int(1, 20) : 1), p.birth + age);
      if (p.death !== null && p.death > NOW) p.death = p.birth < 1931 ? Math.min(NOW, Math.max(after, p.birth + 90)) : null;
    }
    /* (a child is born while the parents live) */
    if (p.death !== null && p.death < after) p.death = after;
  }

  /* ---- namesakes made on purpose: the same full name, some born the same year ---- */
  const ordinary = people.filter((p) => !p.id && p.up === null && p.status !== 'lead');
  for (let i = 0; i < Math.max(3, Math.round(total * 0.004)) && ordinary.length > 1; i++) {
    /* every other pair is to share its birth year: look a few times for two who already do, so that the case
       is there whatever the seed and the names (a test asks for it) */
    let a = R.pick(ordinary), same = i % 2 ? [] : ordinary.filter((b) => b !== a && b.sex === a.sex && b.birth === a.birth);
    for (let tries = 0; !(i % 2) && !same.length && tries < 50; tries++) { a = R.pick(ordinary); same = ordinary.filter((b) => b !== a && b.sex === a.sex && b.birth === a.birth); }
    const near = same.length ? same : ordinary.filter((b) => b !== a && b.sex === a.sex && Math.abs(b.birth - a.birth) <= (i % 2 ? 40 : 1));
    if (!near.length) continue;
    const b = R.pick(near);
    b.given = a.given;
    b.surname = a.surname;
    did('namesake');
    if (b.birth !== a.birth && Math.abs(b.birth - a.birth) <= 1 && b.parents.length === 0 && !b.children.length) b.birth = a.birth;
    if (b.birth === a.birth) did('namesakes born the same year');
  }
  /* other names: a married name, or another spelling */
  const respell = (s: string): string => (/y/.test(s) ? s.replace('y', 'i') : /([lnrst])(?!\1)/.test(s) ? s.replace(/([lnrst])/, '$1$1') : `${s}e`);
  for (const p of people) {
    if (p.sex === 'F' && p.spouses.length && R.chance(0.55)) { p.aka.push(`${p.given} ${p.spouses[0]!.other.surname}`); did('married name'); }
    if (R.chance(0.04)) { p.aka.push(`${p.given} ${respell(p.surname)}`); did('other spelling'); }
  }
  /* no dates at all, for some of the dead */
  const dim = people.filter((p) => !p.id && p.death !== null && (p.up === null || p.up > 2));
  for (let i = 0; i < Math.max(3, Math.round(total * 0.025)) && dim.length; i++) {
    const p = dim.splice(R.int(0, dim.length - 1), 1)[0]!;
    p.undated = true;
    did('no dates');
  }
  /* a rival parentage kept beside the accepted one, and a claim looked at and turned down */
  const rejected: { claim: string; why: string; line: Line }[] = [];
  {
    const settled = people.filter((p) => p.up !== null && p.up >= 2 && p.parents.length === 2 && !p.undated);
    for (let i = 0; i < Math.max(1, Math.round(total * 0.001)) && settled.length && total > 100; i++) {
      const child = R.pick(settled);
      const rival = people.find((p) => p.sex === 'M' && p.surname === child.surname && p.birth >= child.birth - 45 && p.birth <= child.birth - 22 && !child.parents.includes(p) && p.up === null);
      if (rival) { child.altParents.push(rival); did('rival parents'); }
    }
    for (const line of lines.slice(0, 4)) {
      const p = people.find((x) => x.line === line && x.up === depth && x.sex === 'M');
      if (p) { rejected.push({ claim: `${p.given} ${p.surname} came over with a land grant of 1500.`, why: 'The grant is of another man, who left no children.', line }); did('rejected claim'); }
    }
  }

  lines.forEach((l, i) => { const g = grand[i]; l.label = i < 4 ? `${g!.surname} line` : `Old ${people.find((p) => p.line === extinct)!.surname} line`; });
  return { R, people, direct, depth, lines, root, rootFather, rootMother, grand, journeys, cases, rejected, source, regions };
}

type Family = ReturnType<typeof family>;

/* ====================================================================================== what is written of it */
function ids(people: Person[]): void {
  const taken = new Set(people.map((p) => p.id).filter(Boolean));
  const next = new Map<string, number>();
  for (const p of people) {
    if (p.id) continue;
    const stem = slug(`${p.given}-${p.surname}${p.undated ? '' : `-${p.birth}`}`);
    let n = next.get(stem) ?? 1, id = n === 1 ? stem : `${stem}-${n}`;
    while (taken.has(id)) id = `${stem}-${++n}`;
    next.set(stem, n + 1);
    taken.add(id);
    p.id = id;
  }
}

const living = (p: Person): boolean => p.death === null && p.birth >= 1920;
const minor = (p: Person): boolean => living(p) && p.birth >= NOW - 16;
const nameOf = (p: Person): string => `${p.given} ${p.surname}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** sources, a life in a few lines, and homes: several sources for a direct ancestor, few for anyone else */
function lives(f: Family): void {
  const { R, people, source } = f;
  /* one census or parish return serves a whole household */
  const households = new Map<string, Source>();
  const household = (p: Person, year: number): Source => {
    const key = `${p.line.id}:${(p.parents[0] ?? p).n}:${year}`;
    let s = households.get(key);
    if (!s) households.set(key, (s = source(p.line, 'census', `Household return of ${year}, ${p.place.town}`, `The household of ${nameOf(p.parents[0] ?? p)}.`)));
    return s;
  };
  const when = (year: number): string => (R.chance(0.6) ? `${R.int(1, 28)} ${R.pick(MONTHS)} ${year}` : R.chance(0.15) ? `c. ${year}` : String(year));
  for (const p of people) {
    if (minor(p)) continue;
    const direct = p.up !== null;
    const at = (year: number): number => Math.floor(year / 10) * 10;
    let birthSrc: Source[] = [], endSrc: Source[] = [];
    if (direct) {
      birthSrc = [source(p.line, 'vital', `Birth register, ${p.place.town}`, `The birth of ${nameOf(p)}, ${p.birth}.`), household(p, at(p.birth) + 10)];
      p.src.push(...birthSrc);
      if (p.death !== null) {
        endSrc = [source(p.line, R.chance(0.5) ? 'headstone' : 'obituary', `Burial of ${nameOf(p)}`, `Names ${nameOf(p)}, who died in ${p.death}.`)];
        p.src.push(...endSrc);
      }
      if (R.chance(0.4)) p.src.push(source(p.line, 'probate', `Will of ${nameOf(p)}`, 'Names the children.'));
    } else if (R.chance(0.6)) {
      birthSrc = [household(p, at(p.birth) + 10)];
      p.src.push(...birthSrc);
      if (p.death !== null && R.chance(0.2)) p.src.push(source(p.line, 'headstone', `Headstone of ${nameOf(p)}`, `${p.birth}–${p.death}.`));
    }
    if (!p.undated) {
      p.timeline.push({ date: String(p.birth), text: `Born at ${p.place.town}`, src: birthSrc.slice(0, 1) });
      for (const m of p.spouses) p.timeline.push({ date: String(m.year), text: `Married ${nameOf(m.other)}`, src: direct ? [household(p, at(m.year) + 10)] : [] });
      if (p.death !== null) p.timeline.push({ date: String(p.death), text: `Died${p.homes.length ? ` at ${p.homes[p.homes.length - 1]!.place.town}` : ''}`, src: endSrc });
    }
  }
}

function findings(f: Family, p: Person): Record<string, unknown> {
  const { R } = f;
  const out: Record<string, unknown> = { id: p.id, name: nameOf(p), sex: p.sex, status: p.status };
  const home = p.homes.length ? p.homes[p.homes.length - 1]!.place : p.place;
  if (!p.undated) {
    out.birth = { date: R.chance(0.5) ? `${R.int(1, 28)} ${R.pick(MONTHS)} ${p.birth}` : String(p.birth), place: written(p.place) };
    if (p.death !== null) {
      out.death = { date: String(p.death), place: written(home) };
      if (p.up !== null || R.chance(0.35)) out.burial = { place: `${home.town} Cemetery, ${written(home)}`, url: '' };
    }
  }
  if (p.parents.length) out.parents = p.parents.map((x) => x.id);
  if (p.spouses.length) out.spouses = p.spouses.map((m) => ({ id: m.other.id, married: p.undated ? '' : `${m.year}, ${written(m.place)}` }));
  if (p.aka.length) out.aka = p.aka;
  if (p.evidence) out.evidence = p.evidence;
  if (p.up !== null) {
    out.summary = `${p.sex === 'M' ? 'He' : 'She'} lived at ${p.place.town}, an invented place.`;
    if (R.chance(0.4)) out.bio = `${nameOf(p)} is an invented person, made to fill a page.\n\nNothing here happened: the town of ${p.place.town} and everyone in it were made up.`;
  }
  if (p.timeline.length) out.timeline = p.timeline.map((t) => ({ date: t.date, text: t.text, src: t.src.map((s) => s.key) }));
  if (p.src.length) out.src = p.src.map((s) => s.key);
  return out;
}

/** homes over time, as the build reads them: "Town, Region (1900 census) → Town, Region (1911)" */
function livedOf(p: Person): string {
  if (p.undated || minor(p)) return '';
  const first = Math.ceil((p.birth + 12) / 10) * 10;
  const list = [{ year: Math.min(first, p.death ?? NOW), place: p.place }, ...p.homes];
  return list.map((h) => `${written(h.place)} (${h.year})`).join(' → ');
}

/* ---------- pictures: a handful of small made images, used by many entries ---------- */
const PICTURES = 6;
const AVATARS = 4;
const picture = (i: number): string => `inventedp${i}.jpg`;
const avatar = (i: number): string => `inventeda${i}.jpg`;
async function images(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const tint = (i: number) => ({ r: 90 + ((i * 47) % 140), g: 90 + ((i * 89) % 140), b: 90 + ((i * 31) % 140) });
  const make = async (file: string, width: number, height: number, i: number): Promise<void> => {
    const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><circle cx="${width / 2}" cy="${height * 0.42}" r="${height * 0.2}" fill="#eee"/><rect x="${width * 0.25}" y="${height * 0.68}" width="${width * 0.5}" height="${height * 0.32}" fill="#eee"/></svg>`;
    await sharp({ create: { width, height, channels: 3, background: tint(i) } }).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 70 }).toFile(join(dir, file));
  };
  for (let i = 0; i < PICTURES; i++) await make(picture(i), 240, 180, i);
  for (let i = 0; i < AVATARS; i++) await make(avatar(i), 96, 96, i + PICTURES);
}

interface Picture { id: string; file: string; w: number; h: number; people: string[]; kind: string; caption: string; year: string; credit: string; rights: string; avatarFor?: string; avatar?: string }
function media(f: Family, total: number): Picture[] {
  const { R, people } = f;
  const out: Picture[] = [];
  const faced = new Set<string>();
  const known = people.filter((p) => !p.undated);
  for (let i = 0; i < Math.round(total / 6); i++) {
    const p = R.pick(known);
    const family = [p, ...p.spouses.map((m) => m.other), ...p.children].slice(0, R.int(1, 4));
    const kind = family.length > 1 ? 'family' : R.pick(['portrait', 'portrait', 'headstone', 'document']);
    const year = String(Math.min(NOW, p.birth + R.int(5, 40)));
    const item: Picture = {
      id: `${p.line.id.split('-')[0]}--invented-${i + 1}`, file: `p/${picture(i % PICTURES)}`, w: 240, h: 180, people: family.map((x) => x.id), kind,
      caption: `${family.map(nameOf).join(', ')} (an invented picture)`, year: `c. ${year}`, credit: 'Invented', rights: 'public-domain',
    };
    if (kind === 'portrait' && !faced.has(p.id)) { faced.add(p.id); item.avatarFor = p.id; item.avatar = `p/${avatar(i % AVATARS)}`; }
    out.push(item);
  }
  return out;
}

/* ---------- journeys, service and places to see, work and milestones ---------- */
function journeysFile(f: Family, total: number): { file: unknown; count: number } {
  const { R, journeys } = f;
  const usable = journeys.filter((j) => j.people.every((p) => !p.undated && !minor(p)));
  const want = Math.min(usable.length, Math.max(3, Math.round(total / 60)));
  const chosen = Array.from({ length: want }, (_, i) => usable[Math.floor((i * usable.length) / want)]!);
  const sources = chosen.map((j, i) => ({ key: `J${i + 1}`, title: `Invented passage record ${i + 1}, ${j.year}`, url: `https://records.example/passage/${i + 1}`, kind: 'immigration', says: `Lists the ${j.people[0]!.surname} household.` }));
  const at = (p: Place) => (p.region.cc === 'US' ? written(p) : { place: written(p), cc: p.region.cc });
  return {
    count: want,
    file: {
      branch: '_supplements', sources,
      journeys: chosen.map((j, i) => {
        const abroad = j.from.region.cc !== j.to.region.cc;
        return {
          id: `invented-journey-${i + 1}`, title: `The ${j.people[0]!.surname} household moves to ${j.to.town}`, kind: abroad ? 'emigration' : 'migration', from: at(j.from), to: at(j.to),
          depart: String(j.year), arrive: String(j.year), means: abroad ? 'ship' : j.year < 1850 ? 'wagon' : j.year < 1930 ? 'rail' : 'road', ...(abroad && R.chance(0.5) ? { vessel: `The ${R.pick(TOWN_STARTS)}` } : {}),
          summary: `An invented journey from ${j.from.town} to ${j.to.town}.`, grade: R.chance(0.7) ? 'confirmed' : 'probable', evidence: 'Invented.',
          people: j.people.slice(0, 40).map((p, k) => ({ id: p.id, role: k ? 'traveller' : 'head of party', age: String(Math.max(0, j.year - p.birth)) })), src: [`J${i + 1}`],
        };
      }),
    },
  };
}

const WARS: [war: string, from: number, to: number][] = [['American Revolution', 1775, 1783], ['War of 1812', 1812, 1815], ['Civil War', 1861, 1865], ['World War I', 1917, 1918], ['World War II', 1941, 1945], ['Korean War', 1950, 1953], ['Vietnam War', 1964, 1975]];
function serviceFile(f: Family, total: number): { file: unknown; count: number } {
  const { R, people, root, grand } = f;
  const soldiers = WARS.flatMap(([war, from, to]) => people.filter((p) => p.sex === 'M' && !p.undated && !living(p) && p.birth >= from - 38 && p.birth <= from - 18 && (p.death ?? 0) >= from).map((p) => ({ p, war, from, to })));
  const want = Math.min(soldiers.length, Math.max(3, Math.round(total / 60)));
  const chosen = Array.from({ length: want }, (_, i) => soldiers[Math.floor((i * soldiers.length) / want)]!);
  const sources = chosen.map((s, i) => ({ key: `V${i + 1}`, title: `Invented muster roll ${i + 1}, ${s.war}`, url: `https://records.example/military/${i + 1}`, kind: 'military', says: `Names ${nameOf(s.p)}.` }));
  const places = Array.from({ length: Math.max(3, Math.min(60, Math.round(total / 300))) }, (_, i) => {
    const p = R.pick(people.filter((x) => x.up !== null && x.up > 1));
    const [townName, ...region] = written(p.place).split(', ');
    return {
      title: `The invented ${R.pick(['chapel', 'mill', 'memorial', 'meeting house', 'register room'])} at ${townName}`, institution: `${townName} Society`, town: townName, region: p.place.region.cc === 'US' ? region[0] : region.length > 1 ? region[0] : '',
      country: p.place.region.cc === 'US' ? 'United States' : region[region.length - 1], kind: R.pick(['building', 'monument', 'marker', 'manuscript']), relevance: R.pick(['names', 'context']), relates_to: [p.id],
      what: 'An invented place to visit.', url: `https://records.example/visit/${i + 1}`,
    };
  });
  return {
    count: want,
    file: {
      branch: '_supplements', sources, people: [], places_to_see: places,
      service: chosen.map((s, i) => ({
        person_id: s.p.id, war: s.war, side: s.war === 'Civil War' ? R.pick(['Union', 'Confederate']) : 'United States', branch_of_service: 'Army', unit: `${R.pick(TOWN_STARTS)} Company`, rank: R.pick(['Private', 'Corporal', 'Sergeant', 'Lieutenant']),
        from: String(s.from), to: String(Math.min(s.to, s.p.death ?? s.to)), identification: R.pick(['confirmed', 'confirmed', 'probable', 'lead']), ties: 'Invented.', src: [`V${i + 1}`],
      })),
      likeness_leads: [{ person_id: grand[0]!.id, description: 'A face in an invented group picture.', why_uncertain: 'Nobody is named.' }],
      service_checks: [{ person_id: root[0]!.parents[0]!.id, war: 'Vietnam War', result: 'nothing' }],
    },
  };
}

function structuredFile(f: Family): unknown {
  const { R, people } = f;
  const trades = ['Farmer', 'Thatcher', 'Carpenter', 'Teacher', 'Clerk', 'Blacksmith', 'Weaver', 'Joiner', 'Nurse', 'Surveyor', 'Printer', 'Grocer'];
  const occupations: unknown[] = [], milestones: unknown[] = [];
  for (const p of people) {
    if (p.undated || minor(p) || p.status === 'lead') continue;
    if (R.chance(p.up !== null ? 0.6 : 0.12)) occupations.push({ person: p.id, title: R.pick(trades), from: String(p.birth + 20), place: written(p.place) });
    for (const t of p.timeline) if (/^(Divorced|Adopted)/.test(t.text)) milestones.push({ person: p.id, kind: 'legal', title: t.text, date: t.date });
  }
  return { occupations, milestones };
}

function stories(f: Family, pictures: Picture[]): [file: string, story: unknown][] {
  const { lines, people, depth } = f;
  return lines.slice(0, 4).map((line, i) => {
    const mine = people.filter((p) => p.line === line && p.up !== null && p.up > 0 && p.src.length && !p.undated);
    const [a, b, c] = [mine[0]!, mine[Math.floor(mine.length / 2)]!, mine[mine.length - 1]!];
    const hero = pictures.find((m) => m.people.some((id) => mine.some((p) => p.id === id))) ?? pictures[i]!;
    const mention = (p: Person): string => `[[${p.id}|${nameOf(p)}]]`;
    return [`0${i + 1}-${line.id}.json`, {
      slug: `the-${line.id}-story`, order: i + 1, branch: line.id, side: line.side, kicker: line.label, title: `The road from ${c.place.town}`, dek: `${depth} generations of an invented family.`, hero: hero.id,
      people: [...new Set([a.id, b.id, c.id])],
      body: [
        { t: 'p', html: `${mention(c)} was born at ${c.place.town} in ${c.birth}.[^${c.src[0]!.key}]` },
        { t: 'h', text: 'The middle years' },
        { t: 'p', html: `Later came ${mention(b)}, of ${b.place.town}.`, src: b.src.slice(0, 2).map((s) => s.key) },
        { t: 'fig', media: hero.id, caption: 'An invented picture.' },
        { t: 'q', text: `We were always ${a.place.town} people.`, cite: `Said by nobody, ${a.birth + 40}[^${a.src[0]!.key}]` },
        { t: 'people', ids: [a.id, b.id, c.id] },
      ],
    }];
  });
}

/* "Where the trail stops" and "Help wanted", a little of each */
function walls(f: Family): unknown {
  const ends = f.people.filter((p) => p.up !== null && p.up >= 2 && p.parents.every((x) => x.status === 'lead') && !p.undated);
  return {
    list: 'invented', updated: '2026-01-15',
    walls: ends.filter((_, i) => i % Math.max(1, Math.floor(ends.length / 40)) === 0).map((p) => ({
      person_id: p.id, name: nameOf(p), known: 'Nothing found names the parents.', where_when: { place: written(p.place), from: String(p.birth), to: String(p.death ?? p.birth + 60), now: written(p.place), placed: true },
      records: [{ record: 'Parish register', covers: `from ${p.birth - 10}`, held_by: 'Invented record office', access: 'film or archive only', url: '' }],
      searched: [{ date: '2026-01-10', where: 'Invented index', how: nameOf(p), url: 'https://records.example/index', result: 'nothing', by: 'nobody' }],
      verdict: 'open-offline', verdict_why: 'Invented.', last_checked: '2026-01-15',
    })),
  };
}
function actions(f: Family): unknown {
  const ends = f.people.filter((p) => p.up !== null && p.up >= 3 && !p.parents.length).slice(0, 8);
  return {
    v: 1, updated: '2026-01-15',
    resources: [{ id: 'record-office', name: 'Invented record office', kind: 'archive', cost: 'Free', url: 'https://records.example/office', what: 'Registers that do not exist.' }],
    actions: ends.map((p, i) => ({
      id: `act-invented-${i + 1}`, title: `Read the register for ${nameOf(p)}`, kind: 'ask-family', question: 'Who were the parents?', settles: [p.id], branches: [p.line.id], value: 'high', value_why: 'Invented.', resource: 'record-office',
      cost: 'Free', time: 'A day', who: 'anyone', steps: ['Ask for the register'], bring_back: ['The names'], checked: '2026-01-15', src: [],
    })),
  };
}

/* ====================================================================================== writing */
function put(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 1) + '\n');
}

/** a folder this script may write: outside the repository or git-ignored, and empty or one it wrote before */
export function outputDir(dir: string): string {
  const out = resolve(dir);
  /* the real place, so that a link into the repository is seen for what it is */
  let base = out;
  const rest: string[] = [];
  while (!existsSync(base)) { rest.unshift(basename(base)); base = dirname(base); }
  const real = join(realpathSync(base), ...rest);
  const inside = relative(realpathSync(REPO), real);
  if (!isAbsolute(inside) && inside !== '..' && !inside.startsWith('../')) {
    const ignored = inside !== '' && spawnSync('git', ['check-ignore', '-q', join(inside, MARKER)], { cwd: REPO }).status === 0;
    if (!ignored) throw new Error(`${out} is inside the repository and not git-ignored: choose a folder outside it`);
  }
  if (existsSync(real) && readdirSync(real).length && !existsSync(join(real, MARKER))) throw new Error(`${out} is not empty and was not written by this script`);
  return real;
}

export async function inventTree(dir: string, { people: total, seed }: { people: number; seed: number }): Promise<Report> {
  if (!Number.isInteger(total) || total < MIN_PEOPLE || total > MAX_PEOPLE) throw new Error(`--people must be a whole number from ${MIN_PEOPLE} to ${MAX_PEOPLE}`);
  if (!Number.isInteger(seed)) throw new Error('--seed must be a whole number');
  const out = outputDir(dir);
  /* what an earlier run and its builds left (the source numbers among it) goes */
  for (const part of ['research', 'stories', 'photos', 'site', 'api-data', 'family.config.json']) rmSync(join(out, part), { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, MARKER), 'written by scripts/invent-tree.ts: everything here is invented and may be written over\n');

  const f = family(total, seed);
  const { people, lines } = f;
  ids(people);
  lives(f);
  const pictures = media(f, total);
  const journeys = journeysFile(f, total), service = serviceFile(f, total);
  const research = join(out, 'research');

  /* the children are written as sample/ writes its own: in the first tree, with a year and nothing more */
  const minors = people.filter(minor);
  put(join(research, '_baseline/people.json'), minors.map((p) => ({
    id: p.id, name: nameOf(p), years: `b. ${p.birth}`, rel: '', branch: p.up === -2 ? 'children' : p.line.id, conf: 'confirmed', parents: p.parents.map((x) => x.id),
    loc: [`${p.birth}, ${written(p.place)}`, written(p.place), ''], src: [],
  })));
  put(join(research, '_baseline/sources.json'), [null]);

  for (const line of lines) {
    const mine = people.filter((p) => p.line === line);
    put(join(research, line.id, 'findings.json'), {
      branch: line.id,
      summary: `The invented ${line.label}. Nobody in it was ever alive.`,
      open_questions: ['Who were the parents of the earliest of them?'],
      rejected: f.rejected.filter((r) => r.line === line).map(({ claim, why }) => ({ claim, why })),
      sources: line.sources.map(({ key, title, kind, url, says }) => ({ key, title, url, kind, says, checked: 'opened' })),
      photos: [],
      people: mine.filter((p) => !minor(p)).map((p) => findings(f, p)),
    });
  }
  /* homes are a field of the built record, not of a research file: an override sets them */
  put(join(research, '_overrides.json'), { patch: Object.fromEntries(people.map((p) => [p.id, livedOf(p)] as const).filter(([, l]) => l).map(([id, lived]) => [id, { lived }])) });
  put(join(research, '_supplements/rival-parents.json'), { people: people.filter((p) => p.altParents.length).map((p) => ({ id: p.id, alt_parents: p.altParents.map((x) => x.id) })) });
  put(join(research, '_supplements/journeys.json'), journeys.file);
  put(join(research, '_supplements/service-and-places.json'), service.file);
  put(join(research, '_supplements/structured.json'), structuredFile(f));
  put(join(research, '_walls/invented.json'), walls(f));
  put(join(research, '_actions.json'), actions(f));
  put(join(out, 'photos/manifest.json'), pictures);
  await images(join(out, 'photos/p'));
  for (const [file, story] of stories(f, pictures)) put(join(out, 'stories', file), story);

  put(join(out, 'family.config.json'), {
    title: 'Invented family history',
    shortName: 'Invented',
    rootIds: f.root.map((p) => p.id),
    rootNames: f.root.map((p) => p.given),
    rootParents: { father: f.rootFather.id, mother: f.rootMother.id },
    minors: minors.map((p) => p.id),
    living: people.filter(living).map((p) => p.id),
    branches: lines.map(({ id, label, side }) => ({ id, label, side })),
    defaultBranch: lines[0]!.id,
    branchOf: {},
    owner: {},
    firstTree: { side: { children: 'r', ...Object.fromEntries(lines.map((l) => [l.id, l.side])) }, branch: Object.fromEntries(lines.map((l) => [l.id, l.id])) },
    names: { male: MALE.map((n) => n.toLowerCase()), female: FEMALE.map((n) => n.toLowerCase()) },
    home: { states: ['OH'] },
  });

  return {
    people: people.length, direct: f.direct, generations: f.depth + 3,
    sources: lines.reduce((n, l) => n + l.sources.length, 0), media: pictures.length, journeys: journeys.count, service: service.count, cases: f.cases,
  };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const total = Number(arg('people') ?? 20_000), seed = Number(arg('seed') ?? 1);
  const dir = arg('out') ?? join(tmpdir(), `fh-invented-${total}-${seed}`);
  const started = Date.now();
  try {
    const r = await inventTree(dir, { people: total, seed });
    console.log(`${r.people} invented people (${r.direct} direct ancestors and root, ${r.generations} generations) · ${r.sources} sources · ${r.media} pictures · ${r.journeys} journeys · ${r.service} service entries`);
    console.log(Object.entries(r.cases).map(([k, v]) => `${k} ${v}`).join(' · '));
    console.log(`written to ${resolve(dir)} in ${((Date.now() - started) / 1000).toFixed(1)} s. Build it: npx tsx tools/rebuild.ts ${resolve(dir)}`);
  } catch (e) {
    console.error(`invent-tree: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
