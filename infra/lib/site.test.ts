// infra/lib/site.ts: the head tags of the sign-in page and of the invite links' page, and the CloudFront
// function that serves /invite.
//
//   npx tsx --test infra/lib/site.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { INVITE_CARD_PATH, SHARE_CARD_PATH, SPA_FALLBACK_CODE, inviteDescription, renderIndexHtml, renderInviteHtml } from './site';

const TEMPLATE = readFileSync(join(import.meta.dirname, '..', '..', 'web', 'index.html'), 'utf8');
const ORIGIN = 'https://family.example';

test('the invite page: "You\'re invited" title, its own description, address and card; the rest of the shell as it was', () => {
  const html = renderInviteHtml(TEMPLATE, { title: 'Rowan and Linden family history', shortName: 'Rowan', origin: ORIGIN, withImage: true });
  assert.match(html, /<title>You’re invited · Rowan and Linden family history<\/title>/);
  assert.ok(html.includes('<meta property="og:title" content="You’re invited · Rowan and Linden family history">'));
  assert.ok(html.includes('<meta property="og:site_name" content="Rowan and Linden family history">'));
  assert.ok(html.includes('You have been invited to the Rowan family history: a private record of the family tree, stories and photographs. Open the link to join.'));
  assert.ok(html.includes(`<meta property="og:url" content="${ORIGIN}/invite">`));
  assert.ok(html.includes(`<meta property="og:image" content="${ORIGIN}/${INVITE_CARD_PATH}">`));
  assert.ok(!html.includes(SHARE_CARD_PATH));
  // only the head changes: the same stylesheet and scripts, by the same relative addresses
  const body = (h: string) => h.slice(h.indexOf('</head>'));
  assert.equal(body(html), body(TEMPLATE));
  assert.ok(html.includes('href="css/site.css"'));
});

test('without a short name the title is used as it is; without an image no card tags; everything is escaped', () => {
  assert.equal(inviteDescription('The Alder Family'), 'You have been invited to The Alder Family: a private record of the family tree, stories and photographs. Open the link to join.');
  const html = renderInviteHtml(TEMPLATE, { title: 'A <b> & "C"', origin: ORIGIN, withImage: false });
  assert.ok(!html.includes('<b>'));
  assert.ok(html.includes('A &lt;b&gt; &amp; &quot;C&quot;'));
  assert.ok(!html.includes('og:image'));
  assert.ok(html.includes('<meta name="twitter:card" content="summary">'));
});

test('the sign-in page is unchanged in what it says', () => {
  const html = renderIndexHtml(TEMPLATE, { title: 'Rowan family history', origin: ORIGIN, withImage: true });
  assert.match(html, /<title>Rowan family history<\/title>/);
  assert.ok(html.includes(`<meta property="og:url" content="${ORIGIN}/">`));
  assert.ok(html.includes(`<meta property="og:image" content="${ORIGIN}/${SHARE_CARD_PATH}">`));
  assert.ok(!html.includes('invited'));
});

test('the CloudFront function: /invite is the invite page, /invite/ goes to /invite, the rest as before', () => {
  const run = (uri: string): { uri?: string; statusCode?: number; headers?: Record<string, { value: string }> } => {
    const ctx: { result?: unknown } = {};
    vm.runInNewContext(`${SPA_FALLBACK_CODE}\nresult = handler({ request: { uri: ${JSON.stringify(uri)} } });`, ctx);
    return ctx.result as never;
  };
  assert.equal(run('/invite').uri, '/invite.html');
  assert.deepEqual([run('/invite/').statusCode, run('/invite/').headers?.location.value], [301, '/invite']);
  assert.equal(run('/').uri, '/index.html');
  assert.equal(run('/people').uri, '/index.html');
  assert.equal(run('/invites').uri, '/index.html');
  assert.equal(run('/css/site.css').uri, '/css/site.css');
  assert.equal(run('/dist/share-card-invite.png').uri, '/dist/share-card-invite.png');
});
