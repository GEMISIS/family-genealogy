/**
 * OAuth 2.1 authorization server for MCP clients, and the `/.well-known/*` metadata. The router
 * sends `/oauth/*` and `/.well-known/*` here.
 *
 *   GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728 (metadata.ts)
 *   GET  /.well-known/oauth-authorization-server       RFC 8414 (metadata.ts)
 *   POST /oauth/register                               RFC 7591, public clients (clients.ts)
 *   GET  /oauth/authorize                              sign-in or consent page (authorize.ts)
 *   POST /oauth/authorize                              the consent form
 *   POST /oauth/token                                  authorization_code + PKCE, refresh_token (token.ts)
 *   POST /oauth/revoke                                 RFC 7009
 *   GET/POST /oauth/connections                        the apps a person has allowed; remove one
 *
 * Clients may also identify themselves with a Client ID Metadata Document URL (cimd.ts), which the
 * current MCP authorization spec prefers over dynamic registration.
 *
 * Only `/oauth/authorize` and `/oauth/connections` read the session cookie. The cookie CSRF rule
 * of the router (`X-FH`) covers `/api/*` only; those two have their own (authorize.ts).
 */
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import { authorizeGet, authorizePost, connectionsGet, connectionsPost } from './authorize';
import { registerClient } from './clients';
import { OAuthError, PATHS, methodNotAllowed, oauthError } from './common';
import { authorizationServerMetadata, metadataResponse, protectedResourceMetadata } from './metadata';
import { revokeEndpoint, tokenEndpoint } from './token';

export { oauthSiteRoutes } from './authorize';

async function route(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  const { path, method } = req;
  switch (path) {
    case PATHS.protectedResource:
    case PATHS.protectedResource + PATHS.mcp:
      return method === 'GET' ? metadataResponse(protectedResourceMetadata(deps)) : methodNotAllowed('GET');
    case PATHS.authorizationServer:
      return method === 'GET' ? metadataResponse(authorizationServerMetadata(deps)) : methodNotAllowed('GET');
    case PATHS.register:
      return method === 'POST' ? registerClient(req, deps) : methodNotAllowed('POST');
    case PATHS.authorize:
      if (method === 'GET') return authorizeGet(req, deps);
      if (method === 'POST') return authorizePost(req, deps);
      return methodNotAllowed('GET, POST');
    case PATHS.token:
      return method === 'POST' ? tokenEndpoint(req, deps) : methodNotAllowed('POST');
    case PATHS.revoke:
      return method === 'POST' ? revokeEndpoint(req, deps) : methodNotAllowed('POST');
    case '/oauth/connections':
      if (method === 'GET') return connectionsGet(req, deps);
      if (method === 'POST') return connectionsPost(req, deps);
      return methodNotAllowed('GET, POST');
    default:
      return oauthError(404, 'not_found', 'Not found.');
  }
}

export async function handleOAuth(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  try {
    return await route(req, deps);
  } catch (e) {
    if (e instanceof OAuthError) return oauthError(e.status, e.code, e.message, e.headers);
    throw e;
  }
}
