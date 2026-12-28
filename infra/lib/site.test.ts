// infra/lib/site.ts: the head tags of the sign-in page and of the invite links' page, and the CloudFront
// function that serves /invite.
//
//   npx tsx --test infra/lib/site.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { isApiPath, securityHeaders, servedAs } from '../../services/api/src/core/site-shell';
import { STATIC_CSP } from '../../tools/lib/static-csp';
import { headTags, siteTags } from '../../services/api/src/core/share-tags';
import { API_PATH_PATTERNS, INVITE_CARD_PATH, RESERVED_PATH_PREFIXES, SHARE_CARD_PATH, SPA_FALLBACK_CODE, Site, absoluteAssets, appCsp, inviteDescription, renderIndexHtml, renderInviteHtml } from './site';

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
  for (const uri of ['/photos', '/people/abel-rowan-1915', '/tree/pedigree/abel-rowan-1915/mabel-sedge-1882', '/account/signin', '/admin/changes', '/login', '/nothing-here', '/people/', '/shared/Zm9v-_x', '/stories/s', '/people/shared']) {
    assert.equal(run(uri, 'GET').uri, '/index.html', uri);
    assert.equal(run(uri, 'HEAD').uri, '/index.html', uri);
  }
  for (const uri of ['/api', '/api/me', '/oauth/authorize', '/mcp', '/.well-known/oauth-authorization-server', '/dist/main.js', '/dist/chunks', '/css', '/img/x', '/js/config.js', '/geo/states', '/data/index', '/p/abc', '/invite/abc', '/robots.txt', '/people/abel.json', '/s', '/s/abc', '/s/abc/image']) {
    assert.equal(run(uri, 'GET').uri, uri, uri);
  }
  assert.equal(run('/photos', 'POST').uri, '/photos', 'only GET and HEAD');
  /* nothing but the shell is ever substituted, whatever the path holds */
  for (const uri of ['/..', '/%2e%2e/etc', '/people/..%2f..%2fsecret', '//double', '/a/b/c/d/e/f']) {
    const r = run(uri, 'GET');
    assert.ok(r.uri === '/index.html' || r.uri === uri, uri);
  }
});

test('the CloudFront function: a picture whose id has a dot or a hyphen is still a page of the app', () => {
  for (const uri of ['/photos/rowan--abel-rowan-headstone', '/photos/rowan--mill.1915', '/photos/abel_rowan.jpg', '/photos/of/abel-rowan-1915']) assert.equal(run(uri, 'GET').uri, '/index.html', uri);
  assert.equal(run('/p/abel-rowan.jpg', 'GET').uri, '/p/abel-rowan.jpg');
});

test('absolute asset addresses: links, anchors and full URLs are left alone', () => {
  assert.equal(absoluteAssets('<link rel="stylesheet" href="css/site.css"><script src="dist/main.js"></script><img src="img/a.png">'), '<link rel="stylesheet" href="/css/site.css"><script src="/dist/main.js"></script><img src="/img/a.png">');
  const keep = '<a class="skip" href="#main">Skip</a><a href="#home">Home</a><link href="https://fonts.example/x" rel="stylesheet"><script src="/js/a.js"></script>';
  assert.equal(absoluteAssets(keep), keep);
});

test('share links: /s/* goes to the API, uncached and with stricter headers; /shared is a page of the app', () => {
  assert.ok(API_PATH_PATTERNS.includes('/s/*'));
  assert.ok((RESERVED_PATH_PREFIXES as readonly string[]).includes('s') && !(RESERVED_PATH_PREFIXES as readonly string[]).includes('shared'));

  const stack = new Stack(new App(), 'T', { env: { account: '111111111111', region: 'us-east-1' } });
  new Site(stack, 'Site', {
    domainName: 'family.example', siteTitle: 'Rowan family history', webDir: '/nowhere', apiOriginDomain: 'api.example', edgeKey: 'a-key',
    hostedZone: route53.HostedZone.fromHostedZoneAttributes(stack, 'Zone', { hostedZoneId: 'Z1', zoneName: 'family.example' }),
    dataBucket: new s3.Bucket(stack, 'Data'),
  });
  const template = Template.fromStack(stack);
  const [distribution] = Object.values(template.findResources('AWS::CloudFront::Distribution'));
  const behaviors = distribution.Properties.DistributionConfig.CacheBehaviors as Record<string, unknown>[];
  assert.deepEqual(behaviors.map((b) => b.PathPattern), [...API_PATH_PATTERNS]);
  const of = (path: string) => behaviors.find((b) => b.PathPattern === path)!;
  const { PathPattern: _s, ResponseHeadersPolicyId: shareHeaders, ...share } = of('/s/*');
  const { PathPattern: _a, ResponseHeadersPolicyId: apiHeaders, ...api } = of('/api/*');
  assert.deepEqual(share, api, 'the same origin, methods and cache policy as the API');
  assert.equal(share.CachePolicyId, '4135ea2d-6df8-44a3-9df3-4b5a84be39ad', 'the managed policy CachingDisabled');
  assert.notDeepEqual(shareHeaders, apiHeaders);

  // the API is told, with every request, that it comes from here (services/api/src/core/caller.ts)
  const origins = distribution.Properties.DistributionConfig.Origins as { DomainName: unknown; OriginCustomHeaders?: unknown }[];
  assert.deepEqual(origins.filter((o) => o.DomainName === 'api.example').map((o) => o.OriginCustomHeaders), [[{ HeaderName: 'x-fh-edge', HeaderValue: 'a-key' }]]);
  // IPv4 only: the firewall counts each IPv6 address by itself, and one home has more of them than can be counted
  assert.equal(distribution.Properties.DistributionConfig.IPV6Enabled, false);
  assert.deepEqual(Object.values(template.findResources('AWS::Route53::RecordSet')).map((r) => r.Properties.Type), ['A']);

  const policies = Object.values(template.findResources('AWS::CloudFront::ResponseHeadersPolicy')).map((r) => r.Properties.ResponseHeadersPolicyConfig);
  const strict = policies.filter((c) => c.SecurityHeadersConfig.ReferrerPolicy.ReferrerPolicy === 'no-referrer');
  assert.deepEqual([policies.length, strict.length], [2, 1]);
  assert.equal(strict[0].SecurityHeadersConfig.ContentSecurityPolicy.ContentSecurityPolicy, "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  assert.ok(strict[0].CustomHeadersConfig.Items.some((h: { Header: string; Value: string }) => h.Header === 'X-Robots-Tag' && h.Value === 'noindex, nofollow'));
});

test('the static build carries the same policy in its page, less what a <meta> and a folder of files cannot say', () => {
  const directives = (csp: string) => csp.split('; ').filter((d) => d !== "frame-ancestors 'none'" && d !== 'upgrade-insecure-requests');
  assert.deepEqual(directives(STATIC_CSP), directives(appCsp(['STORAGE'])).map((d) => d.replace(' STORAGE', '')));
});

test('the sign-in page has the very tags the API answers a share link with once its preview is over', () => {
  const card = { title: 'Rowan family history', origin: ORIGIN, withImage: true, tagline: 'Four families, one record.' };
  assert.ok(renderIndexHtml(TEMPLATE, card).includes(headTags(siteTags(card))));
  assert.ok(headTags(siteTags(card)).includes('content="Four families, one record. Relatives join by invitation."'));
});

test('a self-hosted site is served as CloudFront serves it: the same pages at the same addresses, the same headers', () => {
  // (services/api/src/disk/server.ts answers by `servedAs`, `isApiPath` and `securityHeaders`)
  for (const uri of ['/', '/photos', '/people/', '/people/abel-rowan-1915', '/invite', '/invite/', '/invite/abc', '/invites', '/css/site.css', '/css', '/dist/main.js', '/data/index', '/p/abc', '/people/abel.json', '/index.html', '/a/b.c/d', '//double', '/..', '/geo/states', '/photos/rowan--mill.1915', '/photos/abel_rowan.jpg', '/photos/of/abel-rowan']) {
    if (isApiPath(uri)) continue;
    const here = servedAs(uri), there = run(uri, 'GET');
    const said = 'redirect' in here ? here.redirect : 'page' in here ? `/${here.page}.html` : here.file;
    assert.equal(said, there.statusCode === 301 ? there.headers?.location.value : there.uri, uri);
  }
  for (const uri of ['/api/me', '/mcp', '/mcp/', '/oauth/token', '/.well-known/x', '/robots.txt', '/s/abc']) assert.ok(isApiPath(uri), uri);
  for (const uri of ['/api', '/mcpx', '/shared/abc', '/s', '/']) assert.ok(!isApiPath(uri), uri);

  const stack = new Stack(new App(), 'H', { env: { account: '111111111111', region: 'us-east-1' } });
  new Site(stack, 'Site', {
    domainName: 'family.example', siteTitle: 'Rowan family history', webDir: '/nowhere', apiOriginDomain: 'api.example', edgeKey: 'a-key',
    hostedZone: route53.HostedZone.fromHostedZoneAttributes(stack, 'Zone', { hostedZoneId: 'Z1', zoneName: 'family.example' }),
    dataBucket: new s3.Bucket(stack, 'Data'),
  });
  const configs = Object.values(Template.fromStack(stack).findResources('AWS::CloudFront::ResponseHeadersPolicy')).map((r) => r.Properties.ResponseHeadersPolicyConfig);
  for (const share of [false, true]) {
    const c = configs.find((x) => (x.SecurityHeadersConfig.ReferrerPolicy.ReferrerPolicy === 'no-referrer') === share), sec = c.SecurityHeadersConfig;
    const sent = {
      'strict-transport-security': `max-age=${sec.StrictTransportSecurity.AccessControlMaxAgeSec}${sec.StrictTransportSecurity.IncludeSubdomains ? '; includeSubDomains' : ''}`,
      ...(sec.ContentTypeOptions.Override ? { 'x-content-type-options': 'nosniff' } : {}),
      'x-frame-options': sec.FrameOptions.FrameOption,
      'referrer-policy': sec.ReferrerPolicy.ReferrerPolicy,
      ...Object.fromEntries(c.CustomHeadersConfig.Items.map((h: { Header: string; Value: string }) => [h.Header.toLowerCase(), h.Value])),
    };
    const { 'content-security-policy': csp, ...own } = securityHeaders({ https: true, share });
    assert.deepEqual(own, sent);
    // (the storage's hosts apart: a self-hosted site's pictures come from the site itself)
    assert.equal(csp, share ? sec.ContentSecurityPolicy.ContentSecurityPolicy : appCsp([]));
  }
  // on plain http, which only a home network has: nothing that would send a browser to an https that is not there
  assert.ok(!/upgrade-insecure|undefined| ;/.test(JSON.stringify(securityHeaders({ https: false }))) && !('strict-transport-security' in securityHeaders({ https: false })));
});
