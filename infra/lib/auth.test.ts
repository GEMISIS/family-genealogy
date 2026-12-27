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
