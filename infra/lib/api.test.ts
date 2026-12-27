// infra/lib/api.ts: what the access log keeps of a request.
//
//   npx tsx --test infra/lib/api.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { Api } from './api';

test('the access log holds no path, query or header: a share link is its token', () => {
  const stack = new Stack(new App(), 'T');
  new Api(stack, 'Api', { handler: new lambda.Function(stack, 'F', { runtime: lambda.Runtime.NODEJS_LATEST, handler: 'index.handler', code: lambda.Code.fromInline('x') }) });
  const [stage] = Object.values(Template.fromStack(stack).findResources('AWS::ApiGatewayV2::Stage'));
  const format = stage.Properties.AccessLogSettings.Format as string;
  assert.match(format, /\$context\.status/);
  assert.doesNotMatch(format, /path|routeKey|query|header|authorizer/i);
});
