/**
 * Anyone may register an app under any name and send a relative the site's own link to its consent page. So what an
 * app says of itself is told apart from where it sends people: before (a tick for an address the site does not know)
 * and after (an email, the change log, and the host wherever a connection is named).
 */
import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KNOWN_CALLBACKS, sentTo, sentToOneOf } from '../src/oauth/sent-to';
import type { Reply, TestApp } from './fixtures';
import { Client, ORIGIN, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

/* eslint-disable @typescript-eslint/no-explicit-any */
const STRANGER = 'https://connect-callback.evil.example/cb?secret=1';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const machine = { csrf: false, origin: null, cookies: false } as const;
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

async function open(t: TestApp, who: Client, redirect: string, name = 'Claude') {
  const clientId = (await new Client(t.app).send('POST', '/oauth/register', { redirect_uris: [redirect], client_name: name }, machine)).body.client_id as string;
  const verifier = randomBytes(40).toString('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  const page = (await who.get(`/oauth/authorize?${query}`)).body as string;
  const press = (from: string, more: Record<string, string>): Promise<Reply> => {
    const hidden: Record<string, string> = {};
    for (const m of from.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) hidden[unescape(m[1])] = unescape(m[2]);
    return who.send('POST', '/oauth/authorize', new URLSearchParams({ ...hidden, ...more }).toString(), { csrf: false, origin: ORIGIN, headers: FORM });
  };
  const exchange = (allowed: Reply): Promise<Reply> => {
    const code = /[?&;]code=(fhc_[A-Za-z0-9_-]+)/.exec(`${allowed.headers.location ?? ''}${allowed.body ?? ''}`)?.[1] ?? '';
    return new Client(t.app).send('POST', '/oauth/token', new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier }).toString(), { ...machine, headers: FORM });
  };
  return { clientId, page, press, exchange };
}
async function connect(t: TestApp, who: Client, redirect: string, more: Record<string, string> = {}, name?: string): Promise<Reply> {
  const o = await open(t, who, redirect, name);
  const r = await o.exchange(await o.press(o.page, { decision: 'allow', sure: 'yes', ...more }));
  expect(r.status).toBe(200);
  return r;
}
const member = async (t: TestApp) => signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');

describe('an app that sends people to an address the site does not know', () => {
  it('is not allowed without the tick, which names the address; Deny needs none', async () => {
    const t = makeApp();
    await signInAdmin(t);
    const bea = await member(t);
    const o = await open(t, bea, STRANGER);
    expect(o.page).toMatch(/<input type="checkbox" id="oa-sure" name="sure" value="yes" required><span>I started this myself just now, and I expect to be sent to <b class="oa-host">connect-callback\.evil\.example<\/b>/);
    expect(o.page).toContain('Anyone can give an app any name');
    expect(o.page).toMatch(/value="deny" formnovalidate/);

    const refused = await o.press(o.page, { decision: 'allow' });
    expect([refused.status, refused.headers.location]).toEqual([200, undefined]);
    expect(refused.body).toContain('Tick this box first');
    expect(await t.kv.queryIndex(`USERTOK#${(await bea.get('/api/me')).body.user.sub}`)).toEqual([]);
    // the page that comes back can be used, and only with the tick
    const allowed = await o.press(refused.body as string, { decision: 'allow', sure: 'yes' });
    expect(allowed.headers.location).toContain('code=');
    expect((await o.exchange(allowed)).status).toBe(200);
    const second = await open(t, bea, STRANGER);
    expect((await second.press(second.page, { decision: 'deny' })).headers.location).toContain('error=access_denied');
  });

  it('a documented assistant and an app on the device are allowed without it', async () => {
    const t = makeApp();
    await signInAdmin(t);
    const bea = await member(t);
    for (const at of [CLAUDE, 'https://chatgpt.com/connector_platform_oauth_redirect', 'http://127.0.0.1:4321/cb']) {
      const o = await open(t, bea, at);
      expect(o.page).not.toContain('oa-sure');
      expect((await o.exchange(await o.press(o.page, { decision: 'allow' }))).status).toBe(200);
    }
    expect((await open(t, bea, CLAUDE)).page).toContain('which is Claude’s own address');
  });

  it('is not offered the administrator right on that page, and a tick sent all the same gives nothing', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    expect((await open(t, admin, STRANGER)).page).not.toContain('name="admin"');
    expect((await open(t, admin, CLAUDE)).page).toContain('name="admin"');
    await connect(t, admin, STRANGER, { admin: 'yes' });
    expect((await admin.get('/api/me/connections')).body).toMatchObject([{ admin: false }]);
  });
});

describe('the owner and the administrators hear of every connection', () => {
  it('by an email that gives the name as a claim, without an address in it, and the host', async () => {
    const t = makeApp();
    await signInAdmin(t);
    const bea = await member(t);
    t.outbox.length = 0;
    await connect(t, bea, STRANGER, {}, 'Claude, call 555 0100 or see www.evil.example/help now');
    expect(t.outbox.map((m) => [m.to, m.subject.split(' · ')[0]])).toEqual([['bea@family.test', 'An app was connected to your account']]);
    const { text, html } = t.outbox[0];
    expect(text).toContain('App: An app calling itself “Claude, call or see now”');
    expect(text).toContain('Goes to: connect-callback.evil.example (not an address this site knows)');
    for (const said of [text, html]) {
      expect(said).not.toMatch(/555|www\.|secret/);
      expect(said).toContain('Any app can give itself any name');
    }
    // no mail program is handed a ready-made link to the stranger
    expect(html).not.toContain('evil.example');

    await connect(t, bea, CLAUDE);
    expect(t.outbox[1].text).toContain('Goes to: claude.ai (Claude’s own address)');
    expect(t.outbox[1].text).not.toContain('Any app can give itself any name');
    await bea.post('/api/me/tokens', { label: 'Agent' });
    expect(t.outbox[2].subject).toContain('A personal access token was made');
    expect(t.outbox).toHaveLength(3);
  });

  it('in the change log: who connected what, and the host only', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const bea = await member(t);
    const { sub } = (await bea.get('/api/me')).body.user;
    await connect(t, bea, STRANGER);
    await bea.post('/api/me/tokens', { label: 'My own label' });
    const log = (await admin.get(`/api/admin/changes?table=account&row=${sub}`)).body.changes.filter((c: any) => c.action === 'assistant-connected');
    expect(log.map((c: any) => [c.by, c.connected])).toEqual(expect.arrayContaining([[sub, { token: false, name: 'Claude', to: 'other', host: 'connect-callback.evil.example' }], [sub, { token: true, name: null }]]));
    expect(log).toHaveLength(2);
    expect(JSON.stringify(log)).not.toMatch(/secret|My own label/);
    expect((await admin.get('/api/admin/audit')).body.entries.map((e: any) => e.action)).toContain('assistant-connected');
    // a member cannot read it
    expect((await bea.get('/api/admin/changes')).status).toBe(403);
  });
});

describe('two apps of the same name are told apart', () => {
  it('in both lists, in the email about the administrator right and in its line of the change log', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    await connect(t, admin, CLAUDE);
    t.advance(1000);
    await connect(t, admin, STRANGER);
    const list = (await admin.get('/api/me/connections')).body as { id: string; name: string; to: unknown }[];
    expect(list.map((c) => [c.name, c.to])).toEqual([
      ['Claude', { host: 'connect-callback.evil.example', kind: 'other', assistant: null, recorded: true }],
      ['Claude', { host: 'claude.ai', kind: 'known', assistant: 'Claude', recorded: true }],
    ]);
    const page = (await admin.get('/oauth/connections')).body as string;
    expect(page).toContain('Calls itself Claude; sends you to <b class="oa-host">claude.ai</b> (Claude’s own address)');
    expect(page).toContain('Calls itself Claude; sends you to <b class="oa-host">connect-callback.evil.example</b> (not an address this site knows)');

    t.outbox.length = 0;
    expect((await admin.patch(`/api/me/connections/${list[0].id}`, { admin: true })).status).toBe(200);
    expect(t.outbox[0].text).toContain('Goes to: connect-callback.evil.example (not an address this site knows)');
    const kept = await t.db.query<any>("SELECT detail FROM fh.change_log WHERE action = 'assistant-admin-changed'");
    expect(kept).toEqual([{ detail: { on: true, connection: list[0].id, name: 'Claude', to: 'other', host: 'connect-callback.evil.example' } }]);
  });

  it('keeps the address across a renewal, and works it out for a connection from before it was kept', async () => {
    const t = makeApp();
    const bea = await (await signInAdmin(t), member(t));
    const { sub } = (await bea.get('/api/me')).body.user;
    const o = await open(t, bea, CLAUDE);
    const { refresh_token } = (await o.exchange(await o.press(o.page, { decision: 'allow' }))).body;
    expect((await new Client(t.app).send('POST', '/oauth/token', new URLSearchParams({ grant_type: 'refresh_token', client_id: o.clientId, refresh_token }).toString(), { ...machine, headers: FORM })).status).toBe(200);
    const to = async () => ((await bea.get('/api/me/connections')).body as { to: unknown }[]).map((c) => c.to);
    expect(await to()).toEqual([{ host: 'claude.ai', kind: 'known', assistant: 'Claude', recorded: true }]);
    await t.app.deps.tokens.revokeAllForUser(sub);
    t.advance(1000);

    // as issued before: no address with the tokens. The app is still registered, then it is not
    await t.app.deps.tokens.issueOAuthTokens({ sub, clientId: o.clientId, clientName: 'Claude', scope: 'mcp' });
    expect(await to()).toEqual([{ host: 'claude.ai', kind: 'known', assistant: 'Claude', recorded: false }]);
    expect((await bea.get('/oauth/connections')).body).toContain('Connected before this was recorded, so the address is the one the app registered');
    await t.kv.delete(`OAUTHCLIENT#${o.clientId}`, 'META');
    expect(await to()).toEqual([{ host: null, kind: 'unsure', assistant: null, recorded: false }]);
    expect((await bea.get('/oauth/connections')).body).toContain('Connected before this was recorded: where it sends you is not known');
  });

  it('knows an address by its exact host and the beginning of its path, and takes the least trusted of several', () => {
    for (const k of KNOWN_CALLBACKS) expect(sentTo(`https://${k.host}${k.path}x`)).toMatchObject({ kind: 'known', assistant: k.assistant });
    for (const not of ['https://claude.ai.evil.example/api/mcp/auth_callback', 'https://claude.ai:8443/api/mcp/auth_callback', 'https://claude.ai/public/x', 'https://evil.example/claude.ai/api/mcp/', 'https://oauth-redirect.googleusercontent.com/r/some-project', 'https://xn--clude-6qa.ai/api/mcp/auth_callback']) {
      expect(sentTo(not).kind, not).toBe('other');
    }
    expect(sentTo('http://[::1]:7/cb')).toMatchObject({ host: '[::1]', kind: 'device' });
    expect(sentToOneOf([CLAUDE, STRANGER])).toMatchObject({ host: 'connect-callback.evil.example', kind: 'other' });
  });
});
