/* What "Places and times" asks about the family through the years, one typed function each, with an answer in both
   modes: online `GET /api/family/…` (services/api/src/core/family.ts; docs/spec.md, "A family through the years"), in
   the read-only build the same answers worked out from its files (family-local.ts, fetched only there). The family is
   always the reader's own: online the server knows who is asking.

     places()    how many were where in every year, without a name: the page reads any year out of it (family-table.ts)
     homes()     every place they have lived, for the globe's backdrop, with counts
     journeys()  their journeys: the lines and the words of each, with who went in a few words
     at()        who was at one place in one year, 40 at a time
     lived()     who has lived at one place of the backdrop, 40 at a time: the first of those there now and of those before them, then the rest
     first()     the few events of each decade that are told first
     events()    every event of some years, 200 at a time

   An answer that names people brings them (`cast`), and the store keeps them (people-cache.ts). Nothing is kept here:
   the browser asks again on each visit and is told when nothing has changed, so an edit shows on the next one. */
import './ui.ts';
import { FH } from './core.ts';
import type { FamilyHomes, FamilyPlaces, Party, PersonHere, PersonLived } from './family-time.ts';
import { journeyRead } from './journeys-api.ts';
import type { JourneyBrief } from './journeys-api.ts';
import { held } from './people-cache.ts';
import { api, qs } from './store.ts';
import type { FamEvent } from './timeline-data.ts';

/** `kin`: the only people who served who can have stood against a close relative (family-time.ts `kinInWars`), held once
    the answer is; null when everyone is held. */
export type PlacesAnswer = FamilyPlaces & { kin: string[] | null };
/** A journey as the page draws it; who went is said, not listed (`people` is empty online). */
export type FamilyJourney = JourneyBrief & Party;
export interface HerePage<T> { total: number; here: T[] }
/** Which events: `not` leaves out the journeys, or everything else; `leads` lets in the journeys that are unproven leads. */
export interface EventKinds { not: '' | 'journeys' | 'family'; leads: boolean }
export interface EventSpan { from: number; to: number; total: number; events: FamEvent[] }

/** People sent at a time, and events. */
export const HERE_PAGE = 40, EVENTS_PAGE = 200;

const local = (): Promise<typeof import('./family-local.ts')> => import('./family-local.ts');
const STATIC = FH.mode === 'static';
/* (the newest version of the record seen, so that a server still holding an older one reads it again first) */
function ask<T>(what: string, q: Record<string, string | number | boolean> = {}): Promise<T> { return api<T>('GET', '/api/family/' + what + qs({ ...q, rev: held.rev() || '' })); }

export const familyApi = {
  places(): Promise<PlacesAnswer> { return STATIC ? local().then((m) => m.places()) : ask<PlacesAnswer>('places'); },
  homes(): Promise<FamilyHomes> { return STATIC ? local().then((m) => m.homes()) : ask<FamilyHomes>('homes'); },
  journeys(): Promise<FamilyJourney[]> {
    return STATIC ? local().then((m) => m.journeys())
      : ask<{ journeys?: (Partial<Party> & Record<string, unknown>)[] }>('journeys').then((a) => (a.journeys || []).flatMap((x) => { const j = journeyRead(x); return j ? [{ ...j, who: x.who || '', n: x.n || 0 }] : []; }));
  },
  at(places: readonly string[], year: number, offset: number): Promise<HerePage<PersonHere>> { return STATIC ? local().then((m) => m.at(places, year, offset, HERE_PAGE)) : ask('people', { place: places.join(','), year, offset, limit: HERE_PAGE }); },
  lived(home: string, offset: number): Promise<HerePage<PersonLived>> { return STATIC ? local().then((m) => m.lived(home, offset, HERE_PAGE)) : ask('people', { home, offset, limit: HERE_PAGE }); },
  first(spans: readonly (readonly [number, number])[], top: number, k: EventKinds): Promise<EventSpan[]> {
    return STATIC ? local().then((m) => m.events({ spans, top, ...k, offset: 0, limit: EVENTS_PAGE }))
      : ask<{ spans: EventSpan[] }>('events', { spans: spans.map((s) => s.join('-')).join(','), top, not: k.not, leads: k.leads }).then((a) => a.spans);
  },
  events(from: number, to: number, offset: number, k: EventKinds): Promise<EventSpan> {
    return STATIC ? local().then((m) => m.events({ spans: [[from, to]], top: 0, ...k, offset, limit: EVENTS_PAGE })).then((l) => l[0])
      : ask<{ spans: EventSpan[] }>('events', { from, to, not: k.not, leads: k.leads, offset, limit: EVENTS_PAGE }).then((a) => a.spans[0]);
  },
};
