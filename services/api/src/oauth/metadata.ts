/**
 * The two discovery documents MCP clients read before anything else:
 *  - RFC 9728 protected resource metadata, at `/.well-known/oauth-protected-resource` and at the
 *    path-specific `/.well-known/oauth-protected-resource/mcp` (the one the 401 challenge names);
 *  - RFC 8414 authorization server metadata, at `/.well-known/oauth-authorization-server`.
 *
 * Both are public and say nothing about the family: no site title, no names.
 */
import type { AppDeps } from '../deps';
import type { HttpRes } from '../http';
import { PATHS, SCOPE, issuer, mcpResource } from './common';

const HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'public, max-age=3600',
  'x-content-type-options': 'nosniff',
};

export function protectedResourceMetadata(deps: AppDeps): Record<string, unknown> {
  return {
    resource: mcpResource(deps),
    authorization_servers: [issuer(deps)],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Family history (private)',
  };
}

export function authorizationServerMetadata(deps: AppDeps): Record<string, unknown> {
  const origin = issuer(deps);
  return {
    issuer: origin,
    authorization_endpoint: origin + PATHS.authorize,
    token_endpoint: origin + PATHS.token,
    registration_endpoint: origin + PATHS.register,
    revocation_endpoint: origin + PATHS.revoke,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [SCOPE],
    // RFC 9207: every authorization response (errors included) carries `iss`.
    authorization_response_iss_parameter_supported: true,
    // draft-ietf-oauth-client-id-metadata-document: an https URL may be used as the client_id.
    client_id_metadata_document_supported: true,
  };
}

export function metadataResponse(doc: Record<string, unknown>): HttpRes {
  return { status: 200, headers: { ...HEADERS }, body: JSON.stringify(doc) };
}
