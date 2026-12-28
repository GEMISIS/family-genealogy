/**
 * A family in time and place, for "Places and times" (docs/spec.md, "A family through the years"): how many of them
 * were where in every year, who was at one place, every place they lived, their journeys and their own events.
 *
 * The rules, and all of the working out, are the page's own code (web/src/family-time.ts), which the read-only build
 * runs in the browser. Here it runs over the record in memory, which is loaded without the people, fields, homes and
 * journeys an administrator has hidden: none of them can be named by these answers, nor counted in them.
 */
import {
  eventsAsked, eventsOf, familyOfPlacings, homeRows, homesOf, journeysOf, kinInWars, livedPeople, partyOf, peopleAt, placesOf, placing, thenRuns,
} from '../../../../web/src/family-time.ts';
import type { EventsAsk, EventsSpan, Family, FamilyHomes, FamilyPlaces, Home, Party, PersonHere, PersonLived, Placing } from '../../../../web/src/family-time.ts';
import type { FamEvent } from '../../../../web/src/timeline-data.ts';
import { listJourneys } from './journeys';
import type { JourneyBrief } from './journeys';
import { familyOf } from './lookup';
import type { Viewer } from './relative';
import { lightOf } from './relative';
import type { Snapshot } from './snapshot';
import { birthEvents } from './tree';
import { PEOPLE_MAX_BYTES, ancestryOf, pageWithCast, personViews } from './viewer';
import type { PersonView } from './viewer';

export const FAMILY_PEOPLE_DEFAULT_LIMIT = 40;
export const FAMILY_PEOPLE_MAX_LIMIT = 40;
export const FAMILY_EVENTS_DEFAULT_LIMIT = 200;
export const FAMILY_EVENTS_MAX_LIMIT = 200;
/** Stretches of years in one request for the first events of each, and how many of each at most. */
export const FAMILY_SPANS_MAX = 12;
export const FAMILY_TOP_MAX = 24;
/** The regions of one place of the page: a country's marker stands for every region the map has no point for. */
export const FAMILY_CODES_MAX = 100;
/** The globe cannot be read with more places than this on it: the most lived in are sent. */
const HOMES_MAX = 4000;

/** What is the same whoever is looking: everyone placed in time, by position, for one present year. */
interface Placed {
  now: number;
  list: Placing[];
  more: Pick<FamilyPlaces, 'then' | 'names'>;
}
const placed = new WeakMap<Snapshot, Placed>();

/** The dated homes and censuses of one person, as the pages read them. */
function datedHomes(snap: Snapshot, id: string): Home[] | undefined {
  return snap.homes.get(id)?.map((h) => ({ ...h, cc: h.cc ?? '', rg: h.cc ? (h.rg ?? '') : '' }));
}
function placedIn(snap: Snapshot, now: number): Placed {
  let had = placed.get(snap);
  if (!had || had.now !== now) {
    const { light } = snap.index;
    placed.set(snap, (had = { now, list: light.map((p) => placing(p, datedHomes(snap, p.id), now)), more: { then: thenRuns(light), names: birthEvents(snap.index).names } }));
  }
  return had;
}

/** One person's family placed in time, with what is worked out from it when it is first asked for. */
interface InTime {
  family: Family;
  /** Null in a record with nobody to start from: everyone. */
  mine: Set<string> | null;
  journeys: JourneyBrief[];
  events(): FamEvent[];
  homes(): ReturnType<typeof homesOf>;
}
/**
 * The family last asked about: its page asks several times for one visit, and again for each place opened. One only: at
 * 50,000 people each is some 60 MB (events and homes with their people), and a quarter of a second to work out again.
 */
const latest = new WeakMap<Snapshot, { key: string; f: InTime }>();

export function familyInTime(snap: Snapshot, as: string | null, now: number): InTime {
  const key = `${now} ${as ?? ''}`;
  const had = latest.get(snap);
  if (had?.key === key) return had.f;
  const idx = snap.index;
  // (by proven links alone, whatever the member's leads switch says: nobody unproven is placed)
  const mine = as === null ? null : familyOf(snap, as, false);
  const list = placedIn(snap, now).list;
  const family = familyOfPlacings(mine ? [...mine].map((id) => idx.pos.get(id) as number).sort((a, b) => a - b).map((i) => list[i]) : list, now);
  const journeys = journeysOf(listJourneys(snap), mine);
  let events: FamEvent[] | undefined;
  let homes: ReturnType<typeof homesOf> | undefined;
  const f: InTime = {
    family, mine, journeys,
    events: () => {
      if (!events) {
        const line = new Set(as === null ? [] : [as, ...ancestryOf(idx, as).proven.map((a) => a.id)]);
        events = eventsOf(family, (id) => lightOf(idx, id), mine, (id) => line.has(id), journeys);
      }
      return events;
    },
    homes: () => (homes ??= homesOf(idx.light, mine, (id) => datedHomes(snap, id), journeys)),
  };
  latest.set(snap, { key, f });
  return f;
}

export interface FamilyPlacesView extends FamilyPlaces {
  /** Those who served in a war as a close relative of theirs did, and may have stood against them: they are in `cast`. */
  kin: string[];
  cast: PersonView[];
}
export function familyPlaces(snap: Snapshot, f: InTime, me: Viewer | null): FamilyPlacesView {
  const idx = snap.index;
  const kin = kinInWars(snap.service?.entries ?? [], (id) => lightOf(idx, id)?.parents ?? []).filter((id) => idx.pos.has(id));
  return { ...placesOf(f.family, f.events(), placedIn(snap, f.family.now).more), kin, cast: personViews(snap, kin.map((id) => idx.pos.get(id) as number), me) };
}

export const familyHomes = (f: InTime): FamilyHomes => homeRows(f.homes(), HOMES_MAX);

/** A journey as the page draws it: its line, its words, and who went without their ids. */
export type FamilyJourney = Omit<JourneyBrief, 'people' | 'event' | 'kind'> & Party;
/** The family's journeys in the order of `GET /api/journeys`, as many as fit. */
export function familyJourneys(snap: Snapshot, f: InTime): { total: number; journeys: FamilyJourney[] } {
  const out: FamilyJourney[] = [];
  let bytes = 0;
  for (const j of f.journeys) {
    const { people: _people, event: _event, kind: _kind, ...rest } = j;
    // (a line is only drawn through a stop whose own coordinates are known)
    const row: FamilyJourney = { ...rest, via: j.via.filter((p) => p.lat !== undefined), ...partyOf(j, (id) => lightOf(snap.index, id)?.name) };
    bytes += Buffer.byteLength(JSON.stringify(row));
    if (out.length && bytes > PEOPLE_MAX_BYTES) break;
    out.push(row);
  }
  return { total: f.journeys.length, journeys: out };
}

export interface FamilyPeople<T> {
  total: number;
  offset: number;
  here: T[];
  cast: PersonView[];
}
function page<T extends { id: string }>(snap: Snapshot, list: readonly T[], ask: { offset: number; limit: number }, me: Viewer | null): FamilyPeople<T> {
  const { rows, cast } = pageWithCast(snap, list.slice(ask.offset, ask.offset + ask.limit), (x) => [x.id], me);
  return { total: list.length, offset: ask.offset, here: rows, cast };
}
/** Who was at some places in a year; or (`home`) who has lived at one place of the globe's backdrop. */
export const familyAt = (snap: Snapshot, f: InTime, places: ReadonlySet<string>, year: number, ask: { offset: number; limit: number }, me: Viewer | null): FamilyPeople<PersonHere> => page(snap, peopleAt(f.family, places, year), ask, me);
export const familyOfHome = (snap: Snapshot, f: InTime, home: string, ask: { offset: number; limit: number }, me: Viewer | null): FamilyPeople<PersonLived> => page(snap, livedPeople(f.homes(), home), ask, me);

/** The family's own events of some years, with the people they name. */
export function familyEventsPage(snap: Snapshot, f: InTime, ask: EventsAsk, me: Viewer | null): { spans: EventsSpan[]; cast: PersonView[] } {
  const spans = eventsAsked(f.events(), ask);
  const { rows, cast } = pageWithCast(snap, spans.flatMap((s, i) => s.events.map((e) => ({ i, e }))), (r) => r.e.who, me);
  return { spans: spans.map((s, i) => ({ ...s, events: rows.filter((r) => r.i === i).map((r) => r.e) })), cast };
}
