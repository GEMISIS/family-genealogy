/**
 * MCP server over Streamable HTTP: `POST /mcp`, stateless, answering with `application/json`
 * (never an SSE stream). Built to the MCP specification revision 2026-07-28 and, for clients that
 * still open with an `initialize` handshake, revisions 2025-11-25, 2025-06-18 and 2025-03-26
 * (see protocol.ts).
 *
 * Order of checks, each of which ends the request:
 *   1. `Origin`, when a browser sent one, must be this site's origin (403). The transport spec
 *      requires the check; nothing but this site has a reason to call from a browser.
 *   2. Only POST (405 with `Allow: POST`; there is no GET stream and no session to DELETE).
 *   3. `Authorization: Bearer <token>` through `deps.bearerUser` (401 with the RFC 9728 challenge).
 *      The session cookie is never read here, and a bearer caller is an ordinary relative: `isAdmin` is
 *      never true. Only an administrator who lets this very connection act with their rights has
 *      `assistantAdmin`, which opens the tools of mcp/admin.ts and nothing under /api.
 *   4. One JSON-RPC message per request (batches were removed from MCP in 2025-06-18).
 *   5. Protocol version: the `MCP-Protocol-Version` header and, for the modern revision, the
 *      per-request `_meta` and the `Mcp-Method` / `Mcp-Name` headers, which must agree with the body.
 *
 * Nothing is logged but the method name, the tool name and the outcome: never arguments, results,
 * tokens or client-supplied text.
 */
import { MAX_BODY_BYTES } from '../http';
import type { SessionUser } from '../core/types';
import type { AppDeps } from '../deps';
import type { HttpReq, HttpRes } from '../http';
import { SCOPE, protectedResourceMetadataUrl } from '../oauth/common';
import type { Negotiated, RequestId, RpcError } from './protocol';
import {
  ASSUMED_LEGACY_VERSION,
  HEADER_MISMATCH,
  INSTRUCTIONS,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  LATEST_LEGACY_VERSION,
  LEGACY_VERSIONS,
  LIST_TTL_MS,
  META_CLIENT_CAPABILITIES,
  META_PROTOCOL_VERSION,
  META_SERVER_INFO,
  METHOD_NOT_FOUND,
  MODERN_VERSIONS,
  PARSE_ERROR,
  SERVER_INFO,
  SUPPORTED_VERSIONS,
  UNSUPPORTED_PROTOCOL_VERSION,
  rpcError,
  rpcResult,
  supportsStructuredContent,
} from './protocol';
import { ADMIN_REFUSED } from './admin';
import { TOOL_BY_NAME, ToolError, describeTool, toolsFor } from './tools';

const JSON_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function send(status: number, body: unknown, headers?: Record<string, string>): HttpRes {
  return { status, headers: { ...JSON_HEADERS, ...(headers ?? {}) }, body: JSON.stringify(body) };
}

/** A failure decided before or instead of running a method: an HTTP status and a JSON-RPC error. */
class Reject extends Error {
  constructor(
    readonly status: number,
    readonly error: RpcError,
  ) {
    super(error.message);
    this.name = 'Reject';
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * The 401 of RFC 6750 / RFC 9728 as the MCP authorization spec asks for it: the Bearer scheme with
 * `resource_metadata` pointing at this resource's metadata document, and the scope to request.
 */
function unauthorized(deps: AppDeps, presented: boolean): HttpRes {
  let challenge = `Bearer resource_metadata="${protectedResourceMetadataUrl(deps)}", scope="${SCOPE}"`;
  if (presented) challenge += ', error="invalid_token", error_description="The access token is missing, expired or revoked"';
  return send(
    401,
    { error: 'unauthorized', message: presented ? 'The access token is not valid, has expired or was revoked.' : 'Sign in: this MCP server needs an access token.' },
    { 'www-authenticate': challenge },
  );
}

// ---------------------------------------------------------------------------------------------
// protocol version
// ---------------------------------------------------------------------------------------------

function unsupportedVersion(requested: string): Reject {
  return new Reject(400, {
    code: UNSUPPORTED_PROTOCOL_VERSION,
    message: 'Unsupported protocol version',
    data: { supported: [...SUPPORTED_VERSIONS], requested: requested.slice(0, 40) },
  });
}

/** `=?base64?…?=` → the text inside; anything else is returned as it is. Null when the encoding is broken. */
function decodeHeaderValue(v: string): string | null {
  const m = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(v);
  if (!m) return v;
  try {
    return Buffer.from(m[1], 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Works out which revision a message is speaking, and for the modern revision checks that the
 * headers repeat what the body says (a mismatch is refused: a gateway may have routed on the header).
 */
function negotiate(req: HttpReq, msg: Record<string, unknown>, isRequest: boolean): Negotiated {
  const method = msg.method as string;
  const header = req.headers['mcp-protocol-version']?.trim();
  const params = isObject(msg.params) ? msg.params : {};
  const meta = isObject(params._meta) ? params._meta : {};
  const inBody = meta[META_PROTOCOL_VERSION];

  if (header === undefined || header === '') {
    // The handshake of the earlier revisions carries its version in the body, and requests from
    // clients older than 2025-06-18 have no header at all.
    if (inBody === undefined) return { era: 'legacy', version: ASSUMED_LEGACY_VERSION };
    throw new Reject(400, { code: HEADER_MISMATCH, message: 'Header mismatch: the MCP-Protocol-Version header is required and must equal the protocol version in _meta' });
  }
  if (LEGACY_VERSIONS.includes(header)) return { era: 'legacy', version: header };
  if (!MODERN_VERSIONS.includes(header)) throw unsupportedVersion(header);

  // modern: the body must say the same, and say what the client can do
  if (typeof inBody !== 'string') {
    throw new Reject(400, { code: INVALID_PARAMS, message: `Invalid params: params._meta["${META_PROTOCOL_VERSION}"] is required` });
  }
  if (inBody !== header) {
    throw new Reject(400, { code: HEADER_MISMATCH, message: 'Header mismatch: the MCP-Protocol-Version header does not match the protocol version in _meta' });
  }
  if (!isRequest) return { era: 'modern', version: header };
  if (!isObject(meta[META_CLIENT_CAPABILITIES])) {
    throw new Reject(400, { code: INVALID_PARAMS, message: `Invalid params: params._meta["${META_CLIENT_CAPABILITIES}"] is required` });
  }
  const methodHeader = req.headers['mcp-method'];
  if (methodHeader === undefined) throw new Reject(400, { code: HEADER_MISMATCH, message: 'Header mismatch: the Mcp-Method header is required' });
  if (methodHeader.trim() !== method) throw new Reject(400, { code: HEADER_MISMATCH, message: 'Header mismatch: the Mcp-Method header does not match the method in the body' });
  if (method === 'tools/call') {
    const nameHeader = req.headers['mcp-name'];
    if (nameHeader === undefined) throw new Reject(400, { code: HEADER_MISMATCH, message: 'Header mismatch: the Mcp-Name header is required for tools/call' });
    if (decodeHeaderValue(nameHeader.trim()) !== params.name) {
      throw new Reject(400, { code: HEADER_MISMATCH, message: 'Header mismatch: the Mcp-Name header does not match params.name' });
    }
  }
  return { era: 'modern', version: header };
}

// ---------------------------------------------------------------------------------------------
// methods
// ---------------------------------------------------------------------------------------------

const CAPABILITIES = { tools: { listChanged: false } } as const;

/** Result fields every modern result carries; earlier revisions get the bare result. */
function complete(v: Negotiated, result: Record<string, unknown>): Record<string, unknown> {
  if (v.era !== 'modern') return result;
  return { resultType: 'complete', ...result, _meta: { [META_SERVER_INFO]: SERVER_INFO } };
}

function cacheable(v: Negotiated, result: Record<string, unknown>): Record<string, unknown> {
  if (v.era !== 'modern') return result;
  // private: the list of tools depends on who asks (an administrator's assistant has more), and is only given to a signed-in relative
  return complete(v, { ...result, ttlMs: LIST_TTL_MS, cacheScope: 'private' });
}

function initialize(params: Record<string, unknown>): Record<string, unknown> {
  const asked = params.protocolVersion;
  if (typeof asked !== 'string') throw new Reject(200, { code: INVALID_PARAMS, message: 'Invalid params: protocolVersion is required' });
  // the client's version when we speak it, otherwise the newest handshake revision we do
  const protocolVersion = LEGACY_VERSIONS.includes(asked) ? asked : LATEST_LEGACY_VERSION;
  return { protocolVersion, capabilities: CAPABILITIES, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS };
}

function listTools(v: Negotiated, params: Record<string, unknown>, user: SessionUser): Record<string, unknown> {
  // one page; a cursor can only be one we never issued
  if (params.cursor !== undefined && params.cursor !== null) throw new Reject(v.era === 'modern' ? 400 : 200, { code: INVALID_PARAMS, message: 'Invalid params: unknown cursor' });
  return cacheable(v, { tools: toolsFor(user).map(describeTool) });
}

async function callTool(v: Negotiated, params: Record<string, unknown>, deps: AppDeps, user: SessionUser): Promise<Record<string, unknown>> {
  const name = params.name;
  if (typeof name !== 'string') throw new Reject(v.era === 'modern' ? 400 : 200, { code: INVALID_PARAMS, message: 'Invalid params: name is required' });
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) throw new Reject(200, { code: INVALID_PARAMS, message: `Unknown tool: ${name.slice(0, 64).replace(/[^A-Za-z0-9_.-]/g, '?')}` });
  const args = params.arguments === undefined || params.arguments === null ? {} : params.arguments;
  if (!isObject(args)) throw new Reject(v.era === 'modern' ? 400 : 200, { code: INVALID_PARAMS, message: 'Invalid params: arguments must be an object' });
  try {
    if (tool.adminOnly && !user.assistantAdmin) throw new ToolError(ADMIN_REFUSED);
    const data = await tool.run(args, { deps, user });
    deps.log('mcp_tool', { tool: tool.name, ok: true });
    const result: Record<string, unknown> = { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false };
    if (supportsStructuredContent(v)) result.structuredContent = data;
    return complete(v, result);
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    // (a code of ours, never the words: they can say back what was sent)
    deps.log('mcp_tool', { tool: tool.name, ok: false, code: e.code });
    const refused: Record<string, unknown> = { content: [{ type: 'text', text: e.message }], isError: true };
    if (supportsStructuredContent(v)) refused.structuredContent = { refused: { code: e.code, ...(e.argument ? { argument: e.argument } : {}), message: e.message } };
    return complete(v, refused);
  }
}

async function dispatch(v: Negotiated, method: string, params: Record<string, unknown>, deps: AppDeps, user: SessionUser): Promise<Record<string, unknown>> {
  if (v.era === 'legacy') {
    switch (method) {
      case 'initialize':
        return initialize(params);
      case 'ping':
        return {};
      case 'tools/list':
        return listTools(v, params, user);
      case 'tools/call':
        return callTool(v, params, deps, user);
      default:
        throw new Reject(200, { code: METHOD_NOT_FOUND, message: 'Method not found' });
    }
  }
  switch (method) {
    case 'server/discover':
      return cacheable(v, { supportedVersions: [...SUPPORTED_VERSIONS], capabilities: CAPABILITIES, instructions: INSTRUCTIONS });
    case 'tools/list':
      return listTools(v, params, user);
    case 'tools/call':
      return callTool(v, params, deps, user);
    case 'initialize':
      // the handshake does not exist in this revision; say what does, for a client that cannot fall forward
      throw new Reject(404, {
        code: METHOD_NOT_FOUND,
        message: `Method not found: protocol ${v.version} has no initialize handshake. Supported versions: ${SUPPORTED_VERSIONS.join(', ')}`,
      });
    default:
      // includes ping and subscriptions/listen: this server sends no notifications and declares none
      throw new Reject(404, { code: METHOD_NOT_FOUND, message: 'Method not found' });
  }
}

// ---------------------------------------------------------------------------------------------
// entry point
// ---------------------------------------------------------------------------------------------

function acceptsJson(req: HttpReq): boolean {
  const accept = req.headers['accept'];
  if (accept === undefined || accept.trim() === '') return true;
  return /(?:^|[\s,])(?:application\/json|application\/\*|\*\/\*)(?=$|[\s,;])/i.test(accept);
}

export async function handleMcp(req: HttpReq, deps: AppDeps): Promise<HttpRes> {
  // 1. browsers
  const origin = req.headers['origin'];
  if (origin !== undefined && origin !== deps.config.siteOrigin && !deps.config.extraOrigins.includes(origin)) {
    deps.log('mcp_refused', { why: 'origin' });
    return send(403, rpcError(null, { code: INVALID_REQUEST, message: 'Origin not allowed' }));
  }
  // 2. method
  if (req.method !== 'POST') {
    return send(405, rpcError(null, { code: INVALID_REQUEST, message: 'Method not allowed: this MCP endpoint accepts POST only' }), { allow: 'POST' });
  }
  // 3. who is calling (bearer token only; cookies are not looked at)
  const user = await deps.bearerUser(req);
  if (!user) return unauthorized(deps, req.headers['authorization'] !== undefined);

  // 4. one JSON-RPC message
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return send(415, rpcError(null, { code: INVALID_REQUEST, message: 'Content-Type must be application/json' }));
  if (!acceptsJson(req)) return send(406, rpcError(null, { code: INVALID_REQUEST, message: 'This server answers with application/json; list it in Accept' }));
  const text = req.body ?? '';
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return send(413, rpcError(null, { code: INVALID_REQUEST, message: 'Request too large' }));
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return send(400, rpcError(null, { code: PARSE_ERROR, message: 'Parse error' }));
  }
  if (Array.isArray(msg)) return send(400, rpcError(null, { code: INVALID_REQUEST, message: 'Invalid request: JSON-RPC batches are not supported; send one message per POST' }));
  if (!isObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || msg.method.length === 0 || msg.method.length > 100) {
    return send(400, rpcError(null, { code: INVALID_REQUEST, message: 'Invalid request' }));
  }
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  const rawId = msg.id;
  if (hasId && !(typeof rawId === 'string' || (typeof rawId === 'number' && Number.isFinite(rawId)))) {
    return send(400, rpcError(null, { code: INVALID_REQUEST, message: 'Invalid request: id must be a string or a number' }));
  }
  const id: RequestId | null = hasId ? (rawId as RequestId) : null;
  if (msg.params !== undefined && !isObject(msg.params)) {
    return send(400, rpcError(id, { code: INVALID_REQUEST, message: 'Invalid request: params must be an object' }));
  }
  const method = msg.method;
  const params = isObject(msg.params) ? msg.params : {};

  try {
    // 5. protocol version and headers
    const version = negotiate(req, msg, id !== null);
    if (id === null) {
      // a notification: nothing to do with any of them, and nothing to answer
      return { status: 202, headers: { 'cache-control': 'no-store' } };
    }
    const result = await dispatch(version, method, params, deps, user);
    if (method !== 'tools/call') deps.log('mcp', { method: method.replace(/[^A-Za-z0-9_/.-]/g, '?'), version: version.version });
    return send(200, rpcResult(id, result));
  } catch (e) {
    if (e instanceof Reject) return send(e.status, rpcError(id, e.error));
    // Name only: messages can carry identifiers or text from the record.
    deps.log('mcp_error', { name: e instanceof Error ? e.name : 'unknown' });
    return send(200, rpcError(id, { code: INTERNAL_ERROR, message: 'Internal error' }));
  }
}
