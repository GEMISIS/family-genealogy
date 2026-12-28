/**
 * How many requests one address may make, and how long files that nobody uses are kept: the same numbers for a site on
 * AWS, where the web firewall and the buckets' lifecycle rules hold them (infra/lib/firewall.ts, infra/lib/storage.ts),
 * and for a self-hosted one, whose own process does (disk/limits.ts, disk/files.ts).
 */

/** How far back the firewall counts, in seconds, each time it looks at an address. */
export const RATE_WINDOW_SEC = 300;

/**
 * Requests one address may make in the window to what needs no sign-in and costs something or can be abused:
 * signing in, registering and password emails (/api/auth/*), an assistant's registration, consent page and tokens
 * (/oauth/*), and share links, whose card is drawn on request. A person signing in for the first time makes about
 * ten such requests, a browser renews its session about once an hour, and so does each connected assistant, so ten
 * relatives setting themselves up behind one home address stay under this. It is half a request a second.
 */
export const ANONYMOUS_LIMIT = 150;
export const ANONYMOUS_PATHS = ['/api/auth/*', '/oauth/register*', '/oauth/token*', '/oauth/authorize*', '/s/*'] as const;

/**
 * Requests one address may make in the window to anything at all, the site's own files included: just under 12 a second
 * on average, a fortieth of the API's own throttle (lib/api.ts): that holds dozens of addresses at this limit. Every request counts because CloudFront
 * chooses who answers by the path as it understands it, and a rule that named the API's paths could be told another
 * one (`/api/x%2f..%2f..%2fphotos` read as /photos here and went to the API there).
 *
 * To the API (3,000 of them): one page of the app is tens of requests, a first load of a very large record about 50
 * more (the people list in parts of 1,000), each picture scrolled into view is one, and an assistant at work a few a
 * second (900 in the window at three a second). A household doing all of that at once stays near half.
 * To the site's files (the other 500): a first load is 8 (the page, its icon, the stylesheet, js/config.js, main.js
 * and the three parts it imports), and everything there is to fetch, the globe, the 3D tree, the editors and the maps
 * with it, 20. A browser keeps them for five minutes, and moving about in the app fetches no page. So the 500 are the
 * whole site 25 times over in five minutes, for one home address.
 */
export const GENERAL_LIMIT = 3500;

export const BLOCK_WORDS = 'Too many requests from your connection. Please wait a few minutes and try again.\n';
/** On a blocked answer, so that the app tells it from the API's own throttle and does not ask again (web/src/retry.ts). */
export const BLOCK_HEADER = 'X-FH-Blocked';

/** Days a database export is kept; days an upload nobody used stays in quarantine (its row lives 2); days a file of a suggestion that was never approved is kept. */
export const EXPORT_RETENTION_DAYS = 35;
export const UPLOAD_QUARANTINE_DAYS = 3;
export const UPLOAD_ATTACHED_DAYS = 180;
/** Days the version before of a file that was written over is kept: pictures, and saved copies of sources. */
export const OLD_VERSION_DAYS = { data: 90, archive: 365 } as const;
