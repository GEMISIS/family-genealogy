/** `GET /api/namesakes`, `GET /api/places/known` and `POST /api/places/near`: what the forms ask of the record while somebody types (docs/spec.md, "Pictures, namesakes and places"). */
import { NAMESAKES_DEFAULT_LIMIT, NAMESAKES_MAX_LIMIT, NEAR_DEFAULT_LIMIT, NEAR_MAX_LIMIT, PLACES_DEFAULT_LIMIT, PLACES_MAX_LIMIT, namesakesOf, placesLike, placesNear } from '../core/lookup';
import { intParam } from '../core/validate';
import { error, json, readJsonBody } from '../http';
import { kept, recordFor, shortHash, viewOf, viewTag } from './record';
import type { Route } from './types';
import { signedIn } from './types';

const badRequest = (message: string) => error(400, 'bad_request', message);

export const lookupRoutes: Route[] = [
  signedIn('GET', '/api/namesakes', async ({ req, user, deps }) => {
    const name = (req.query.name ?? '').trim();
    if (!name || name.length > 200) return badRequest('name: the name to look for, at most 200 characters.');
    const exclude = [...new Set((req.query.exclude ?? '').split(',').filter(Boolean))];
    if (exclude.length > 100) return badRequest('exclude: at most 100 ids.');
    const snap = await recordFor(req, deps);
    const { as, me } = viewOf(req, snap, user);
    const limit = intParam(req.query.limit, NAMESAKES_DEFAULT_LIMIT, 1, NAMESAKES_MAX_LIMIT);
    // (`3`: with the other names people go by and the names they were born with; a browser that kept an answer from before them reads again)
    return kept(req, viewTag(snap, `namesakes3-${shortHash(JSON.stringify([name, limit, exclude]))}`, as), () => JSON.stringify({ rev: snap.rev, as, ...namesakesOf(snap, name, limit, new Set(exclude), me) }));
  }),

  signedIn('GET', '/api/places/known', async ({ req, deps }) => {
    const { q = '', cc = '', rg = '' } = req.query;
    if (q.length > 100) return badRequest('The search text is too long.');
    if (!/^([A-Z]{2})?$/.test(cc) || !/^[A-Za-z0-9-]{0,12}$/.test(rg)) return badRequest('cc is two capital letters and rg a region code.');
    const snap = await recordFor(req, deps);
    const ask = { q: q.trim(), cc, rg, limit: intParam(req.query.limit, PLACES_DEFAULT_LIMIT, 1, PLACES_MAX_LIMIT) };
    return kept(req, viewTag(snap, `places-${shortHash(JSON.stringify(ask))}`, null), () => JSON.stringify({ rev: snap.rev, ...placesLike(snap, ask) }));
  }),

  // The places of the homes and the journeys nearest where a picture says it was taken. It only reads, and is a POST
  // all the same: the position is a member's own, and an address is kept in logs and in a browser's history.
  signedIn('POST', '/api/places/near', async ({ req, deps }) => {
    const { lat, lon, year = null, limit = NEAR_DEFAULT_LIMIT } = readJsonBody(req, 1024);
    const within = (v: unknown, most: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= most;
    if (!within(lat, 90) || !within(lon, 180)) return badRequest('lat and lon are degrees, for example 51.5 and -0.12.');
    if (year !== null && !(Number.isInteger(year) && within(year, 9999) && year >= 100)) return badRequest('year must be a year, for example 1850.');
    if (!Number.isInteger(limit) || !within(limit, NEAR_MAX_LIMIT) || limit < 1) return badRequest(`limit is from 1 to ${NEAR_MAX_LIMIT}.`);
    const snap = await deps.tree.get();
    return json(200, { rev: snap.rev, places: placesNear(snap, { lat, lon, year, limit }) });
  }),
];
