// infra/lib/api.ts: what the access log keeps of a request.
//
//   npx tsx --test infra/lib/api.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { Api } from './api';

test('the throttle is one bucket for the whole API, and the WAF finding is acknowledged in those words', () => {
  const stack = new Stack(new App(), 'T');
  new Api(stack, 'Api', { handler: new lambda.Function(stack, 'F', { runtime: lambda.Runtime.NODEJS_LATEST, handler: 'index.handler', code: lambda.Code.fromInline('x') }) });
  const [stage] = Object.values(Template.fromStack(stack).findResources('AWS::ApiGatewayV2::Stage'));
  assert.deepEqual(stage.Properties.DefaultRouteSettings, { ThrottlingBurstLimit: 50, ThrottlingRateLimit: 20 });
  assert.equal(stage.Properties.RouteSettings, undefined);
  // if the throttle is ever split, or a WAF added, this text is to be written anew
  const said = readFileSync(join(import.meta.dirname, 'nag.ts'), 'utf8').split('\n').find((l) => l.includes("'CFR2'"))!;
  assert.match(said, /one bucket for the whole API/);
  assert.match(said, /one anonymous client can use it up and hold the site at 429/);
  assert.doesNotMatch(said, /bounded/);
});

test('the access log holds no path, query or header: a share link is its token', () => {
  const stack = new Stack(new App(), 'T');
  new Api(stack, 'Api', { handler: new lambda.Function(stack, 'F', { runtime: lambda.Runtime.NODEJS_LATEST, handler: 'index.handler', code: lambda.Code.fromInline('x') }) });
  const [stage] = Object.values(Template.fromStack(stack).findResources('AWS::ApiGatewayV2::Stage'));
  const format = stage.Properties.AccessLogSettings.Format as string;
  assert.match(format, /\$context\.status/);
  assert.doesNotMatch(format, /path|routeKey|query|header|authorizer/i);
});
