/**
 * Share links (core/shares.ts has the rules).
 *
 * `/s/<token>` and `/s/<token>/image` are read without a sign-in, by messaging apps mostly. They look at
 * no cookie and no header: the answer is the same for everyone. A link that shows nothing (unknown, over,
 * stopped, its target hidden or gone) gets `nothing`, built here once from the site's own tags and card.
 *
 * `/api/shares…` is for signed-in members in the browser. Like every `/api` route it reads the session
 * cookie only, so a bearer token (an assistant's) is refused there, and there is no MCP tool for it.
 */
import { SHARE_TOKEN_RE } from '../core/shares';
import { SHARE_CARD_PATH, SHARE_PAGE_CSP, escapeHtml, headTags, siteTags, type HeadTags } from '../core/share-tags';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import { error, json, readJsonBody } from '../http';
import type { Route } from './types';
import { signedIn } from './types';

/** On every answer under /s/, whatever it is. (CloudFront sends the same, and HSTS: infra/lib/site.ts `ShareHeaders`.) */
const HEADERS: Readonly<Record<string, string>> = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': SHARE_PAGE_CSP,
};

/**
 * The page: tags for whoever fetches it, and the way on for a person, which is a page of the app and asks
 * for a sign-in. No script and no style. `next` is the token as it was asked for, when it has a token's
 * shape; anything else asked for is not repeated.
 */
function page(token: string, tags: HeadTags): HttpRes {
  const next = `/shared/${SHARE_TOKEN_RE.test(token) ? token : 'unknown'}`;
  const body = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    headTags(tags),
    `<meta http-equiv="refresh" content="0; url=${escapeHtml(next)}">`,
    '</head>',
    `<body><p><a href="${escapeHtml(next)}">Open it on the family site</a> (you will be asked to sign in)</p></body>`,
    '</html>',
    '',
  ].join('\n');
  return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...HEADERS }, body };
}

/** What a link that shows nothing answers: the site's own tags, and for the picture the site's own card, by its public address. */
const nothing = {
  page: (deps: AppDeps, token: string): HttpRes => page(token, siteCard(deps)),
  image: (deps: AppDeps): HttpRes => (deps.config.shareCard ? { status: 302, headers: { location: `${deps.config.siteOrigin}/${SHARE_CARD_PATH}`, ...HEADERS } } : { status: 404, headers: { ...HEADERS } }),
};
const siteCard = ({ config }: AppDeps): HeadTags => siteTags({ title: config.siteTitle, origin: config.siteOrigin, withImage: config.shareCard === true, tagline: config.siteTagline });

/** Everything under `/s/`. `route` is the pattern for the log: never the token. */
export async function handleShareLink(req: HttpReq, deps: AppDeps): Promise<{ res: HttpRes; route: string }> {
  const [, , token = '', rest, ...more] = req.path.split('/');
  const route = rest === undefined ? '/s/:token' : rest === 'image' && !more.length ? '/s/:token/image' : '/s';
  // refused by shape alone, before anything is looked up
  if (!token || route === '/s') return { res: error(404, 'not_found'), route: '/s' };
  if (req.method !== 'GET' && req.method !== 'HEAD') return { res: error(405, 'method_not_allowed'), route };

  let res: HttpRes;
  if (route === '/s/:token') {
    const p = await deps.shares.preview(token);
    const site = siteCard(deps);
    const url = `${deps.config.siteOrigin}/s/${token}`;
    // a target without a picture of its own has the site's card, by the address the site's own pages give it
    res = p ? page(token, { ...site, pageTitle: p.title, description: p.description, url, imageAlt: p.title, ...(p.picture ? { image: `${url}/image`, ownPicture: true } : {}) }) : nothing.page(deps, token);
  } else {
    const bytes = await deps.shares.picture(token);
    res = bytes ? { status: 200, headers: { 'content-type': 'image/jpeg', ...HEADERS }, bytes } : nothing.image(deps);
  }
  return { res: req.method === 'HEAD' ? { status: res.status, headers: res.headers } : res, route };
}

const noSuchLink = (): HttpRes => error(404, 'not_found', 'That link leads nowhere: it is not one of ours, or what it was for is no longer in the record.');

export const shareRoutes: Route[] = [
  signedIn('GET', '/api/shares', async ({ user, deps }) => json(200, await deps.shares.listOpen(user))),

  signedIn('POST', '/api/shares', async ({ req, user, deps }) => json(201, await deps.shares.create(user, readJsonBody(req)))),

  signedIn('GET', '/api/shares/:token', async ({ params, deps }) => {
    const found = await deps.shares.resolve(params.token);
    return found ? json(200, found) : noSuchLink();
  }),

  // another member's link answers as one that does not exist
  signedIn('POST', '/api/shares/:id/stop', async ({ params, user, deps }) => {
    const done = await deps.shares.stop(user, params.id);
    return done ? json(200, done) : error(404, 'not_found', 'That is not a link of yours.');
  }),
];
