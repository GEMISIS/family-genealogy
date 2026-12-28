/**
 * Lambda entry for the api function: API Gateway HTTP API (payload format 2.0) → HttpReq →
 * router → response. Cookies go out through the `cookies` array of the v2 response format.
 *
 * Everything is built once per execution environment and reused across invocations (the
 * snapshot, the JWKS and the SDK clients stay warm).
 *
 * The gateway also answers at an address of its own, which is outside the web firewall and its limits per address. So
 * the first thing done with a request is to look for the header CloudFront adds to all it sends on (core/caller.ts):
 * without it nothing else is read, built or asked, and the answer says nothing about why.
 */
import { awsBaseDeps } from './aws/index';
import { EDGE_HEADER, fromTheSite } from './core/caller';
import type { ApiGatewayV2Event, ApiGatewayV2Result } from './http';
import { error, fromApiGatewayV2, gzipResult, toApiGatewayV2 } from './http';
import type { App } from './router';
import { createApp } from './router';

/** A flood at the gateway's own address writes at most this often, from each warm function, that it is there. */
const TOLD_EVERY_MS = 60_000;

const refusal = (): ApiGatewayV2Result => ({ statusCode: 403, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, body: 'Forbidden' });

export interface LambdaOptions {
  /** What CloudFront shows. Without it (a stack deployed before it existed) nothing is refused here. */
  edgeKey?: string;
  now?: () => number;
  log?: (line: string) => void;
}

/** The handler over an app that is built when the first request that may come in does. */
export function lambdaHandler(build: () => App, { edgeKey, now = Date.now, log = (line) => console.log(line) }: LambdaOptions): (event: ApiGatewayV2Event) => Promise<ApiGatewayV2Result> {
  let app: App | undefined;
  let told = -Infinity;
  return async (event) => {
    try {
      if (edgeKey && !fromTheSite(Object.entries(event.headers ?? {}).find(([k]) => k.toLowerCase() === EDGE_HEADER)?.[1], edgeKey)) {
        // (a name and nothing else: what was sent is a stranger's, and may be a guess at the key)
        if (now() - told >= TOLD_EVERY_MS) {
          told = now();
          log(JSON.stringify({ event: 'refused_at_own_address' }));
        }
        return refusal();
      }
      app ??= build();
      const res = await app.handle(fromApiGatewayV2(event));
      return gzipResult(event, toApiGatewayV2(res));
    } catch (e) {
      // Only reached if the function is misconfigured or the event is not an HTTP API event.
      log(JSON.stringify({ event: 'fatal', name: e instanceof Error ? e.name : 'unknown' }));
      return toApiGatewayV2(error(500, 'internal', 'Something went wrong. Please try again.'));
    }
  };
}

export const handler = lambdaHandler(() => createApp(awsBaseDeps()), { edgeKey: process.env.EDGE_KEY });
