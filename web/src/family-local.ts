/* The read-only build's own answers about the family through the years: what the API works out from the record it holds
   (services/api/src/core/family.ts), worked out here from the data files with the same code (family-time.ts). A chunk
   of its own: the site online never fetches it. */
import { A, st } from './core.ts';
import { eventsAsked, eventsOf, familyOfPlacings, homeRows, homesOf, journeysOf, livedPeople, partyOf, peopleAt, placesOf, placing, thenRuns, unproven } from './family-time.ts';
import type { EventsAsk, Family, FamilyHomes, Home, PersonHere, PersonLived } from './family-time.ts';
import type { FamilyJourney, HerePage, PlacesAnswer } from './family-api.ts';
import { journeysApi, startFamily } from './journey.ts';
import type { JourneyBrief } from './journeys-api.ts';
import { codesIn } from './place-text.ts';
import { lastLivedPlace } from './places-lived.ts';
import { placeNames } from './places.ts';
import type { FamEvent } from './timeline-data.ts';
import { timesApi } from './times-api.ts';

interface Local { of: string; family: Family; mine: Set<string> | null; homes: Record<string, Home[]>; journeys: JourneyBrief[]; events: FamEvent[]; lived: ReturnType<typeof homesOf> }
/* the files do not change while the page is open: worked out once for the starting person */
let made: { of: string; p: Promise<Local> } | null = null;
function record(): Promise<Local> {
  const start = A.start(), of = start ? start.id : '';
  if (made && made.of === of) return made.p;
  const p = Promise.all([timesApi.residences().catch((): Record<string, Home[]> => ({})), journeysApi.list().catch((): JourneyBrief[] => [])]).then(([homes, all]) => {
    const now = new Date().getFullYear(), mine = startFamily(), ours = mine ? st.index.filter((q) => mine.has(q.id)) : st.index;
    const family = familyOfPlacings(ours.map((q) => placing(q, homes[q.id], now)), now), journeys = journeysOf(all, mine);
    const events = eventsOf(family, (id) => st.P[id], mine, (id) => { const q = st.P[id]; return !!q && q.gen != null && q.gen >= 0; }, journeys);
    /* a living person with no dated home may have a "where they lived" text in the full record, which is here */
    return timesApi.livedText(ours.filter((q) => (q.living || q.minor) && !unproven(q) && !homes[q.id]).map((q) => q.id)).catch((): Record<string, string> => ({})).then((texts): Local => ({
      of, family, mine, homes, journeys, events,
      lived: homesOf(st.index, mine, (id) => homes[id], journeys, (id) => {
        const said = lastLivedPlace(texts[id]), c = said ? codesIn(said) : null;
        return said && c && c.cc ? { person: id, cc: c.cc, rg: c.rg, at: null, place: said, year: null, kind: 'lived' } : null;
      }),
    }));
  });
  made = { of, p };
  p.catch(() => { made = null; });
  return p;
}

export function places(): Promise<PlacesAnswer> { return Promise.all([record(), placeNames()]).then(([r, names]) => ({ ...placesOf(r.family, r.events, { then: thenRuns(st.index), names }), kin: null })); }
export function homes(): Promise<FamilyHomes> { return record().then((r) => homeRows(r.lived, Infinity)); }
/* (the page says when the file could not be read) */
export function journeys(): Promise<FamilyJourney[]> { return Promise.all([record(), journeysApi.list()]).then(([r]) => r.journeys.map((j) => ({ ...j, ...partyOf(j, (id) => st.P[id]?.name) }))); }
export function at(codes: readonly string[], year: number, offset: number, limit: number): Promise<HerePage<PersonHere>> {
  return record().then((r) => { const all = peopleAt(r.family, new Set(codes), year); return { total: all.length, here: all.slice(offset, offset + limit) }; });
}
export function lived(home: string, offset: number, limit: number): Promise<HerePage<PersonLived>> {
  return record().then((r) => { const all = livedPeople(r.lived, home); return { total: all.length, here: all.slice(offset, offset + limit) }; });
}
export function events(ask: EventsAsk): Promise<ReturnType<typeof eventsAsked>> { return record().then((r) => eventsAsked(r.events, ask)); }
