// The copy function (infra/lib/family-history-stack.ts CopyFn): it fetches addresses members give, so what
// it may do is held to the least there is.
//
//   npx tsx --test infra/lib/copy-function.test.ts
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
// without bundling: the template is what is looked at, not the code
const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
const template = Template.fromStack(new FamilyHistoryStack(app, 'T', { config, webDir, env: { account: config.account, region: config.region } }));

interface Statement { Action: string | string[]; Resource: unknown }
const functionOf = (id: string) => Object.entries(template.findResources('AWS::Lambda::Function')).find(([k]) => k.startsWith(id))!;
const statementsOf = (id: string): Statement[] => Object.entries(template.findResources('AWS::IAM::Policy')).filter(([k]) => k.startsWith(`${id}Role`)).flatMap(([, p]) => p.Properties.PolicyDocument.Statement as Statement[]);

test('the copy function may write its own log, connect to the database and put objects under web/, nothing else', () => {
  const may = statementsOf('CopyFn');
  assert.deepEqual(may.flatMap((s) => s.Action).sort(), ['dsql:DbConnect', 'logs:CreateLogStream', 'logs:PutLogEvents', 's3:PutObject']);
  const put = may.find((s) => s.Action === 's3:PutObject')!;
  assert.match(JSON.stringify(put.Resource), /ArchiveBucket[^"]*","Arn"\]\},"\/web\/\*"/);
  const [, fn] = functionOf('CopyFn');
  assert.deepEqual(Object.keys(fn.Properties.Environment.Variables).filter((k) => !k.startsWith('AWS_')).sort(), ['ARCHIVE_BUCKET', 'DSQL_DB_ROLE', 'DSQL_ENDPOINT']);
  assert.equal(fn.Properties.Environment.Variables.DSQL_DB_ROLE, 'fh_copier');
  assert.equal(fn.Properties.VpcConfig, undefined);
});

test('it runs on a schedule and when the api function asks, and a run that fails is not repeated by itself', () => {
  const [id] = functionOf('CopyFn');
  const [apiId, api] = functionOf('ApiFn');
  assert.ok(apiId);
  assert.deepEqual(api.Properties.Environment.Variables.COPY_FUNCTION, { Ref: id });
  assert.ok(statementsOf('ApiFn').some((s) => s.Action === 'lambda:InvokeFunction' && JSON.stringify(s.Resource).includes(id)));
  const rules = Object.values(template.findResources('AWS::Events::Rule')).filter((r) => JSON.stringify(r.Properties.Targets).includes(id));
  assert.deepEqual(rules.map((r) => r.Properties.ScheduleExpression), ['cron(40 1/6 * * ? *)']);
  template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', { FunctionName: { Ref: id }, MaximumRetryAttempts: 0 });
});
