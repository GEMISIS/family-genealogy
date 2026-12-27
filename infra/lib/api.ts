import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import { AccessLogFormat } from 'aws-cdk-lib/aws-apigateway';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import type * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';

export interface ApiProps {
  handler: lambda.IFunction;
}

/**
 * HTTP API in front of the single api Lambda. Every route ($default) goes to the Lambda, which
 * routes by path. Reached by browsers only through CloudFront (/api/*, /mcp, /oauth/*, /.well-known/*, /s/*).
 */
export class Api extends Construct {
  readonly httpApi: apigwv2.HttpApi;
  /** e.g. abc123.execute-api.us-east-1.amazonaws.com (CloudFront origin domain) */
  readonly originDomain: string;

  constructor(scope: Construct, id: string, props: ApiProps) {
    super(scope, id);
    const stack = Stack.of(this);

    this.httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      description: 'Family history site API, MCP and OAuth endpoints',
      defaultIntegration: new HttpLambdaIntegration('Lambda', props.handler, {
        payloadFormatVersion: apigwv2.PayloadFormatVersion.VERSION_2_0,
      }),
      createDefaultStage: false,
      // No CORS: the browser calls it same-origin through CloudFront.
    });

    const accessLogs = new logs.LogGroup(this, 'AccessLogs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    new apigwv2.HttpStage(this, 'DefaultStage', {
      httpApi: this.httpApi,
      stageName: '$default',
      autoDeploy: true,
      throttle: { burstLimit: 50, rateLimit: 20 },
      accessLogSettings: {
        destination: new apigwv2.LogGroupLogDestination(accessLogs),
        // no query strings, headers or paths in the log: they can carry codes and tokens (a share link's token
        // is its path, /s/<token>). The Lambda logs each request's route pattern, status and time.
        format: AccessLogFormat.custom(
          JSON.stringify({
            requestId: '$context.requestId',
            time: '$context.requestTime',
            ip: '$context.identity.sourceIp',
            method: '$context.httpMethod',
            status: '$context.status',
            latency: '$context.responseLatency',
            integrationError: '$context.integrationErrorMessage',
          }),
        ),
      },
    });

    this.originDomain = `${this.httpApi.apiId}.execute-api.${stack.region}.${stack.urlSuffix}`;
  }
}
