/**
 * Route declarations. Every route states who may call it; there is no default. The router
 * (src/router.ts) refuses anything that is not declared, and authenticates before it runs any
 * handler that is not `public`.
 */
import type { SessionUser } from '../core/types';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface PublicCtx {
  req: HttpReq;
  deps: AppDeps;
  /** Path parameters, percent-decoded. Validate before use. */
  params: Record<string, string>;
}

export interface AuthedCtx extends PublicCtx {
  user: SessionUser;
}

export type Route =
  | { method: Method; path: string; access: 'public'; handler: (ctx: PublicCtx) => Promise<HttpRes> }
  | { method: Method; path: string; access: 'session' | 'admin'; handler: (ctx: AuthedCtx) => Promise<HttpRes> };

/** No session needed. Use only for `/api/auth/*` and the health check. */
export function open(method: Method, path: string, handler: (ctx: PublicCtx) => Promise<HttpRes>): Route {
  return { method, path, access: 'public', handler };
}

/** Any signed-in user. */
export function signedIn(method: Method, path: string, handler: (ctx: AuthedCtx) => Promise<HttpRes>): Route {
  return { method, path, access: 'session', handler };
}

/** Members of the `admins` group only. */
export function adminOnly(method: Method, path: string, handler: (ctx: AuthedCtx) => Promise<HttpRes>): Route {
  return { method, path, access: 'admin', handler };
}
