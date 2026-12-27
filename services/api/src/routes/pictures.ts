/** `GET /api/pictures`: the gallery, a person's pictures, a search for one or some by id, a page at a time (docs/spec.md, "Pictures, namesakes and places"). */
import { PICTURES_DEFAULT_LIMIT, PICTURES_MAX_LIMIT, listPictures, picturesPage } from '../core/pictures';
import type { PictureAsk } from '../core/pictures';
import { positionOf } from '../core/slugs';
import { intParam, isId } from '../core/validate';
import { ancestryOf } from '../core/viewer';
import { error } from '../http';
import { kept, recordFor, shortHash, viewOf, viewTag } from './record';
import type { Route } from './types';
import { signedIn } from './types';

const KINDS = ['', 'portrait', 'group', 'paper', 'other'];
/** Picture ids are made from file names and can be longer than other ids. */
const isMediaId = (v: string): boolean => /^[A-Za-z0-9_.-]{1,200}$/.test(v);
const words = (v: string | undefined): string[] => [...new Set((v ?? '').split(',').map((w) => w.trim()).filter(Boolean))];
const badRequest = (message: string) => error(400, 'bad_request', message);

export const pictureRoutes: Route[] = [
  signedIn('GET', '/api/pictures', async ({ req, user, deps }) => {
    const q = req.query;
    const snap = await recordFor(req, deps);
    const { as, me } = viewOf(req, snap, user);

    const at = q.person ? positionOf(snap.index, q.person) : undefined;
    if (q.person && at === undefined) return error(404, 'not_found', 'That person is not in the record.');
    const person = at === undefined ? null : snap.index.people[at].id;
    const line = q.line ?? '';
    if (line !== '' && line !== 'ancestors') return badRequest('line can only be ancestors.');
    const kind = q.kind ?? '';
    if (!KINDS.includes(kind)) return badRequest(`kind must be one of ${KINDS.slice(1).join(', ')}.`);
    const typed = (q.q ?? '').trim();
    if (typed.length > 200) return badRequest('The search text is too long.');
    const ids = q.ids === undefined ? null : words(q.ids);
    if (ids && (!ids.length || ids.length > PICTURES_MAX_LIMIT || !ids.every(isMediaId))) return badRequest(`ids: up to ${PICTURES_MAX_LIMIT} picture ids, separated by commas.`);
    const first = words(q.first);
    if (first.length > 100 || !first.every(isId)) return badRequest('first: up to 100 person ids, separated by commas.');
    const order = q.order ?? '';
    if (order !== '' && order !== 'profile') return badRequest('order can only be profile.');
    if (order === 'profile' && !person) return badRequest('order=profile needs a person.');
    const around = q.around ?? '';
    if (around && !isMediaId(around)) return error(404, 'not_found', 'That picture is not in the record.');

    const leads = q.leads === '1' || q.leads === 'true';
    const all = q.all === '1' || q.all === 'true';
    // one person's pictures are not narrowed to a line, as on the Photos page
    let ancestors: Set<string> | null = null;
    if (line && !person) ancestors = new Set(as ? ancestryOf(snap.index, as)[leads ? 'leads' : 'proven'].map((a) => a.id) : []);

    const ask: PictureAsk = { person, ancestors, kind, q: typed, ids, all, first, profile: order === 'profile', keep: around };
    const list = listPictures(snap, ask);
    const offset = q.offset === undefined || q.offset === '' ? null : intParam(q.offset, 0, 0, 999_999_999);
    if (around && offset === null && !list.some((m) => m.id === around)) return error(404, 'not_found', snap.mediaById.has(around) ? 'That picture is not among these.' : 'That picture is not in the record.');
    const limit = intParam(q.limit, PICTURES_DEFAULT_LIMIT, 1, PICTURES_MAX_LIMIT);

    const key = shortHash(JSON.stringify([person, line, leads, kind, typed, ids, all, first, order, around, offset, limit]));
    return kept(req, viewTag(snap, `pictures-${key}`, as), () => JSON.stringify({ rev: snap.rev, as, ...picturesPage(snap, list, { offset, limit, around }, me) }));
  }),
];
