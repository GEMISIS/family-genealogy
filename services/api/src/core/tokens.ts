/**
 * Bearer tokens for `/mcp`: personal access tokens made on the account page and the access/refresh
 * tokens the OAuth server issues. Tokens are opaque random strings; only their SHA-256 is stored
 * (`TOKEN#<sha256>`/`META`, with `ttl`, indexed per user under `USERTOK#<sub>`).
 *
 * A token identifies an account and nothing more: `verifyBearer` re-reads the account every time
 * (through `loadUser`), so a disabled or deleted account's tokens stop working, and the user it
 * returns never has admin rights (`isAdmin` is false). `assistantAdmin` is true exactly when the account
 * is an administrator's now and THIS connection was given the right. The right belongs to one connection (an OAuth authorization, or a personal
 * token) and is a record of its own, `TOKENADMIN#<sub>`/`grant#<grantId>` or `pat#<token id>`: there or not
 * there. It is not a field of the tokens, because those are replaced at every refresh and found through an index
 * that lags: switching the right off has to hold at once, also while the app is renewing its access. When the
 * administrator role is taken away the account's rights are all removed (`clearAdminRights`), so none of them is
 * back by itself should the role return.
 * A second right is kept the same way, under `TOKENCHANGES#<sub>`: "May make changes without review". Any member may give
 * it to a connection of their own. It lets that assistant do what the member's own hand may do on the site, and no more
 * (core/hand.ts); it is not the administrator's to have or lose, so a change of role leaves it alone.
 *
 * Ending access works the same way. Before any token is looked for, a marker is written: `GRANTREVOKED#<sub>#<grantId>`
 * for one authorization, `TOKENSREVOKED#<sub>` with the time for everything an account holds. Every use of a token
 * reads them (consistent reads), and a refresh reads them once more after it has stored its new pair. So a token
 * that a revocation could not see (stored a moment later, or not in the index yet) is worth nothing.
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
/** Markers outlive the tokens they end by a day: a refresh in flight may store its pair a moment after the marker. */
const MARKER_SPARE = 24 * 3600;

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
  /** Where the browser was sent when the authorization was given (absent on those from before it was kept; carried across refreshes). */
  redirectUri?: string;
  /** On an access token: the storage key of the refresh token issued with it, so that use is recorded on the one that lasts. */
  pair?: string;
  created: string;
  lastUsed?: string;
  /** Seconds since the epoch. */
  expiresAt: number;
}

/** `TOKENUSED#<sha256>`: a refresh token that was exchanged, and what it belonged to. */
interface UsedItem extends KVItem {
  sub: string;
  grantId: string;
  /** Absent on markers made before it was kept. */
  clientId?: string;
}

/** `TOKENSREVOKED#<sub>`: whatever the account allowed or made up to this time has ended. */
interface RevokedItem extends KVItem {
  at: string;
}

const grantRevokedKey = (sub: string, grantId: string) => `GRANTREVOKED#${sub}#${grantId}`;
const allRevokedKey = (sub: string) => `TOKENSREVOKED#${sub}`;
/** What a connection may be given, each a record of its own: to act as the administrator its holder is, or to make changes as its holder's own hand does. */
export type Right = 'admin' | 'changes';
const RIGHTS: readonly Right[] = ['admin', 'changes'];
const rightKey = (right: Right, sub: string) => `${right === 'admin' ? 'TOKENADMIN' : 'TOKENCHANGES'}#${sub}`;

/** One of an account's connections: an OAuth authorization by its grant id, or a personal token by its public id. */
export type ConnectionRef = { grant: string } | { token: string };
const rightSk = (ref: ConnectionRef) => ('grant' in ref ? `grant#${ref.grant}` : `pat#${ref.token}`);

export interface PersonalToken {
  id: string;
  label: string;
  /** Whether it was given the administrator right (which counts only while the account is an administrator's). */
  admin: boolean;
  /** Whether it may make changes without review, as its holder does by hand. */
  changes: boolean;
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
  /** The redirect address it was given through: the one fact there is about an app that registered itself (oauth/sent-to.ts). */
  redirectUri?: string;
  /** When the authorization was last used: carried when rotating. */
  lastUsed?: string;
  /** Give a new authorization the administrator right. (A rotation leaves the right as it is.) */
  admin?: boolean;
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
  /** The redirect address it was given through; null for one from before it was kept. */
  redirectUri: string | null;
  /** ISO time the authorization lapses if it is not used again. */
  expires: string;
  /** Whether it was given the administrator right (which counts only while the account is an administrator's). */
  admin: boolean;
  /** Whether it may make changes without review, as its holder does by hand. */
  changes: boolean;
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
  /**
   * Creates a personal access token. The token text is returned once and never stored. `sessionEnded` is asked once
   * the token is stored: whether the session that makes it was ended meanwhile (core/session.ts `endedSince`). Then,
   * and when everything the account holds was ended, there is no token: throws GrantEndedError.
   */
  createPersonalToken(sub: string, label: unknown, opts?: { admin?: boolean; sessionEnded?: () => Promise<boolean> }): Promise<PersonalToken & { token: string }>;
  listPersonalTokens(sub: string): Promise<PersonalToken[]>;
  /** Deletes one of the user's own tokens by its public id. False if it is not theirs. */
  revokeToken(sub: string, id: string): Promise<boolean>;
  /** Ends every token and authorization of an account (personal and OAuth), a code not yet exchanged included. Returns how many tokens were removed. */
  revokeAllForUser(sub: string): Promise<number>;
  /**
   * Gives one of the account's connections a right, or takes it away. `was` is what it was;
   * null when the account has no such connection. Taking it away holds from the connection's next request.
   */
  setRight(sub: string, ref: ConnectionRef, right: Right, on: boolean): Promise<{ was: boolean } | null>;
  /** Takes the administrator right from every connection of an account: the role was taken away. The connections stay. */
  clearAdminRights(sub: string): Promise<void>;

  /** Issues an access token (1 h) and a refresh token (60 days) for an OAuth authorization. Throws GrantEndedError when it was ended meanwhile. */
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

/** The authorization was ended while tokens were being made for it: there are none. */
export class GrantEndedError extends Error {
  constructor() {
    super('the authorization has ended');
    this.name = 'GrantEndedError';
  }
}

export interface TokenServiceDeps {
  /** False where members' changes wait (`memberChanges: 'approve-first'`): the right to make changes without review does nothing then. */
  changesHold?: boolean;
  kv: KV;
  now: () => number;
  /** Loads the account behind a `sub`; null when it is missing, unconfirmed or disabled. `fresh`: its row is read again, whatever is cached. */
  loadUser: (sub: string, opts?: { fresh?: boolean }) => Promise<SessionUser | null>;
}

export function createTokenService(deps: TokenServiceDeps): TokenService {
  const { kv, now } = deps;
  const nowSec = () => Math.floor(now() / 1000);
  const iso = (sec: number) => new Date(sec * 1000).toISOString();

  async function store(
    token: string,
    fields: { kind: TokenKind; sub: string; label?: string; clientId?: string; scope?: string; grantId?: string; grantCreated?: string; clientName?: string; clientHost?: string; redirectUri?: string; pair?: string; lastUsed?: string },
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

  /** When what a token stands for was given: a renewed token is as old as its authorization. */
  const givenAt = (i: TokenItem): string => i.grantCreated ?? i.created;

  async function ofUser(sub: string): Promise<TokenItem[]> {
    const [items, all] = await Promise.all([kv.queryIndex<TokenItem>(`USERTOK#${sub}`, { limit: 1000 }), kv.get<RevokedItem>(allRevokedKey(sub), 'META')]);
    const t = nowSec();
    return items.filter((i) => i.sub === sub && i.expiresAt > t && !(all && givenAt(i) <= all.at));
  }

  /** Whether what was given to the account at `given` has been ended since, on its own or with everything else. */
  async function ended(sub: string, grantId: string | undefined, given: string): Promise<boolean> {
    const [all, one] = await Promise.all([kv.get<RevokedItem>(allRevokedKey(sub), 'META'), grantId ? kv.get(grantRevokedKey(sub, grantId), 'META') : null]);
    return one !== null || (all !== null && given <= all.at);
  }

  /** The connections of an account that have a right, as `rightSk` names them. */
  const rightsOf = async (right: Right, sub: string): Promise<Set<string>> => new Set((await kv.query(rightKey(right, sub), { limit: 1000 })).map((i) => i.sk));
  const rightsHeld = async (sub: string): Promise<(ref: ConnectionRef) => { admin: boolean; changes: boolean }> => {
    const [admin, changes] = await Promise.all([rightsOf('admin', sub), rightsOf('changes', sub)]);
    return (ref) => ({ admin: admin.has(rightSk(ref)), changes: changes.has(rightSk(ref)) });
  };

  async function clearRights(right: Right, sub: string): Promise<void> {
    for (const i of await kv.query(rightKey(right, sub), { limit: 1000 })) await kv.delete(i.pk, i.sk);
  }
  /** A connection that has ended has no rights left behind. */
  const dropRights = async (sub: string, ref: ConnectionRef): Promise<void> => {
    await Promise.all(RIGHTS.map((r) => kv.delete(rightKey(r, sub), rightSk(ref))));
  };

  async function giveRight(sub: string, ref: ConnectionRef, right: Right, expiresAt: number): Promise<void> {
    await kv.put({ pk: rightKey(right, sub), sk: rightSk(ref), type: `token-${right}`, given: new Date(now()).toISOString(), ttl: expiresAt });
  }

  async function lookup(token: string): Promise<TokenItem | null> {
    if (!TOKEN_RE.test(token)) return null;
    const item = await kv.get<TokenItem>(`TOKEN#${hashToken(token)}`, 'META');
    if (!item || !(item.expiresAt > nowSec())) return null;
    return (await ended(item.sub, item.grantId, givenAt(item))) ? null : item;
  }

  async function revokeGrant(sub: string, grantId: string): Promise<number> {
    // the marker first: from here on nothing of this authorization works, whatever the index below shows
    await kv.put({ pk: grantRevokedKey(sub, grantId), sk: 'META', type: 'grant-revoked', ttl: nowSec() + REFRESH_TOKEN_TTL + MARKER_SPARE });
    await dropRights(sub, { grant: grantId });
    const items = (await ofUser(sub)).filter((i) => i.grantId === grantId);
    await Promise.all(items.map((i) => kv.delete(i.pk, i.sk)));
    return items.length;
  }

  async function issue(grant: OAuthGrant): Promise<OAuthTokenResponse> {
    const grantId = grant.grantId ?? randomBytes(12).toString('base64url');
    const access = newToken(ACCESS_TOKEN_PREFIX);
    const refresh = newToken(REFRESH_TOKEN_PREFIX);
    const common: { sub: string; clientId: string; scope?: string; grantId: string; grantCreated: string; clientName?: string; clientHost?: string; redirectUri?: string } = {
      sub: grant.sub,
      clientId: grant.clientId,
      scope: grant.scope,
      grantId,
      grantCreated: grant.grantCreated ?? new Date(now()).toISOString(),
    };
    if (grant.clientName) common.clientName = grant.clientName;
    if (grant.clientHost) common.clientHost = grant.clientHost;
    if (grant.redirectUri) common.redirectUri = grant.redirectUri;
    // The refresh token outlives every access token of the authorization, so "last used" is kept on it:
    // the access token names it (`pair`), and a rotation carries the time to the next one.
    if (grant.admin) await giveRight(grant.sub, { grant: grantId }, 'admin', nowSec() + REFRESH_TOKEN_TTL);
    const kept = await store(refresh, { kind: 'refresh', ...common, ...(grant.lastUsed ? { lastUsed: grant.lastUsed } : {}) }, REFRESH_TOKEN_TTL);
    const short = await store(access, { kind: 'access', ...common, pair: kept.pk }, ACCESS_TOKEN_TTL);
    // ended between the first step of this and now: the revocation may not have seen the pair just stored
    if (await ended(grant.sub, grantId, common.grantCreated)) {
      await Promise.all([kv.delete(kept.pk, kept.sk), kv.delete(short.pk, short.sk), dropRights(grant.sub, { grant: grantId })]);
      throw new GrantEndedError();
    }
    const out: OAuthTokenResponse = { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TOKEN_TTL, refresh_token: refresh };
    if (grant.scope) out.scope = grant.scope;
    return out;
  }

  const toPersonal = (i: TokenItem, rights: { admin: boolean; changes: boolean }): PersonalToken => ({
    id: i.id,
    label: i.label ?? '',
    ...rights,
    created: i.created,
    lastUsed: i.lastUsed ?? null,
    expires: iso(i.expiresAt),
  });

  return {
    async createPersonalToken(sub, label, opts) {
      const text = asText(label ?? '', { max: 60, noAngles: true });
      if (text === null) throw new RangeError('label');
      const existing = (await ofUser(sub)).filter((i) => i.kind === 'pat');
      if (existing.length >= MAX_PERSONAL_TOKENS) throw new TokenLimitError();
      const token = newToken(PERSONAL_TOKEN_PREFIX);
      const item = await store(token, { kind: 'pat', sub, label: text || 'Personal token' }, PERSONAL_TOKEN_TTL);
      if (opts?.admin) await giveRight(sub, { token: item.id }, 'admin', item.expiresAt);
      // As in `issue`: the revocation may not have seen what was just stored. The token's own time is not enough here:
      // a session looked up before it was ended can stamp its token after the marker. (Whatever ends the sessions
      // marks them before it marks the tokens, so one of the two questions finds it.)
      if ((await ended(sub, undefined, item.created)) || (await opts?.sessionEnded?.())) {
        await Promise.all([kv.delete(item.pk, item.sk), dropRights(sub, { token: item.id })]);
        throw new GrantEndedError();
      }
      return { ...toPersonal(item, { admin: opts?.admin === true, changes: false }), token };
    },

    async listPersonalTokens(sub) {
      const [items, held] = await Promise.all([ofUser(sub), rightsHeld(sub)]);
      return items
        .filter((i) => i.kind === 'pat')
        .sort((a, b) => (a.created < b.created ? 1 : -1))
        .map((i) => toPersonal(i, held({ token: i.id })));
    },

    async revokeToken(sub, id) {
      if (!isId(id)) return false;
      const item = (await ofUser(sub)).find((i) => i.id === id);
      if (!item) return false;
      await Promise.all([kv.delete(item.pk, item.sk), dropRights(sub, { token: id })]);
      return true;
    },

    async revokeAllForUser(sub) {
      // the marker first, as for one authorization; a personal token is what lasts longest
      await kv.put({ pk: allRevokedKey(sub), sk: 'META', type: 'tokens-revoked', at: new Date(now()).toISOString(), ttl: nowSec() + PERSONAL_TOKEN_TTL + MARKER_SPARE });
      await Promise.all(RIGHTS.map((r) => clearRights(r, sub)));
      const items = await kv.queryIndex<TokenItem>(`USERTOK#${sub}`, { limit: 1000 });
      const own = items.filter((i) => i.sub === sub);
      await Promise.all(own.map((i) => kv.delete(i.pk, i.sk)));
      return own.length;
    },

    async setRight(sub, ref, right, on) {
      const id = 'grant' in ref ? ref.grant : ref.token;
      if (!isId(id)) return null;
      const was = (await kv.get(rightKey(right, sub), rightSk(ref))) !== null;
      // taken away before anything is looked up: it must not depend on what the index shows
      if (!on) await kv.delete(rightKey(right, sub), rightSk(ref));
      const item = (await ofUser(sub)).find((i) => ('grant' in ref ? i.grantId === id : i.kind === 'pat' && i.id === id));
      if (!item) return was ? { was } : null;
      if (on && !was) await giveRight(sub, ref, right, 'grant' in ref ? nowSec() + REFRESH_TOKEN_TTL : item.expiresAt);
      return { was };
    },

    clearAdminRights: (sub) => clearRights('admin', sub),

    issueOAuthTokens: issue,

    async refreshOAuthTokens(refreshToken, clientId) {
      if (typeof refreshToken !== 'string' || !TOKEN_RE.test(refreshToken)) return null;
      const hash = hashToken(refreshToken);
      const item = await kv.take<TokenItem>(`TOKEN#${hash}`, 'META');
      if (!item) {
        // Already used? Then someone is replaying it: end the whole authorization.
        const used = await kv.get<UsedItem>(`TOKENUSED#${hash}`, 'META');
        if (used) await revokeGrant(used.sub, used.grantId);
        return null;
      }
      if (item.kind !== 'refresh' || !(item.expiresAt > nowSec()) || item.clientId !== clientId || !item.grantId) {
        // not usable as presented; put nothing back (a wrong client must not keep it alive)
        return null;
      }
      await kv.put({ pk: `TOKENUSED#${hash}`, sk: 'META', type: 'token-used', sub: item.sub, grantId: item.grantId, clientId, ttl: item.expiresAt });
      // the access token of the previous pair goes with it
      const siblings = (await ofUser(item.sub)).filter((i) => i.grantId === item.grantId && i.kind === 'access');
      await Promise.all(siblings.map((i) => kv.delete(i.pk, i.sk)));
      if (!(await deps.loadUser(item.sub)) || (await ended(item.sub, item.grantId, givenAt(item)))) return null;
      // its rights stay as they are, and last as long as the new pair (nothing is written when there is none)
      const { grantId } = item;
      await Promise.all(RIGHTS.map((r) => kv.update(rightKey(r, item.sub), rightSk({ grant: grantId }), { ttl: nowSec() + REFRESH_TOKEN_TTL })));
      const lastUsed = [item.lastUsed, ...siblings.map((i) => i.lastUsed)].filter((t): t is string => typeof t === 'string').sort().pop();
      try {
        return await issue({ sub: item.sub, clientId, scope: item.scope, grantId: item.grantId, grantCreated: givenAt(item), clientName: item.clientName, clientHost: item.clientHost, redirectUri: item.redirectUri, lastUsed });
      } catch (e) {
        if (e instanceof GrantEndedError) return null;
        throw e;
      }
    },

    async revokeOAuthToken(token, clientId) {
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) return false;
      const item = await kv.get<TokenItem>(`TOKEN#${hashToken(token)}`, 'META');
      if (!item) {
        // a refresh token that was just used (the app revokes while it renews): the authorization it belonged to
        const used = await kv.get<UsedItem>(`TOKENUSED#${hashToken(token)}`, 'META');
        if (!used || (clientId !== undefined && used.clientId !== clientId)) return false;
        await revokeGrant(used.sub, used.grantId);
        return true;
      }
      if (item.kind === 'pat') return false;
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
      const [items, held] = await Promise.all([ofUser(sub), rightsHeld(sub)]);
      for (const i of items) {
        if (i.kind === 'pat' || !i.grantId || !i.clientId) continue;
        const g = grants.get(i.grantId) ?? { id: i.grantId, clientId: i.clientId, connected: i.grantCreated ?? i.created, refreshed: i.created, lastUsed: null, clientName: null, clientHost: null, redirectUri: null, expires: iso(i.expiresAt), until: i.expiresAt, ...held({ grant: i.grantId }) };
        if (i.clientName && !g.clientName) g.clientName = i.clientName;
        if (i.clientHost && !g.clientHost) g.clientHost = i.clientHost;
        if (i.redirectUri && !g.redirectUri) g.redirectUri = i.redirectUri;
        if (i.created > g.refreshed) g.refreshed = i.created;
        if ((i.grantCreated ?? i.created) < g.connected) g.connected = i.grantCreated ?? i.created;
        if (i.lastUsed && (g.lastUsed === null || i.lastUsed > g.lastUsed)) g.lastUsed = i.lastUsed;
        if (i.expiresAt > g.until) {
          g.until = i.expiresAt;
          g.expires = iso(i.expiresAt);
        }
        grants.set(i.grantId, g);
      }
      // one that was just removed may still be in the index
      const gone = new Set((await Promise.all([...grants.keys()].map(async (id) => ((await kv.get(grantRevokedKey(sub, id), 'META')) ? id : null)))).filter((id) => id !== null));
      return [...grants.values()].filter((g) => !gone.has(g.id)).sort((a, b) => (a.refreshed < b.refreshed ? 1 : -1)).map(({ until: _until, ...g }) => g);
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
      const ref: ConnectionRef = item.kind === 'pat' ? { token: item.id } : { grant: item.grantId ?? '' };
      const [right, changes] = await Promise.all(RIGHTS.map(async (r) => (await kv.get(rightKey(r, item.sub), rightSk(ref))) !== null));
      // with a right, the account row is read again: the account may have been disabled, or its link taken away, a moment ago
      const user = await deps.loadUser(item.sub, { fresh: right || changes });
      if (!user) return null;
      const t = nowSec();
      const last = item.lastUsed ? Math.floor(Date.parse(item.lastUsed) / 1000) : 0;
      if (t - last >= LAST_USED_EVERY) {
        // update-if-exists: a token revoked a moment ago is not brought back
        await kv.update(item.pk, item.sk, { lastUsed: iso(t) }).catch(() => undefined);
        if (item.kind === 'access' && item.pair) await kv.update(item.pair, 'META', { lastUsed: iso(t) }).catch(() => undefined);
      }
      return { ...user, isAdmin: false, assistantAdmin: right && user.assistantAdmin, assistantChanges: changes && deps.changesHold !== false, assistant: item.clientName || item.clientHost || item.label || 'an assistant' };
    },
  };
}
