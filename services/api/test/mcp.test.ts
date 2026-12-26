/**
 * The MCP server through the router: authentication, the Streamable HTTP rules, both protocol
 * eras (2026-07-28 stateless requests; the `initialize` handshake of 2025-11-25 and earlier) and
 * every tool against the invented test family.
 */
import { describe, expect, it } from 'vitest';
import { BRANCH_CLOSED_MESSAGE } from '../src/core/research';
import { INSTRUCTIONS } from '../src/mcp/protocol';
import { TOOLS } from '../src/mcp/tools';
import type { Reply, TestApp } from './fixtures';
import { Client, ORIGIN, claim, fixtureRaw, goodSources, makeApp, signInAdmin, signUpRelative, uploadFile } from './fixtures';

const MODERN = '2026-07-28';
const TOOL_NAMES = [
  'search_people',
  'get_person',
  'get_person_records',
  'get_ancestors',
  'get_descendants',
  'list_highlights',
  'list_under_researched',
  'find_relationship',
  'list_branches',
  'get_story',
  'search_sources',
  'list_open_questions',
  'birthplaces',
  'get_research_scope',
  'list_open_branches',
  'suggest_change',
  'propose_story',
  'list_journeys',
  'get_journey',
  'propose_journey',
  'propose_fact',
  'list_my_suggestions',
  'list_service',
  'list_places_to_see',
  'list_actions',
  'get_action',
  'take_action',
  'report_action',
  'list_walls',
  'get_wall',
  'report_recheck',
];
const WRITE_TOOLS = ['suggest_change', 'propose_story', 'propose_journey', 'propose_fact', 'take_action', 'report_action', 'report_recheck'];
const CHALLENGE = `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="mcp"`;

interface World {
  t: TestApp;
  admin: Client;
  /** A personal access token of the admin (bearer callers are never admins). */
  token: string;
}

async function world(raw = fixtureRaw(), extras = false): Promise<World> {
  const t = makeApp({ raw, extras });
  const admin = await signInAdmin(t);
  const token = (await admin.post('/api/me/tokens', { label: 'Agent' })).body.token as string;
  return { t, admin, token };
}

interface CallOpts {
  /** `MCP-Protocol-Version` header; null sends none. */
  version?: string | null;
  headers?: Record<string, string>;
  id?: string | number;
  token?: string | null;
}

/** A request as a client of the handshake era sends it. */
function legacy(w: World, method: string, params?: Record<string, unknown>, opts: CallOpts = {}): Promise<Reply> {
  const headers: Record<string, string> = { accept: 'application/json, text/event-stream', ...(opts.headers ?? {}) };
  const version = opts.version === undefined ? '2025-11-25' : opts.version;
  if (version !== null) headers['mcp-protocol-version'] = version;
  const token = opts.token === undefined ? w.token : opts.token;
  if (token !== null) headers['authorization'] = `Bearer ${token}`;
  const msg: Record<string, unknown> = { jsonrpc: '2.0', id: opts.id ?? 1, method };
  if (params) msg.params = params;
  return new Client(w.t.app).send('POST', '/mcp', msg, { csrf: false, origin: null, cookies: false, headers });
}

const META = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };

/** A request as revision 2026-07-28 defines it: per-request `_meta`, mirrored in headers. */
function modern(w: World, method: string, params: Record<string, unknown> = {}, opts: CallOpts & { meta?: Record<string, unknown> | null; drop?: string[] } = {}): Promise<Reply> {
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${opts.token ?? w.token}`,
    'mcp-protocol-version': opts.version ?? MODERN,
    'mcp-method': method,
  };
  if (method === 'tools/call' && typeof params.name === 'string') headers['mcp-name'] = params.name;
  Object.assign(headers, opts.headers ?? {});
  for (const h of opts.drop ?? []) delete headers[h];
  const body: Record<string, unknown> = { ...params };
  if (opts.meta !== null) body._meta = opts.meta ?? META;
  return new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: opts.id ?? 'r1', method, params: body }, { csrf: false, origin: null, cookies: false, headers });
}

/** Calls a tool (modern era) and returns its structured result; asserts the envelope on the way. */
async function tool(w: World, name: string, args: Record<string, unknown> = {}, token?: string): Promise<{ data: any; isError: boolean; text: string }> {
  const r = await modern(w, 'tools/call', { name, arguments: args }, { token });
  expect(r.status, JSON.stringify(r.body).slice(0, 200)).toBe(200);
  const result = r.body.result;
  expect(result.resultType).toBe('complete');
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe('text');
  if (result.isError) return { data: undefined, isError: true, text: result.content[0].text };
  // the text block is the same JSON, compact
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  expect(result.content[0].text).not.toContain('\n');
  return { data: result.structuredContent, isError: false, text: result.content[0].text };
}

const url = (id: string) => `${ORIGIN}/people/${id}`;
const ids = (list: { id: string }[]) => list.map((p) => p.id);

// ---------------------------------------------------------------------------------------------

describe('who may call /mcp', () => {
  it('answers 401 with the resource metadata challenge when there is no token', async () => {
    const w = await world();
    const r = await legacy(w, 'tools/list', undefined, { token: null });
    expect(r.status).toBe(401);
    expect(r.headers['www-authenticate']).toBe(CHALLENGE);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(r.body)).not.toContain('tools');
    // the document it points to exists and names this server and its authorization server
    const meta = await new Client(w.t.app).get('/.well-known/oauth-protected-resource/mcp');
    expect(meta.body).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
  });

  it('answers 401 with invalid_token for a token that is wrong, revoked or of the wrong kind', async () => {
    const w = await world();
    const bad = [`fhp_${'A'.repeat(43)}`, 'not-a-token', w.admin.cookie('fh_id')!];
    for (const token of bad) {
      const r = await legacy(w, 'tools/list', undefined, { token });
      expect(r.status).toBe(401);
      expect(r.headers['www-authenticate']).toBe(`${CHALLENGE}, error="invalid_token", error_description="The access token is missing, expired or revoked"`);
    }
    const id = (await w.admin.get('/api/me/tokens')).body[0].id as string;
    await w.admin.del(`/api/me/tokens/${id}`);
    expect((await legacy(w, 'tools/list')).status).toBe(401);
  });

  it('never accepts the session cookie', async () => {
    const w = await world();
    // a signed-in browser, cookies and all, same origin
    const r = await w.admin.send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { csrf: true, origin: ORIGIN });
    expect(r.status).toBe(401);
    expect(r.headers['www-authenticate']).toBe(CHALLENGE);
    // …and the token in the query string or the body is not a credential either
    const q = await new Client(w.t.app).send('POST', `/mcp?access_token=${w.token}`, { jsonrpc: '2.0', id: 1, method: 'tools/list', access_token: w.token }, { csrf: false, origin: null });
    expect(q.status).toBe(401);
  });

  it('never accepts a bearer token on /api routes, personal or OAuth', async () => {
    const w = await world();
    const oauth = await w.t.app.deps.tokens.issueOAuthTokens({ sub: (await w.admin.get('/api/me')).body.user.sub, clientId: 'mcp_test', scope: 'mcp' });
    expect((await legacy(w, 'ping', undefined, { token: oauth.access_token })).status).toBe(200);
    const anon = new Client(w.t.app);
    for (const token of [w.token, oauth.access_token, oauth.refresh_token]) {
      for (const path of ['/api/me', '/api/index', '/api/people/gus', '/api/admin/users', '/api/suggestions']) {
        expect((await anon.get(path, { headers: { authorization: `Bearer ${token}` } })).status, path).toBe(401);
      }
      expect((await anon.post('/api/suggestions', { kind: 'other', summary: 'x y z', sources: goodSources }, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    }
    // a refresh token is not a bearer token for /mcp
    expect((await legacy(w, 'ping', undefined, { token: oauth.refresh_token })).status).toBe(401);
  });

  it('treats a bearer caller as an ordinary relative, whoever owns the token', async () => {
    const w = await world();
    expect((await w.admin.get('/api/me')).body.user.isAdmin).toBe(true);
    const req = { method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${w.token}` }, cookies: {}, body: null };
    expect((await w.t.app.deps.bearerUser(req))?.isAdmin).toBe(false);
    // no tool is an admin tool, and the admin's token is refused on a closed branch like anyone's
    expect(TOOLS.map((t) => t.name).filter((n) => /admin|approve|invite|user/i.test(n))).toEqual([]);
    const closed = await tool(w, 'suggest_change', { personId: 'hal', kind: 'correction', summary: 'Something about Hal', details: 'd', sources: goodSources });
    expect(closed.isError).toBe(true);
    expect((await w.admin.get('/api/admin/suggestions?status=pending')).body.suggestions).toHaveLength(0);
  });

  it('stops working when the account is disabled', async () => {
    const w = await world();
    const invite = (await w.admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
    const rel = await signUpRelative(w.t, invite, 'rel@family.test');
    const token = (await rel.post('/api/me/tokens', { label: 'a' })).body.token as string;
    expect((await legacy(w, 'ping', undefined, { token })).status).toBe(200);
    const sub = (await rel.get('/api/me')).body.user.sub as string;
    expect((await w.admin.post(`/api/admin/users/${sub}/disable`, { disabled: true })).status).toBe(200);
    expect((await legacy(w, 'ping', undefined, { token })).status).toBe(401);
  });
});

describe('Streamable HTTP rules', () => {
  it('answers 405 with Allow: POST to GET and DELETE, with or without a token', async () => {
    const w = await world();
    for (const method of ['GET', 'DELETE', 'PUT', 'OPTIONS']) {
      const variants: Record<string, string>[] = [{}, { authorization: `Bearer ${w.token}` }];
      for (const headers of variants) {
        const r = await new Client(w.t.app).send(method, '/mcp', undefined, { csrf: false, origin: null, headers });
        expect(r.status, method).toBe(405);
        expect(r.headers['allow']).toBe('POST');
      }
    }
  });

  it('refuses a browser calling from another origin, before looking at the token', async () => {
    const w = await world();
    for (const origin of ['https://evil.example', 'null', 'http://localhost:3000', `${ORIGIN}.evil.example`]) {
      const r = await legacy(w, 'tools/list', undefined, { headers: { origin } });
      expect(r.status, origin).toBe(403);
      expect(r.body.error.message).toBe('Origin not allowed');
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
    }
    expect((await legacy(w, 'tools/list', undefined, { headers: { origin: ORIGIN } })).status).toBe(200);
  });

  it('takes one JSON-RPC message per POST: no batches, no malformed bodies', async () => {
    const w = await world();
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      new Client(w.t.app).send('POST', '/mcp', body, { csrf: false, origin: null, headers: { authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-11-25', ...headers } });
    const batch = await post([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ]);
    expect(batch.status).toBe(400);
    expect(batch.body).toMatchObject({ jsonrpc: '2.0', error: { code: -32600 } });
    expect(batch.body.error.message).toContain('batches are not supported');
    const garbage = await post('{not json');
    expect(garbage.status).toBe(400);
    expect(garbage.body.error.code).toBe(-32700);
    for (const bad of [{ id: 1, method: 'ping' }, { jsonrpc: '1.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 1 }, { jsonrpc: '2.0', id: null, method: 'ping' }, { jsonrpc: '2.0', id: {}, method: 'ping' }, { jsonrpc: '2.0', id: 1, method: 'ping', params: [1] }, { jsonrpc: '2.0', id: 1, result: {} }, '"text"', 7, null]) {
      const r = await post(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.error.code).toBe(-32600);
    }
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { accept: 'text/event-stream' })).status).toBe(406);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { accept: 'text/event-stream, application/json' })).status).toBe(200);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(70_000) } })).status).toBe(413);
  });

  it('answers 202 with no body to notifications', async () => {
    const w = await world();
    for (const method of ['notifications/initialized', 'notifications/cancelled', 'notifications/roots/list_changed']) {
      const r = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', method }, { csrf: false, origin: null, headers: { authorization: `Bearer ${w.token}`, 'mcp-protocol-version': '2025-06-18' } });
      expect(r.status, method).toBe(202);
      expect(r.raw.body).toBeUndefined();
    }
    // a notification still needs a token
    const anon = await new Client(w.t.app).send('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { csrf: false, origin: null });
    expect(anon.status).toBe(401);
  });

  it('is stateless: no session id is issued, and one sent by a client is ignored', async () => {
    const w = await world();
    const init = await legacy(w, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '1' } }, { version: null });
    expect(Object.keys(init.headers).some((h) => h.toLowerCase() === 'mcp-session-id')).toBe(false);
    const r = await legacy(w, 'tools/list', undefined, { headers: { 'mcp-session-id': 'made-up', 'last-event-id': '7' } });
    expect(r.status).toBe(200);
    // and a tool call works without any handshake before it
    expect((await legacy(w, 'tools/call', { name: 'list_branches', arguments: {} })).body.result.isError).toBe(false);
  });
});

describe('protocol: the initialize handshake (2025-11-25 and earlier)', () => {
  const init = (w: World, protocolVersion: unknown, opts: CallOpts = { version: null }) =>
    legacy(w, 'initialize', { protocolVersion, capabilities: { roots: { listChanged: true } }, clientInfo: { name: 'client', version: '1.0' } }, opts);

  it('answers with the client\'s version when it is supported, otherwise the newest handshake version', async () => {
    const w = await world();
    for (const v of ['2025-11-25', '2025-06-18', '2025-03-26']) {
      const r = await init(w, v);
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toContain('application/json');
      expect(r.body.result.protocolVersion).toBe(v);
    }
    for (const v of ['2024-11-05', '2026-07-28', '2099-01-01', 'banana']) {
      expect((await init(w, v)).body.result.protocolVersion, v).toBe('2025-11-25');
    }
    const missing = await legacy(w, 'initialize', { capabilities: {} }, { version: null });
    expect(missing.body.error.code).toBe(-32602);
  });

  it('declares tools and nothing else, and gives the model its instructions', async () => {
    const w = await world();
    const r = await init(w, '2025-11-25');
    expect(r.body).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'family-history', title: 'Family history', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      },
    });
    for (const phrase of ['private family-history record', 'cite the source numbers', 'Never present a lead', 'needs at least one source', 'until an administrator of the site approves it', 'get_research_scope', 'published obituaries, public records and what the family supplies', 'street addresses, phone numbers']) {
      expect(INSTRUCTIONS, phrase).toContain(phrase);
    }
    // generic on purpose: no site title, no names
    for (const word of ['Test family', 'Alder']) expect(JSON.stringify(r.body)).not.toContain(word);
  });

  it('honours MCP-Protocol-Version on later requests and refuses versions it does not speak', async () => {
    const w = await world();
    for (const version of ['2025-11-25', '2025-06-18', '2025-03-26', null]) {
      const r = await legacy(w, 'ping', undefined, { version });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    }
    for (const version of ['2024-11-05', '2099-01-01', 'banana']) {
      const r = await legacy(w, 'tools/list', undefined, { version });
      expect(r.status, version).toBe(400);
      expect(r.body.error).toEqual({ code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'], requested: version } });
    }
  });

  it('lists the tools, and answers unknown methods with -32601', async () => {
    const w = await world();
    const r = await legacy(w, 'tools/list', {}, { id: 'abc' });
    expect(r.status).toBe(200);
    expect(r.body.id).toBe('abc');
    expect(ids(r.body.result.tools.map((t: { name: string }) => ({ id: t.name })))).toEqual(TOOL_NAMES);
    // nothing of the newer revision leaks into the old shape
    expect(r.body.result).not.toHaveProperty('resultType');
    expect(r.body.result).not.toHaveProperty('ttlMs');
    for (const method of ['resources/list', 'prompts/list', 'logging/setLevel', 'server/discover', 'tools/nope']) {
      const x = await legacy(w, method);
      expect(x.status).toBe(200);
      expect(x.body.error).toEqual({ code: -32601, message: 'Method not found' });
    }
    expect((await legacy(w, 'tools/list', { cursor: 'x' })).body.error.code).toBe(-32602);
  });

  it('adds structuredContent from 2025-06-18 on, and only text before that', async () => {
    const w = await world();
    const call = (version: string) => legacy(w, 'tools/call', { name: 'find_relationship', arguments: { a: 'gus', b: 'kit' } }, { version });
    const newer = (await call('2025-06-18')).body.result;
    expect(newer.structuredContent.label).toBe('grandfather');
    expect(JSON.parse(newer.content[0].text)).toEqual(newer.structuredContent);
    expect(newer).not.toHaveProperty('resultType');
    const older = (await call('2025-03-26')).body.result;
    expect(older).not.toHaveProperty('structuredContent');
    expect(JSON.parse(older.content[0].text).label).toBe('grandfather');
  });
});

describe('protocol: stateless requests (2026-07-28)', () => {
  it('implements server/discover', async () => {
    const w = await world();
    const r = await modern(w, 'server/discover', {}, { id: 'discover-1' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      jsonrpc: '2.0',
      id: 'discover-1',
      result: {
        resultType: 'complete',
        supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'],
        capabilities: { tools: { listChanged: false } },
        instructions: INSTRUCTIONS,
        ttlMs: 3_600_000,
        cacheScope: 'private',
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'family-history', title: 'Family history', version: '1.0.0' } },
      },
    });
  });

  it('lists tools with caching hints, in a stable order', async () => {
    const w = await world();
    const r = await modern(w, 'tools/list');
    expect(r.status).toBe(200);
    const result = r.body.result;
    expect(result).toMatchObject({ resultType: 'complete', ttlMs: 3_600_000, cacheScope: 'private' });
    expect(result).not.toHaveProperty('nextCursor');
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual(TOOL_NAMES);
    expect((await modern(w, 'tools/list')).body.result.tools).toEqual(result.tools);
    for (const t of result.tools) {
      expect(t.inputSchema.type, t.name).toBe('object');
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(typeof t.title).toBe('string');
      expect(t.description.length, t.name).toBeGreaterThan(120);
      expect(t.annotations.readOnlyHint, t.name).toBe(!WRITE_TOOLS.includes(t.name));
      for (const [key, prop] of Object.entries(t.inputSchema.properties as Record<string, { description?: string }>)) {
        expect(typeof prop.description, `${t.name}.${key}`).toBe('string');
      }
      for (const req of t.inputSchema.required) expect(Object.keys(t.inputSchema.properties)).toContain(req);
    }
    // written for an agent that knows nothing about this family: no names from the record
    const text = JSON.stringify(result.tools);
    for (const word of ['Alder', 'Test family', 'Kit', 'Wren']) expect(text.includes(word), word).toBe(false);
  });

  it('states the rules of suggest_change plainly', async () => {
    const description = TOOLS.find((t) => t.name === 'suggest_change')!.description;
    for (const phrase of [
      'at least one source with a `title` and either a `url` or a `citation`',
      'direct ancestral line or in a branch a family member has opened',
      'Call get_research_scope for the anchor FIRST',
      'nothing is added until an administrator of the site has reviewed and approved it',
      'published obituaries, public records and what the family supplies',
      'Never submit street addresses, phone numbers, or material from people-search or social-media sites',
    ]) {
      expect(description, phrase).toContain(phrase);
    }
  });

  it('refuses requests whose headers and body disagree (-32020, 400)', async () => {
    const w = await world();
    const mismatch = (r: Reply) => {
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe(-32020);
      expect(r.body.id).toBe('r1');
    };
    mismatch(await modern(w, 'tools/list', {}, { drop: ['mcp-method'] }));
    mismatch(await modern(w, 'tools/list', {}, { headers: { 'mcp-method': 'tools/call' } }));
    mismatch(await modern(w, 'tools/call', { name: 'list_branches', arguments: {} }, { drop: ['mcp-name'] }));
    mismatch(await modern(w, 'tools/call', { name: 'list_branches', arguments: {} }, { headers: { 'mcp-name': 'get_person' } }));
    mismatch(await modern(w, 'tools/list', {}, { meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2025-11-25' } }));
    // _meta says modern but the header is missing
    mismatch(await modern(w, 'tools/list', {}, { drop: ['mcp-protocol-version'] }));
    // an encoded Mcp-Name is decoded before it is compared
    const encoded = await modern(w, 'tools/call', { name: 'list_branches', arguments: {} }, { headers: { 'mcp-name': `=?base64?${Buffer.from('list_branches').toString('base64')}?=` } });
    expect(encoded.status).toBe(200);
    mismatch(await modern(w, 'tools/call', { name: 'list_branches', arguments: {} }, { headers: { 'mcp-name': `=?base64?${Buffer.from('get_person').toString('base64')}?=` } }));
  });

  it('requires the per-request _meta (-32602, 400)', async () => {
    const w = await world();
    const noMeta = await modern(w, 'tools/list', {}, { meta: null });
    expect(noMeta.status).toBe(400);
    expect(noMeta.body.error.code).toBe(-32602);
    const noCaps = await modern(w, 'tools/list', {}, { meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } });
    expect(noCaps.status).toBe(400);
    expect(noCaps.body.error.code).toBe(-32602);
  });

  it('answers UnsupportedProtocolVersion (-32022, 400) with the versions it speaks', async () => {
    const w = await world();
    const r = await modern(w, 'tools/list', {}, { version: '2027-01-01', meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2027-01-01' } });
    expect(r.status).toBe(400);
    expect(r.body.error).toEqual({ code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'], requested: '2027-01-01' } });
  });

  it('answers 404 with -32601 for methods this revision or this server does not have', async () => {
    const w = await world();
    for (const method of ['ping', 'initialize', 'subscriptions/listen', 'resources/list', 'prompts/list', 'nope']) {
      const r = await modern(w, method);
      expect(r.status, method).toBe(404);
      expect(r.body.error.code).toBe(-32601);
    }
    expect((await modern(w, 'initialize')).body.error.message).toContain('2025-11-25');
  });

  it('reports an unknown tool and malformed calls as protocol errors, bad arguments as tool errors', async () => {
    const w = await world();
    const unknown = await modern(w, 'tools/call', { name: 'drop_everything', arguments: {} });
    expect(unknown.body.error).toEqual({ code: -32602, message: 'Unknown tool: drop_everything' });
    const noName = await legacy(w, 'tools/call', { arguments: {} });
    expect(noName.body.error.code).toBe(-32602);
    // in the modern revision the missing name is already a header mismatch
    expect((await modern(w, 'tools/call', { arguments: {} })).body.error.code).toBe(-32020);
    const badArgs = await modern(w, 'tools/call', { name: 'get_person', arguments: 'gus' });
    expect(badArgs.body.error.code).toBe(-32602);
    for (const [name, args] of [
      ['get_person', {}],
      ['get_person', { id: 'nobody' }],
      ['get_person', { id: 'gus', extra: 1 }],
      ['get_person', { id: 42 }],
      ['search_people', {}],
      ['search_people', { query: 'x'.repeat(201) }],
      ['search_people', { query: 'alder', relation: 'sideways', within: 'gus' }],
      ['search_people', { query: 'alder', limit: 'ten' }],
      ['get_ancestors', { id: 'gus', generations: 2.5 }],
      ['find_relationship', { a: 'gus' }],
      ['get_story', { slug: 'no-such-story' }],
      ['list_open_questions', { branch: 'no-such-branch' }],
      ['birthplaces', { scope: 'everyone' }],
      ['get_research_scope', { personId: '../etc' }],
      ['list_branches', { depth: 2 }],
    ] as const) {
      const r = await tool(w, name, args as Record<string, unknown>);
      expect(r.isError, `${name} ${JSON.stringify(args).slice(0, 40)}`).toBe(true);
      expect(r.text.length).toBeGreaterThan(10);
    }
  });
});

describe('tools', () => {
  it('search_people: birth and married names, sub-trees, limits', async () => {
    const w = await world();
    const ivy = (await tool(w, 'search_people', { query: 'ivy marsh' })).data;
    expect(ivy).toMatchObject({ total: 1, returned: 1, truncated: false });
    expect(ivy.people[0]).toEqual({ id: 'ivy', name: 'Ivy Alder', url: url('ivy'), years: '1952 – 2020', sex: 'F', status: 'confirmed', gen: 2, group: 'alder', born: { d: '1952', p: 'Saint-Étienne, France' }, died: { d: '2020' }, spouses: ['gus', 'rex'] });
    expect((await tool(w, 'search_people', { query: 'saint etienne' })).data.people.map((p: { id: string }) => p.id)).toEqual(['ivy']);

    const within = (await tool(w, 'search_people', { query: 'alder', within: 'lee', relation: 'descendants' })).data;
    expect(ids(within.people).sort()).toEqual(['lee', 'pip', 'roo']);
    const tree = (await tool(w, 'search_people', { within: 'tom', relation: 'ancestors' })).data;
    expect(ids(tree.people)).toContain('abe');
    expect(ids(tree.people)).not.toContain('kit');

    const some = (await tool(w, 'search_people', { query: 'alder', limit: 3 })).data;
    expect(some.returned).toBe(3);
    expect(some.truncated).toBe(true);
    expect(some.total).toBeGreaterThan(3);
    expect(some.note).toContain('offset 3');
    const rest = (await tool(w, 'search_people', { query: 'alder', limit: 50, offset: 3 })).data;
    expect(rest.truncated).toBe(false);
    expect(rest.returned).toBe(some.total - 3);
    expect(ids(rest.people)).not.toContain(some.people[0].id);
    // every person carries the profile URL, and the internal search text never leaves
    for (const p of [...some.people, ...rest.people]) {
      expect(p.url).toBe(url(p.id));
      expect(p).not.toHaveProperty('q');
      expect(p).not.toHaveProperty('photo');
    }
    expect((await tool(w, 'search_people', { query: 'zzzz' })).data).toMatchObject({ total: 0, people: [], truncated: false });
    expect((await tool(w, 'search_people', { query: 'alder', limit: 500 })).data.returned).toBeLessThanOrEqual(50);
  });

  it('get_person: the full profile with family, sources and research scope', async () => {
    const w = await world();
    const { data } = await tool(w, 'get_person', { id: 'gus' });
    expect(data.person).toMatchObject({
      id: 'gus',
      name: 'Gus Alder',
      url: url('gus'),
      years: '1950 – 2015',
      status: 'confirmed',
      born: { d: '3 May 1950', p: 'Leeds, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' },
      died: { d: '2015', p: 'York, England' },
      src: [1, 2],
      timeline: [{ d: '1950', t: 'Born in Leeds', s: [5] }],
    });
    // the life story is one markdown document, sent once; its old two-part form is not sent beside it
    expect(data.story).toBe('# A beekeeper.\n\nGus kept **bees**.');
    for (const old of ['photo', 'media', 'bio', 'summary', 'narrative', 'unions', 'spouses']) expect(data.person, old).not.toHaveProperty(old);
    expect(data.family).toEqual({
      parents: [
        { id: 'ned', name: 'Ned Alder', url: url('ned') },
        { id: 'ada', name: 'Ada Alder', url: url('ada') },
      ],
      // the marriage ended with his death; Ivy outlived him, so she is not marked late on his page
      spouses: [{ id: 'ivy', name: 'Ivy Alder', url: url('ivy'), ended: { how: 'death', date: '2015', year: 2015, whoDied: 'Gus Alder' }, label: 'Late wife · died 2020' }],
      children: [
        { id: 'tom', name: 'Tom Alder', url: url('tom') },
        { id: 'bea', name: 'Bea Alder', url: url('bea') },
      ],
      siblings: [{ id: 'ray', name: 'Ray Alder', url: url('ray') }],
      // Ivy's son by Rex: a stepchild, as the page's Family panel lists him
      stepChildren: [{ id: 'otto', name: 'Otto Marsh', url: url('otto') }],
    });
    expect(data.sources.map((s: { n: number }) => s.n)).toEqual([1, 2, 5]);
    expect(data.sources[0]).toEqual({ n: 1, title: 'Parish register of Leeds', says: 'Baptism of Gus Alder', url: 'https://example.org/register', kind: 'church', checked: 'opened' });
    expect(data.research).toMatchObject({ open: true, reason: 'direct-line' });
    expect(data.media).toEqual([{ id: 'm-gus', kind: 'portrait', caption: 'Gus with his hives', portrait: true }]);

    const abe = (await tool(w, 'get_person', { id: 'abe' })).data;
    expect(abe.family.possibleParents).toEqual([{ id: 'zed', name: 'Zed Alder', url: url('zed') }]);
    const sam = (await tool(w, 'get_person', { id: 'sam' })).data;
    expect(sam.family.stepParents).toEqual([{ id: 'val', name: 'Val Alder', url: url('val'), marriedTo: 'abe', kind: 'step' }]);
    const hal = (await tool(w, 'get_person', { id: 'hal' })).data;
    expect(hal.research).toEqual({ open: false, reason: 'closed', explanation: BRANCH_CLOSED_MESSAGE });
  });

  it('get_person returns what the record holds about living people, unchanged', async () => {
    const raw = fixtureRaw();
    const tom = raw.people.find((p) => p.id === 'tom')!;
    Object.assign(tom, { bio: ['Tom <i>mends</i> clocks.'], lived: 'Leeds', src: [2], born: { d: '1975', p: 'Leeds' } });
    const kit = raw.people.find((p) => p.id === 'kit')!;
    Object.assign(kit, { years: 'b. 2015', summary: 'The elder of the two.' });
    const w = await world(raw);
    const t = (await tool(w, 'get_person', { id: 'tom' })).data;
    expect(t.person).toMatchObject({ id: 'tom', living: 1, lived: 'Leeds', born: { d: '1975', p: 'Leeds' }, src: [2] });
    expect(t.story).toBe('Tom *mends* clocks.');
    expect(t.sources.map((s: { n: number }) => s.n)).toEqual([2]);
    const k = (await tool(w, 'get_person', { id: 'kit' })).data;
    expect(k.person).toMatchObject({ id: 'kit', living: 1, minor: 1, years: '2015 – now' });
    expect(k.story).toContain('The elder of the two.');
    const found = (await tool(w, 'search_people', { query: 'kit' })).data.people[0];
    expect(found).toMatchObject({ id: 'kit', living: true, minor: true, years: '2015 – now', parents: ['tom', 'ana'] });
  });

  it('get_ancestors: nearest first, leads marked, capped', async () => {
    const w = await world();
    const { data } = await tool(w, 'get_ancestors', { id: 'kit', generations: 12 });
    expect(data.person).toEqual({ id: 'kit', name: 'Kit Alder', url: url('kit') });
    const byId = new Map<string, any>(data.ancestors.map((p: { id: string }) => [p.id, p]));
    expect([...byId.keys()].sort()).toEqual(['abe', 'ada', 'ana', 'eve', 'gus', 'ivy', 'jan', 'mia', 'ned', 'sam', 'tom', 'zed']);
    expect(byId.get('tom').generation).toBe(1);
    expect(byId.get('gus').generation).toBe(2);
    expect(byId.get('abe').generation).toBe(5);
    expect(byId.get('abe')).not.toHaveProperty('possibleLine');
    // reached only through a possible parent: a lead, and marked as one
    expect(byId.get('zed')).toMatchObject({ generation: 6, possibleLine: true, status: 'lead', url: url('zed') });
    expect(data.truncated).toBe(false);
    const generations = data.ancestors.map((p: { generation: number }) => p.generation);
    expect(generations).toEqual([...generations].sort((a, b) => a - b));

    const two = (await tool(w, 'get_ancestors', { id: 'kit', generations: 2 })).data;
    expect(ids(two.ancestors).sort()).toEqual(['ana', 'gus', 'ivy', 'jan', 'mia', 'tom']);
    expect((await tool(w, 'get_ancestors', { id: 'kit' })).data.generations).toBe(4);
    expect((await tool(w, 'get_ancestors', { id: 'kit', generations: 99 })).data.generations).toBe(12);
    expect((await tool(w, 'get_ancestors', { id: 'nil' })).data.ancestors).toEqual([]);
  });

  it('get_ancestors and get_descendants say when they cut the list', async () => {
    const raw = fixtureRaw();
    // a founder with 250 children
    for (let i = 0; i < 250; i++) raw.people.push({ id: `c${i}`, name: `Child ${i}`, parents: ['nil'], spouses: [], src: [], gen: null });
    const w = await world(raw);
    const { data } = await tool(w, 'get_descendants', { id: 'nil' });
    expect(data.returned).toBe(200);
    expect(data.truncated).toBe(true);
    expect(data.note).toContain('200');
  });

  it('get_descendants: nearest first', async () => {
    const w = await world();
    const { data } = await tool(w, 'get_descendants', { id: 'ned', generations: 6 });
    const byId = new Map<string, any>(data.descendants.map((p: { id: string }) => [p.id, p]));
    expect([...byId.keys()].sort()).toEqual(['bea', 'gus', 'kit', 'lee', 'pip', 'ray', 'roo', 'tom', 'wren']);
    expect(byId.get('gus').generation).toBe(1);
    expect(byId.get('roo').generation).toBe(4);
    expect(byId.get('roo').url).toBe(url('roo'));
    const one = (await tool(w, 'get_descendants', { id: 'ned', generations: 1 })).data;
    expect(ids(one.descendants).sort()).toEqual(['gus', 'ray']);
  });

  it('find_relationship: both directions and the path', async () => {
    const w = await world();
    const { data } = await tool(w, 'find_relationship', { a: 'gus', b: 'kit' });
    expect(data).toEqual({
      a: { id: 'gus', name: 'Gus Alder', url: url('gus') },
      b: { id: 'kit', name: 'Kit Alder', url: url('kit') },
      label: 'grandfather',
      inverse: 'grandson',
      path: [
        { id: 'gus', name: 'Gus Alder', url: url('gus') },
        { id: 'tom', name: 'Tom Alder', url: url('tom') },
        { id: 'kit', name: 'Kit Alder', url: url('kit') },
      ],
    });
    const none = (await tool(w, 'find_relationship', { a: 'nil', b: 'kit' })).data;
    expect(none.label).toBeNull();
    expect(none.note).toContain('no blood or marriage link');
  });

  it('list_branches and get_story', async () => {
    const w = await world();
    const b = (await tool(w, 'list_branches')).data;
    expect(b.record).toMatchObject({ title: 'Test family', built: '2026-01-01', people: 27, sources: 3 });
    expect(b.branches).toEqual([{ id: 'alder', label: 'Alder', side: 'p', people: 23, openQuestions: 1, rejectedClaims: 0 }]);
    expect(b.site).toBe(ORIGIN);
    expect(b.truncated).toBe(false);

    const list = (await tool(w, 'get_story')).data;
    expect(list.stories).toEqual([{ slug: 'the-alders', title: 'The Alders', dek: 'Bees and ledgers', branch: 'alder', side: 'p' }]);
    const story = (await tool(w, 'get_story', { slug: 'the-alders' })).data;
    expect(story).toEqual({
      slug: 'the-alders',
      title: 'The Alders',
      dek: 'Bees and ledgers',
      branch: 'alder',
      side: 'p',
      url: `${ORIGIN}/stories/the-alders`,
      people: [{ id: 'gus', name: 'Gus Alder', url: url('gus') }],
      body: [{ text: 'Once there were bees.' }],
    });
  });

  it('get_story turns the story blocks into plain reading text', async () => {
    const raw = fixtureRaw();
    raw.stories[0].body = [
      { t: 'h', text: 'Leeds, 1950' },
      { t: 'p', html: 'When <b>[[gus|Gus]]</b> &amp; [[ivy|Ivy Marsh]] met.' },
      { t: 'q', text: 'Ned, head; Ada, wife', cite: 'Census return' },
      { t: 'fig', media: 'm-gus', caption: 'Gus with his hives' },
      { t: 'people', ids: ['gus', 'ghost'] },
    ];
    const w = await world(raw);
    expect((await tool(w, 'get_story', { slug: 'the-alders' })).data.body).toEqual([
      { heading: 'Leeds, 1950' },
      { text: 'When Gus (person gus) & Ivy Marsh (person ivy) met.' },
      { quote: 'Ned, head; Ada, wife', cite: 'Census return' },
      { picture: 'Gus with his hives' },
      { people: [{ id: 'gus', name: 'Gus Alder', url: url('gus') }, { id: 'ghost' }] },
    ]);
  });

  it('propose_story: a draft in typed blocks waits for an administrator, who publishes it', async () => {
    const w = await world(fixtureRaw(), true);
    const description = TOOLS.find((t) => t.name === 'propose_story')!.description;
    for (const phrase of ['THIS DOES NOT PUBLISH ANYTHING', '{"type":"heading"', '{"type":"text"', '{"type":"quote"', '{"type":"figure"', '{"type":"person"', '{"type":"place"', '{"type":"timeline"', '{"type":"map"', 'Sources are required for factual claims', 'never street addresses', '[[person-id|Name]]']) {
      expect(description, phrase).toContain(phrase);
    }
    const body = [
      { type: 'heading', text: 'Hives' },
      { type: 'text', text: 'When [[gus|Gus]] took over the hives, nothing changed.', src: [1] },
      { type: 'quote', text: 'Ned, head; Ada, wife', source: 'Census return', n: 2 },
      { type: 'person', id: 'ned' },
      { type: 'person', id: 'ada' },
      { type: 'place', visit: 'v1' },
      { type: 'timeline', items: [{ date: '1950', text: 'Gus is born.' }] },
      { type: 'map', places: [{ name: 'Leeds, England', cc: 'GB', rg: 'ENG', year: 1950 }] },
    ];
    // sources are required, and what the blocks point at must be in the record
    const unsourced = await tool(w, 'propose_story', { title: 'The bees of Leeds', body, summary: 'A chapter about the bees', sources: [] });
    expect(unsourced.isError).toBe(true);
    expect(unsourced.text).toContain('Nothing was submitted');
    const ghost = await tool(w, 'propose_story', { title: 'The bees of Leeds', body: [...body, { type: 'person', id: 'ghost' }], summary: 'A chapter about the bees', sources: goodSources });
    expect(ghost.isError).toBe(true);
    expect(ghost.text).toContain('invalid_story');
    expect(ghost.text).toContain('block 9');

    const made = await tool(w, 'propose_story', { title: 'The bees of Leeds', dek: 'Three generations.', people: ['gus'], body, summary: 'A chapter about the bees', details: 'From the census.', sources: goodSources });
    expect(made.isError).toBe(false);
    expect(made.data).toMatchObject({ status: 'pending', kind: 'story', blocks: 8, replaces: null });
    expect(made.data.message).toContain('Nothing has been published');
    expect((await tool(w, 'get_story')).data.stories).toHaveLength(1);
    const queued = (await w.admin.get('/api/admin/suggestions')).body.suggestions;
    expect(queued).toMatchObject([{ id: made.data.id, kind: 'story', via: 'mcp', proposed: { story: { title: 'The bees of Leeds', body } } }]);

    expect((await w.admin.post(`/api/admin/suggestions/${made.data.id}/decision`, { decision: 'approve' })).status).toBe(200);
    const story = (await tool(w, 'get_story', { slug: 'the-bees-of-leeds' })).data;
    expect(story).toMatchObject({ slug: 'the-bees-of-leeds', title: 'The bees of Leeds', dek: 'Three generations.', people: [{ id: 'gus' }] });
    expect(story.body).toEqual([
      { heading: 'Hives' },
      { text: 'When Gus (person gus) took over the hives, nothing changed.' },
      { quote: 'Ned, head; Ada, wife', cite: 'Census return' },
      { people: [{ id: 'ned', name: 'Ned Alder', url: url('ned') }, { id: 'ada', name: 'Ada Alder', url: url('ada') }] },
      { place: { title: 'Grave of Gus Alder', where: 'Hillside Cemetery, Harwell, Washington State, United States' } },
      { timeline: [{ date: '1950', text: 'Gus is born.' }] },
      { places: [{ name: 'Leeds, England', year: 1950 }] },
    ]);
  });

  it('journeys: list, one in full, and a proposal that waits for an administrator', async () => {
    const raw = fixtureRaw();
    raw.journeys = {
      journeys: [
        { id: 'alder-crossing', title: 'The Alders cross to Philadelphia', kind: 'emigration', from: { place: 'Liverpool, England', cc: 'GB' }, to: { place: 'Philadelphia, Pennsylvania', cc: 'US', rg: 'PA' }, stops: [{ place: 'Cork, Ireland', date: '3 Mar 1885' }], depart: '1 Mar 1885', arrive: '20 Mar 1885', means: 'ship', vessel: 'SS Marlow', summary: 'Abe took his household across.', grade: 'confirmed', people: [{ id: 'abe', role: 'head of party', age: '25' }, { id: 'val' }], src: [2] },
        { id: 'eve-undated', title: 'Eve comes north', kind: 'migration', from: 'Bristol, England', to: 'Leeds, England', people: ['eve'] },
      ],
    };
    const w = await world(raw);
    const all = (await tool(w, 'list_journeys')).data;
    expect(all).toMatchObject({ total: 2, truncated: false });
    expect(all.journeys[0]).toEqual({ id: 'alder-crossing', title: 'The Alders cross to Philadelphia', kind: 'emigration', from: 'Liverpool, England', to: 'Philadelphia, Pennsylvania', via: ['Cork, Ireland'], depart: '1 Mar 1885', arrive: '20 Mar 1885', means: 'ship', vessel: 'SS Marlow', grade: 'confirmed', people: [{ id: 'abe', name: 'Abe Alder', url: url('abe') }, { id: 'val', name: 'Val Alder', url: url('val') }], travellers: 2 });
    expect((await tool(w, 'list_journeys', { personId: 'eve' })).data.journeys.map((j: { id: string }) => j.id)).toEqual(['eve-undated']);
    expect((await tool(w, 'list_journeys', { toCountry: 'us', yearFrom: 1880, yearTo: 1890 })).data.journeys.map((j: { id: string }) => j.id)).toEqual(['alder-crossing']);
    expect((await tool(w, 'list_journeys', { personId: 'ghost' })).isError).toBe(true);
    const one = (await tool(w, 'get_journey', { id: 'alder-crossing' })).data;
    expect(one).toMatchObject({ vessel: 'SS Marlow', summary: 'Abe took his household across.', stops: [{ place: 'Cork, Ireland', date: '3 Mar 1885' }], people: [{ id: 'abe', name: 'Abe Alder', role: 'head', age: '25' }, { id: 'val', role: 'traveller' }], sources: [{ n: 2, title: 'Census return', files: 0 }] });
    expect((await tool(w, 'get_journey', { id: 'nothing' })).isError).toBe(true);

    const description = TOOLS.find((t) => t.name === 'propose_journey')!.description;
    for (const phrase of ['THIS DOES NOT CHANGE THE RECORD', 'Sources are required', 'never street addresses', 'research scope', '"people"', '"stops"', 'head | born-on-the-way']) expect(description.replace('traveller | ', ''), phrase).toContain(phrase);
    const journey = { title: 'Ned moves to York', kind: 'relocation', from: 'Leeds, England', to: 'York, England', depart: '1946', means: 'rail', people: [{ id: 'ned' }], src: [2] };
    expect((await tool(w, 'propose_journey', { journey, summary: 'Ned moved to York', sources: [] })).isError).toBe(true);
    const closed = await tool(w, 'propose_journey', { journey: { ...journey, people: ['ned', 'hal'] }, summary: 'Ned moved to York', sources: goodSources });
    expect(closed.isError).toBe(true);
    expect(closed.text).toContain('branch_closed');
    const made = await tool(w, 'propose_journey', { journey, summary: 'Ned moved to York in 1946', details: 'From the census pair.', sources: goodSources });
    expect(made.data).toMatchObject({ status: 'pending', kind: 'journey', journey: 'Ned moves to York', travellers: 1 });
    expect((await tool(w, 'list_journeys')).data.total).toBe(2);
    expect((await w.admin.post(`/api/admin/suggestions/${made.data.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await tool(w, 'list_journeys', { personId: 'ned' })).data.journeys).toMatchObject([{ id: 'ned-moves-to-york', from: 'Leeds, England', to: 'York, England', means: 'rail' }]);
  });

  it('propose_fact: a structured record waits for an administrator, with sources and in scope', async () => {
    const w = await world();
    const description = TOOLS.find((t) => t.name === 'propose_fact')!.description;
    for (const phrase of ['THIS DOES NOT CHANGE THE RECORD', 'occupation:', 'milestone:', 'service:', 'service-battle:', 'name:', 'enslaved:', 'alternate:', 'association:', 'two service records in order', 'never street addresses', 'do not infer']) expect(description, phrase).toContain(phrase);
    const fact = { type: 'milestone', person: 'ned', kind: 'office', title: 'Parish clerk', date: '1950', end: '1955' };
    expect((await tool(w, 'propose_fact', { fact, summary: 'Ned was parish clerk', sources: [] })).isError).toBe(true);
    const closed = await tool(w, 'propose_fact', { fact: { ...fact, person: 'hal' }, summary: 'Hal was parish clerk', sources: goodSources });
    expect(closed.text).toContain('branch_closed');
    expect((await tool(w, 'propose_fact', { fact: { ...fact, type: 'battle' }, summary: 'A battle', sources: goodSources })).text).toContain('invalid_fact');
    const made = await tool(w, 'propose_fact', { fact, summary: 'Ned was parish clerk, 1950 to 1955', sources: goodSources });
    expect(made.data).toMatchObject({ status: 'pending', kind: 'fact', type: 'milestone' });
    expect((await w.admin.post(`/api/admin/suggestions/${made.data.id}/decision`, { decision: 'approve' })).status).toBe(200);
    const life = (await w.admin.get('/api/people/ned/life')).body.entries.find((e: { type: string }) => e.type === 'milestone');
    expect(life).toMatchObject({ kind: 'office', year: 1950, endYear: 1955, text: 'Parish clerk' });
  });

  it('search_sources: numbered sources with who cites them', async () => {
    const w = await world();
    const { data } = await tool(w, 'search_sources', { query: 'census' });
    expect(data).toMatchObject({ total: 1, returned: 1, offset: 0, truncated: false });
    const [census] = data.sources;
    const { citedBy, citedCount, ...rest } = census;
    expect(rest).toEqual({ n: 2, title: 'Census return', says: 'Household of Ned Alder', quote: 'Ned, head; Ada, wife', url: 'https://example.org/census', kind: 'census', checked: 'snippet' });
    expect(citedBy).toContainEqual({ id: 'gus', name: 'Gus Alder', url: url('gus') });
    expect(citedCount).toBe(citedBy.length);
    for (const c of citedBy) expect(c.url).toBe(url(c.id));
    expect((await tool(w, 'search_sources', { query: 'cafe' })).data.sources.map((s: { n: number }) => s.n)).toEqual([5]);
    const limited = (await tool(w, 'search_sources', { query: 'e', limit: 1 })).data;
    expect(limited).toMatchObject({ returned: 1, truncated: true });
    expect(limited.total).toBeGreaterThan(1);
    expect((await tool(w, 'search_sources', { query: 'register', kind: 'census' })).data.total).toBe(0);
  });

  it('list_branches shortens long summaries in the overview and gives one branch in full', async () => {
    const raw = fixtureRaw();
    const long = 'The Alders kept bees in Leeds for four generations. '.repeat(40).trim();
    raw.meta.branches![0].summary = long;
    raw.meta.branches!.push({ id: 'fenn', label: 'Fenn', side: 'm', summary: 'Short.' });
    const w = await world(raw);
    const overview = (await tool(w, 'list_branches')).data;
    expect(overview.branches[0].summaryShortened).toBe(true);
    expect(overview.branches[0].summary.length).toBeLessThanOrEqual(401);
    expect(overview.branches[0].summary.endsWith('…')).toBe(true);
    expect(long.startsWith(overview.branches[0].summary.slice(0, -1))).toBe(true);
    expect(overview.branches[1]).toEqual({ id: 'fenn', label: 'Fenn', side: 'm', summary: 'Short.', people: 1, openQuestions: 0, rejectedClaims: 0 });
    expect(overview.note).toContain('Pass `branch`');
    const one = (await tool(w, 'list_branches', { branch: 'alder' })).data;
    expect(one.branches).toHaveLength(1);
    expect(one.branches[0].summary).toBe(long);
    expect(one.branches[0]).not.toHaveProperty('summaryShortened');
    expect((await tool(w, 'list_branches', { branch: 'nope' })).isError).toBe(true);
  });

  it('list_open_questions: an overview of every branch, one branch in full, capped', async () => {
    const raw = fixtureRaw();
    raw.meta.branches![0].open = ['Who was Zed?', 'Where is Abe buried?', 'Find the 1861 census', 'Was Val married before?'];
    raw.meta.branches!.push({ id: 'fenn', label: 'Fenn', side: 'm', open: ['Where was Hal born?'], rejected: [{ claim: 'Hal was a sailor', why: 'Another man of the same name' }] });
    raw.people.find((p) => p.id === 'abe')!.wall = 'No record of his parents; Zed is only a lead.';
    raw.people.find((p) => p.id === 'hal')!.wall = 'Birthplace unknown.';
    const w = await world(raw);
    const all = (await tool(w, 'list_open_questions')).data;
    expect(all.branches).toEqual([
      { id: 'alder', label: 'Alder', open: ['Who was Zed?', 'Where is Abe buried?', 'Find the 1861 census'], openTotal: 4, rejectedTotal: 0, brickWallTotal: 1 },
      { id: 'fenn', label: 'Fenn', open: ['Where was Hal born?'], openTotal: 1, rejectedTotal: 1, brickWallTotal: 1 },
    ]);
    expect(all.brickWalls).toEqual([
      { id: 'abe', name: 'Abe Alder', url: url('abe'), years: '1860 – 1930', status: 'confirmed', group: 'alder', wall: 'No record of his parents; Zed is only a lead.' },
      { id: 'hal', name: 'Hal Fenn', url: url('hal'), years: '1925 – 1995', status: 'confirmed', group: 'fenn', wall: 'Birthplace unknown.' },
    ]);
    // the fourth open question and the rejected claim were left out, and it says so
    expect(all).toMatchObject({ brickWallTotal: 2, truncated: true });
    expect(all.note).toContain('Pass `branch`');

    const alder = (await tool(w, 'list_open_questions', { branch: 'alder' })).data;
    expect(alder.branches).toEqual([{ id: 'alder', label: 'Alder', open: ['Who was Zed?', 'Where is Abe buried?', 'Find the 1861 census', 'Was Val married before?'], openTotal: 4, rejected: [], rejectedTotal: 0, brickWallTotal: 1 }]);
    expect(ids(alder.brickWalls)).toEqual(['abe']);
    expect(alder.truncated).toBe(false);
    expect(alder).not.toHaveProperty('note');
    const fenn = (await tool(w, 'list_open_questions', { branch: 'fenn' })).data;
    expect(fenn.branches[0].rejected).toEqual([{ claim: 'Hal was a sailor', why: 'Another man of the same name' }]);
    expect(ids(fenn.brickWalls)).toEqual(['hal']);

    const many = fixtureRaw();
    for (let i = 0; i < 60; i++) many.people.push({ id: `w${i}`, name: `Wall ${i}`, parents: [], spouses: [], src: [], gen: null, group: 'alder', wall: 'Unknown parents.' });
    const big = await world(many);
    const overview = (await tool(big, 'list_open_questions')).data;
    expect(overview.brickWalls).toHaveLength(15);
    expect(overview).toMatchObject({ brickWallTotal: 60, truncated: true });
    expect(overview.note).toContain('15 of 60');
    const branch = (await tool(big, 'list_open_questions', { branch: 'alder' })).data;
    expect(branch.brickWalls).toHaveLength(50);
    expect(branch).toMatchObject({ brickWallTotal: 60, truncated: true });
    expect(branch.note).toContain('50 of 60');
  });

  it('birthplaces: modern countries and what they were called then', async () => {
    const w = await world();
    const { data } = await tool(w, 'birthplaces');
    expect(data).toMatchObject({ scope: 'direct', total: 7, truncated: false });
    const gb = data.countries.find((c: { cc: string }) => c.cc === 'GB');
    expect(gb).toMatchObject({ name: 'United Kingdom', count: 4, guess: 1 });
    expect(gb.regions.map((r: { code: string }) => r.code).sort()).toEqual(['ENG', 'WLS']);
    expect(gb.then.map((t: { name: string }) => t.name)).toContain('United Kingdom of Great Britain and Ireland');
    const everyone = (await tool(w, 'birthplaces', { scope: 'all' })).data;
    expect(everyone.total).toBeGreaterThan(7);
    const early = (await tool(w, 'birthplaces', { to: 1900 })).data;
    expect(early).toMatchObject({ to: 1900, total: 2 });
  });

  it('get_research_scope and list_open_branches follow consent', async () => {
    const w = await world();
    const gus = (await tool(w, 'get_research_scope', { personId: 'gus' })).data;
    expect(gus).toMatchObject({ person: { id: 'gus', name: 'Gus Alder', url: url('gus') }, open: true, reason: 'direct-line' });
    expect(gus.explanation).toContain('always open');
    expect((await tool(w, 'get_research_scope', { personId: 'hal' })).data).toEqual({ person: { id: 'hal', name: 'Hal Fenn', url: url('hal') }, open: false, reason: 'closed', explanation: BRANCH_CLOSED_MESSAGE });
    const before = (await tool(w, 'list_open_branches')).data;
    expect(before).toMatchObject({ directLine: true, branches: [], truncated: false });

    // a relative links themselves to Lee, an admin confirms it, and they open their branch
    const invite = (await w.admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
    const lee = await signUpRelative(w.t, invite, 'lee@family.test', 'Lee', 'Alder');
    await claim(lee, 'lee');
    await lee.patch('/api/me', { researchConsent: true });
    const sub = (await lee.get('/api/me')).body.user.sub as string;
    expect((await w.admin.post(`/api/admin/users/${sub}/link`, { confirm: true })).status).toBe(200);
    w.t.advance(31_000); // the displayed scope may lag by up to 30 s

    const hal = (await tool(w, 'get_research_scope', { personId: 'hal' })).data;
    expect(hal).toMatchObject({ open: true, reason: 'consented', openedBy: { id: 'lee', name: 'Lee Alder', url: url('lee') } });
    const after = (await tool(w, 'list_open_branches')).data;
    expect(after.branches).toHaveLength(1);
    expect(after.branches[0]).toMatchObject({ id: 'lee', name: 'Lee Alder', url: url('lee') });
    expect(typeof after.branches[0].since).toBe('string');
    // never the account behind it
    expect(JSON.stringify([hal, after])).not.toContain('lee@family.test');
  });

  it('suggest_change: refused on a closed branch, accepted on a direct line, accepted after consent', async () => {
    const w = await world();
    const body = (personId: string | undefined, extra: Record<string, unknown> = {}) => ({ personId, kind: 'addition', summary: 'A baptism record names the father', details: 'The register gives the date and both parents.', sources: goodSources, ...extra });

    // closed: the service refuses, and the tool passes the full explanation on
    const closed = await tool(w, 'suggest_change', body('hal'));
    expect(closed.isError).toBe(true);
    expect(closed.text).toContain('branch_closed');
    expect(closed.text).toContain(BRANCH_CLOSED_MESSAGE);
    expect(closed.text).toContain('Nothing was submitted');
    expect(closed.text).toContain('nobody, including administrators, can bypass this');
    expect((await w.admin.get('/api/admin/suggestions?status=pending')).body.suggestions).toHaveLength(0);

    // a direct-line anchor is always open
    const made = await tool(w, 'suggest_change', body('gus', { proposed: { born: { p: 'Leeds General Infirmary' } } }));
    expect(made.isError).toBe(false);
    expect(made.data).toMatchObject({ status: 'pending', kind: 'addition', person: { id: 'gus', name: 'Gus Alder', url: url('gus') } });
    expect(made.data.message).toContain('Nothing has been added to the family record');
    expect(made.data.message).toContain('administrator');
    const queue = (await w.admin.get('/api/admin/suggestions?status=pending')).body.suggestions;
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ id: made.data.id, via: 'mcp', personId: 'gus', status: 'pending', proposed: { born: { p: 'Leeds General Infirmary' } }, by: { name: 'Ada Admin' } });
    // nothing changed in the record
    expect((await tool(w, 'get_person', { id: 'gus' })).data.person.born.p).toBe('Leeds, England');

    // the same rules as the site: sources, anchors, parents
    const refusals: [Record<string, unknown>, string][] = [
      [body('gus', { sources: [] }), 'invalid_suggestion'],
      [body('gus', { sources: [{ title: 'Only a title' }] }), 'invalid_suggestion'],
      [body('gus', { sources: undefined }), 'invalid_suggestion'],
      [body('gus', { sources: [{ title: 'A link', url: 'ftp://example.org/x' }] }), 'invalid_suggestion'],
      [body('gus', { kind: 'rewrite' }), 'invalid_suggestion'],
      [body('nobody'), 'unknown_person'],
      [body(undefined), 'anchor_required'],
      [body(undefined, { kind: 'other', proposed: { name: 'New Person' } }), 'anchor_required'],
      [body('gus', { proposed: { parents: ['ned'] } }), 'invalid_suggestion'],
    ];
    for (const [args, code] of refusals) {
      const r = await tool(w, 'suggest_change', args);
      expect(r.isError, code).toBe(true);
      expect(r.text).toContain(`Refused (${code})`);
    }
    expect((await tool(w, 'suggest_change', body(undefined, { kind: 'story' }))).isError).toBe(false);

    // someone in Hal's branch opens it
    const invite = (await w.admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
    const lee = await signUpRelative(w.t, invite, 'lee@family.test', 'Lee', 'Alder');
    await claim(lee, 'lee');
    // …an account in the branch opens nothing by existing: its member has to switch consent on
    expect((await tool(w, 'suggest_change', body('hal'))).isError).toBe(true);
    await lee.patch('/api/me', { researchConsent: true });
    const opened = await tool(w, 'suggest_change', body('hal'));
    expect(opened.isError).toBe(false);
    expect(opened.data.person).toEqual({ id: 'hal', name: 'Hal Fenn', url: url('hal') });
    // and closing it again closes it for the next submission at once
    await lee.patch('/api/me', { researchConsent: false });
    expect((await tool(w, 'suggest_change', body('hal'))).isError).toBe(true);

    const mine = (await tool(w, 'list_my_suggestions')).data;
    expect(mine).toMatchObject({ total: 3, returned: 3, truncated: false });
    expect(mine.suggestions.map((s: { status: string }) => s.status)).toEqual(['pending', 'pending', 'pending']);
    expect(mine.suggestions.find((s: { id: string }) => s.id === made.data.id)).toMatchObject({ kind: 'addition', via: 'mcp', person: { id: 'gus', name: 'Gus Alder', url: url('gus') }, sources: 1 });
    // the list is the caller's own, and carries no account details
    expect(JSON.stringify(mine)).not.toContain('admin@family.test');
    const leeToken = (await lee.post('/api/me/tokens', { label: 'x' })).body.token as string;
    expect((await tool(w, 'list_my_suggestions', {}, leeToken)).data.total).toBe(0);
  });

  it('list_my_suggestions shows the admin\'s decision and note', async () => {
    const w = await world();
    const made = (await tool(w, 'suggest_change', { personId: 'ned', kind: 'correction', summary: 'Ned was born in 1921', details: 'See the register.', sources: goodSources })).data;
    await w.admin.post(`/api/admin/suggestions/${made.id}/decision`, { decision: 'reject', note: 'The register is for another Ned.' });
    const mine = (await tool(w, 'list_my_suggestions')).data;
    expect(mine.suggestions[0]).toMatchObject({ id: made.id, status: 'rejected', note: 'The register is for another Ned.' });
    expect(mine.suggestions[0]).not.toHaveProperty('patch');
    expect(mine.suggestions[0]).not.toHaveProperty('decidedBy');
  });
});

describe('tools for the pages beyond the tree', () => {
  it('list_service: wars, grades and people, filtered', async () => {
    const w = await world(fixtureRaw(), true);
    const all = await tool(w, 'list_service');
    expect(all.data.wars.map((x: { id: string; entries: number }) => [x.id, x.entries])).toEqual([['civil-war', 2], ['world-war-2', 1]]);
    expect(all.data).toMatchObject({ total: 3, returned: 3, truncated: false, checked: 7 });
    expect(all.data.entries[0]).toMatchObject({ war: 'civil-war', grade: 'confirmed', side: 'Union', person: { id: 'sam', name: 'Sam Alder', url: url('sam') }, unit: 'Co. A', files: ['Service record (unread)'], src: [1, 5] });
    expect(all.data.entries[2].person).toMatchObject({ name: 'Al Marsh', noProfile: true, shownOn: { id: 'ivy', name: 'Ivy Alder', url: url('ivy') } });
    expect((await tool(w, 'list_service', { grade: 'lead' })).data.entries.map((e: { person: { id: string } }) => e.person.id)).toEqual(['zed']);
    expect((await tool(w, 'list_service', { person: 'ivy' })).data.total).toBe(1);
    expect((await tool(w, 'list_service', { war: 'world-war-2', limit: 1 })).data).toMatchObject({ total: 1, truncated: false });
    const bad = await tool(w, 'list_service', { war: 'boer-war' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('civil-war');
    const none = await tool(await world(), 'list_service');
    expect(none.isError).toBe(true);
  });

  it('list_places_to_see: places by region, kind and relevance, with the graves of a region', async () => {
    const w = await world(fixtureRaw(), true);
    const all = await tool(w, 'list_places_to_see');
    expect(all.data.regions.map((r: { id: string; nearHome?: boolean }) => [r.id, r.nearHome === true])).toEqual([['US-WA', true], ['US-PA', false]]);
    expect(all.data.places.map((p: { title: string }) => p.title)).toEqual(['Grave of Gus Alder', 'The regiment’s monument']);
    expect(all.data.places[0]).toMatchObject({ kind: 'cemetery', relevance: 'names', nearHome: true, visiting: 'Open daily', people: [{ id: 'gus', name: 'Gus Alder', url: url('gus') }] });
    expect(all.data.graves).toBeUndefined();
    const pa = await tool(w, 'list_places_to_see', { region: 'US-PA' });
    expect(pa.data.total).toBe(1);
    expect(pa.data.graves).toEqual([{ place: 'Riverside Cemetery, Millbrook, Pennsylvania', people: [{ id: 'abe', name: 'Abe Alder', url: url('abe') }] }]);
    expect((await tool(w, 'list_places_to_see', { nearHome: true })).data.total).toBe(1);
    expect((await tool(w, 'list_places_to_see', { relevance: 'context' })).data.total).toBe(0);
    expect((await tool(w, 'list_places_to_see', { person: 'sam' })).data.places[0].title).toBe('The regiment’s monument');
    expect((await tool(w, 'list_places_to_see', { region: 'US-XX' })).isError).toBe(true);
  });

  it('list_actions and get_action: what to do, who can do it, and whether an assistant can', async () => {
    const w = await world(fixtureRaw(), true);
    const all = await tool(w, 'list_actions');
    expect(all.data).toMatchObject({ updated: '2026-05-01', total: 5, truncated: false });
    expect(ids(all.data.actions)).toEqual(['act-order-cert', 'act-read-register', 'act-retry-page', 'act-ask-hal', 'act-anyone']);
    expect(all.data.actions[0]).toMatchObject({ url: `${ORIGIN}/help/act-order-cert`, kind: 'order-by-post', value: 'decisive', status: 'open', cost: '$25', assistantCanDoIt: false, settles: [{ id: 'gus', name: 'Gus Alder', url: url('gus') }] });
    expect(ids((await tool(w, 'list_actions', { assistantCanDoIt: true })).data.actions)).toEqual(['act-read-register', 'act-retry-page']);
    expect(ids((await tool(w, 'list_actions', { person: 'gus', value: 'high' })).data.actions)).toEqual(['act-retry-page']);
    expect(ids((await tool(w, 'list_actions', { branch: 'brezina' })).data.actions)).toEqual(['act-retry-page']);
    expect((await tool(w, 'list_actions', { limit: 2 })).data).toMatchObject({ returned: 2, truncated: true });
    expect((await tool(w, 'list_actions', { kind: 'teleport' })).isError).toBe(true);

    const one = await tool(w, 'get_action', { id: 'act-order-cert' });
    expect(one.data).toMatchObject({
      id: 'act-order-cert', steps: ['Open the register', 'Find the entry'], bringBack: ['The names exactly as written', 'The date', 'A scan of the page'], unlocks: 'The next generation',
      where: { institution: 'County record office', url: 'https://example.org/office' }, resource: { name: 'County record office', cost: 'Free', costChecked: '2026-05-01', freeWays: ['Walk in'] },
      scope: [{ id: 'gus', name: 'Gus Alder', open: true, reason: 'direct-line' }], notes: [], reports: [],
    });
    expect((await tool(w, 'get_action', { id: 'act-ask-hal' })).data.scope).toEqual([{ id: 'hal', name: 'Hal Fenn', open: false, reason: 'closed' }]);
    expect((await tool(w, 'get_action', { id: 'act-nope' })).isError).toBe(true);
    // done and set-aside actions leave the default list
    await w.admin.post('/api/admin/actions/act-anyone/status', { status: 'done' });
    w.t.advance(11_000);
    expect((await tool(w, 'list_actions')).data.total).toBe(4);
    expect(ids((await tool(w, 'list_actions', { status: 'done' })).data.actions)).toEqual(['act-anyone']);
  });

  it('take_action: one holder at a time, in the family member\'s name', async () => {
    const w = await world(fixtureRaw(), true);
    const took = await tool(w, 'take_action', { id: 'act-retry-page' });
    expect(took.data).toMatchObject({ id: 'act-retry-page', status: 'taken', takenBy: 'you (this family member)' });
    expect(took.data.message).toContain('report_action');
    const code = (await w.admin.post('/api/admin/invites', { personId: 'bea', expiresDays: 7 })).body.invite.code as string;
    const cora = await signUpRelative(w.t, code, 'cora@family.test', 'Cora', 'Alder');
    expect((await cora.post('/api/actions/act-retry-page/take')).status).toBe(409);
    await cora.post('/api/actions/act-read-register/take');
    const taken = await tool(w, 'take_action', { id: 'act-read-register' });
    expect(taken.isError).toBe(true);
    expect(taken.text).toContain('already_taken');
    expect(taken.text).toContain('Cora Alder');
    expect((await tool(w, 'take_action', { id: 'act-retry-page', release: true })).data.status).toBe('open');
    expect((await tool(w, 'take_action', { id: 'act-nope' })).isError).toBe(true);
  });

  it('report_action: sources required, the scope gate holds, and the report waits for an admin', async () => {
    const w = await world(fixtureRaw(), true);
    const noSource = await tool(w, 'report_action', { id: 'act-retry-page', answers: ['John and Mary'], sources: [{ title: 'Just a title' }] });
    expect(noSource.isError).toBe(true);
    expect(noSource.text).toContain('invalid_suggestion');
    expect(noSource.text).toContain('Nothing was submitted');
    const closed = await tool(w, 'report_action', { id: 'act-ask-hal', answers: ['She has the album'], sources: goodSources });
    expect(closed.isError).toBe(true);
    expect(closed.text).toContain(BRANCH_CLOSED_MESSAGE);
    expect(closed.text).toContain('nobody, including administrators, can bypass this');
    expect((await w.admin.get('/api/admin/suggestions?status=pending')).body.suggestions).toHaveLength(0);

    const upload = await uploadFile(w.t, w.admin, { name: 'register page.png', type: 'image/png', size: 5000 });
    const made = await tool(w, 'report_action', { id: 'act-retry-page', answers: ['John and Mary', '', 'attached'], details: 'Read on the free page.', sources: goodSources, attachments: [upload] });
    expect(made.isError).toBe(false);
    expect(made.data).toMatchObject({ status: 'pending', action: { id: 'act-retry-page', status: 'reported', url: `${ORIGIN}/help/act-retry-page` }, person: { id: 'gus', name: 'Gus Alder', url: url('gus') }, attachments: 1 });
    expect(made.data.message).toContain('Nothing has been added to the family record');
    const queued = (await w.admin.get('/api/admin/suggestions?status=pending')).body.suggestions;
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ via: 'mcp', actionId: 'act-retry-page', answers: [{ item: 'The names exactly as written', answer: 'John and Mary' }, { item: 'A scan of the page', answer: 'attached' }] });
    const mine = await tool(w, 'list_my_suggestions');
    expect(mine.data.suggestions[0]).toMatchObject({ reportOnAction: { id: 'act-retry-page', title: 'Title of act-retry-page' }, attachments: 1 });
    expect((await tool(w, 'get_action', { id: 'act-retry-page' })).data.reports).toMatchObject([{ status: 'pending', by: 'you (this family member)' }]);
    expect((await tool(w, 'report_action', { id: 'act-retry-page', sources: goodSources })).text).toContain('invalid_report');
    expect((await tool(w, 'report_action', { id: 'act-retry-page', answers: ['x'], sources: goodSources, path: '../x' })).isError).toBe(true);
  });

  it('list_walls and get_wall: the ends of line, what was searched and what is left', async () => {
    const w = await world(fixtureRaw(), true);
    const all = await tool(w, 'list_walls');
    expect(all.data.counts).toMatchObject({ total: 3, open: 2, stale: 1 });
    expect(ids(all.data.walls)).toEqual(['abe', 'hal', 'mia']);
    expect(all.data.walls[0]).toMatchObject({ url: `${ORIGIN}/trail/abe`, profile: url('abe'), verdict: 'open-good', searches: 2, foundNothing: 1, recheckItems: 2, stale: true, lastChecked: '2026-03-02', region: 'Pennsylvania' });
    expect(ids((await tool(w, 'list_walls', { openOnly: true })).data.walls)).toEqual(['abe', 'mia']);
    expect(ids((await tool(w, 'list_walls', { stale: true })).data.walls)).toEqual(['abe']);
    expect(ids((await tool(w, 'list_walls', { verdict: 'cold-silent' })).data.walls)).toEqual(['hal']);
    expect(ids((await tool(w, 'list_walls', { query: 'york' })).data.walls)).toEqual(['hal']);
    expect((await tool(w, 'list_walls', { limit: 1 })).data).toMatchObject({ returned: 1, truncated: true });
    expect((await tool(w, 'list_walls', { verdict: 'warm' })).isError).toBe(true);

    const one = await tool(w, 'get_wall', { id: 'abe' });
    expect(one.data).toMatchObject({
      id: 'abe', name: 'Abe Alder', verdict: 'open-good', verdictWhy: 'Unread records exist.', known: 'What is known of abe.', region: 'Pennsylvania',
      descendsThrough: [{ id: 'sam', name: 'Sam Alder', url: url('sam') }], scope: { open: true, reason: 'direct-line' }, recheckReports: [],
      candidates: [{ name: 'Zeb Alder of Millbrook', why: 'same surname, a generation older', grade: 'lead' }],
      recheck: [{ item: 1, what: 'Search the register index again', url: 'https://example.org/index', newsWouldBe: 'An Alder baptism of about 1860' }, { item: 2, what: 'Newspaper archive', newsWouldBe: 'An obituary naming parents' }],
    });
    expect(one.data.searched.map((x: { result: string }) => x.result)).toEqual(['nothing', 'found']);
    expect(one.data.notYetSearched).toHaveLength(1);
    expect((await tool(w, 'get_wall', { id: 'hal' })).data.scope).toEqual({ open: false, reason: 'closed' });
    const none = await tool(w, 'get_wall', { id: 'gus' });
    expect(none.isError).toBe(true);
    expect(none.text).toContain('no end-of-line file');
  });

  it('report_recheck: "still nothing" is filed like any suggestion, with sources and the scope gate', async () => {
    const w = await world(fixtureRaw(), true);
    const src = [{ title: 'Register index, searched today', url: 'https://example.org/index' }];
    const noSource = await tool(w, 'report_recheck', { id: 'abe', item: 1, result: 'Still nothing in the index.', sources: [{ title: 'Just a title' }] });
    expect(noSource.isError).toBe(true);
    expect(noSource.text).toContain('invalid_suggestion');
    const closed = await tool(w, 'report_recheck', { id: 'hal', item: 1, result: 'Still nothing in the index.', sources: src });
    expect(closed.isError).toBe(true);
    expect(closed.text).toContain(BRANCH_CLOSED_MESSAGE);
    expect((await tool(w, 'report_recheck', { id: 'abe', item: 9, result: 'Still nothing.', sources: src })).text).toContain('invalid_recheck');
    expect((await tool(w, 'report_recheck', { id: 'gus', result: 'Still nothing.', sources: src })).text).toContain('not_found');
    expect((await w.admin.get('/api/admin/suggestions?status=pending')).body.suggestions).toHaveLength(0);

    const made = await tool(w, 'report_recheck', { id: 'abe', item: 1, result: 'Still nothing: no Alder between 1855 and 1865.', sources: src });
    expect(made.isError).toBe(false);
    expect(made.data).toMatchObject({ status: 'pending', wall: { id: 'abe', name: 'Abe Alder', url: `${ORIGIN}/trail/abe` }, recheck: { what: 'Search the register index again', outcome: 'nothing' } });
    expect(made.data.message).toContain('Nothing has been added to the family record');
    const queued = (await w.admin.get('/api/admin/suggestions?status=pending')).body.suggestions;
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ via: 'mcp', wallId: 'abe', kind: 'other' });
    expect((await tool(w, 'list_my_suggestions')).data.suggestions[0].recheckOfWall).toEqual({ id: 'abe', outcome: 'nothing' });
    expect((await tool(w, 'get_wall', { id: 'abe' })).data.recheckReports).toMatchObject([{ status: 'pending', by: 'you (this family member)', recheck: { outcome: 'nothing' } }]);
  });

  it('tells an assistant that re-running re-checks and reporting "still nothing" is useful and expected', async () => {
    for (const name of ['list_walls', 'report_recheck']) {
      const d = TOOLS.find((t) => t.name === name)!.description;
      expect(d, name).toContain('useful and expected');
      expect(d, name).toMatch(/[Ss]till nothing/);
    }
    const rep = TOOLS.find((t) => t.name === 'report_recheck')!.description;
    for (const phrase of ['THIS DOES NOT CHANGE THE RECORD', 'Sources are required', 'do not try to get past a login or a human check', 'a parent known only by surname and place is a lead']) expect(rep, phrase).toContain(phrase);
    expect(TOOLS.find((t) => t.name === 'get_wall')!.description).toContain('every one is only a lead');
    for (const phrase of ['Where the trail stops', '"still nothing" is a good answer', 'Candidates in a wall\'s file are leads, never parents']) expect(INSTRUCTIONS, phrase).toContain(phrase);
  });

  it('says plainly which kinds an assistant can do and that reports wait for an administrator', async () => {
    const list = TOOLS.find((t) => t.name === 'list_actions')!.description;
    for (const phrase of ['"free-online-retry"', 'an assistant can do this itself', 'need the person', 'must not claim to have done them']) expect(list, phrase).toContain(phrase);
    const rep = TOOLS.find((t) => t.name === 'report_action')!.description;
    for (const phrase of ['THIS DOES NOT CHANGE THE RECORD', 'waits in the queue until an administrator of the site has reviewed and approved it', 'Sources are required', 'the report is refused', 'Report only what was actually done and seen']) expect(rep, phrase).toContain(phrase);
    for (const phrase of ['Help wanted', 'Never report something as done that was not done', 'waits for an administrator']) expect(INSTRUCTIONS, phrase).toContain(phrase);
  });
});

describe('what is written down', () => {
  it('logs the tool name and outcome, never arguments, results or tokens', async () => {
    const w = await world();
    await tool(w, 'search_people', { query: 'secretsearchwords' });
    await tool(w, 'suggest_change', { personId: 'gus', kind: 'correction', summary: 'confidential summary text', details: 'confidential details', sources: goodSources });
    await tool(w, 'get_person', { id: 'nobody-secret-id' });
    await modern(w, 'tools/call', { name: 'private_tool_name<script>', arguments: {} });
    await legacy(w, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'SecretClientName', version: '1' } }, { version: null });
    const lines = JSON.stringify(w.t.log);
    for (const secret of [w.token, 'secretsearchwords', 'confidential', 'nobody-secret-id', 'private_tool_name', 'SecretClientName', 'Gus Alder', 'example.org']) {
      expect(lines.includes(secret), secret.slice(0, 12)).toBe(false);
    }
    expect(w.t.log.some((l) => l.event === 'mcp_tool' && l.fields?.tool === 'search_people' && l.fields?.ok === true)).toBe(true);
    expect(w.t.log.some((l) => l.event === 'mcp_tool' && l.fields?.tool === 'get_person' && l.fields?.ok === false)).toBe(true);
    expect(w.t.log.some((l) => l.event === 'request' && l.fields?.route === '/mcp' && l.fields?.status === 200)).toBe(true);
  });

  it('turns an unexpected failure inside a tool into a generic JSON-RPC error', async () => {
    const w = await world();
    w.t.app.deps.suggestions.listMine = async () => {
      throw new Error('table name and account id in here');
    };
    const r = await modern(w, 'tools/call', { name: 'list_my_suggestions', arguments: {} });
    expect(r.status).toBe(200);
    expect(r.body.error).toEqual({ code: -32603, message: 'Internal error' });
    expect(JSON.stringify(w.t.log)).not.toContain('account id');
  });
});
