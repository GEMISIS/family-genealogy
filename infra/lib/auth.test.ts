// infra/lib/auth.ts: the app client has a secret, and it is nowhere but in Cognito.
//
//   npx tsx --test infra/lib/auth.test.ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import type { DeployConfig } from './config';
import { FamilyHistoryStack } from './family-history-stack';

const webDir = mkdtempSync(join(tmpdir(), 'fh-web-'));
after(() => rmSync(webDir, { recursive: true, force: true }));
writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><head><title>Family history</title></head><body></body></html>');
const config: DeployConfig = { awsProfile: 'default', account: '111111111111', region: 'us-east-1', domainName: 'family.example', hostedZoneName: 'family.example', siteTitle: 'Rowan family history', siteShortName: '', siteTagline: '', siteCredit: '', emailFrom: 'no-reply@family.example', emailViaSes: false, selfContributions: 'approve-first', dbRecoveryDays: 7, budgetUsd: 10, webFirewall: true, offline: true };
const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
const template = Template.fromStack(new FamilyHistoryStack(app, 'T', { config, webDir, env: { account: config.account, region: config.region } }));

test('one app client, with a secret, that only the server-side sign-in and the refresh may use', () => {
  const clients = Object.values(template.findResources('AWS::Cognito::UserPoolClient'));
  assert.equal(clients.length, 1);
  assert.equal(clients[0].Properties.GenerateSecret, true);
  assert.deepEqual([...clients[0].Properties.ExplicitAuthFlows].sort(), ['ALLOW_ADMIN_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']);
});

test('the secret is not in the template: nothing asks for it, and the function is given only the client id', () => {
  assert.doesNotMatch(JSON.stringify(template.toJSON()), /ClientSecret|describeUserPoolClient/);
  const env = Object.values(template.findResources('AWS::Lambda::Function')).flatMap((f) => Object.keys(f.Properties.Environment?.Variables ?? {}));
  assert.ok(env.includes('USER_POOL_CLIENT_ID'));
  assert.deepEqual(env.filter((k) => /SECRET/i.test(k)), []);
});

test('one role may read it, on this pool only', () => {
  const may = Object.entries(template.findResources('AWS::IAM::Policy')).flatMap(([id, p]) => (p.Properties.PolicyDocument.Statement as { Action: string | string[]; Resource: unknown }[]).filter((s) => [s.Action].flat().some((a) => a === 'cognito-idp:DescribeUserPoolClient' || a === 'cognito-idp:*' || a === '*')).map((s) => ({ id, resource: s.Resource })));
  assert.equal(may.length, 1);
  const [pool] = Object.keys(template.findResources('AWS::Cognito::UserPool'));
  assert.deepEqual(may[0].resource, { 'Fn::GetAtt': [pool, 'Arn'] });
  assert.match(may[0].id, /^Api/);
});

// --- with the site's own mail (emailViaSes) ---------------------------------------------------------------
const mailing = (over: Partial<DeployConfig>) => {
  const c = { ...config, emailViaSes: true, ...over };
  return Template.fromStack(new FamilyHistoryStack(new App({ context: { 'aws:cdk:bundling-stacks': [] } }), 'T', { config: c, webDir, env: { account: c.account, region: c.region } }));
};
const poolOf = (t: Template) => Object.entries(t.findResources('AWS::Cognito::UserPool'))[0];

test('emailed codes: the pool has what Cognito asks for them, and is the same pool', () => {
  const [offId, off] = poolOf(template), [onId, on] = poolOf(mailing({}));
  assert.deepEqual([...on.Properties.EnabledMfas].sort(), ['EMAIL_OTP', 'SOFTWARE_TOKEN_MFA']);
  assert.equal(on.Properties.MfaConfiguration, 'ON');
  assert.equal(on.Properties.UserPoolTier, 'ESSENTIALS');
  assert.equal(on.Properties.EmailConfiguration.EmailSendingAccount, 'DEVELOPER');
  // never by email alone, which Cognito does not combine with codes by email
  assert.deepEqual(on.Properties.AccountRecoverySetting.RecoveryMechanisms.map((m: { Name: string }) => m.Name), ['verified_email', 'verified_phone_number']);
  // a pool that is replaced takes every account with it: the same logical id, kept on deletion, and what cannot be changed in place unchanged
  assert.equal(onId, offId);
  for (const k of ['UsernameAttributes', 'AliasAttributes', 'UsernameConfiguration', 'Schema', 'UserPoolName']) assert.deepEqual(on.Properties[k], off.Properties[k], k);
  assert.deepEqual([on.DeletionPolicy, on.UpdateReplacePolicy, on.Properties.DeletionProtection], ['Retain', 'Retain', 'ACTIVE']);
});

test('what comes back: the api sends with a configuration set, may use no other, and the alert topic hears of bounces and complaints', () => {
  const quiet = mailing({}), told = mailing({ alertEmail: 'alerts@family.example' });
  for (const t of [quiet, told]) {
    const [[set, { Properties }]] = Object.entries(t.findResources('AWS::SES::ConfigurationSet'));
    assert.deepEqual([...Properties.SuppressionOptions.SuppressedReasons].sort(), ['BOUNCE', 'COMPLAINT']);
    const env = Object.values(t.findResources('AWS::Lambda::Function')).map((f) => f.Properties.Environment?.Variables ?? {}).filter((v) => v.EMAIL_CONFIGURATION_SET);
    assert.deepEqual(env.map((v) => v.EMAIL_CONFIGURATION_SET), [{ Ref: set }]);
    const may = Object.values(t.findResources('AWS::IAM::Policy')).flatMap((p) => p.Properties.PolicyDocument.Statement as { Action: string; Resource: unknown; Condition?: unknown }[]).filter((s) => s.Action === 'ses:SendEmail');
    assert.equal(may.length, 1);
    assert.equal((may[0].Resource as unknown[]).length, 2);
    assert.ok(JSON.stringify(may[0].Resource).includes(`configuration-set/","${set}"`) || JSON.stringify(may[0].Resource).includes(set));
    assert.deepEqual(may[0].Condition, { StringEquals: { 'ses:FromAddress': 'no-reply@family.example' } });
    assert.deepEqual(Object.values(t.findResources('AWS::CloudWatch::Alarm')).map((a) => a.Properties.MetricName).filter((m) => /Reputation/.test(m ?? '')).sort(), ['Reputation.BounceRate', 'Reputation.ComplaintRate']);
  }
  assert.equal(Object.keys(quiet.findResources('AWS::SES::ConfigurationSetEventDestination')).length, 0);
  const [destination] = Object.values(told.findResources('AWS::SES::ConfigurationSetEventDestination'));
  assert.deepEqual(destination.Properties.EventDestination.MatchingEventTypes, ['bounce', 'complaint']);
  const statements = Object.values(told.findResources('AWS::SNS::TopicPolicy'))[0].Properties.PolicyDocument.Statement as { Principal: { Service?: string }; Condition?: Record<string, Record<string, unknown>> }[];
  const ses = statements.find((s) => s.Principal.Service === 'ses.amazonaws.com');
  assert.ok(ses?.Condition?.StringEquals['aws:SourceArn']);
});
