/**
 * The HTML the authorization server shows: the consent page, the list of connected apps and a
 * plain error page.
 *
 * These pages run under the site's strict Content-Security-Policy, so there is no script, no
 * `<style>` element, no `style=""` attribute and no event handler anywhere in them. They link
 * `/css/site.css` and remain usable when it does not load. Every value that did not come from this
 * file goes through `esc`. They name no one in the family except the person who is signed in, and
 * they never show the site title (it may be a family name).
 */
import type { HttpRes } from '../http';

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** No scripts at all, styles and fonts as on the rest of the site, and no framing. `form-action` is left open on purpose (see docs/spec.md). */
const PAGE_CSP =
  "default-src 'none'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self'; " +
  "base-uri 'none'; frame-ancestors 'none'";

export function page(status: number, title: string, body: string, extra?: { cookies?: string[]; head?: string }): HttpRes {
  const doc =
    '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    '<meta name="robots" content="noindex, nofollow">\n' +
    `<title>${esc(title)} · Family history</title>\n` +
    '<link rel="icon" type="image/svg+xml" href="/img/favicon.svg">\n' +
    `<link rel="stylesheet" href="/css/site.css">\n${extra?.head ?? ''}</head>\n<body>\n` +
    `<main class="wrap auth">\n<div class="auth-card">\n${body}\n</div>\n</main>\n</body>\n</html>\n`;
  const res: HttpRes = {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      pragma: 'no-cache',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      // Not `no-referrer`: with that policy browsers send `Origin: null` on the form post, and the
      // post is only accepted from this site's own origin.
      'referrer-policy': 'same-origin',
      'content-security-policy': PAGE_CSP,
    },
    body: doc,
  };
  if (extra?.cookies && extra.cookies.length) res.cookies = extra.cookies;
  return res;
}

/** A dead end the person can read. `detail` is one of this module's fixed texts, never request data. */
export function errorPage(status: number, heading: string, detail: string): HttpRes {
  return page(
    status,
    heading,
    `<h1>${esc(heading)}</h1>\n<p>${esc(detail)}</p>\n` +
      '<p class="note">Nothing was shared. You can close this page, go back to the app you were connecting and try again.</p>\n' +
      '<p><a href="/">Go to the family history site</a></p>',
  );
}

/**
 * Sends the browser on to an app listening on this device (`http://127.0.0.1:…`) without a redirect.
 *
 * The site's Content-Security-Policy has `upgrade-insecure-requests`, and browsers apply that to a
 * form submission and to every redirect that follows it: a `303` from the consent form to
 * `http://127.0.0.1:1234/callback` would be rewritten to `https://…` and never reach the app. A
 * page that moves on by itself (and offers a link) is an ordinary navigation, which is left alone.
 * `url` is a redirect URI that matched the client's registration, with the response parameters added.
 */
export function continuePage(url: string): HttpRes {
  return page(
    200,
    'Returning to the app',
    '<h1>Returning to the app</h1>\n<p>You can go back to the app now. If it does not continue by itself, use the button.</p>\n' +
      `<p><a class="btn" href="${esc(url)}">Continue to the app</a></p>`,
    { head: `<meta http-equiv="refresh" content="0;url=${esc(url)}">\n` },
  );
}

export interface ConsentView {
  /** What the client calls itself (unverified), or null. */
  clientName: string | null;
  /** For a client identified by a metadata URL: the host of that URL. */
  clientHost?: string;
  /** Host (and port) the browser is sent to afterwards. */
  redirectHost: string;
  redirectIsLoopback: boolean;
  /** The signed-in person's own name. */
  userName: string;
  /** Hidden fields of the form, in order. */
  fields: [name: string, value: string][];
  formAction: string;
  /** An administrator whose assistants may act with their rights: offer that for this app (a tick, off). */
  offerAdmin: boolean;
}

export function consentPage(v: ConsentView): HttpRes {
  const client = v.clientName ? `<b>${esc(v.clientName)}</b>` : 'this app';
  const hidden = v.fields.map(([k, val]) => `<input type="hidden" name="${esc(k)}" value="${esc(val)}">`).join('\n');
  const identity = v.clientHost
    ? `<li>The app is identified by the address <b>${esc(v.clientHost)}</b>. Its name is the app's own description.</li>`
    : '<li>The app gave this name itself when it registered. This site has not checked who made it.</li>';
  const destination = v.redirectIsLoopback
    ? `<li>After you choose, your browser goes to an app on this device: <b>${esc(v.redirectHost)}</b>.</li>`
    : `<li>After you choose, your browser goes to: <b>${esc(v.redirectHost)}</b>.</li>`;
  const caution = v.redirectIsLoopback
    ? '<p class="flash"><b>Check before you allow.</b> Only continue if you started connecting an app yourself, on this device, a moment ago. If this page appeared unexpectedly, choose Deny.</p>'
    : '<p class="flash"><b>Check before you allow.</b> Only continue if you started connecting this app yourself and you recognise the address above. If this page appeared unexpectedly, choose Deny.</p>';
  const unless = v.offerAdmin ? ', unless you switch that on below' : '';
  const admin = v.offerAdmin
    ? '<label class="switch" for="oa-admin"><input type="checkbox" id="oa-admin" name="admin" value="yes" aria-describedby="oa-admin-can"><span>Let this app act as an administrator</span></label>\n' +
      '<div id="oa-admin-can" class="note"><p>Leave it off unless you want this app to do an administrator’s work for you. With it on, the app can, in your name:</p>\n<ul>\n' +
      '<li>add to pages and change them at once, without a review;</li>\n' +
      '<li>decide what relatives have sent for review;</li>\n' +
      '<li>see everyone’s accounts, with their email addresses, link them to people in the tree, and disable them;</li>\n' +
      '<li>make and withdraw invites.</li>\n</ul>\n' +
      '<p>You can switch it on or off for this app later, on your account page.</p></div>\n'
    : '';
  const body =
    '<h1>Connect an app</h1>\n' +
    `<p>Allow ${client} to read the family record and send suggestions as <b>${esc(v.userName)}</b>?</p>\n` +
    `<ul>\n${identity}\n${destination}\n</ul>\n` +
    `${caution}\n` +
    '<h2 class="h3">If you allow it</h2>\n<ul>\n' +
    '<li>The app can read the family record as you see it when signed in: people, relationships, stories and sources, including what is recorded about living relatives.</li>\n' +
    `<li>The app can send suggestions in your name. An administrator reviews every one before anything is added${unless}.</li>\n` +
    `<li>The app cannot change the record and has no administrator rights${unless}. It can never see your password.</li>\n` +
    '<li>Access lasts until you remove it, or until the app has gone unused for 60 days. You can remove it at any time under <a href="/oauth/connections">Connected apps</a>.</li>\n' +
    '</ul>\n' +
    `<form method="post" action="${esc(v.formAction)}" class="form">\n${hidden}\n${admin}` +
    '<div class="actions">\n' +
    '<button class="btn" type="submit" name="decision" value="allow">Allow</button>\n' +
    '<button class="btn quiet" type="submit" name="decision" value="deny">Deny</button>\n' +
    '</div>\n</form>\n' +
    `<p class="note">Signed in as ${esc(v.userName)}. If that is not you, choose Deny and sign out on the site first.</p>`;
  return page(200, 'Connect an app', body);
}

export interface ConnectionView {
  id: string;
  /** Client name (unverified) or a neutral description. */
  client: string;
  detail: string;
  refreshed: string;
  lastUsed: string | null;
  /** It may act as an administrator at the moment. */
  admin: boolean;
}

export function connectionsPage(v: { userName: string; csrf: string; connections: ConnectionView[]; removed?: boolean }): HttpRes {
  const day = (iso: string | null): string => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : 'not yet');
  const rows = v.connections
    .map(
      (c) =>
        '<li>\n' +
        `<p><b>${esc(c.client)}</b><br><span class="note">${esc(c.detail)} · last renewed ${esc(day(c.refreshed))} · last used ${esc(day(c.lastUsed))}${c.admin ? ' · may act as an administrator' : ''}</span></p>\n` +
        '<form method="post" action="/oauth/connections" class="form">\n' +
        `<input type="hidden" name="csrf" value="${esc(v.csrf)}">\n<input type="hidden" name="grant" value="${esc(c.id)}">\n` +
        '<button class="btn quiet small" type="submit">Remove access</button>\n</form>\n</li>',
    )
    .join('\n');
  const body =
    '<h1>Connected apps</h1>\n' +
    (v.removed ? '<p class="flash" role="status">Access removed. That app can no longer read the family record or send suggestions.</p>\n' : '') +
    `<p>Apps that ${esc(v.userName)} has allowed to read the family record and send suggestions through the MCP server.</p>\n` +
    (rows
      ? `<ul>\n${rows}\n</ul>\n`
      : '<p class="note">No apps are connected by sign-in at the moment.</p>\n') +
    (v.connections.some((c) => c.admin) ? '<p class="note">Which apps may act as an administrator is chosen on your account page, under AI assistant.</p>\n' : '') +
    '<p class="note">Personal access tokens are separate: create and revoke them on your account page.</p>\n' +
    '<p><a href="/account">Back to your account</a></p>';
  return page(200, 'Connected apps', body);
}
