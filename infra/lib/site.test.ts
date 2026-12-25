// infra/lib/site.ts: the head tags of the sign-in page and of the invite links' page, and the CloudFront
// function that serves /invite.
//
//   npx tsx --test infra/lib/site.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { INVITE_CARD_PATH, SHARE_CARD_PATH, SPA_FALLBACK_CODE, absoluteAssets, inviteDescription, renderIndexHtml, renderInviteHtml } from './site';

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
  // only the head changes and the shell's own files are by absolute address (the page works at /people/x)
  const body = (h: string) => h.slice(h.indexOf('</head>'));
  assert.equal(body(html), body(absoluteAssets(TEMPLATE)));
  assert.ok(html.includes('href="/css/site.css"'));
  assert.ok(html.includes('src="/dist/main.js"') && html.includes('src="/js/config.js"') && html.includes('href="/img/favicon.svg"'));
  assert.ok(!/(?:href|src)="(?:css|js|dist|img)\//.test(html));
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

const run = (uri: string, method?: string): { uri?: string; statusCode?: number; headers?: Record<string, { value: string }> } => {
  const ctx: { result?: unknown } = {};
  vm.runInNewContext(`${SPA_FALLBACK_CODE}\nresult = handler({ request: { uri: ${JSON.stringify(uri)}${method ? `, method: ${JSON.stringify(method)}` : ''} } });`, ctx);
  return ctx.result as never;
};

test('the CloudFront function: /invite is the invite page, /invite/ goes to /invite, the rest as before', () => {
  assert.equal(run('/invite').uri, '/invite.html');
  assert.deepEqual([run('/invite/').statusCode, run('/invite/').headers?.location.value], [301, '/invite']);
  assert.equal(run('/').uri, '/index.html');
  assert.equal(run('/people').uri, '/index.html');
  assert.equal(run('/invites').uri, '/index.html');
  assert.equal(run('/css/site.css').uri, '/css/site.css');
  assert.equal(run('/dist/share-card-invite.png').uri, '/dist/share-card-invite.png');
});

test('the CloudFront function: clean addresses get the shell; the API, assets, the invite page and files do not', () => {
  for (const uri of ['/photos', '/people/abel-rowan-1915', '/tree/pedigree/abel-rowan-1915/mabel-sedge-1882', '/account/signin', '/admin/changes', '/login', '/nothing-here', '/people/']) {
    assert.equal(run(uri, 'GET').uri, '/index.html', uri);
    assert.equal(run(uri, 'HEAD').uri, '/index.html', uri);
  }
  for (const uri of ['/api', '/api/me', '/oauth/authorize', '/mcp', '/.well-known/oauth-authorization-server', '/dist/main.js', '/dist/chunks', '/css', '/img/x', '/js/config.js', '/geo/states', '/data/index', '/p/abc', '/invite/abc', '/robots.txt', '/people/abel.json']) {
    assert.equal(run(uri, 'GET').uri, uri, uri);
  }
  assert.equal(run('/photos', 'POST').uri, '/photos', 'only GET and HEAD');
  /* nothing but the shell is ever substituted, whatever the path holds */
  for (const uri of ['/..', '/%2e%2e/etc', '/people/..%2f..%2fsecret', '//double', '/a/b/c/d/e/f']) {
    const r = run(uri, 'GET');
    assert.ok(r.uri === '/index.html' || r.uri === uri, uri);
  }
});

test('absolute asset addresses: links, anchors and full URLs are left alone', () => {
  assert.equal(absoluteAssets('<link rel="stylesheet" href="css/site.css"><script src="dist/main.js"></script><img src="img/a.png">'), '<link rel="stylesheet" href="/css/site.css"><script src="/dist/main.js"></script><img src="/img/a.png">');
  const keep = '<a class="skip" href="#main">Skip</a><a href="#home">Home</a><link href="https://fonts.example/x" rel="stylesheet"><script src="/js/a.js"></script>';
  assert.equal(absoluteAssets(keep), keep);
});
