/** `GET /api/family/…`: a family through the years, for "Places and times" (docs/spec.md, "A family through the years"). */
import type { EventsAsk } from '../../../../web/src/family-time.ts';
import {
  FAMILY_CODES_MAX, FAMILY_EVENTS_DEFAULT_LIMIT, FAMILY_EVENTS_MAX_LIMIT, FAMILY_PEOPLE_DEFAULT_LIMIT, FAMILY_PEOPLE_MAX_LIMIT, FAMILY_SPANS_MAX, FAMILY_TOP_MAX,
  familyAt, familyEventsPage, familyHomes, familyInTime, familyJourneys, familyOfHome, familyPlaces,
} from '../core/family';
import type { Viewer } from '../core/relative';
import type { Snapshot } from '../core/snapshot';
import { intParam } from '../core/validate';
import { error } from '../http';
import type { HttpRes } from '../http';
import { kept, recordFor, shortHash, viewOf, viewTag } from './record';
import type { Route, AuthedCtx } from './types';
import { signedIn } from './types';

const badRequest = (message: string) => error(400, 'bad_request', message);
const NO_MORE = 999_999_999;

/** What every answer here starts from: the record, whose family it is, and the present year (an answer changes with it, so its ETag has it). */
async function asked({ req, user, deps }: AuthedCtx) {
  const snap = await recordFor(req, deps);
  const { as, me } = viewOf(req, snap, user);
  const now = new Date(deps.now()).getUTCFullYear();
  const answer = (key: string, body: (f: ReturnType<typeof familyInTime>, me: Viewer | null, snap: Snapshot) => object): HttpRes =>
    kept(req, viewTag(snap, `family-${now}-${key}`, as), () => JSON.stringify({ rev: snap.rev, as, ...body(familyInTime(snap, as, now), me, snap) }));
  return { now, answer };
}

export const familyRoutes: Route[] = [
  // The numbers of every year at once: the slider and Play read them without asking again.
  signedIn('GET', '/api/family/places', async (ctx) => (await asked(ctx)).answer('places', (f, me, snap) => familyPlaces(snap, f, me))),

  // Every place they have lived, at any time: the backdrop of the globe.
  signedIn('GET', '/api/family/homes', async (ctx) => (await asked(ctx)).answer('homes', (f) => familyHomes(f))),

  signedIn('GET', '/api/family/journeys', async (ctx) => (await asked(ctx)).answer('journeys', (f, _me, snap) => familyJourneys(snap, f))),

  // Who was at one place in one year (`place`: its codes, `US/OH`), or has ever lived at one place of the backdrop (`home`: its key).
  signedIn('GET', '/api/family/people', async (ctx) => {
    const q = ctx.req.query;
    const ask = { offset: intParam(q.offset, 0, 0, NO_MORE), limit: intParam(q.limit, FAMILY_PEOPLE_DEFAULT_LIMIT, 1, FAMILY_PEOPLE_MAX_LIMIT) };
    const home = q.home ?? '';
    if (home) {
      if (home.length > 60 || !/^(x:-?\d+\.\d\d,-?\d+\.\d\d|r:[A-Z]{2}\/[A-Za-z0-9-]*)$/.test(home)) return badRequest('home is the key of a place in /api/family/homes.');
      return (await asked(ctx)).answer(`home-${shortHash(JSON.stringify([home, ask]))}`, (f, me, snap) => familyOfHome(snap, f, home, ask, me));
    }
    const places = [...new Set((q.place ?? '').split(',').filter(Boolean))];
    if (!places.length || places.length > FAMILY_CODES_MAX || !places.every((p) => /^[A-Z]{2}\/[A-Za-z0-9-]{0,12}$/.test(p))) return badRequest(`place: up to ${FAMILY_CODES_MAX} places as country/region, for example US/OH, separated by commas; or home.`);
    if (!/^\d{3,4}$/.test(q.year ?? '')) return badRequest('year must be a year, for example 1850.');
    const { now, answer } = await asked(ctx);
    const year = Number(q.year);
    if (year > now) return badRequest(`year must be ${now} or before.`);
    return answer(`people-${shortHash(JSON.stringify([places, year, ask]))}`, (f, me, snap) => familyAt(snap, f, new Set(places), year, ask, me));
  }),

  // The family's own events: a page of the years `from` to `to` in order, or (`spans` and `top`) the few of each stretch that are told first.
  signedIn('GET', '/api/family/events', async (ctx) => {
    const q = ctx.req.query;
    const words = q.spans ? q.spans.split(',') : [`${q.from ?? ''}-${q.to ?? ''}`];
    const spans = words.map((w) => /^(\d{1,4})-(\d{1,4})$/.exec(w)).map((m): [number, number] | null => (m && Number(m[1]) <= Number(m[2]) ? [Number(m[1]), Number(m[2])] : null));
    if (spans.length > FAMILY_SPANS_MAX || spans.some((s) => !s)) return badRequest(`from and to are years; or spans: up to ${FAMILY_SPANS_MAX} stretches of years, for example 1870-1879, separated by commas.`);
    if (q.spans && !q.top) return badRequest(`top: how many of each stretch, at most ${FAMILY_TOP_MAX}.`);
    const not = q.not ?? '';
    if (not !== '' && not !== 'journeys' && not !== 'family') return badRequest('not can only be journeys or family.');
    const ask: EventsAsk = {
      spans: spans as [number, number][], not, leads: q.leads === '1' || q.leads === 'true', top: q.top ? intParam(q.top, 1, 1, FAMILY_TOP_MAX) : 0,
      offset: intParam(q.offset, 0, 0, NO_MORE), limit: intParam(q.limit, FAMILY_EVENTS_DEFAULT_LIMIT, 1, FAMILY_EVENTS_MAX_LIMIT),
    };
    return (await asked(ctx)).answer(`events-${shortHash(JSON.stringify(ask))}`, (f, me, snap) => familyEventsPage(snap, f, ask, me));
  }),
];
