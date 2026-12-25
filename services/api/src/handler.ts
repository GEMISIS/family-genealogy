/**
 * Lambda entry for the api function: API Gateway HTTP API (payload format 2.0) → HttpReq →
 * router → response. Cookies go out through the `cookies` array of the v2 response format.
 *
 * Everything is built once per execution environment and reused across invocations (the
 * snapshot, the JWKS and the SDK clients stay warm).
 */
import { awsBaseDeps } from './aws/index';
import type { ApiGatewayV2Event, ApiGatewayV2Result } from './http';
import { error, fromApiGatewayV2, gzipResult, toApiGatewayV2 } from './http';
import type { App } from './router';
import { createApp } from './router';

let app: App | undefined;

export async function handler(event: ApiGatewayV2Event): Promise<ApiGatewayV2Result> {
  try {
    app ??= createApp(awsBaseDeps());
    const res = await app.handle(fromApiGatewayV2(event));
    return gzipResult(event, toApiGatewayV2(res));
  } catch (e) {
    // Only reached if the function is misconfigured or the event is not an HTTP API event.
    console.log(JSON.stringify({ event: 'fatal', name: e instanceof Error ? e.name : 'unknown' }));
    return toApiGatewayV2(error(500, 'internal', 'Something went wrong. Please try again.'));
  }
}
