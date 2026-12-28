/** `GET /api/namesakes` and `GET /api/places/known`: what the forms ask of the record while somebody types (docs/spec.md, "Pictures, namesakes and places"). */
import { NAMESAKES_DEFAULT_LIMIT, NAMESAKES_MAX_LIMIT, PLACES_DEFAULT_LIMIT, PLACES_MAX_LIMIT, namesakesOf, placesLike } from '../core/lookup';
import { intParam } from '../core/validate';
import { error } from '../http';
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
];
