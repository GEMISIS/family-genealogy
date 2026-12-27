/** What the routes that read the record in memory share: which record to answer from, its ETags, and whose view it is. */
import { createHash } from 'node:crypto';
import { positionOf } from '../core/slugs';
import type { Viewer } from '../core/relative';
import { viewerOf } from '../core/relative';
import type { Snapshot } from '../core/snapshot';
import { VIEW_SHAPE, defaultView } from '../core/viewer';
import type { SessionUser } from '../core/types';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import { HttpError } from '../http';

export function etagMatches(req: HttpReq, etag: string): boolean {
  const header = req.headers['if-none-match'];
  if (!header) return false;
  return header
    .split(',')
    .map((t) => t.trim().replace(/^W\//, '').replace(/^"|"$/g, ''))
    .some((t) => t === etag || t === '*');
}

/** An answer the browser keeps and asks about again each time: 304 while `tag` still stands, and then the body is never made. */
export function kept(req: HttpReq, tag: string, body: () => string): HttpRes {
  const headers = { etag: `"${tag}"`, 'cache-control': 'private, no-cache' };
  if (etagMatches(req, tag)) return { status: 304, headers };
  return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...headers }, body: body() };
}

/**
 * The record to answer from. `?rev=` is the newest record the asker has seen: an instance still holding an
 * older one reads again first, so that answers from several instances agree. Throws 400 for a `rev` that is no number.
 */
export async function recordFor(req: HttpReq, deps: AppDeps): Promise<Snapshot> {
  const { rev = '' } = req.query;
  if (rev !== '' && !/^\d{1,12}$/.test(rev)) throw new HttpError(400, 'bad_request', 'rev is a whole number.');
  const snap = await deps.tree.get();
  if (Number(rev) <= snap.rev) return snap;
  deps.tree.invalidate();
  return deps.tree.get();
}

/**
 * Whose view of the people an answer gives: `?as=` (an id, or the word of an address), else the member's own
 * person, else the first root. Anyone in the record may be looked from; anyone else is refused as their page
 * is (404). `me` is null only in a record with no root, for a member with no person.
 */
export function viewOf(req: HttpReq, snap: Snapshot, user: SessionUser): { as: string | null; me: Viewer | null } {
  const word = req.query.as ?? '';
  const at = word === '' ? undefined : positionOf(snap.index, word);
  if (word !== '' && at === undefined) throw new HttpError(404, 'not_found', 'That person is not in the record.');
  const as = at === undefined ? defaultView(snap, user.personId) : snap.index.people[at].id;
  return { as, me: viewerOf(snap, as) };
}

/** The ETag of an answer about people: its shape, the record, which answer it is, and whose view. */
export function viewTag(snap: Snapshot, key: string, as: string | null): string {
  return `k${VIEW_SHAPE}-${snap.etag}-${key}-${encodeURIComponent(as ?? '')}`;
}

/** Words of any length as a short, header-safe part of an ETag. */
export const shortHash = (s: string): string => createHash('sha256').update(s).digest('base64url').slice(0, 16);
