// infra/lib/firewall.ts: the two limits per address in front of CloudFront, and the site with them switched off.
//
//   npx tsx --test infra/lib/firewall.test.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { App, Validations } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import type { DeployConfig } from './config';
import { FamilyHistoryStack } from './family-history-stack';
import { ANONYMOUS_LIMIT, ANONYMOUS_RULE, FIREWALL_NAME, GENERAL_LIMIT, GENERAL_RULE, RATE_WINDOW_SEC } from './firewall';
import { API_PATH_PATTERNS } from './site';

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

interface Match { ByteMatchStatement: { FieldToMatch: unknown; PositionalConstraint: string; SearchString: string; TextTransformations: { Type: string }[] } }
interface Rule {
  Name: string;
  Statement: { RateBasedStatement: { AggregateKeyType: string; Limit: number; EvaluationWindowSec: number; ScopeDownStatement: { OrStatement: { Statements: Match[] } } } };
  Action: unknown;
  VisibilityConfig: unknown;
}

const on = synth();
const [[aclId, acl]] = on.only('AWS::WAFv2::WebACL');
const rules = acl.Properties.Rules as Rule[];

/** Whether a rule's conditions hold for a path, as WAF reads them once its transformations have been applied. */
const counts = (name: string, path: string): boolean =>
  rules.find((r) => r.Name === name)!.Statement.RateBasedStatement.ScopeDownStatement.OrStatement.Statements.some(({ ByteMatchStatement: m }) =>
    m.PositionalConstraint === 'EXACTLY' ? path === m.SearchString : path.startsWith(m.SearchString),
  );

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
  assert.deepEqual([ANONYMOUS_LIMIT, GENERAL_LIMIT, RATE_WINDOW_SEC], [150, 3000, 300]);
  for (const r of rules) {
    for (const { ByteMatchStatement: m } of r.Statement.RateBasedStatement.ScopeDownStatement.OrStatement.Statements) {
      assert.deepEqual(m.FieldToMatch, { UriPath: {} });
      assert.deepEqual(m.TextTransformations.map((t) => t.Type), ['URL_DECODE', 'NORMALIZE_PATH']);
    }
  }
  // one address at the general limit is a small part of the API's own bucket
  assert.ok(GENERAL_LIMIT / RATE_WINDOW_SEC <= on.throttle.ThrottlingRateLimit / 5);
});

test('the strict limit is on what needs no sign-in; the general one on everything the API answers', () => {
  const anonymous = ['/api/auth/login', '/api/auth/register', '/api/auth/resend', '/api/auth/forgot', '/api/auth/mfa/code', '/api/auth/refresh', '/oauth/register', '/oauth/token', '/oauth/authorize', '/s/abc', '/s/abc/image'];
  for (const p of anonymous) assert.deepEqual([counts(ANONYMOUS_RULE, p), counts(GENERAL_RULE, p)], [true, true], p);
  const app = ['/api/me', '/api/people', '/api/media/file/a.jpg', '/api/health', '/api/authors', '/mcp', '/mcp/', '/oauth/revoke', '/oauth/connections', '/.well-known/oauth-authorization-server', '/robots.txt'];
  for (const p of app) assert.deepEqual([counts(ANONYMOUS_RULE, p), counts(GENERAL_RULE, p)], [false, true], p);
  // a path CloudFront is told to send to the API is never outside the general limit
  for (const pattern of API_PATH_PATTERNS) assert.ok(counts(GENERAL_RULE, pattern.replace('*', 'x')), pattern);
});

test('the static site is under neither limit', () => {
  for (const p of ['/', '/index.html', '/invite', '/invite.html', '/dist/main.js', '/dist/share-card.png', '/css/site.css', '/js/config.js', '/img/favicon.svg', '/geo/countries-110m.json', '/photos', '/people/abel-rowan-1915', '/shared/abc', '/stories']) {
    assert.deepEqual([counts(ANONYMOUS_RULE, p), counts(GENERAL_RULE, p)], [false, false], p);
  }
});

test('a blocked request gets 429 with plain words and when to come back', () => {
  for (const r of rules) {
    assert.deepEqual(r.Action, { Block: { CustomResponse: { ResponseCode: 429, CustomResponseBodyKey: 'slow-down', ResponseHeaders: [{ Name: 'Retry-After', Value: '300' }] } } }, r.Name);
  }
  const body = acl.Properties.CustomResponseBodies['slow-down'];
  assert.equal(body.ContentType, 'TEXT_PLAIN');
  assert.match(body.Content, /wait a few minutes and try again/);
  assert.doesNotMatch(body.Content, /</);
});

test('metrics on; only blocked requests are sampled, with cookies, tokens and query strings blanked', () => {
  for (const r of rules) assert.deepEqual(r.VisibilityConfig, { CloudWatchMetricsEnabled: true, MetricName: r.Name, SampledRequestsEnabled: true });
  assert.deepEqual(acl.Properties.VisibilityConfig, { CloudWatchMetricsEnabled: true, MetricName: FIREWALL_NAME, SampledRequestsEnabled: false });
  assert.deepEqual(acl.Properties.DataProtectionConfig.DataProtections, [
    { Field: { FieldType: 'SINGLE_HEADER', FieldKeys: ['authorization', 'cookie'] }, Action: 'SUBSTITUTION' },
    { Field: { FieldType: 'QUERY_STRING' }, Action: 'SUBSTITUTION' },
  ]);
});

test('with the firewall the throttle is roomier and no "no WAF" finding is acknowledged', () => {
  assert.deepEqual(on.throttle, { ThrottlingBurstLimit: 100, ThrottlingRateLimit: 50 });
  assert.deepEqual(on.cfr2, []);
});

test('the alarm on blocked requests is made only when there is somewhere to send it', () => {
  const blocked = (s: ReturnType<typeof synth>) => s.only('AWS::CloudWatch::Alarm').map(([, a]) => a.Properties).filter((p) => p.Namespace === 'AWS/WAFV2');
  assert.equal(on.only('AWS::CloudWatch::Alarm').length, 2);
  assert.equal(blocked(on).length, 0);

  const told = synth({ alertEmail: 'owner@family.example' });
  assert.equal(told.only('AWS::CloudWatch::Alarm').length, 3);
  const [alarm] = blocked(told);
  assert.deepEqual([alarm.MetricName, alarm.Statistic, alarm.Period, alarm.Threshold, alarm.TreatMissingData], ['BlockedRequests', 'Sum', 300, 20, 'notBreaching']);
  assert.deepEqual(alarm.Dimensions, [{ Name: 'Rule', Value: 'ALL' }, { Name: 'WebACL', Value: FIREWALL_NAME }]);
  assert.equal(alarm.AlarmActions.length, 1);
});

test('switched off: no web ACL, no alarm for it, the lower throttle, and the finding says what that leaves open', () => {
  const off = synth({ webFirewall: false, alertEmail: 'owner@family.example' });
  assert.equal(off.only('AWS::WAFv2::WebACL').length, 0);
  assert.equal(off.distribution.WebACLId, undefined);
  assert.equal(off.only('AWS::CloudWatch::Alarm').length, 2);
  assert.deepEqual(off.throttle, { ThrottlingBurstLimit: 50, ThrottlingRateLimit: 20 });
  assert.equal(off.cfr2.length, 1);
  assert.match(off.cfr2[0], /webFirewall: false/);
  assert.match(off.cfr2[0], /burst 50 \/ 20 rps/);
  assert.match(off.cfr2[0], /one bucket for the whole API/);
  assert.match(off.cfr2[0], /one anonymous client can use it up and hold the site at 429/);
});
