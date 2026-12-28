/**
 * The record as the API serves it, held in memory: people (without their long texts), the links
 * between them, sources, pictures, chapter headings and the research notebooks, with media paths
 * rewritten to `/api/media/file/<name>` and every lookup built once.
 *
 * `buildSnapshot` is pure. `createTreeService` adds loading and caching: the record is read from
 * the database on first use (db/tree-store.ts) and kept until a one-row version check shows that
 * something was written. What one profile needs beyond that (biography, evidence, the timeline
 * with its citations, a chapter's text) is fetched when it is asked for.
 */
import { grownOnSite } from '../../../../web/src/grown.ts';
import type { HiddenFields } from '../db/hidden';
import { hides } from '../db/hidden';
import { birthName } from '../../../../web/src/person-match.ts';
import type { HistoricalEvent } from '../db/notebooks';
import type { Journey, JourneyBrief } from './journeys';
import { journeyBrief } from './journeys';
import type { Parts, PartSizes } from './parts';
import { PART_SIZES, inParts } from './parts';
import type { Home, MediaTag, SourceFileBrief } from '../db/tree-store';
import { loadPersonHeavy, loadRecord, treeVersion } from '../db/tree-store';
import { yearIn } from '../db/records';
import type { Db } from '../db/types';
import { readCopies } from './copies';
import { applyOverlays } from './overlays';
import { slugsOf } from './slugs';
import type { ResearchScope, TreeIndex } from './tree';
import { buildIndex, queryWords, searchText, textMatches } from './tree';
import type { StoryMdRefs } from './story-md';
import { storyMdRefs } from './story-md';
import type { Wall, WallsData } from './types';
import { WALL_VERDICTS } from './types';
import type { Action, ActionsData, CopyKind, LightPerson, Media, Meta, Overlay, Person, RawData, ServiceData, ServiceEntry, Source, Story, VisitData, VisitEntry, VisitPerson } from './types';
import { COPY_KINDS } from './types';

export const MEDIA_ROUTE = '/api/media/file/';
/** A media file name as the API accepts it: lower-case letters and digits, `.jpg`. */
export const MEDIA_NAME_RE = /^[a-z0-9]{1,64}\.jpg$/;
/** `p/abc.jpg` → `abc.jpg`, or null if the path is not a plain media file. */
export function mediaName(file: unknown): string | null {
  if (typeof file !== 'string') return null;
  const base = file.slice(file.lastIndexOf('/') + 1);
  return MEDIA_NAME_RE.test(base) ? base : null;
}

export interface SourceView extends Source {
  /** `slug`: the word of their address, for a page that does not hold them. */
  citedBy: { id: string; name: string; slug: string }[];
  citedCount: number;
}

export interface PersonDetail {
  person: Person;
  sources: Source[];
  media: Media[];
  /** Military service entries shown on this profile (the person's own, or a relative's without a profile). */
  service: ServiceEntry[];
  /** Places to see that relate to this person. */
  visit: VisitEntry[];
}

/** `GET /api/service`: the built file plus the source records its entries cite. */
export interface ServiceView extends ServiceData {
  sources: Source[];
}

export interface Snapshot {
  /** Changes whenever any file or the overlay list changes. Bare (no quotes). */
  etag: string;
  /** The record's version number, which only ever goes up (0 when it was not read from the database). */
  rev: number;
  meta: Meta;
  index: TreeIndex;
  sources: Source[];
  sourceByN: Map<number, Source>;
  /** Positions (in `index.people`) of the people citing each source number. */
  citedBy: Map<number, number[]>;
  sourceSearch: string[];
  media: Media[];
  mediaById: Map<string, Media>;
  /** Every file name the snapshot refers to; the only names `/api/media/file/{name}` serves. */
  mediaFiles: Set<string>;
  stories: Story[];
  /** The chapters without their text: with the minutes each takes to read and the places it is about (its map's, its place cards', else its people's places to visit). */
  storyList: (Omit<Story, 'body'> & { minutes: number; places: string[] })[];
  /** By address: the current one, and every one the chapter had before (its `slug` is the current one). */
  storyBySlug: Map<string, Story>;
  /** By address, what a chapter's text says of places to visit: those its place cards name, and everyone it is about (its list, its cards and links). */
  storyTold: Map<string, { cards: string[]; about: string[] }>;
  /** Service by war, joined to the current people and sources; null when the data build predates it. */
  service: ServiceView | null;
  serviceByPerson: Map<string, ServiceEntry[]>;
  /** Places to see; null when the data build predates it. */
  visit: VisitData | null;
  visitByPerson: Map<string, VisitEntry[]>;
  visitById: Map<string, VisitEntry>;
  /** Who is in each picture, with the region somebody marked, in left-to-right order where that is known. */
  tags: Map<string, MediaTag[]>;
  /** Dated homes of each person, earliest first. */
  homes: Map<string, Home[]>;
  /** The shared timeline (general history), earliest first. */
  history: HistoricalEvent[];
  /** The chapters each person appears in, by slug. */
  storiesOf: Map<string, string[]>;
  /** Journeys, in the record's order; by id; and each person's, in order of time (undated last). */
  journeys: Journey[];
  journeyById: Map<string, Journey>;
  journeysOf: Map<string, Journey[]>;
  /** "Help wanted" as built (people limited to the record); null when the data build predates it. Live state is in core/actions.ts. */
  actions: ActionsData | null;
  actionById: Map<string, Action>;
  /** "Where the trail stops" as built (people limited to the record, counts recounted); null when the data build predates it. */
  walls: WallsData | null;
  wallById: Map<string, Wall>;
  /** Source number → archive object key of each saved copy. Server-side only: never serialized. */
  copies: Map<number, Partial<Record<CopyKind, string>>>;
  /** Scans and saved copies of each source, in page order. Server-side only: the keys never leave. */
  files: Map<number, SourceFileBrief[]>;
  /** Across all sources: how many have a copy kept, and how many have a link but no copy. */
  copyCounts: { saved: number; linkOnly: number };
  overlays: { applied: number; skipped: number };
  /** Names recorded beside the record's own "also known as" (a married name, a spelling), by person: none that is hidden. Read through `otherNames`. */
  namesOf: ReadonlyMap<string, readonly string[]>;
  /** The fields an administrator has hidden. Nothing in the snapshot shows them; what reads the database beside it asks here (db/hidden.ts). Never serialized. */
  hidden: HiddenFields;
  /** The serialized `/api/index` body, built on first use. */
  indexBody(): string;
  /** The index, the pictures and their marks in parts (`?part=N`), each part serialized once. */
  parts: { index: Parts; media: Parts; tags: Parts };
}

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

/** What the database knows beyond the record shapes of `RawData`. */
export interface SnapshotExtra {
  /** (source number, person id) for citations made on a timeline line, when the timelines themselves are not in `raw`. */
  timelineCitations?: [number, string][];
  files?: Map<number, SourceFileBrief[]>;
  tags?: Map<string, MediaTag[]>;
  homes?: Map<string, Home[]>;
  history?: HistoricalEvent[];
  storiesOf?: Map<string, string[]>;
  journeys?: Journey[];
  namesOf?: Map<string, string[]>;
  hidden?: HiddenFields;
  /** The words in each chapter and the places it is about, by slug (for the list of chapters). */
  storyStats?: Map<string, { words: number; places: string[]; cards?: string[]; about?: string[] }>;
  /** The current year: a birth year after it is never shown as a lifespan. */
  nowYear?: number;
  /** The record's version number. */
  rev?: number;
  /** How many entries a part holds, where not core/parts.ts's own (tests). */
  partSizes?: Partial<PartSizes>;
}

/**
 * The lifespan shown for someone living whose birth year is on record: "1961 – now". Null when the
 * person is not living, has no birth year, or is expected rather than born.
 */
export function livingYears(p: Person, nowYear?: number): string | null {
  if (p.living !== 1 && p.minor !== 1) return null;
  if (p.died) return null;
  const born = p.born?.d ?? '';
  const years = p.years ?? '';
  if (/\b(expected|due)\b/i.test(`${born} ${years}`)) return null;
  const m = /(?<!\d)(\d{4})(?!\d)/.exec(born) ?? /(?<!\d)(\d{4})(?!\d)/.exec(years);
  if (!m) return null;
  const year = Number(m[1]);
  if (nowYear !== undefined && year > nowYear) return null;
  return `${year} – now`;
}

/** Pure: the record (+ overlays, for callers that still patch in memory) → everything the routes need. Never mutates its inputs. */
export function buildSnapshot(raw: RawData, overlays: Overlay[], etag: string, extra: SnapshotExtra = {}): Snapshot {
  const basePeople = asArray<Person>(raw.people).filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string');
  const baseSources = asArray<Source>(raw.sources).filter((s) => s && typeof s.n === 'number');
  const merged = applyOverlays({ people: basePeople, sources: baseSources }, overlays);

  const mediaFiles = new Set<string>();
  const rewrite = (file: unknown): string | undefined => {
    const name = mediaName(file);
    if (!name) return undefined;
    mediaFiles.add(name);
    return MEDIA_ROUTE + name;
  };

  const people: Person[] = merged.people.map((p) => {
    const copy: Person = {
      ...p,
      parents: asArray<string>(p.parents),
      spouses: asArray<{ id: string; m?: string }>(p.spouses),
      src: asArray<number>(p.src),
    };
    const lifespan = livingYears(p, extra.nowYear);
    if (lifespan && !(extra.hidden && hides(extra.hidden, p.id, 'years'))) copy.years = lifespan;
    if (p.photo !== undefined) {
      const url = rewrite(p.photo);
      if (url) copy.photo = url;
      else delete copy.photo;
    }
    return copy;
  });
  const index = buildIndex(people, extra.namesOf);

  const media: Media[] = [];
  const mediaById = new Map<string, Media>();
  for (const m of asArray<Media>(raw.media)) {
    if (!m || typeof m.id !== 'string') continue;
    const url = rewrite(m.file);
    if (!url) continue; // a record without a servable file is of no use to the app
    const copy: Media = { ...m, file: url, url };
    if (m.avatar !== undefined) {
      const avatar = rewrite(m.avatar);
      if (avatar) copy.avatar = avatar;
      else delete copy.avatar;
    }
    media.push(copy);
    mediaById.set(copy.id, copy);
  }

  // which saved copies can be opened: the kinds go out with each source, the paths stay here
  const copies = readCopies(raw.copies);
  const copyCounts = { saved: 0, linkOnly: 0 };
  const sources: Source[] = merged.sources.map((s) => {
    const { copy: _ignored, ...rest } = s as Source & { copy?: unknown };
    const have = copies.get(s.n);
    const out: Source = have ? { ...rest, copy: COPY_KINDS.filter((k) => have[k] !== undefined) } : rest;
    if (have || out.kept) copyCounts.saved++;
    else if (out.url) copyCounts.linkOnly++;
    return out;
  });
  const sourceByN = new Map<number, Source>();
  const sourceSearch: string[] = new Array(sources.length);
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    sourceByN.set(s.n, s);
    sourceSearch[i] = searchText(`${s.title ?? ''} ${s.says ?? ''} ${s.quote ?? ''}`);
  }
  const citedBy = new Map<number, number[]>();
  const timelineOf = new Map<string, number[]>();
  for (const [n, personId] of extra.timelineCitations ?? []) {
    const list = timelineOf.get(personId);
    if (list) list.push(n);
    else timelineOf.set(personId, [n]);
  }
  for (let i = 0; i < people.length; i++) {
    const numbers = citedNumbers(people[i]);
    for (const n of timelineOf.get(people[i].id) ?? []) if (!numbers.includes(n)) numbers.push(n);
    for (const n of numbers) {
      const list = citedBy.get(n);
      if (list) list.push(i);
      else citedBy.set(n, [i]);
    }
  }

  const stories = asArray<Story>(raw.stories)
    .filter((s) => s && typeof s.slug === 'string')
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const storyBySlug = new Map<string, Story>();
  const storyList = stories.map((s) => {
    storyBySlug.set(s.slug, s);
    const { body: _body, was: _was, ...rest } = s;
    const stats = extra.storyStats?.get(s.slug);
    return { ...rest, minutes: readingMinutes(stats?.words ?? 0), places: stats?.places ?? [] };
  });
  for (const s of stories) for (const w of asArray<string>(s.was)) if (!storyBySlug.has(w)) storyBySlug.set(w, s);

  // A data build from before these lists existed has none, and the routes say so (404). A record that grew on the site was
  // never built: it has them, with nothing in them yet.
  const onSite = grownOnSite(raw.meta);
  const service = joinService(raw.service ?? (onSite ? { wars: [], entries: [], likeness: [], people: 0, checked: 0 } : null), index, sourceByN);
  const serviceByPerson = new Map<string, ServiceEntry[]>();
  for (const e of service?.entries ?? []) {
    const key = e.person ?? e.via;
    if (!key) continue;
    const list = serviceByPerson.get(key);
    if (list) list.push(e);
    else serviceByPerson.set(key, [e]);
  }
  const actions = joinActions(raw.actions, index, sourceByN);
  const actionById = new Map<string, Action>();
  for (const a of actions?.actions ?? []) actionById.set(a.id, a);
  const walls = joinWalls(raw.walls, index);
  const wallById = new Map<string, Wall>();
  for (const w of walls?.walls ?? []) wallById.set(w.id, w);
  const meta = countedAgain(raw.meta, people, sources, walls);
  const visit = joinVisit(raw.visit ?? (onSite ? { regions: [], entries: [], graves: [] } : null), index, mediaById);
  const visitByPerson = new Map<string, VisitEntry[]>();
  const visitById = new Map<string, VisitEntry>();
  for (const e of visit?.entries ?? []) {
    visitById.set(e.id, e);
    for (const p of e.people) {
      const list = visitByPerson.get(p.id);
      if (list) list.push(e);
      else visitByPerson.set(p.id, [e]);
    }
  }

  const journeys = extra.journeys ?? [];
  const journeyById = new Map(journeys.map((j) => [j.id, j]));
  const journeysOf = new Map<string, Journey[]>();
  const when = (j: Journey): number => j.depart.year ?? j.arrive.year ?? 99999;
  for (const j of [...journeys].sort((a, b) => when(a) - when(b))) {
    for (const p of j.people) {
      const list = journeysOf.get(p.id);
      if (list) list.push(j);
      else journeysOf.set(p.id, [j]);
    }
  }

  let indexBody: string | null = null;
  const rev = extra.rev ?? 0;
  const tags = extra.tags ?? new Map<string, MediaTag[]>();
  const size = { ...PART_SIZES, ...extra.partSizes };
  return {
    etag,
    rev,
    meta,
    index,
    sources,
    sourceByN,
    citedBy,
    sourceSearch,
    media,
    mediaById,
    mediaFiles,
    stories,
    storyList,
    storyBySlug,
    storyTold: new Map(stories.map((s) => [s.slug, { cards: extra.storyStats?.get(s.slug)?.cards ?? [], about: extra.storyStats?.get(s.slug)?.about ?? asArray<string>(s.people) }])),
    service,
    serviceByPerson,
    visit,
    visitByPerson,
    visitById,
    tags,
    homes: extra.homes ?? new Map(),
    history: extra.history ?? [],
    storiesOf: extra.storiesOf ?? storiesOfPeople(stories, index),
    journeys,
    journeyById,
    journeysOf,
    actions,
    actionById,
    walls,
    wallById,
    copies,
    files: extra.files ?? new Map(),
    copyCounts,
    overlays: { applied: merged.applied, skipped: merged.skipped.length },
    namesOf: extra.namesOf ?? new Map(),
    hidden: extra.hidden ?? new Map(),
    indexBody() {
      indexBody ??= JSON.stringify({ etag, people: index.light });
      return indexBody;
    },
    parts: {
      index: inParts({ etag, rev }, 'people', () => index.light, size.index),
      media: inParts({ etag, rev }, 'media', () => media, size.media),
      tags: inParts({ etag, rev }, 'tags', () => markedTags(tags), size.tags, (some) => Object.fromEntries(some)),
    },
  };
}

export type MarkedTag = Pick<MediaTag, 'personId' | 'region' | 'label' | 'order'>;
/** Of one picture's tags, those that say more than "is in it". */
export const marksOf = (tags: readonly MediaTag[]): MarkedTag[] => tags.filter((t) => t.listed && (t.region || t.label || t.order !== null)).map((t) => ({ personId: t.personId, region: t.region, label: t.label, order: t.order }));

/**
 * Every tag that says more than "is in it" (a region, the words written there, an order), by picture.
 * In the pictures' id order: the rows come from the database in no order, and the parts of
 * `/api/media/tags` must cut the same way on every instance.
 */
export function markedTags(tags: Map<string, MediaTag[]>): [string, MarkedTag[]][] {
  return [...tags.keys()].sort().flatMap((id): [string, MarkedTag[]][] => {
    const marked = marksOf(tags.get(id) as MediaTag[]);
    return marked.length ? [[id, marked]] : [];
  });
}

/**
 * Service by war as the API serves it: only entries whose person (or, for a relative without a profile,
 * the profile they are shown on) is in the record, with names, years and relationship labels as the
 * record has them now, and the source records the entries cite. Null when the file is absent.
 */
function joinService(raw: ServiceData | null | undefined, index: TreeIndex, sourceByN: Map<number, Source>): ServiceView | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.entries) || !Array.isArray(raw.wars)) return null;
  const cited = new Set<number>();
  const entries: ServiceEntry[] = [];
  for (const e of raw.entries) {
    if (!e || typeof e.war !== 'string' || typeof e.name !== 'string') continue;
    const src = asArray<number>(e.src).filter((n) => sourceByN.has(n));
    let entry: ServiceEntry;
    if (typeof e.person === 'string') {
      const i = index.pos.get(e.person);
      if (i === undefined) continue;
      const p = index.light[i];
      entry = { ...e, name: p.name, years: p.years ?? '', rel: p.rel ?? '', src };
      if (typeof p.gen === 'number' && p.gen > 0) entry.gen = p.gen;
      else delete entry.gen;
    } else {
      if (typeof e.via !== 'string' || !index.pos.has(e.via)) continue;
      entry = { ...e, person: null, src };
    }
    for (const n of src) cited.add(n);
    entries.push(entry);
  }
  const wars = raw.wars
    .filter((w) => w && typeof w.id === 'string')
    .map((w) => ({ ...w, count: entries.filter((e) => e.war === w.id || (Array.isArray(e.also) && e.also.includes(w.id))).length }))
    .filter((w) => w.count > 0);
  const likeness = asArray<ServiceData['likeness'][number]>(raw.likeness).filter((l) => l && typeof l.id === 'string' && index.pos.has(l.id));
  const sources = [...cited]
    .sort((a, b) => a - b)
    .map((n) => sourceByN.get(n))
    .filter((s): s is Source => s !== undefined);
  return {
    wars,
    entries,
    likeness,
    people: new Set(entries.map((e) => e.person ?? `name:${e.name}`)).size,
    checked: typeof raw.checked === 'number' ? raw.checked : 0,
    open: asArray<string>(raw.open).filter((x) => typeof x === 'string'),
    sources,
  };
}

/** "Help wanted" as the API serves it: well-formed actions only, `settles` limited to people in the record and named as it names them now. */
function joinActions(raw: ActionsData | null | undefined, index: TreeIndex, sourceByN: Map<number, Source>): ActionsData | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.actions)) return null;
  const actions: Action[] = [];
  const seen = new Set<string>();
  for (const a of raw.actions) {
    if (!a || typeof a.id !== 'string' || !/^act-[a-z0-9][a-z0-9-]{0,70}$/.test(a.id) || typeof a.title !== 'string' || seen.has(a.id)) continue;
    seen.add(a.id);
    const settles = asArray<VisitPerson>(a.settles)
      .filter((p) => p && typeof p.id === 'string' && index.pos.has(p.id))
      .map((p) => {
        const l = index.light[index.pos.get(p.id) as number];
        return { id: p.id, name: l.name, years: l.years ?? '', rel: l.rel ?? '' };
      });
    actions.push({ ...a, settles, src: asArray<number>(a.src).filter((n) => sourceByN.has(n)) });
  }
  return {
    v: 1,
    updated: typeof raw.updated === 'string' ? raw.updated : '',
    resources: asArray<ActionsData['resources'][number]>(raw.resources).filter((r) => r && typeof r.id === 'string' && typeof r.name === 'string'),
    actions,
  };
}

/**
 * The site's numbers, of what is in this record: the data build wrote them of everybody (tools/build.ts), and somebody
 * hidden since, or their year of birth, would go on being counted. Only the numbers the build gave are given.
 */
function countedAgain(built: Meta | undefined, people: readonly Person[], sources: readonly Source[], walls: WallsData | null): Meta {
  const { added: _added, ...meta } = built && typeof built === 'object' ? built : ({} as Meta);
  const yearOf = (p: Person): number => yearIn(p.born?.d || p.died?.d || null) ?? 9999;
  const earliest = (some: readonly Person[]): number => some.reduce((y, p) => Math.min(y, yearOf(p)), 9999);
  const again: Record<string, () => unknown> = {
    ancestors: () => people.filter((p) => (p.gen ?? 0) > 0).length,
    generations: () => people.reduce((most, p) => Math.max(most, p.gen ?? 0), 0) + 1,
    walls: () => ({ total: walls?.counts?.total ?? 0, open: walls?.counts?.open ?? 0 }),
    // what is evidenced: neither leads, nor people reached only through one
    earliestYear: () => earliest(people.filter((p) => !p.possible && p.status !== 'lead' && p.status !== 'rejected')),
    earliestLeadYear: () => earliest(people.filter((p) => p.status !== 'rejected')),
    kept: () => sources.filter((s) => s.kept).length,
  };
  return { ...meta, ...Object.fromEntries(Object.entries(again).filter(([k]) => k in meta).map(([k, count]) => [k, count()])), people: people.length, sources: sources.length };
}

/** "Where the trail stops" as the API serves it: one well-formed entry per person still in the record, named as the record names them now. */
function joinWalls(raw: WallsData | null | undefined, index: TreeIndex): WallsData | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.walls)) return null;
  const walls: Wall[] = [];
  const seen = new Set<string>();
  for (const w of raw.walls) {
    if (!w || typeof w.id !== 'string' || seen.has(w.id)) continue;
    const i = index.pos.get(w.id);
    if (i === undefined) continue;
    seen.add(w.id);
    const p = index.light[i];
    const verdict = (WALL_VERDICTS as readonly string[]).includes(w.verdict) ? w.verdict : 'open-offline';
    const via = asArray<{ id: string; name: string }>(w.via)
      .filter((c) => c && typeof c.id === 'string' && index.pos.has(c.id))
      .map((c) => ({ id: c.id, name: index.light[index.pos.get(c.id) as number].name }));
    walls.push({ ...w, name: p.name, years: p.years ?? '', rel: p.rel ?? '', status: p.status ?? '', group: p.group ?? '', via, verdict });
  }
  const counts = { total: walls.length, open: 0, stale: 0, verdict: {} as Record<string, number>, branch: {} as Record<string, number> };
  for (const v of WALL_VERDICTS) counts.verdict[v] = 0;
  for (const w of walls) {
    counts.verdict[w.verdict] = (counts.verdict[w.verdict] ?? 0) + 1;
    if (w.verdict.startsWith('open')) counts.open++;
    if (w.stale) counts.stale++;
    const g = w.group ?? '';
    counts.branch[g] = (counts.branch[g] ?? 0) + 1;
  }
  return { v: 1, built: typeof raw.built === 'string' ? raw.built : '', lists: asArray<NonNullable<WallsData['lists']>[number]>(raw.lists), counts, walls };
}

/** Places to see as the API serves it: related people limited to those in the record, pictures to media that exist. */
function joinVisit(raw: VisitData | null | undefined, index: TreeIndex, mediaById: Map<string, Media>): VisitData | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.entries)) return null;
  const known = (list: unknown): VisitPerson[] =>
    asArray<VisitPerson>(list)
      .filter((p) => p && typeof p.id === 'string' && index.pos.has(p.id))
      .map((p) => {
        const l = index.light[index.pos.get(p.id) as number];
        return { id: p.id, name: l.name, years: l.years ?? '', rel: l.rel ?? '' };
      });
  const entries: VisitEntry[] = [];
  for (const e of raw.entries) {
    if (!e || typeof e.id !== 'string' || typeof e.title !== 'string') continue;
    const entry: VisitEntry = { ...e, people: known(e.people) };
    if (entry.media !== undefined && !mediaById.has(entry.media)) delete entry.media;
    if (entry.url !== undefined && !/^https?:\/\//i.test(entry.url)) entry.url = '';
    entries.push(entry);
  }
  const graves = asArray<VisitData['graves'][number]>(raw.graves)
    .filter((g) => g && typeof g.place === 'string')
    .map((g) => ({ ...g, people: known(g.people) }))
    .filter((g) => g.people.length > 0);
  return { regions: asArray<VisitData['regions'][number]>(raw.regions), entries, graves, unplaced: typeof raw.unplaced === 'number' ? raw.unplaced : 0 };
}

/** person → chapters, from each chapter's own list of people (what a record without the link tables can say). */
function storiesOfPeople(stories: Story[], index: TreeIndex): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const s of stories) {
    for (const id of asArray<string>(s.people)) {
      if (!index.pos.has(id)) continue;
      const list = out.get(id);
      if (list) list.push(s.slug);
      else out.set(id, [s.slug]);
    }
  }
  return out;
}

/** Source numbers a person cites, on the record itself and in the timeline, without repeats. */
function citedNumbers(p: Person): number[] {
  const out: number[] = [];
  const add = (n: unknown) => {
    if (typeof n === 'number' && !out.includes(n)) out.push(n);
  };
  for (const n of p.src) add(n);
  if (Array.isArray(p.timeline)) for (const t of p.timeline) if (t && Array.isArray(t.s)) for (const n of t.s) add(n);
  return out;
}

/** `GET /api/people/{id}`: the full record, the sources it cites and its media. Null if unknown. */
export function personDetail(snap: Snapshot, id: string): PersonDetail | null {
  const i = snap.index.pos.get(id);
  if (i === undefined) return null;
  const person = snap.index.people[i];
  const sources = citedNumbers(person)
    .sort((a, b) => a - b)
    .map((n) => snap.sourceByN.get(n))
    .filter((s): s is Source => s !== undefined);
  const media = (Array.isArray(person.media) ? person.media : [])
    .map((mid) => snap.mediaById.get(mid))
    .filter((m): m is Media => m !== undefined);
  return { person, sources, media, service: snap.serviceByPerson.get(id) ?? [], visit: snap.visitByPerson.get(id) ?? [] };
}

export interface SourceSearchParams {
  q?: string;
  kind?: string;
  /** Only sources that were opened and read in full. */
  opened?: boolean;
  limit?: number;
  offset?: number;
}

export const SOURCES_DEFAULT_LIMIT = 50;
export const SOURCES_MAX_LIMIT = 200;

export function searchSources(snap: Snapshot, params: SourceSearchParams = {}): { total: number; sources: SourceView[]; saved: number; linkOnly: number } {
  const limit = Math.min(SOURCES_MAX_LIMIT, Math.max(1, Math.trunc(params.limit ?? SOURCES_DEFAULT_LIMIT)));
  const offset = Math.max(0, Math.trunc(params.offset ?? 0));
  const words = params.q ? queryWords(params.q) : [];
  const out: SourceView[] = [];
  let total = 0;
  for (let i = 0; i < snap.sources.length; i++) {
    const s = snap.sources[i];
    if (params.kind && s.kind !== params.kind) continue;
    if (params.opened && s.checked !== 'opened') continue;
    if (words.length && !textMatches(snap.sourceSearch[i], words)) continue;
    if (total >= offset && out.length < limit) {
      const cited = snap.citedBy.get(s.n) ?? [];
      out.push({
        ...s,
        citedBy: cited.slice(0, 8).map((p) => ({ id: snap.index.people[p].id, name: snap.index.people[p].name, slug: slugsOf(snap.index).slug(snap.index.people[p].id) })),
        citedCount: cited.length,
      });
    }
    total++;
  }
  // saved / linkOnly describe the whole record, not this search: the Sources view shows them as one summary line
  return { total, sources: out, saved: snap.copyCounts.saved, linkOnly: snap.copyCounts.linkOnly };
}

/** The few fields a card, a tag or a list line needs. `living` is true for the living (children included). */
export interface PersonBrief {
  id: string;
  name: string;
  years: string;
  sex?: string;
  living?: true;
  photo?: string;
}

export function personBrief(l: LightPerson): PersonBrief {
  const out: PersonBrief = { id: l.id, name: l.name, years: l.years ?? '' };
  if (l.sex) out.sex = l.sex;
  if (l.living === 1 || l.minor === 1) out.living = true;
  if (l.photo) out.photo = l.photo;
  return out;
}

export function briefById(snap: Snapshot, id: string): PersonBrief | null {
  const i = snap.index.pos.get(id);
  return i === undefined ? null : personBrief(snap.index.light[i]);
}

/** `GET /api/stories/{slug}`: a chapter with its text and everything the text points at. */
export interface StoryView extends Omit<Story, 'body'> {
  /** 3: the text is one markdown document (core/story-md.ts). */
  format: 3;
  markdown: string;
  /** What a new version of the chapter is written against (db/story-writer.ts `storyVersion`). */
  version: string;
  /** People a card or a link in the text names who are not in `people`. */
  mentioned: string[];
  /** What the text points at, by id: only what is in the record (a mark whose target is gone is still in `markdown`). */
  refs: { people: Record<string, PersonBrief>; media: Record<string, Media>; visits: Record<string, VisitEntry>; journeys: Record<string, JourneyBrief>; sources: Record<string, Source> };
  /**
   * Every source the story marks, in the order the text first marks them (the first is the reader's 1), then
   * those it draws on as a whole, whose numbers are `generalSources`. Only what is in the record.
   */
  sources: Source[];
  generalSources: number[];
  /** Minutes to read it, at about 220 words a minute (at least 1). */
  minutes: number;
}

/** Minutes to read that many words, at about 220 a minute (never less than one). */
const readingMinutes = (words: number): number => Math.max(1, Math.round(words / 220));

/** What a document points at, by id: only what is in the record. */
export type DocumentRefs = StoryView['refs'];

/** What some documents point at. `also`: people and pictures beside those of the text. */
export function documentRefs(snap: Snapshot, found: readonly StoryMdRefs[], also: { people?: readonly string[]; media?: readonly string[] } = {}): DocumentRefs {
  const some = <T>(ids: readonly (string | number)[], get: (id: never) => T | null | undefined): Record<string, T> =>
    Object.fromEntries([...new Set(ids)].flatMap((id) => {
      const x = get(id as never);
      return x ? [[String(id), x]] : [];
    }));
  return {
    people: some([...(also.people ?? []), ...found.flatMap((f) => f.people)], (id: string) => briefById(snap, id)),
    media: some([...(also.media ?? []), ...found.flatMap((f) => f.media)], (id: string) => snap.mediaById.get(id)),
    visits: some(found.flatMap((f) => f.visits), (id: string) => snap.visitById.get(id)),
    journeys: some(found.flatMap((f) => f.journeys), (id: string) => {
      const j = snap.journeyById.get(id);
      return j && journeyBrief(j);
    }),
    sources: some(found.flatMap((f) => f.sources), (n: number) => snap.sourceByN.get(n)),
  };
}

/** What a page needs to draw a life story: everything its text points at, and the sources it marks in the order it first marks them (the first is the reader's 1). */
export interface LifeStoryView {
  refs: DocumentRefs;
  sources: Source[];
}
export function lifeStoryView(snap: Snapshot, markdown: string): LifeStoryView {
  const found = storyMdRefs(markdown);
  return { refs: documentRefs(snap, [found]), sources: found.sources.flatMap((n) => snap.sourceByN.get(n) ?? []) };
}

export function storyView(snap: Snapshot, story: Omit<Story, 'body'> & { markdown: string; version: string; generalSources?: number[] }): StoryView {
  const found = storyMdRefs(story.markdown);
  const listed = asArray<string>(story.people);
  const refs = documentRefs(snap, [found], { people: listed, ...(story.hero ? { media: [story.hero] } : {}) });
  const generalSources = (story.generalSources ?? []).filter((n) => snap.sourceByN.has(n) && !found.sources.includes(n));
  const { slug, order, title, kicker, dek, branch, side, hero, markdown, version } = story;
  return { slug, order, title, kicker, dek, branch, side, hero, people: listed, format: 3, markdown, version, mentioned: found.people.filter((id) => refs.people[id] !== undefined && !listed.includes(id)), refs, sources: [...found.sources, ...generalSources].flatMap((n) => snap.sourceByN.get(n) ?? []), generalSources, minutes: readingMinutes(found.words) };
}

/**
 * The other names someone goes by: the record's own "also known as", those recorded beside it, and the name they
 * were born with where only the parts of the name say it. Hidden ones are in none; a name at birth is one of the
 * other names, so it is hidden with them.
 */
export function otherNames(snap: Snapshot, p: Person): string[] {
  const born = hides(snap.hidden, p.id, 'aka') ? undefined : birthName(p);
  return [...new Set([...asArray<unknown>(p.aka), ...(snap.namesOf.get(p.id) ?? []), born])].filter((n): n is string => typeof n === 'string');
}

/** A light person by id (for callers that only have ids). */
export function lightById(snap: Snapshot, id: string): LightPerson | null {
  const i = snap.index.pos.get(id);
  return i === undefined ? null : snap.index.light[i];
}

export type { ResearchScope };

// ---------------------------------------------------------------------------------------------
// loading and caching
// ---------------------------------------------------------------------------------------------

export interface TreeService {
  /** The current record. Loads on first use; checks the tree version at most every `revalidateMs`. */
  get(): Promise<Snapshot>;
  /** Forces the next `get()` to check the version (after a write in this process). */
  invalidate(): void;
  /** One person in full (`GET /api/people/{id}`): the light record plus the long texts and the timeline, read on demand. */
  person(id: string): Promise<PersonDetail | null>;
  /** One chapter with its text. */
  story(slug: string): Promise<Story | null>;
}

export interface TreeServiceDeps {
  db: Db;
  now: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  /** How long a loaded record is trusted before the version row is read again (default 10 s). */
  revalidateMs?: number;
  /** How many entries a part of a long list holds, where not the usual (tests). */
  partSizes?: Partial<PartSizes>;
}

const DETAIL_CACHE = 300;

export function createTreeService(deps: TreeServiceDeps): TreeService {
  const { db } = deps;
  const revalidateMs = deps.revalidateMs ?? 10_000;
  let current: Snapshot | null = null;
  let version = -1;
  let checkedAt = 0;
  let inFlight: Promise<Snapshot> | null = null;
  // what profiles added on demand, for this version of the record only
  let details = new Map<string, Awaited<ReturnType<typeof loadPersonHeavy>>>();

  async function refresh(): Promise<Snapshot> {
    if (current) {
      const now = await treeVersion(db);
      if (now === version) {
        checkedAt = deps.now();
        return current;
      }
    }
    const started = deps.now();
    const loaded = await loadRecord(db);
    const snapshot = buildSnapshot(loaded.raw, [], `v${loaded.version.toString(36)}-${loaded.raw.people.length.toString(36)}`, {
      timelineCitations: loaded.timelineCitations,
      files: loaded.files,
      tags: loaded.tags,
      homes: loaded.homes,
      history: loaded.history,
      storiesOf: loaded.storiesOf,
      journeys: loaded.journeys,
      namesOf: loaded.namesOf,
      storyStats: loaded.storyStats,
      hidden: loaded.hidden,
      nowYear: new Date(deps.now()).getUTCFullYear(),
      rev: loaded.version,
      partSizes: deps.partSizes,
    });
    current = snapshot;
    version = loaded.version;
    details = new Map();
    checkedAt = deps.now();
    deps.log?.('tree_loaded', { people: snapshot.index.people.length, version: loaded.version, ms: deps.now() - started });
    return snapshot;
  }

  function get(): Promise<Snapshot> {
    if (current && deps.now() - checkedAt < revalidateMs) return Promise.resolve(current);
    if (!inFlight) {
      const stale = current;
      inFlight = refresh()
        .catch((e: unknown) => {
          // Keep serving what we have if the database hiccups; try again shortly.
          if (!stale) throw e;
          deps.log?.('tree_refresh_failed', { name: e instanceof Error ? e.name : 'unknown' });
          checkedAt = deps.now() - revalidateMs + 3_000;
          return stale;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    return inFlight;
  }

  return {
    get,
    invalidate() {
      checkedAt = 0;
    },
    async person(id) {
      const snap = await get();
      const light = personDetail(snap, id);
      if (!light) return null;
      let heavy = details.get(id);
      if (heavy === undefined) {
        heavy = await loadPersonHeavy(db, id);
        if (snap === current) {
          if (details.size >= DETAIL_CACHE) details.clear();
          details.set(id, heavy);
        }
      }
      if (!heavy) return null;
      const person: Person = { ...light.person, ...heavy };
      // the sources shown with a profile are those the person cites and those the timeline cites
      const numbers = citedNumbers(person).sort((a, b) => a - b);
      const sources = numbers.map((n) => snap.sourceByN.get(n)).filter((s): s is Source => s !== undefined);
      return { ...light, person, sources };
    },
    async story(slug) {
      const snap = await get();
      const brief = snap.storyBySlug.get(slug);
      if (!brief) return null;
      if (brief.body !== undefined) return brief;
      const rows = await db.query<{ body: unknown }>('SELECT body FROM fh.story WHERE slug = $1 AND hidden_at IS NULL', [brief.slug]);
      if (!rows.length) return null;
      return Array.isArray(rows[0].body) ? { ...brief, body: rows[0].body } : brief;
    },
  };
}
