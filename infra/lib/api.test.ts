// infra/lib/api.ts: the stage's throttle, and what the access log keeps of a request.
//
//   npx tsx --test infra/lib/api.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { Api } from './api';

const stageOf = (firewalled?: boolean) => {
  const stack = new Stack(new App(), 'T');
  new Api(stack, 'Api', { handler: new lambda.Function(stack, 'F', { runtime: lambda.Runtime.NODEJS_LATEST, handler: 'index.handler', code: lambda.Code.fromInline('x') }), firewalled });
  return Object.values(Template.fromStack(stack).findResources('AWS::ApiGatewayV2::Stage'))[0];
};

// what the nag text says of the throttle, with and without the firewall, is in firewall.test.ts
test('the throttle is one bucket for the whole API, roomier only behind the firewall', () => {
  assert.deepEqual(stageOf().Properties.DefaultRouteSettings, { ThrottlingBurstLimit: 50, ThrottlingRateLimit: 20 });
  assert.deepEqual(stageOf(true).Properties.DefaultRouteSettings, { ThrottlingBurstLimit: 1000, ThrottlingRateLimit: 500 });
  assert.equal(stageOf(true).Properties.RouteSettings, undefined);
});

test('the access log holds no path, query or header: a share link is its token', () => {
  const stage = stageOf();
  const format = stage.Properties.AccessLogSettings.Format as string;
  assert.match(format, /\$context\.status/);
  assert.doesNotMatch(format, /path|routeKey|query|header|authorizer/i);
});
