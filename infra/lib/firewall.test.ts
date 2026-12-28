// infra/lib/firewall.ts: the two limits per address in front of CloudFront, and the site with them switched off.
//
//   npx tsx --test infra/lib/firewall.test.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { after, test } from 'node:test';
import { App, Validations } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { fromApiGatewayV2 } from '../../services/api/src/http';
import { BLOCKED_HEADER } from '../../web/src/retry';
import type { DeployConfig } from './config';
import { maxConcurrency } from './config';
import { FamilyHistoryStack } from './family-history-stack';
import { API_PATH_PATTERNS } from './site';
import { ANONYMOUS_LIMIT, ANONYMOUS_PATHS, ANONYMOUS_RULE, BLOCK_HEADER, FIREWALL_NAME, GENERAL_LIMIT, GENERAL_RULE, RATE_WINDOW_SEC } from './firewall';

const webDir = mkdtempSync(join(tmpdir(), 'fh-web-'));
after(() => rmSync(webDir, { recursive: true, force: true }));
writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><head><title>Family history</title></head><body></body></html>');

const config: DeployConfig = { awsProfile: 'default', account: '111111111111', region: 'us-east-1', domainName: 'family.example', hostedZoneName: 'family.example', siteTitle: 'Rowan family history', siteShortName: '', siteTagline: '', siteCredit: '', emailFrom: 'no-reply@family.example', emailViaSes: false, selfContributions: 'approve-first', dbRecoveryDays: 7, budgetUsd: 10, webFirewall: true, offline: true };

function synth(over: Partial<DeployConfig> = {}) {
  // without bundling: the template is what is looked at, not the code
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const c = { ...config, ...over };
  const stack = new FamilyHistoryStack(app, 'T', { config: c, webDir, env: { account: c.account, region: c.region } });
  const template = Template.fromStack(stack);
  const only = (type: string) => Object.entries(template.findResources(type));
  const acknowledged = stack.node.findAll().flatMap((n) => n.node.metadata).filter((m) => m.type === Validations.ACKNOWLEDGED_RULES_METADATA_KEY).flatMap((m) => Object.entries(m.data as Record<string, string>));
  return {
    template,
    only,
    cfr2: acknowledged.filter(([id]) => id.endsWith('CFR2')).map(([, reason]) => reason),
    distribution: only('AWS::CloudFront::Distribution')[0][1].Properties.DistributionConfig,
    throttle: only('AWS::ApiGatewayV2::Stage')[0][1].Properties.DefaultRouteSettings,
  };
}

interface Match { RegexMatchStatement: { FieldToMatch: unknown; RegexString: string; TextTransformations: { Priority: number; Type: string }[] } }
interface Rule {
  Name: string;
  Statement: { RateBasedStatement: { AggregateKeyType: string; Limit: number; EvaluationWindowSec: number; ScopeDownStatement?: { OrStatement: { Statements: Match[] } } } };
  Action: unknown;
  VisibilityConfig: unknown;
}

const on = synth();
const [[aclId, acl]] = on.only('AWS::WAFv2::WebACL');
const rules = acl.Properties.Rules as Rule[];

/** What AWS says each transformation does (developer guide, "Using text transformations in AWS WAF"). One the rules come to use has to be added here. */
const decoded = (s: string): string => s.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
const TRANSFORM: Record<string, (s: string) => string> = {
  LOWERCASE: (s) => s.toLowerCase(),
  URL_DECODE: decoded,
  // multiple slashes, self-references and back-references that are not at the beginning
  NORMALIZE_PATH: (s) => posix.normalize(s),
};
/** Whether a rule counts a request for a path, as WAF reads it: each condition after its own transformations, in their order. */
const counts = (name: string, path: string): boolean => {
  const scope = rules.find((r) => r.Name === name)!.Statement.RateBasedStatement.ScopeDownStatement;
  return !scope || scope.OrStatement.Statements.some(({ RegexMatchStatement: m }) => {
    const seen = [...m.TextTransformations].sort((x, y) => x.Priority - y.Priority).reduce((v, t) => {
      assert.ok(TRANSFORM[t.Type], t.Type);
      return TRANSFORM[t.Type](v);
    }, path);
    return new RegExp(m.RegexString).test(seen);
  });
};

test('one web ACL for CloudFront, attached to the distribution, that lets through whatever no rule blocks', () => {
  assert.equal(on.only('AWS::WAFv2::WebACL').length, 1);
  assert.equal(acl.Properties.Scope, 'CLOUDFRONT');
  assert.deepEqual(acl.Properties.DefaultAction, { Allow: {} });
  assert.deepEqual(on.distribution.WebACLId, { 'Fn::GetAtt': [aclId, 'Arn'] });
  // nothing that adds a charge of its own: no rule groups, no logging
  assert.ok(!JSON.stringify(acl.Properties.Rules).includes('RuleGroup'));
  assert.equal(on.only('AWS::WAFv2::LoggingConfiguration').length, 0);
});

test('two rate limits, each counted per client address over five minutes', () => {
  assert.deepEqual(
    rules.map((r) => [r.Name, r.Statement.RateBasedStatement.AggregateKeyType, r.Statement.RateBasedStatement.Limit, r.Statement.RateBasedStatement.EvaluationWindowSec]),
    [
      [ANONYMOUS_RULE, 'IP', ANONYMOUS_LIMIT, RATE_WINDOW_SEC],
      [GENERAL_RULE, 'IP', GENERAL_LIMIT, RATE_WINDOW_SEC],
    ],
  );
  assert.deepEqual([ANONYMOUS_LIMIT, GENERAL_LIMIT, RATE_WINDOW_SEC], [150, 3500, 300]);
  // three dozen addresses, each at the general limit and so never blocked, leave the family more than the whole throttle was without the firewall
  assert.ok(on.throttle.ThrottlingRateLimit - 36 * (GENERAL_LIMIT / RATE_WINDOW_SEC) >= 50);
});

test('the general limit is on every request there is; the strict one on what needs no sign-in', () => {
  assert.equal(rules.find((r) => r.Name === GENERAL_RULE)!.Statement.RateBasedStatement.ScopeDownStatement, undefined);
  const anonymous = ['/api/auth/login', '/api/auth/register', '/api/auth/resend', '/api/auth/forgot', '/api/auth/mfa/code', '/api/auth/refresh', '/oauth/register', '/oauth/token', '/oauth/authorize', '/s/abc', '/s/abc/image'];
  for (const p of anonymous) assert.ok(counts(ANONYMOUS_RULE, p), p);
  const other = ['/api/me', '/api/people', '/api/media/file/a.jpg', '/api/health', '/api/authors', '/mcp', '/mcp/', '/oauth/revoke', '/oauth/connections', '/.well-known/oauth-authorization-server', '/robots.txt',
    '/', '/index.html', '/invite', '/dist/main.js', '/css/site.css', '/geo/countries-110m.json', '/photos', '/people/abel-rowan-1915', '/shared/abc', '/stories', '/sources', '/people/s/x', '/api/people/api/auth/x'];
  for (const p of other) assert.ok(!counts(ANONYMOUS_RULE, p), p);
});

test('no way of writing a path keeps a request out of the count', () => {
  for (const p of ['/api/x%2f..%2f..%2fphotos', '/oauth/x%2f..%2f..%2fphotos', '/.well-known/x%2f..%2f..%2fphotos', '/mcp%2f..%2fphotos']) assert.ok(counts(GENERAL_RULE, p), p);
  for (const p of [
    '/%2e/api/auth/login', '/api/auth/..%2fauth/login', '/api/AUTH/login', '/API/auth/login', '//api/auth/login', '/api//auth/login', '/api/auth/login/', '/api/auth/login;x=1', '/api/./auth/login', '/api/%61uth/login', '/api/auth%2flogin', '/api/auth%2Flogin',
    '/x/../api/auth/login', '/x/%2e%2e/api/auth/login', '/api/auth/x%2f..%2f..%2f..%2fphotos', '/s/x%2f..%2f..%2fphotos', '//s/x%2f..%2f..%2fphotos', '/%73/x%2f..%2f..%2fphotos', '//%73//x%2f..%2f..%2fphotos', '/x/../%73/a%2f..%2f..%2fphotos', '/oauth/%72egister', '/oauth/register;x=1',
  ]) assert.ok(counts(ANONYMOUS_RULE, p), p);
});

test('whatever the API would take for a path without a sign-in is under the strict limit, however it was written', () => {
  // CloudFront sends the path on as it was written, and the gateway hands the function that or the decoded form; the function's own reading of it is `path`
  const served = (raw: string): boolean => [raw, decoded(raw)].some((rawPath) => ANONYMOUS_PATHS.some((p) => fromApiGatewayV2({ rawPath, requestContext: { http: { method: 'GET' } } }).path.startsWith(p.replace(/\*$/, ''))));
  let seed = 7;
  const pick = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const hex = (c: string): string => `%${c.charCodeAt(0).toString(16)[pick(2) ? 'toUpperCase' : 'toLowerCase']().padStart(2, '0')}`;
  const ways: ((s: string) => string)[] = [
    (s) => { const i = pick(s.length - 1) + 1; return s[i] === '%' || /%.?$/.test(s.slice(0, i)) ? s : s.slice(0, i) + hex(s[i]) + s.slice(i + 1); },
    (s) => { const at = [...s.matchAll(/\//g)].map((m) => m.index); const i = at[pick(at.length)]; return s.slice(0, i) + ['//', '/./', '/x/../', '/%2e/', '/x/%2e%2e/', '/x/..%2f'][pick(6)] + s.slice(i + 1); },
    (s) => s + ['/', ';x=1', '%2f..%2f..%2f..%2fphotos', '/..%2f..%2fx', '//'][pick(5)],
  ];
  let checked = 0;
  for (let n = 0; n < 40000; n++) {
    let p = ['/api/auth/login', '/oauth/register', '/oauth/token', '/oauth/authorize', '/s/Zm9v-_x', '/s/Zm9v-_x/image'][pick(6)];
    for (let k = pick(5); k >= 0; k--) p = ways[pick(ways.length)](p);
    if (!served(p)) continue;
    checked++;
    assert.ok(counts(ANONYMOUS_RULE, p), p);
  }
  assert.ok(checked > 5000, String(checked));
});

test('a blocked request gets 429 with plain words and when to come back', () => {
  for (const r of rules) {
    assert.deepEqual(r.Action, { Block: { CustomResponse: { ResponseCode: 429, CustomResponseBodyKey: 'slow-down', ResponseHeaders: [{ Name: 'Retry-After', Value: '300' }, { Name: 'X-FH-Blocked', Value: '1' }] } } }, r.Name);
  }
  assert.equal(BLOCK_HEADER, BLOCKED_HEADER, 'the header the app looks for');
  const body = acl.Properties.CustomResponseBodies['slow-down'];
  assert.equal(body.ContentType, 'TEXT_PLAIN');
  assert.match(body.Content, /wait a few minutes and try again/);
  assert.doesNotMatch(body.Content, /</);
});

test('metrics on, and no request kept as a sample: the path of a share link is its secret', () => {
  for (const r of rules) assert.deepEqual(r.VisibilityConfig, { CloudWatchMetricsEnabled: true, MetricName: r.Name, SampledRequestsEnabled: false });
  assert.deepEqual(acl.Properties.VisibilityConfig, { CloudWatchMetricsEnabled: true, MetricName: FIREWALL_NAME, SampledRequestsEnabled: false });
  assert.deepEqual(acl.Properties.DataProtectionConfig.DataProtections, [
    { Field: { FieldType: 'SINGLE_HEADER', FieldKeys: ['authorization', 'cookie'] }, Action: 'SUBSTITUTION' },
    { Field: { FieldType: 'QUERY_STRING' }, Action: 'SUBSTITUTION' },
  ]);
});

test('with the firewall the throttle is roomier and no "no WAF" finding is acknowledged', () => {
  assert.deepEqual(on.throttle, { ThrottlingBurstLimit: 1000, ThrottlingRateLimit: 500 });
  assert.deepEqual(on.cfr2, []);
});

test('the alarm on blocked requests is made only when there is somewhere to send it', () => {
  const blocked = (s: ReturnType<typeof synth>) => s.only('AWS::CloudWatch::Alarm').map(([, a]) => a.Properties).filter((p) => p.Namespace === 'AWS/WAFV2');
  // the api, the export, and the two on what becomes of the mail
  assert.equal(on.only('AWS::CloudWatch::Alarm').length, 4);
  assert.equal(blocked(on).length, 0);

  const told = synth({ alertEmail: 'owner@family.example' });
  assert.equal(told.only('AWS::CloudWatch::Alarm').length, 5);
  const [alarm] = blocked(told);
  assert.deepEqual([alarm.MetricName, alarm.Statistic, alarm.Period, alarm.Threshold, alarm.TreatMissingData], ['BlockedRequests', 'Sum', 300, 20, 'notBreaching']);
  assert.deepEqual(alarm.Dimensions, [{ Name: 'Rule', Value: 'ALL' }, { Name: 'WebACL', Value: FIREWALL_NAME }]);
  assert.equal(alarm.AlarmActions.length, 1);
});

test('switched off: no web ACL, no alarm for it, the lower throttle, and the finding says what that leaves open', () => {
  const off = synth({ webFirewall: false, alertEmail: 'owner@family.example' });
  assert.equal(off.only('AWS::WAFv2::WebACL').length, 0);
  assert.equal(off.distribution.WebACLId, undefined);
  assert.equal(off.only('AWS::CloudWatch::Alarm').length, 4);
  assert.deepEqual(off.throttle, { ThrottlingBurstLimit: 50, ThrottlingRateLimit: 20 });
  assert.equal(off.cfr2.length, 1);
  assert.match(off.cfr2[0], /webFirewall: false/);
  assert.match(off.cfr2[0], /burst 50 \/ 20 rps/);
  assert.match(off.cfr2[0], /one bucket for the whole API/);
  assert.match(off.cfr2[0], /one anonymous client can use it up and hold the site at 429/);
});

test('the api function runs as many at once as the config says, and has no reservation unless it says so', () => {
  const reserved = (s: ReturnType<typeof synth>) => s.only('AWS::Lambda::Function').map(([, f]) => f.Properties.ReservedConcurrentExecutions).filter((n) => n !== undefined);
  assert.deepEqual(reserved(on), []);
  const capped = synth({ apiMaxConcurrency: 50 });
  assert.deepEqual(reserved(capped), [50]);
  assert.equal(capped.only('AWS::Lambda::Function').find(([, f]) => f.Properties.ReservedConcurrentExecutions === 50)?.[1].Properties.Description, 'Family history API, MCP server and OAuth server');
  assert.deepEqual([maxConcurrency(undefined), maxConcurrency(null), maxConcurrency(50)], [undefined, undefined, 50]);
  for (const bad of [0, 9, 1001, 12.5, '50', true]) assert.throws(() => maxConcurrency(bad), /apiMaxConcurrency/);
});

test('the function is given the key that CloudFront shows it, and it is written in no output', () => {
  const key = { 'Fn::Select': [2, { 'Fn::Split': ['/', { Ref: 'AWS::StackId' }] }] };
  const [api] = on.only('AWS::Lambda::Function').map(([, f]) => f.Properties).filter((p) => p.Environment?.Variables?.EDGE_KEY);
  assert.deepEqual(api.Environment.Variables.EDGE_KEY, key);
  const headers = (on.distribution.Origins as { OriginCustomHeaders?: { HeaderName: string; HeaderValue: unknown }[] }[]).flatMap((o) => o.OriginCustomHeaders ?? []);
  assert.deepEqual(headers, [{ HeaderName: 'x-fh-edge', HeaderValue: key }]);
  assert.ok(!JSON.stringify(on.template.toJSON().Outputs).includes('AWS::StackId'));
});

interface Behaviour { PathPattern?: string; TargetOriginId: string }
interface Origin { Id: string; S3OriginConfig?: unknown; OriginCustomHeaders?: { HeaderName: string; HeaderValue: unknown }[] }
/** The paths CloudFront sends on to anything but the site's own bucket without the header the function asks for. */
const withoutTheKey = (d: { DefaultCacheBehavior: Behaviour; CacheBehaviors: Behaviour[]; Origins: Origin[] }): string[] =>
  [d.DefaultCacheBehavior, ...d.CacheBehaviors].filter((b) => {
    const to = d.Origins.find((o) => o.Id === b.TargetOriginId)!;
    return !to.S3OriginConfig && !(to.OriginCustomHeaders ?? []).some((h) => h.HeaderName === 'x-fh-edge' && JSON.stringify(h.HeaderValue).includes('AWS::StackId'));
  }).map((b) => b.PathPattern ?? '(default)');

test('every path CloudFront sends to the API carries the key: one without it would be refused', () => {
  const d = on.distribution;
  assert.deepEqual(withoutTheKey(d), []);
  // all of them go to the API and nothing else does
  const api = d.Origins.filter((o: Origin) => !o.S3OriginConfig);
  assert.equal(api.length, 1);
  assert.match(JSON.stringify(api[0].DomainName), /execute-api/);
  assert.deepEqual(d.CacheBehaviors.filter((b: Behaviour) => b.TargetOriginId === api[0].Id).map((b: Behaviour) => b.PathPattern), [...API_PATH_PATTERNS]);
  // and the check sees one that is added beside them with an origin of its own
  const { OriginCustomHeaders: _key, ...bare } = api[0];
  assert.deepEqual(withoutTheKey({ ...d, Origins: [...d.Origins, { ...bare, Id: 'another' }], CacheBehaviors: [...d.CacheBehaviors, { PathPattern: '/new/*', TargetOriginId: 'another' }] }), ['/new/*']);
});

test('the api function is the only one the gateway reaches, and none has an address of its own', () => {
  const [[apiFn]] = on.only('AWS::Lambda::Function').filter(([, f]) => f.Properties.Environment?.Variables?.EDGE_KEY);
  const integrations = on.only('AWS::ApiGatewayV2::Integration').map(([, i]) => i.Properties.IntegrationUri);
  assert.deepEqual(integrations, [{ 'Fn::GetAtt': [apiFn, 'Arn'] }]);
  const gateway = on.only('AWS::Lambda::Permission').map(([, p]) => p.Properties).filter((p) => p.Principal === 'apigateway.amazonaws.com');
  assert.deepEqual([...new Set(gateway.map((p) => JSON.stringify(p.FunctionName)))], [JSON.stringify({ 'Fn::GetAtt': [apiFn, 'Arn'] })]);
  assert.equal(on.only('AWS::Lambda::Url').length, 0);
});
