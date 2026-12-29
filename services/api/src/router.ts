/**
 * The one entry point for every request, whatever the transport: `createApp(base).handle(req)`.
 *
 * Order of checks for `/api/*`:
 *   1. CSRF rule for anything that is not a GET/HEAD (403);
 *   2. the route must be declared; unknown paths answer 401 to anonymous callers and 404 to
 *      signed-in ones, so the route list cannot be probed from outside;
 *   3. unless the route is declared `public`: a valid session (401 `unauthorized` / `expired`);
 *   4. `admin` routes: membership of the admins group (403);
 *   5. an account whose identity is not settled (not linked to a person, or "Is this you?" not yet
 *      answered): nothing but `GET /api/me`, signing out everywhere, how they sign in (`/api/auth/*`) and `/api/setup/*` (403 `unlinked` /
 *      `identity_required`), and for an admin the admin routes. While a request of theirs waits for an administrator, the
 *      routes of `WAITING` as well, on which they fill in the rest of their setup about themselves (core/waiting.ts).
 * `/s/*` (share links) is read without a sign-in and looks at no cookie or header (routes/shares.ts).
 * `/mcp`, `/oauth/*` and `/.well-known/*` go to their own modules, which do their own
 * authentication (bearer tokens, PKCE); the cookie CSRF rule does not apply to them.
 */
import { FORGET_COPIES, csrfOk } from './core/session';
import { isWaiting } from './core/waiting';
import type { AppDeps, BaseDeps } from './deps';
import { createDeps } from './deps';
import type { HttpReq, HttpRes } from './http';
import { HttpError, error, json } from './http';
import { handleMcp } from './mcp/index';
import { handleOAuth, oauthSiteRoutes } from './oauth/index';
import { actionRoutes } from './routes/actions';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { ownSignInRoutes } from './routes/own-sign-in';
import { familyRoutes } from './routes/family';
import { lookupRoutes } from './routes/lookup';
import { meRoutes } from './routes/me';
import { peopleRoutes } from './routes/people';
import { pictureRoutes } from './routes/pictures';
import { profileRoutes } from './routes/profile';
import { searchRoutes } from './routes/searches';
import { setupRoutes } from './routes/setup';
import { handleShareLink, shareRoutes } from './routes/shares';
import { suggestionRoutes } from './routes/suggestions';
import { treeRoutes } from './routes/tree';
import type { Route } from './routes/types';
import { open } from './routes/types';

const healthRoutes: Route[] = [open('GET', '/api/health', async () => json(200, { ok: true }))];

// `oauthSiteRoutes`: GET /api/auth/next (where to go after signing in; set by /oauth/authorize)
export const routes: readonly Route[] = [...healthRoutes, ...authRoutes, ...ownSignInRoutes, ...oauthSiteRoutes, ...meRoutes, ...setupRoutes, ...treeRoutes, ...peopleRoutes, ...pictureRoutes, ...lookupRoutes, ...familyRoutes, ...profileRoutes, ...searchRoutes, ...suggestionRoutes, ...actionRoutes, ...shareRoutes, ...adminRoutes];

/**
 * What an account that waits for an administrator to say who it is reaches beside its setup: its own name, and its own
 * homes, events and pictures. Each is about the caller alone, and says nothing of anybody in the record.
 */
export const WAITING: ReadonlySet<string> = new Set([
  'PATCH /api/me',
  'GET /api/me/story',
  'POST /api/me/story/events',
  'PATCH /api/me/story/events/:id',
  'DELETE /api/me/story/events/:id',
  'POST /api/me/story/pictures',
  'PATCH /api/me/story/pictures/:id',
  'DELETE /api/me/story/pictures/:id',
  'GET /api/story/pictures/:id/file',
  'POST /api/uploads',
]);

interface Compiled {
  route: Route;
  segments: string[];
}

const compiled: Compiled[] = routes.map((route) => ({ route, segments: route.path.split('/').filter(Boolean) }));

/** Matches a path against the table. `params` are percent-decoded; a bad encoding matches nothing. */
function match(method: string, path: string): { route: Route; params: Record<string, string> } | 'wrong-method' | null {
  const parts = path.split('/').filter(Boolean);
  let pathKnown = false;
  for (const c of compiled) {
    if (c.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      const seg = c.segments[i];
      if (seg.startsWith(':')) {
        try {
          params[seg.slice(1)] = decodeURIComponent(parts[i]);
        } catch {
          ok = false;
        }
      } else if (seg !== parts[i]) ok = false;
      if (!ok) break;
    }
    if (!ok) continue;
    if (c.route.method === method) return { route: c.route, params };
    pathKnown = true;
  }
  return pathKnown ? 'wrong-method' : null;
}

export interface App {
  deps: AppDeps;
  handle(req: HttpReq): Promise<HttpRes>;
}

export function createApp(base: BaseDeps): App {
  const deps = createDeps(base);
  const origins = [deps.config.siteOrigin, ...deps.config.extraOrigins];

  async function api(req: HttpReq): Promise<{ res: HttpRes; route: string }> {
    if (!csrfOk(req, origins)) return { res: error(403, 'forbidden', 'This request did not come from the site.'), route: 'csrf' };

    const found = match(req.method, req.path);
    if (found === null || found === 'wrong-method') {
      const session = await deps.sessions.fromRequest(req);
      if (!session.ok) return { res: error(401, session.reason === 'expired' ? 'expired' : 'unauthorized'), route: 'unknown' };
      return { res: found === null ? error(404, 'not_found') : error(405, 'method_not_allowed'), route: 'unknown' };
    }
    const { route, params } = found;
    if (route.access === 'public') return { res: await route.handler({ req, deps, params }), route: route.path };

    // whatever changes something is checked against the account as it is now
    const session = await deps.sessions.fromRequest(req, { fresh: req.method !== 'GET' && req.method !== 'HEAD' });
    if (!session.ok) return { res: error(401, session.reason === 'expired' ? 'expired' : 'unauthorized'), route: route.path };
    if (route.access === 'admin' && !session.user.isAdmin) return { res: error(403, 'forbidden'), route: route.path };
    // Until "Is this you?" is settled (the account has a person and its member has said yes) an
    // account gets no family data at all: its own account and the setup routes, nothing else. An
    // admin in that state also has the admin area (to link themselves or anyone else).
    // An administrator who is not linked yet reviews what members sent from the admin pages, and
    // so may open a member's picture (the route itself shows a waiting picture to its author and to administrators only).
    const adminReview = session.user.isAdmin && route.method === 'GET' && route.path === '/api/story/pictures/:id/file';
    // Signing out everywhere, and how they sign in (routes/own-sign-in.ts), show nothing and are theirs to do whoever they turn out to be.
    const own = (route.path === '/api/me' && route.method === 'GET') || route.path === '/api/me/sign-out-everywhere' || route.path.startsWith('/api/auth/');
    if (session.user.settled === false && route.access !== 'admin' && !adminReview && !own && !route.path.startsWith('/api/setup')) {
      if (WAITING.has(`${route.method} ${route.path}`) && (await isWaiting(deps.db, session.user.sub))) return { res: await route.handler({ req, deps, params, user: { ...session.user, waiting: true } }), route: route.path };
      // (the app does not ask in this state: a browser that does held the record until a moment ago)
      const res = session.user.unlinked
        ? error(403, 'unlinked', 'Your account is not linked to anyone in the family tree yet. Finish the first step of the setup, or ask an administrator to link it.', { headers: FORGET_COPIES })
        : error(403, 'identity_required', 'Confirm who you are in the family tree first: finish the first step of the setup.', { headers: FORGET_COPIES });
      return { res, route: route.path };
    }
    return { res: await route.handler({ req, deps, params, user: session.user }), route: route.path };
  }

  /**
   * The site is private, so nothing is to be crawled; the machine endpoints an assistant's own fetcher needs are
   * named as allowed, for fetchers that ask before they call. (Without this file the answer was the bucket's 403,
   * which some fetchers read as "everything is refused".) So are share links, for the apps that ask before they draw
   * a preview: those pages say noindex themselves, and one is only found by whoever was sent it.
   */
  function robots(req: HttpReq): HttpRes {
    if (req.method !== 'GET' && req.method !== 'HEAD') return error(405, 'method_not_allowed');
    const body = 'User-agent: *\nAllow: /mcp\nAllow: /oauth/\nAllow: /.well-known/\nAllow: /s/\nDisallow: /\n';
    return { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' }, body: req.method === 'HEAD' ? '' : body };
  }

  async function dispatch(req: HttpReq): Promise<{ res: HttpRes; route: string }> {
    const p = req.path;
    // a client that writes the address with a closing slash means the same endpoint
    if (p === '/mcp' || p === '/mcp/') return { res: await handleMcp(req, deps), route: '/mcp' };
    if (p === '/robots.txt') return { res: robots(req), route: 'robots' };
    if (p.startsWith('/oauth/') || p.startsWith('/.well-known/')) return { res: await handleOAuth(req, deps), route: 'oauth' };
    if (p.startsWith('/s/')) return handleShareLink(req, deps);
    if (p.startsWith('/api/')) return api(req);
    return { res: error(404, 'not_found'), route: 'unknown' };
  }

  return {
    deps,
    async handle(req) {
      const started = deps.now();
      let res: HttpRes;
      let route = 'unknown';
      try {
        ({ res, route } = await dispatch(req));
      } catch (e) {
        if (e instanceof HttpError) {
          res = error(e.status, e.code, e.message);
        } else {
          // Name only: messages from SDKs can carry identifiers.
          deps.log('error', { method: req.method, name: e instanceof Error ? e.name : 'unknown' });
          res = error(500, 'internal', 'Something went wrong. Please try again.');
        }
      }
      // an answer that does not say whether it may be kept is not to be: a browser may keep an error that says nothing
      if (res.headers?.['cache-control'] === undefined) res = { ...res, headers: { ...res.headers, 'cache-control': 'no-store' } };
      // a source with an address was added: its page is asked for now, once the write has gone through (it never fails the request)
      await deps.copies.start();
      // The path pattern, never the query string, body, cookies or headers.
      deps.log('request', { method: req.method, route, status: res.status, ms: deps.now() - started });
      return res;
    },
  };
}
