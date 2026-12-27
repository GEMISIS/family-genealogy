/**
 * Bearer tokens for `/mcp`: personal access tokens made on the account page and the access/refresh
 * tokens the OAuth server issues. Tokens are opaque random strings; only their SHA-256 is stored
 * (`TOKEN#<sha256>`/`META`, with `ttl`, indexed per user under `USERTOK#<sub>`).
 *
 * A token identifies an account and nothing more: `verifyBearer` re-reads the account every time
 * (through `loadUser`), so a disabled or deleted account's tokens stop working, and the user it
 * returns never has admin rights (`isAdmin` is false; `assistantAdmin` only says that the account is an
 * administrator's and lets its assistants ask for them, call by call).
 *
 * The OAuth module builds on `issueOAuthTokens`, `refreshOAuthTokens` and `revokeOAuthToken`.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { HttpReq } from '../http';
import type { KV, KVItem } from '../ports';
import type { SessionUser } from './types';
import { asText, isId } from './validate';

export const PERSONAL_TOKEN_PREFIX = 'fhp_';
export const ACCESS_TOKEN_PREFIX = 'fha_';
export const REFRESH_TOKEN_PREFIX = 'fhr_';

export const PERSONAL_TOKEN_TTL = 365 * 24 * 3600;
export const ACCESS_TOKEN_TTL = 3600;
export const REFRESH_TOKEN_TTL = 60 * 24 * 3600;
export const MAX_PERSONAL_TOKENS = 10;
const LAST_USED_EVERY = 300;

export type TokenKind = 'pat' | 'access' | 'refresh';

interface TokenItem extends KVItem {
  kind: TokenKind;
  /** Public id (safe to show and to use in URLs). */
  id: string;
  sub: string;
  label?: string;
  clientId?: string;
  scope?: string;
  /** Ties an access token to the refresh token of the same authorization. */
  grantId?: string;
  /** When the authorization the token belongs to was first given (carried across refreshes; absent on tokens made before it was kept). */
  grantCreated?: string;
  /** What the app of an authorization called itself when it was allowed (unverified; carried across refreshes). */
  clientName?: string;
  /** The site that identifies the app of an authorization (a metadata document's host; carried across refreshes). */
  clientHost?: string;
  /** On an access token: the storage key of the refresh token issued with it, so that use is recorded on the one that lasts. */
  pair?: string;
  created: string;
  lastUsed?: string;
  /** Seconds since the epoch. */
  expiresAt: number;
}

export interface PersonalToken {
  id: string;
  label: string;
  created: string;
  lastUsed: string | null;
  expires: string;
}

export interface OAuthGrant {
  sub: string;
  clientId: string;
  scope?: string;
  /** Reuse when rotating so the whole authorization can be revoked together. */
  grantId?: string;
  /** When the authorization was first given: carried when rotating. */
  grantCreated?: string;
  /** What the app calls itself (unverified) and the site that identifies it: kept with the authorization so the list of connections can name it later. */
  clientName?: string;
  clientHost?: string;
  /** When the authorization was last used: carried when rotating. */
  lastUsed?: string;
}

/** The RFC 6749 token response. */
export interface OAuthTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope?: string;
}

/** One OAuth authorization as the account owner sees it. `id` is the grant id (not a secret). */
export interface OAuthGrantInfo {
  id: string;
  clientId: string;
  /** ISO time the authorization was given (for one given before this was kept: its oldest live token). */
  connected: string;
  /** ISO time of the newest token of the authorization (its last refresh). */
  refreshed: string;
  /** ISO time the authorization was last used, if recorded. */
  lastUsed: string | null;
  /** What the app called itself when it was allowed, if kept with the authorization. */
  clientName: string | null;
  /** The site that identifies the app, if kept with the authorization. */
  clientHost: string | null;
  /** ISO time the authorization lapses if it is not used again. */
  expires: string;
}

/** What a stored token says about itself (no user lookup). */
export interface TokenPrincipal {
  id: string;
  kind: TokenKind;
  sub: string;
  clientId?: string;
  scope?: string;
  grantId?: string;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** 32 random bytes, base64url, behind a prefix that says what kind of token it is. */
export function newToken(prefix: string): string {
  return prefix + randomBytes(32).toString('base64url');
}

const TOKEN_RE = /^fh[par]_[A-Za-z0-9_-]{43}$/;

/** The bearer token of a request, if it has a well-formed one. */
export function bearerFromRequest(req: HttpReq): string | null {
  const h = req.headers['authorization'];
  if (!h || h.length > 200) return null;
  const m = /^Bearer +(\S+)$/i.exec(h.trim());
  return m && TOKEN_RE.test(m[1]) ? m[1] : null;
}

export interface TokenService {
  /** Creates a personal access token. The token text is returned once and never stored. */
  createPersonalToken(sub: string, label: unknown): Promise<PersonalToken & { token: string }>;
  listPersonalTokens(sub: string): Promise<PersonalToken[]>;
  /** Deletes one of the user's own tokens by its public id. False if it is not theirs. */
  revokeToken(sub: string, id: string): Promise<boolean>;
  /** Deletes every token of an account (personal and OAuth). Returns how many. */
  revokeAllForUser(sub: string): Promise<number>;

  /** Issues an access token (1 h) and a refresh token (60 days) for an OAuth authorization. */
  issueOAuthTokens(grant: OAuthGrant): Promise<OAuthTokenResponse>;
  /**
   * Rotates a refresh token: the old one is consumed atomically and a new pair is issued.
   * Null if the token is unknown, expired or belongs to another client. Presenting a refresh
   * token that was already used revokes the whole authorization.
   */
  refreshOAuthTokens(refreshToken: string, clientId: string): Promise<OAuthTokenResponse | null>;
  /** RFC 7009: revokes an access or refresh token and the rest of its authorization. */
  revokeOAuthToken(token: string, clientId?: string): Promise<boolean>;
  /**
   * Ends one OAuth authorization by its grant id: every access and refresh token issued under it.
   * For the OAuth server when an authorization code is replayed (the tokens it produced may be in
   * the wrong hands). Returns how many tokens were removed.
   */
  revokeOAuthGrant(sub: string, grantId: string): Promise<number>;
  /** The user's live OAuth authorizations (one per app they allowed), newest first. No token text. */
  listOAuthGrants(sub: string): Promise<OAuthGrantInfo[]>;
  /** Writes the app's name and site onto an authorization made before they were kept. Returns how many tokens carry it now. */
  labelOAuthGrant(sub: string, grantId: string, label: { clientName?: string; clientHost?: string }): Promise<number>;

  /** What a personal or access token stands for, without loading the user. Null if not valid. */
  inspect(token: string): Promise<TokenPrincipal | null>;
  /** The user behind a personal or access token, or null. Never an admin. */
  verifyBearer(token: string | null | undefined): Promise<SessionUser | null>;
}

export class TokenLimitError extends Error {
  constructor() {
    super('token limit reached');
    this.name = 'TokenLimitError';
  }
}

export interface TokenServiceDeps {
  kv: KV;
  now: () => number;
  /** Loads the account behind a `sub`; null when it is missing, unconfirmed or disabled. */
  loadUser: (sub: string) => Promise<SessionUser | null>;
}

export function createTokenService(deps: TokenServiceDeps): TokenService {
  const { kv, now } = deps;
  const nowSec = () => Math.floor(now() / 1000);
  const iso = (sec: number) => new Date(sec * 1000).toISOString();

  async function store(
    token: string,
    fields: { kind: TokenKind; sub: string; label?: string; clientId?: string; scope?: string; grantId?: string; grantCreated?: string; clientName?: string; clientHost?: string; pair?: string; lastUsed?: string },
    ttlSec: number,
  ): Promise<TokenItem> {
    const created = new Date(now()).toISOString();
    const id = randomBytes(9).toString('base64url');
    const expiresAt = nowSec() + ttlSec;
    const item: TokenItem = {
      pk: `TOKEN#${hashToken(token)}`,
      sk: 'META',
      type: 'token',
      ...fields,
      id,
      created,
      expiresAt,
      ttl: expiresAt,
      gsi1pk: `USERTOK#${fields.sub}`,
      gsi1sk: `${created}#${id}`,
    };
    await kv.put(item);
    return item;
  }

  async function ofUser(sub: string): Promise<TokenItem[]> {
    const items = await kv.queryIndex<TokenItem>(`USERTOK#${sub}`, { limit: 1000 });
    const t = nowSec();
    return items.filter((i) => i.sub === sub && i.expiresAt > t);
  }

  async function lookup(token: string): Promise<TokenItem | null> {
    if (!TOKEN_RE.test(token)) return null;
    const item = await kv.get<TokenItem>(`TOKEN#${hashToken(token)}`, 'META');
    if (!item || !(item.expiresAt > nowSec())) return null;
    return item;
  }

  async function revokeGrant(sub: string, grantId: string): Promise<number> {
    const items = (await ofUser(sub)).filter((i) => i.grantId === grantId);
    await Promise.all(items.map((i) => kv.delete(i.pk, i.sk)));
    return items.length;
  }

  async function issue(grant: OAuthGrant): Promise<OAuthTokenResponse> {
    const grantId = grant.grantId ?? randomBytes(12).toString('base64url');
    const access = newToken(ACCESS_TOKEN_PREFIX);
    const refresh = newToken(REFRESH_TOKEN_PREFIX);
    const common: { sub: string; clientId: string; scope?: string; grantId: string; grantCreated: string; clientName?: string; clientHost?: string } = {
      sub: grant.sub,
      clientId: grant.clientId,
      scope: grant.scope,
      grantId,
      grantCreated: grant.grantCreated ?? new Date(now()).toISOString(),
    };
    if (grant.clientName) common.clientName = grant.clientName;
    if (grant.clientHost) common.clientHost = grant.clientHost;
    // The refresh token outlives every access token of the authorization, so "last used" is kept on it:
    // the access token names it (`pair`), and a rotation carries the time to the next one.
    const kept = await store(refresh, { kind: 'refresh', ...common, ...(grant.lastUsed ? { lastUsed: grant.lastUsed } : {}) }, REFRESH_TOKEN_TTL);
    await store(access, { kind: 'access', ...common, pair: kept.pk }, ACCESS_TOKEN_TTL);
    const out: OAuthTokenResponse = { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL, refresh_token: refresh };
    if (grant.scope) out.scope = grant.scope;
    return out;
  }

  const toPersonal = (i: TokenItem): PersonalToken => ({
    id: i.id,
    label: i.label ?? '',
    created: i.created,
    lastUsed: i.lastUsed ?? null,
    expires: iso(i.expiresAt),
  });

  return {
    async createPersonalToken(sub, label) {
      const text = asText(label ?? '', { max: 60, noAngles: true });
      if (text === null) throw new RangeError('label');
      const existing = (await ofUser(sub)).filter((i) => i.kind === 'pat');
      if (existing.length >= MAX_PERSONAL_TOKENS) throw new TokenLimitError();
      const token = newToken(PERSONAL_TOKEN_PREFIX);
      const item = await store(token, { kind: 'pat', sub, label: text || 'Personal token' }, PERSONAL_TOKEN_TTL);
      return { ...toPersonal(item), token };
    },

    async listPersonalTokens(sub) {
      return (await ofUser(sub))
        .filter((i) => i.kind === 'pat')
        .sort((a, b) => (a.created < b.created ? 1 : -1))
        .map(toPersonal);
    },

    async revokeToken(sub, id) {
      if (!isId(id)) return false;
      const item = (await ofUser(sub)).find((i) => i.id === id);
      if (!item) return false;
      await kv.delete(item.pk, item.sk);
      return true;
    },

    async revokeAllForUser(sub) {
      const items = await kv.queryIndex<TokenItem>(`USERTOK#${sub}`, { limit: 1000 });
      const own = items.filter((i) => i.sub === sub);
      await Promise.all(own.map((i) => kv.delete(i.pk, i.sk)));
      return own.length;
    },

    issueOAuthTokens: issue,

    async refreshOAuthTokens(refreshToken, clientId) {
      if (typeof refreshToken !== 'string' || !TOKEN_RE.test(refreshToken)) return null;
      const hash = hashToken(refreshToken);
      const item = await kv.take<TokenItem>(`TOKEN#${hash}`, 'META');
      if (!item) {
        // Already used? Then someone is replaying it: end the whole authorization.
        const used = await kv.get<KVItem & { sub?: string; grantId?: string }>(`TOKENUSED#${hash}`, 'META');
        if (used && typeof used.sub === 'string' && typeof used.grantId === 'string') await revokeGrant(used.sub, used.grantId);
        return null;
      }
      if (item.kind !== 'refresh' || !(item.expiresAt > nowSec()) || item.clientId !== clientId || !item.grantId) {
        // not usable as presented; put nothing back (a wrong client must not keep it alive)
        return null;
      }
      await kv.put({ pk: `TOKENUSED#${hash}`, sk: 'META', type: 'token-used', sub: item.sub, grantId: item.grantId, ttl: item.expiresAt });
      // the access token of the previous pair goes with it
      const siblings = (await ofUser(item.sub)).filter((i) => i.grantId === item.grantId && i.kind === 'access');
      await Promise.all(siblings.map((i) => kv.delete(i.pk, i.sk)));
      if (!(await deps.loadUser(item.sub))) return null;
      const lastUsed = [item.lastUsed, ...siblings.map((i) => i.lastUsed)].filter((t): t is string => typeof t === 'string').sort().pop();
      return issue({ sub: item.sub, clientId, scope: item.scope, grantId: item.grantId, grantCreated: item.grantCreated ?? item.created, clientName: item.clientName, clientHost: item.clientHost, lastUsed });
    },

    async revokeOAuthToken(token, clientId) {
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) return false;
      const item = await kv.get<TokenItem>(`TOKEN#${hashToken(token)}`, 'META');
      if (!item || item.kind === 'pat') return false;
      if (clientId !== undefined && item.clientId !== clientId) return false;
      await kv.delete(item.pk, item.sk);
      if (item.grantId) await revokeGrant(item.sub, item.grantId);
      return true;
    },

    async revokeOAuthGrant(sub, grantId) {
      if (typeof sub !== 'string' || !sub || typeof grantId !== 'string' || !grantId) return 0;
      return revokeGrant(sub, grantId);
    },

    async listOAuthGrants(sub) {
      const grants = new Map<string, OAuthGrantInfo & { until: number }>();
      for (const i of await ofUser(sub)) {
        if (i.kind === 'pat' || !i.grantId || !i.clientId) continue;
        const g = grants.get(i.grantId) ?? { id: i.grantId, clientId: i.clientId, connected: i.grantCreated ?? i.created, refreshed: i.created, lastUsed: null, clientName: null, clientHost: null, expires: iso(i.expiresAt), until: i.expiresAt };
        if (i.clientName && !g.clientName) g.clientName = i.clientName;
        if (i.clientHost && !g.clientHost) g.clientHost = i.clientHost;
        if (i.created > g.refreshed) g.refreshed = i.created;
        if ((i.grantCreated ?? i.created) < g.connected) g.connected = i.grantCreated ?? i.created;
        if (i.lastUsed && (g.lastUsed === null || i.lastUsed > g.lastUsed)) g.lastUsed = i.lastUsed;
        if (i.expiresAt > g.until) {
          g.until = i.expiresAt;
          g.expires = iso(i.expiresAt);
        }
        grants.set(i.grantId, g);
      }
      return [...grants.values()].sort((a, b) => (a.refreshed < b.refreshed ? 1 : -1)).map(({ until: _until, ...g }) => g);
    },

    async labelOAuthGrant(sub, grantId, label) {
      const attrs: Record<string, unknown> = {};
      if (label.clientName) attrs.clientName = label.clientName;
      if (label.clientHost) attrs.clientHost = label.clientHost;
      if (typeof sub !== 'string' || !sub || typeof grantId !== 'string' || !grantId || Object.keys(attrs).length === 0) return 0;
      const items = (await ofUser(sub)).filter((i) => i.grantId === grantId);
      // update-if-exists: a token rotated away a moment ago is not brought back
      const done = await Promise.all(items.map((i) => kv.update(i.pk, i.sk, attrs).catch(() => false)));
      return done.filter(Boolean).length;
    },

    async inspect(token) {
      const item = await lookup(token);
      if (!item || item.kind === 'refresh') return null;
      return { id: item.id, kind: item.kind, sub: item.sub, clientId: item.clientId, scope: item.scope, grantId: item.grantId };
    },

    async verifyBearer(token) {
      if (typeof token !== 'string') return null;
      const item = await lookup(token);
      if (!item || item.kind === 'refresh') return null;
      const user = await deps.loadUser(item.sub);
      if (!user) return null;
      const t = nowSec();
      const last = item.lastUsed ? Math.floor(Date.parse(item.lastUsed) / 1000) : 0;
      if (t - last >= LAST_USED_EVERY) {
        // update-if-exists: a token revoked a moment ago is not brought back
        await kv.update(item.pk, item.sk, { lastUsed: iso(t) }).catch(() => undefined);
        if (item.kind === 'access' && item.pair) await kv.update(item.pair, 'META', { lastUsed: iso(t) }).catch(() => undefined);
      }
      return { ...user, isAdmin: false };
    },
  };
}
