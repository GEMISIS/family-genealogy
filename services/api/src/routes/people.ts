/**
 * People a few at a time, as one of them sees the rest (docs/spec.md, "People a few at a time"): some by id
 * or address, one person's ancestors in pages, and what Home shows. `/api/people` has no segment after it, and
 * `/ancestors` is a word of its own, so neither meets the `/api/people/:id…` routes of routes/tree.ts and
 * routes/profile.ts (the router compares paths segment by segment, of equal number only).
 */
import { ANCESTORS_DEFAULT_LIMIT, ANCESTORS_MAX_LIMIT, PEOPLE_MAX_WORDS, ancestorsPage, findPeople, homeView } from '../core/viewer';
import { positionOf } from '../core/slugs';
import { intParam } from '../core/validate';
import { error } from '../http';
import { kept, recordFor, shortHash, viewOf, viewTag } from './record';
import type { Route } from './types';
import { signedIn } from './types';

export const peopleRoutes: Route[] = [
  // Some people by id or by the word of their address. A word that names nobody is in `missing`, whatever it
  // looks like: the browser asks with whatever an address held.
  signedIn('GET', '/api/people', async ({ req, user, deps }) => {
    const words = [...new Set((req.query.ids ?? '').split(',').map((w) => w.trim()).filter(Boolean))];
    if (!words.length) return error(400, 'bad_request', 'ids: the people wanted, by id or address, separated by commas.');
    if (words.length > PEOPLE_MAX_WORDS) return error(400, 'bad_request', `ids: at most ${PEOPLE_MAX_WORDS} at a time.`);
    const snap = await recordFor(req, deps);
    const { as, me } = viewOf(req, snap, user);
    return kept(req, viewTag(snap, `people-${shortHash(words.join(','))}`, as), () => JSON.stringify({ rev: snap.rev, as, ...findPeople(snap, words, me) }));
  }),

  // One person's direct ancestors in Ahnentafel order, a page at a time: `after` is the last id of the page
  // before. `ancestors` counts from the person asked about; `people`, the same ones, are as `as` sees them.
  signedIn('GET', '/api/people/:id/ancestors', async ({ req, params, user, deps }) => {
    const q = req.query;
    const snap = await recordFor(req, deps);
    const at = positionOf(snap.index, params.id);
    if (at === undefined) return error(404, 'not_found', 'That person is not in the record.');
    const { as, me } = viewOf(req, snap, user);
    const id = snap.index.people[at].id;
    const leads = q.leads === '1' || q.leads === 'true';
    const limit = intParam(q.limit, ANCESTORS_DEFAULT_LIMIT, 1, ANCESTORS_MAX_LIMIT);
    const after = q.after ?? '';
    const page = ancestorsPage(snap, id, { leads, after, limit }, me);
    if (!page) return error(400, 'bad_request', 'after is not one of these ancestors: read the list again from its start.');
    return kept(req, viewTag(snap, `ancestors-${encodeURIComponent(id)}-${leads ? 1 : 0}-${encodeURIComponent(after)}-${limit}`, as), () => JSON.stringify({ rev: snap.rev, as, ...page }));
  }),

  // What Home shows: its person, the numbers, the people its tree draws, and how far the confirmed line goes beyond them.
  signedIn('GET', '/api/home', async ({ req, user, deps }) => {
    const snap = await recordFor(req, deps);
    const { as, me } = viewOf(req, snap, user);
    return kept(req, viewTag(snap, 'home', as), () => JSON.stringify({ rev: snap.rev, as, ...(me ? homeView(snap, me) : { person: null, numbers: null, people: [], truncated: false, line: [] }) }));
  }),
];
