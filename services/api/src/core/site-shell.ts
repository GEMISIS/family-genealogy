/**
 * What the site is served with, wherever it runs: which paths are the API's, which addresses are pages of the app,
 * the page itself with its title and preview tags, and the security headers. CloudFront is set up from this
 * (infra/lib/site.ts) and the self-hosted server answers by it (disk/server.ts), so the two cannot drift apart.
 * Pure, and with no dependencies but the preview tags.
 */
import type { HeadTags } from './share-tags';
import { SHARE_PAGE_CSP, headTags, siteTags } from './share-tags';

// ---------------------------------------------------------------------------------------------
// headers
// ---------------------------------------------------------------------------------------------

/** How long a browser that has seen the site over https asks for it in no other way. */
export const HSTS_DAYS = 730;
/** On every answer, whatever it is. */
export const FIXED_HEADERS = { 'X-Robots-Tag': 'noindex, nofollow', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()' } as const;

/** The Content-Security-Policy of the app's pages. `storage`: the hosts pictures come from when that is not the site itself (the data bucket's, the regional one first). `https`: false only for a site on plain http. The static build carries the same as a <meta> (tools/lib/static-csp.ts). */
export const appCsp = (storage: readonly string[], https = true): string =>
  [
    "default-src 'self'",
    // scripts: our own bundle only (the map libraries are part of it). No inline, no eval, no other origin.
    "script-src 'self'",
    // stylesheets: our own + Google Fonts; inline style="" attributes only (no inline <style>)
    "style-src 'self' https://fonts.googleapis.com",
    "style-src-attr 'unsafe-inline'",
    "font-src 'self' https://fonts.gstatic.com",
    // images: our own, data:/blob: (generated), and presigned redirects to the data bucket
    ['img-src', "'self'", 'data:', 'blob:', ...storage].join(' '),
    // fetch: our own API, plus the data bucket's regional host for one thing only: the presigned PUT
    // that sends an attachment straight to the upload quarantine (the URL is signed by the API)
    ['connect-src', "'self'", ...storage.slice(0, 1)].join(' '),
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    // form-action deliberately unset: /oauth/authorize redirects to MCP clients' (localhost) callbacks
    ...(https ? ['upgrade-insecure-requests'] : []),
  ].join('; ');

/**
 * The headers of an answer of a server that sends them itself, lower case. `share`: a page under /s/, whose address is
 * the secret, so no page is told it, and which needs nothing but its own words.
 */
export function securityHeaders(opts: { https: boolean; share?: boolean }): Record<string, string> {
  return {
    ...(opts.https ? { 'strict-transport-security': `max-age=${HSTS_DAYS * 86400}; includeSubDomains` } : {}),
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': opts.share ? 'no-referrer' : 'same-origin',
    'content-security-policy': opts.share ? SHARE_PAGE_CSP : appCsp([], opts.https),
    ...Object.fromEntries(Object.entries(FIXED_HEADERS).map(([k, v]) => [k.toLowerCase(), v])),
  };
}

// ---------------------------------------------------------------------------------------------
// paths
// ---------------------------------------------------------------------------------------------

/** Paths served by the API (everything else is the static app shell). */
export const API_PATH_PATTERNS = ['/api/*', '/mcp', '/mcp/', '/oauth/*', '/.well-known/*', '/robots.txt', '/s/*'] as const;
/** Of those, the share links: read without a sign-in, with headers of their own (`ShareHeaders`). */
export const SHARE_PATH_PATTERN = '/s/*';

/**
 * Never uploaded to the site bucket: family data lives only in the private data bucket.
 * Patterns are relative to web/ (CDK asset globs). js/config.js is generated below.
 */
export const WEB_EXCLUDES = [
  'data', 'data/**', 'p', 'p/**', 'js/config.js', '.DS_Store', '**/.DS_Store',
  // the app's sources and build files: only the built bundle (web/dist, from `npm run build:web`) is deployed
  'src', 'src/**', 'build.ts', 'tsconfig.json',
];

/**
 * First path segments that are never the app's pages: the API's (sent to the API by their own behaviours, listed
 * so that a bare /api is not answered with the shell), the shell's asset folders, the invite page and the share links
 * (/s/<token>; where they lead, /shared/<token>, is a page of the app). Kept in step with RESERVED_PREFIXES in
 * web/src/nav-core.ts.
 */
export const RESERVED_PATH_PREFIXES = ['api', 'oauth', 'mcp', '.well-known', 'dist', 'css', 'img', 'js', 'geo', 'data', 'p', 'invite', 's'] as const;

/** Whether a path is the API's to answer (`API_PATH_PATTERNS`). */
export const isApiPath = (path: string): boolean => API_PATH_PATTERNS.some((p) => (p.endsWith('*') ? path.startsWith(p.slice(0, -1)) : path === p));

/**
 * What a path outside the API's is answered with: a page of the app, the invite links' page, the place /invite/ is sent
 * to, or the file of that name. The CloudFront function says the same in its own language (infra/lib/site.ts
 * `SPA_FALLBACK_CODE`; a test there holds the two together). A picture's address ends in its id, which may have a dot:
 * under /photos everything is a page.
 */
export function servedAs(path: string): { page: 'index' | 'invite' } | { redirect: string } | { file: string } {
  if (path === '/invite') return { page: 'invite' };
  if (path === '/invite/') return { redirect: '/invite' };
  const first = path.split('/')[1] ?? '';
  if (path === '/index.html' || first === 'photos' || (!(RESERVED_PATH_PREFIXES as readonly string[]).includes(first) && !path.slice(path.lastIndexOf('/') + 1).includes('.'))) return { page: 'index' };
  return { file: path };
}

// ---------------------------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------------------------

/**
 * The shell's own files by absolute address (css/site.css → /css/site.css), so that the page works at any depth of
 * clean address (/people/abel-rowan-1915). Links, anchors (#main) and full URLs are left alone. The static build
 * keeps web/index.html's relative addresses: it is opened from any folder.
 */
export function absoluteAssets(html: string): string {
  return html.replace(/(<(?:link|script|img)\b[^>]*?\s(?:href|src)=")(?![a-z][a-z0-9+.-]*:|\/|#)([^"]+")/gi, (_m, a: string, b: string) => `${a}/${b}`);
}

/** The invite links' own card (scripts/share-card.ts writes it beside the main one). */
export const INVITE_CARD_PATH = 'dist/share-card-invite.png';
/**
 * Invite links are https://<site>/invite#<code>: the path gives them their own preview card (fetchers run no
 * JavaScript and never see the fragment), and the code stays in the fragment, which no server is sent. The page
 * is the same app shell, uploaded under this key; the CloudFront function serves it for /invite.
 */
export const INVITE_PAGE_KEY = 'invite.html';

/** What an invite link's card says. The short name reads as "the Rowan family history"; a full title is used as it is. */
export function inviteDescription(title: string, shortName?: string): string {
  const what = shortName && shortName.trim() ? `the ${shortName.trim()} family history` : title;
  return `You have been invited to ${what}: a private record of the family tree, stories and photographs. Open the link to join.`;
}

/**
 * The public sign-in page with its title and link-preview tags filled in. Preview bots do not run
 * JavaScript, so this must be in the HTML served at /. Only the site title and generic words appear.
 * Without an image (CI has none) the card tags are left out.
 */
export function renderIndexHtml(html: string, opts: { title: string; origin: string; withImage: boolean; tagline?: string }): string {
  return renderShell(html, siteTags(opts));
}

/**
 * The page served at /invite: the same shell, with "You're invited" in its title and card. Names come from the
 * deployment's configuration only. Without its image (CI has none) the card tags are left out.
 */
export function renderInviteHtml(html: string, opts: { title: string; shortName?: string; origin: string; withImage: boolean }): string {
  const pageTitle = `You\u2019re invited \u00b7 ${opts.title}`;
  return renderShell(html, { pageTitle, siteTitle: opts.title, description: inviteDescription(opts.title, opts.shortName), url: opts.origin + '/invite', image: opts.withImage ? `${opts.origin}/${INVITE_CARD_PATH}` : null, imageAlt: pageTitle });
}

function renderShell(html: string, tags: HeadTags): string {
  // a function replacer: the values may contain "$"
  return absoluteAssets(html).replace(/<title>[^<]*<\/title>/, () => headTags(tags));
}

/** js/config.js: what the app has to know before it asks the API anything. */
export const runtimeConfig = (c: { title: string; shortName?: string; geo: boolean; noMail?: true }): string => `window.FH = ${JSON.stringify({ mode: 'api', title: c.title, ...(c.shortName ? { shortName: c.shortName } : {}), geo: c.geo, ...(c.noMail ? { noMail: true } : {}) })};\n`;
