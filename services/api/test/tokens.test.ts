import { describe, expect, it } from 'vitest';
import { ACCESS_TOKEN_TTL, MAX_PERSONAL_TOKENS, REFRESH_TOKEN_TTL, TokenLimitError, bearerFromRequest, createTokenService, hashToken } from '../src/core/tokens';
import type { SessionUser } from '../src/core/types';
import type { HttpReq } from '../src/http';
import { MemoryKV } from '../src/memory/kv';

function setup() {
  let clock = Date.parse('2026-06-01T00:00:00Z');
  const now = () => clock;
  const kv = new MemoryKV(now);
  const users = new Map<string, SessionUser>();
  const add = (sub: string, isAdmin = false) =>
    users.set(sub, { sub, email: `${sub}@family.test`, givenName: 'G', familyName: 'F', birthSurname: '', personId: null, linkStatus: 'none', isAdmin, assistantAdmin: false, researchConsent: false, researchConsentAt: null });
  add('user-1');
  add('user-2');
  add('admin-1', true);
  const tokens = createTokenService({ kv, now, loadUser: async (sub) => users.get(sub) ?? null });
  return { kv, tokens, users, advance: (s: number) => (clock += s * 1000) };
}
const withAuth = (value?: string): HttpReq => ({ method: 'POST', path: '/mcp', query: {}, headers: value ? { authorization: value } : {}, cookies: {}, body: null });

describe('personal access tokens', () => {
  it('are shown once, stored only as a hash, and verify to their owner', async () => {
    const { kv, tokens } = setup();
    const created = await tokens.createPersonalToken('user-1', 'Laptop');
    expect(created.token).toMatch(/^fhp_[A-Za-z0-9_-]{43}$/);
    expect(created).toMatchObject({ label: 'Laptop', lastUsed: null });

    const stored = await kv.get(`TOKEN#${hashToken(created.token)}`, 'META');
    expect(stored).not.toBeNull();
    expect(JSON.stringify(stored)).not.toContain(created.token);
    expect(stored).toMatchObject({ kind: 'pat', sub: 'user-1', gsi1pk: 'USERTOK#user-1' });
    expect(typeof stored!.ttl).toBe('number');

    expect((await tokens.verifyBearer(created.token))?.sub).toBe('user-1');
    const listed = await tokens.listPersonalTokens('user-1');
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty('token');
    expect(listed[0].lastUsed).not.toBeNull();
  });

  it('never carry admin rights', async () => {
    const { tokens } = setup();
    const t = await tokens.createPersonalToken('admin-1', 'Agent');
    expect((await tokens.verifyBearer(t.token))?.isAdmin).toBe(false);
  });

  it('reject unknown, malformed, missing and expired tokens', async () => {
    const { tokens, advance } = setup();
    const t = await tokens.createPersonalToken('user-1', 'x');
    for (const bad of [null, undefined, '', 'fhp_short', t.token.slice(0, -1) + (t.token.endsWith('A') ? 'B' : 'A'), t.token.replace('fhp_', 'fha_'), `fhp_${'A'.repeat(43)}`]) {
      expect(await tokens.verifyBearer(bad)).toBeNull();
    }
    advance(366 * 24 * 3600);
    expect(await tokens.verifyBearer(t.token)).toBeNull();
  });

  it('can only be revoked by their owner, and stop working at once', async () => {
    const { tokens } = setup();
    const t = await tokens.createPersonalToken('user-1', 'x');
    expect(await tokens.revokeToken('user-2', t.id)).toBe(false);
    expect(await tokens.verifyBearer(t.token)).not.toBeNull();
    expect(await tokens.revokeToken('user-1', t.id)).toBe(true);
    expect(await tokens.verifyBearer(t.token)).toBeNull();
    expect(await tokens.listPersonalTokens('user-1')).toEqual([]);
    expect(await tokens.revokeToken('user-1', t.id)).toBe(false);
  });

  it('stop working when the account goes away, and are capped per user', async () => {
    const { tokens, users } = setup();
    const t = await tokens.createPersonalToken('user-1', 'x');
    users.delete('user-1');
    expect(await tokens.verifyBearer(t.token)).toBeNull();
    for (let i = 0; i < MAX_PERSONAL_TOKENS; i++) await tokens.createPersonalToken('user-2', `t${i}`);
    await expect(tokens.createPersonalToken('user-2', 'one too many')).rejects.toBeInstanceOf(TokenLimitError);
  });

  it('are read from a well-formed Authorization header only', () => {
    const token = `fhp_${'a'.repeat(43)}`;
    expect(bearerFromRequest(withAuth(`Bearer ${token}`))).toBe(token);
    expect(bearerFromRequest(withAuth(`bearer   ${token}`))).toBe(token);
    for (const h of [undefined, token, `Basic ${token}`, 'Bearer', `Bearer ${token} extra`, 'Bearer not-ours', `Bearer ${'x'.repeat(500)}`]) {
      expect(bearerFromRequest(withAuth(h))).toBeNull();
    }
  });
});

describe('OAuth tokens (for the OAuth module to build on)', () => {
  it('issues an access and a refresh token; only the access token is a bearer', async () => {
    const { tokens } = setup();
    const out = await tokens.issueOAuthTokens({ sub: 'user-1', clientId: 'client-a', scope: 'family' });
    expect(out).toMatchObject({ token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL, scope: 'family' });
    expect(out.access_token).toMatch(/^fha_/);
    expect(out.refresh_token).toMatch(/^fhr_/);
    expect((await tokens.verifyBearer(out.access_token))?.sub).toBe('user-1');
    expect(await tokens.verifyBearer(out.refresh_token)).toBeNull();
    expect(await tokens.inspect(out.access_token)).toMatchObject({ kind: 'access', sub: 'user-1', clientId: 'client-a', scope: 'family' });
    expect(await tokens.listPersonalTokens('user-1')).toEqual([]);
  });

  it('expires access tokens after an hour and refresh tokens after sixty days', async () => {
    const { tokens, advance } = setup();
    const out = await tokens.issueOAuthTokens({ sub: 'user-1', clientId: 'client-a' });
    advance(ACCESS_TOKEN_TTL + 1);
    expect(await tokens.verifyBearer(out.access_token)).toBeNull();
    advance(REFRESH_TOKEN_TTL);
    expect(await tokens.refreshOAuthTokens(out.refresh_token, 'client-a')).toBeNull();
  });

  it('rotates refresh tokens and retires the previous pair', async () => {
    const { tokens } = setup();
    const first = await tokens.issueOAuthTokens({ sub: 'user-1', clientId: 'client-a', scope: 'family' });
    const second = await tokens.refreshOAuthTokens(first.refresh_token, 'client-a');
    expect(second).not.toBeNull();
    expect(second!.refresh_token).not.toBe(first.refresh_token);
    expect(second!.scope).toBe('family');
    expect(await tokens.verifyBearer(first.access_token)).toBeNull();
    expect((await tokens.verifyBearer(second!.access_token))?.sub).toBe('user-1');
  });

  it('treats a replayed refresh token as theft and revokes the whole authorization', async () => {
    const { tokens } = setup();
    const first = await tokens.issueOAuthTokens({ sub: 'user-1', clientId: 'client-a' });
    const second = (await tokens.refreshOAuthTokens(first.refresh_token, 'client-a'))!;
    expect(await tokens.refreshOAuthTokens(first.refresh_token, 'client-a')).toBeNull();
    expect(await tokens.verifyBearer(second.access_token)).toBeNull();
    expect(await tokens.refreshOAuthTokens(second.refresh_token, 'client-a')).toBeNull();
  });

  it('refuses a refresh token presented by another client, without leaving it usable', async () => {
    const { tokens } = setup();
    const out = await tokens.issueOAuthTokens({ sub: 'user-1', clientId: 'client-a' });
    expect(await tokens.refreshOAuthTokens(out.refresh_token, 'client-b')).toBeNull();
    expect(await tokens.refreshOAuthTokens(out.refresh_token, 'client-a')).toBeNull();
    expect(await tokens.refreshOAuthTokens('nonsense', 'client-a')).toBeNull();
  });

  it('revokes by token value (either kind) and leaves other authorizations alone', async () => {
    const { tokens } = setup();
    const a = await tokens.issueOAuthTokens({ sub: 'user-1', clientId: 'client-a' });
    const b = await tokens.issueOAuthTokens({ sub: 'user-1', clientId: 'client-b' });
    const pat = await tokens.createPersonalToken('user-1', 'x');
    expect(await tokens.revokeOAuthToken(a.refresh_token, 'client-b')).toBe(false);
    expect(await tokens.revokeOAuthToken(a.refresh_token, 'client-a')).toBe(true);
    expect(await tokens.verifyBearer(a.access_token)).toBeNull();
    expect(await tokens.verifyBearer(b.access_token)).not.toBeNull();
    expect(await tokens.revokeOAuthToken(pat.token)).toBe(false);
    expect(await tokens.verifyBearer(pat.token)).not.toBeNull();
  });

  it('revokes everything an account holds', async () => {
    const { tokens } = setup();
    const a = await tokens.issueOAuthTokens({ sub: 'user-1', clientId: 'client-a' });
    const pat = await tokens.createPersonalToken('user-1', 'x');
    const other = await tokens.createPersonalToken('user-2', 'y');
    expect(await tokens.revokeAllForUser('user-1')).toBe(3);
    expect(await tokens.verifyBearer(a.access_token)).toBeNull();
    expect(await tokens.verifyBearer(pat.token)).toBeNull();
    expect(await tokens.refreshOAuthTokens(a.refresh_token, 'client-a')).toBeNull();
    expect(await tokens.verifyBearer(other.token)).not.toBeNull();
  });
});
