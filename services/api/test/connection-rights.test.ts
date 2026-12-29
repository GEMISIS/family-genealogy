/**
 * What one connected assistant may do, and how it ends: the administrator right belongs to a single connection
 * (an app allowed on the consent page, or a personal token), and "Remove access", a password reset or an
 * administrator's action ends a connection for good, also one that is renewing its access at that very moment.
 */
import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { KVItem } from '../src/ports';
import type { Reply, TestApp } from './fixtures';
import { Client, ORIGIN, inviteFor, lendRights, makeApp, signInAdmin, signUpRelative } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** An address the site knows (oauth/sent-to.ts): only such an app is offered the administrator right on the consent page. */
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const machine = { csrf: false, origin: null, cookies: false } as const;
const ADMIN_TOOLS = ['decide_review', 'list_accounts', 'link_account', 'set_account_disabled', 'list_invites', 'create_invite', 'revoke_invite'];
const TICK = 'name="admin" value="yes"';

const form = (t: TestApp, path: string, fields: Record<string, string>) => new Client(t.app).send('POST', path, new URLSearchParams(fields).toString(), { ...machine, headers: FORM });
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

interface App {
  page: string;
  clientId: string;
  access: string;
  refresh: string;
}

/** Registers an app and shows its consent page; `allow` presses the button (with the tick, or not) and `exchange` redeems the code. */
async function start(t: TestApp, who: Client) {
  const clientId = (await new Client(t.app).send('POST', '/oauth/register', { redirect_uris: [REDIRECT], client_name: 'Helper' }, machine)).body.client_id as string;
  const verifier = randomBytes(40).toString('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  const page = (await who.get(`/oauth/authorize?${query}`)).body as string;
  const hidden: Record<string, string> = {};
  for (const m of page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) hidden[unescape(m[1])] = unescape(m[2]);
  const allow = async (more: Record<string, string> = {}): Promise<string> => {
    const r = await who.send('POST', '/oauth/authorize', new URLSearchParams({ ...hidden, ...more, decision: 'allow' }).toString(), { csrf: false, origin: ORIGIN, headers: FORM });
    return new URL(r.headers.location).searchParams.get('code') as string;
  };
  const exchange = (code: string): Promise<Reply> => form(t, '/oauth/token', { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT });
  return { page, clientId, allow, exchange };
}

async function connect(t: TestApp, who: Client, more: Record<string, string> = {}): Promise<App> {
  const s = await start(t, who);
  const r = await s.exchange(await s.allow(more));
  expect(r.status).toBe(200);
  return { page: s.page, clientId: s.clientId, access: r.body.access_token, refresh: r.body.refresh_token };
}
const renew = (t: TestApp, a: App): Promise<Reply> => form(t, '/oauth/token', { grant_type: 'refresh_token', client_id: a.clientId, refresh_token: a.refresh });

const mcp = (t: TestApp, token: string, method = 'tools/list', params: unknown = {}): Promise<Reply> => new Client(t.app).send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { ...machine, headers: { authorization: `Bearer ${token}` } });
/** Which of the administrator's tools a token is offered. */
async function rights(t: TestApp, token: string): Promise<string[]> {
  const r = await mcp(t, token);
  expect(r.status).toBe(200);
  return (r.body.result.tools as { name: string }[]).map((x) => x.name).filter((n) => ADMIN_TOOLS.includes(n));
}
const connections = async (c: Client) => (await c.get('/api/me/connections')).body as { id: string; admin: boolean }[];
const mails = (t: TestApp, subject: RegExp) => t.outbox.filter((m) => subject.test(m.subject)).length;

describe('the administrator right belongs to one connection', () => {
  it('is given on the consent page by a tick that is off, offered to every administrator, and the page says what is given', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    // the tick is there, not ticked, with what it means; without it the app gets nothing
    const plain = await connect(t, admin);
    const tick = /<input type="checkbox"[^>]*>/.exec(plain.page)![0];
    expect(tick).toContain(TICK);
    expect(tick).not.toContain('checked');
    expect(plain.page).toContain('has no administrator rights, unless you switch that on below.');
    for (const says of ['without a review', 'decide what you or your own assistants sent (what relatives sent, you decide on the site)', 'email addresses', 'disable them', 'make and withdraw invites']) expect(plain.page).toContain(says);
    expect(await rights(t, plain.access)).toEqual([]);
    expect((await mcp(t, plain.access, 'tools/call', { name: 'list_accounts', arguments: {} })).body.result.isError).toBe(true);

    expect(mails(t, /An assistant may now act/)).toBe(0);
    const ticked = await connect(t, admin, { admin: 'yes' });
    expect((await rights(t, ticked.access)).sort()).toEqual([...ADMIN_TOOLS].sort());
    expect((await mcp(t, ticked.access, 'tools/call', { name: 'list_accounts', arguments: {} })).body.result.isError).toBe(false);
    // the other is as it was, and the holder hears of the one that was given the right
    expect(await rights(t, plain.access)).toEqual([]);
    expect(mails(t, /An assistant may now act/)).toBe(1);

    // a member is never offered it, and a tick of their own making counts for nothing
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const theirs = await connect(t, bea, { admin: 'yes' });
    expect(theirs.page).not.toContain(TICK);
    expect(theirs.page).toContain('has no administrator rights.');
    expect(await rights(t, theirs.access)).toEqual([]);
    expect((await connections(bea)).map((c) => c.admin)).toEqual([false]);
    // nor does a right that is stored for a member all the same show or count anywhere
    const { sub } = (await bea.get('/api/me')).body.user;
    await t.app.deps.tokens.setRight(sub, { grant: (await connections(bea))[0].id }, 'admin', true);
    expect(await rights(t, theirs.access)).toEqual([]);
    expect((await connections(bea)).map((c) => c.admin)).toEqual([false]);
    expect((await bea.get('/oauth/connections')).body).not.toContain('may act as an administrator');
  });

  it('a tick counts for nothing when the role has gone before the app fetched its tokens', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const s = await start(t, admin);
    const code = await s.allow({ admin: 'yes' });
    const { sub } = (await admin.get('/api/me')).body.user;
    await t.auth.setAdmin(sub, false);
    expect((await s.exchange(code)).status).toBe(200);
    expect(await t.kv.query(`TOKENADMIN#${sub}`)).toEqual([]);
    expect(mails(t, /An assistant may now act/)).toBe(0);
  });

  it('is switched on and off for one connection in the list, without connecting again; the change log says which by its name', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const [one, two] = [await connect(t, admin), await connect(t, admin)];
    const pat = (await admin.post('/api/me/tokens', { label: 'Agent' })).body as { id: string; token: string };
    await rights(t, one.access); // used, so that the list can tell it from the other
    const id = (await admin.get('/api/me/connections')).body.find((c: any) => c.lastUsedAt).id as string;
    const set = (path: string, on: unknown, who = admin) => who.patch(path, { admin: on });

    for (const token of [one.access, two.access, pat.token]) expect(await rights(t, token)).toEqual([]);

    expect((await set(`/api/me/connections/${id}`, true)).body).toEqual({ ok: true });
    expect((await connections(admin)).filter((c) => c.admin).map((c) => c.id)).toEqual([id]);
    expect(await rights(t, one.access)).toHaveLength(ADMIN_TOOLS.length);
    for (const token of [two.access, pat.token]) expect(await rights(t, token)).toEqual([]);
    expect((await set(`/api/me/tokens/${pat.id}`, true)).status).toBe(200);
    expect((await admin.get('/api/me/tokens')).body).toMatchObject([{ id: pat.id, admin: true }]);
    expect(await rights(t, pat.token)).toHaveLength(ADMIN_TOOLS.length);
    const kept = (await t.db.query<any>("SELECT detail FROM fh.change_log WHERE action = 'assistant-admin-changed' ORDER BY id")).map((r) => r.detail);
    expect(kept).toEqual([{ on: true, connection: id, name: 'Helper', to: 'known', host: 'claude.ai' }, { on: true, token: pat.id, name: 'Agent' }]);

    // the log's reader gets the name; an entry from when there was one switch for the account can still be read
    const { sub } = (await admin.get('/api/me')).body.user;
    await t.db.execute("INSERT INTO fh.change_log (id, at, account_id, actor, table_name, row_id, action, reason, detail, created_at, updated_at) SELECT '0', at, account_id, actor, table_name, row_id, action, reason, $1, created_at, updated_at FROM fh.change_log WHERE action = 'assistant-admin-changed' LIMIT 1", [{ on: true }]);
    const log = (await admin.get(`/api/admin/changes?table=account&row=${sub}`)).body.changes.filter((c: any) => c.action === 'assistant-admin-changed').map((c: any) => c.right);
    expect(log).toHaveLength(3);
    expect(log).toEqual(expect.arrayContaining([{ on: true, one: true, name: 'Helper', to: 'known', host: 'claude.ai' }, { on: true, one: true, name: 'Agent' }, { on: true, one: false, name: null }]));

    // a renewal keeps the setting, on and off
    const renewed = (await renew(t, one)).body;
    expect(await rights(t, renewed.access_token)).toHaveLength(ADMIN_TOOLS.length);
    t.advance(50 * 86400_000);
    const later = (await renew(t, { ...one, refresh: renewed.refresh_token })).body;
    t.advance(50 * 86400_000);
    expect(await admin.post('/api/auth/refresh')).toMatchObject({ status: 200 });
    const last = (await renew(t, { ...one, refresh: later.refresh_token })).body;
    expect(await rights(t, last.access_token)).toHaveLength(ADMIN_TOOLS.length);
    expect((await set(`/api/me/connections/${id}`, false)).status).toBe(200);
    expect(await rights(t, last.access_token)).toEqual([]);
    expect(await rights(t, (await renew(t, { ...one, refresh: last.refresh_token })).body.access_token)).toEqual([]);

    // someone else's connection, one that is not there, and what is not a yes or no
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    expect((await set(`/api/me/connections/${id}`, true, bea)).status).toBe(403);
    expect((await set(`/api/me/tokens/${pat.id}`, false, bea)).status).toBe(404);
    expect((await set('/api/me/connections/nothing', true)).status).toBe(404);
    expect((await set(`/api/me/connections/${id}`, 'yes')).status).toBe(400);
    expect(await rights(t, pat.token)).toHaveLength(ADMIN_TOOLS.length);
  });

  it('a personal token gets it only when that is asked for, and its owner hears of every token', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    expect((await admin.post('/api/me/tokens', { label: 'Agent', admin: 'yes' })).status).toBe(400);
    const plain = (await admin.post('/api/me/tokens', { label: 'Plain' })).body;
    const strong = (await admin.post('/api/me/tokens', { label: 'Strong', admin: true })).body;
    expect([plain.admin, strong.admin]).toEqual([false, true]);
    expect(await rights(t, plain.token)).toEqual([]);
    expect(await rights(t, strong.token)).toHaveLength(ADMIN_TOOLS.length);
    expect(mails(t, /personal access token was made/)).toBe(2);
    expect(mails(t, /An assistant may now act/)).toBe(1);
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    expect((await bea.post('/api/me/tokens', { label: 'Agent', admin: true })).status).toBe(403);
    // revoked, the right goes with it
    expect((await admin.del(`/api/me/tokens/${strong.id}`)).status).toBe(200);
    expect(await t.kv.query(`TOKENADMIN#${(await admin.get('/api/me')).body.user.sub}`)).toEqual([]);
  });

  it('an invite an assistant made stays good when the right goes, is marked in the list, and is told to the administrator', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const { token } = (await admin.post('/api/me/tokens', { label: 'Agent' })).body;
    await lendRights(admin);
    await admin.post('/api/admin/invites', { personId: 'lee', expiresDays: 7 });
    const made = (await mcp(t, token, 'tools/call', { name: 'create_invite', arguments: { personId: 'bea', expiresDays: 7 } })).body.result;
    expect(mails(t, /invite was made through your assistant/)).toBe(1);
    const list = (await admin.get('/api/admin/invites')).body.invites as { id: string; personId: string; viaAssistant: boolean }[];
    expect(Object.fromEntries(list.map((i) => [i.personId, i.viaAssistant]))).toEqual({ lee: false, bea: true });
    // the link is the administrator's to get, on the site; neither the assistant nor the email has it
    const { code } = (await admin.post(`/api/admin/invites/${list.find((i) => i.viaAssistant)!.id}/link`)).body.invite as { code: string };
    for (const said of [made, t.outbox]) expect(JSON.stringify(said)).not.toMatch(new RegExp(`invite#|${code}`));
    await lendRights(admin, false);
    const bea = await signUpRelative(t, code, 'bea@family.test', 'Bea', 'Alder');
    expect((await bea.get('/api/me')).body.user.personId).toBe('bea');
  });
});

describe('a connection that is ended stays ended', () => {
  /** Runs `act` once, just before (`put` of `type`) is written. */
  function meanwhile(t: TestApp, type: string, act: () => Promise<unknown>): void {
    const kv = t.app.deps.kv;
    const put = kv.put.bind(kv);
    let done = false;
    kv.put = async (item: KVItem, o?: { ifNotExists?: boolean }) => {
      if (!done && item.type === type) {
        done = true;
        await act();
      }
      return put(item, o);
    };
  }
  /** The index as it can be on AWS: it does not show what was written a moment ago. */
  function blindIndex(t: TestApp): () => void {
    const kv = t.app.deps.kv;
    const was = kv.queryIndex.bind(kv);
    kv.queryIndex = async () => [];
    return () => void (kv.queryIndex = was);
  }
  const world = async () => {
    const t = makeApp();
    const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
    const app = await connect(t, bea);
    const sub = (await bea.get('/api/me')).body.user.sub as string;
    return { t, bea, app, sub, id: (await connections(bea))[0].id };
  };
  const dead = async (t: TestApp, r: Reply) => {
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('invalid_grant');
    expect(await t.kv.queryIndex('USERTOK#' + ((await t.auth.listUsers())[0]?.sub ?? ''))).toEqual([]);
  };

  it('removed while it is renewing: before the new pair is stored', async () => {
    const { t, bea, app, id } = await world();
    let removed: Reply | undefined;
    // the old refresh token is taken, the new pair not written yet
    meanwhile(t, 'token-used', async () => (removed = await bea.del(`/api/me/connections/${id}`)));
    await dead(t, await renew(t, app));
    expect(removed?.status).toBe(200);
    expect(await connections(bea)).toEqual([]);
  });

  it('removed between the two halves of the new pair, by the app itself, by a replayed token, or with everything else', async () => {
    const ends: ((w: Awaited<ReturnType<typeof world>>) => Promise<unknown>)[] = [
      (w) => w.bea.del(`/api/me/connections/${w.id}`),
      (w) => form(w.t, '/oauth/revoke', { token: w.app.refresh, client_id: w.app.clientId }),
      (w) => renew(w.t, w.app),
      (w) => w.t.app.deps.tokens.revokeAllForUser(w.sub),
    ];
    for (const end of ends) {
      const w = await world();
      meanwhile(w.t, 'token-used', async () => meanwhile(w.t, 'token', () => end(w)));
      await dead(w.t, await renew(w.t, w.app));
    }
  });

  it('a token the revocation could not see is worth nothing, whichever way it was ended', async () => {
    for (const all of [false, true]) {
      const { t, bea, app, sub, id } = await world();
      const { token } = (await bea.post('/api/me/tokens', { label: 'Agent' })).body;
      const see = blindIndex(t);
      if (all) expect(await t.app.deps.tokens.revokeAllForUser(sub)).toBe(0);
      else await bea.del(`/api/me/connections/${id}`);
      see();
      // the tokens are still stored, and refused
      expect((await t.kv.queryIndex(`USERTOK#${sub}`)).length).toBeGreaterThan(1);
      expect((await mcp(t, app.access)).status).toBe(401);
      expect((await renew(t, app)).status).toBe(400);
      expect((await mcp(t, token)).status).toBe(all ? 401 : 200);
      expect(await connections(bea)).toEqual([]);
      // what is allowed afterwards works
      t.advance(1000);
      expect((await mcp(t, (await connect(t, bea)).access)).status).toBe(200);
      expect((await mcp(t, (await bea.post('/api/me/tokens', { label: 'New' })).body.token)).status).toBe(200);
    }
  });

  it('ending everything ends a code that was not exchanged yet, too', async () => {
    const { t, bea, sub } = await world();
    const s = await start(t, bea);
    const code = await s.allow();
    t.advance(1000);
    await t.app.deps.tokens.revokeAllForUser(sub);
    expect((await s.exchange(code)).body.error).toBe('invalid_grant');
    expect(await connections(bea)).toEqual([]);
  });

  it('one person cannot end another\'s connection by its id', async () => {
    const { t, app, id } = await world();
    const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
    expect((await lee.del(`/api/me/connections/${id}`)).status).toBe(404);
    expect((await mcp(t, app.access)).status).toBe(200);
  });
});
