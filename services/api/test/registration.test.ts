/**
 * A registration that waits for its emailed code: who may start it over, who may take its place, and how many codes
 * one address is sent. The rules are in one table in routes/auth.ts; here is a test for each of its rows.
 */
import { describe, expect, it } from 'vitest';
import type { Invite } from '../src/core/invites';
import { createGroupInvite } from '../src/core/invites';
import type { TestApp } from './fixtures';
import { Client, PASSWORD, inviteFor, makeApp } from './fixtures';

const DAY = 86400_000;
const EMAIL = 'bea@family.test';
const group = (t: TestApp, maxUses = 5, label = 'Alder cousins'): Promise<Invite & { code: string }> => createGroupInvite(t.db, { label, expiresDays: 30, maxUses }, 'fixture-admin', t.now());

/** The app, with every code "emailed" to anybody counted. */
function world() {
  const t = makeApp();
  const sent: string[] = [];
  const spy = <K extends 'createUser' | 'resend'>(k: K, count: (out: unknown) => boolean) => {
    const was = t.auth[k].bind(t.auth) as (...a: unknown[]) => Promise<unknown>;
    (t.auth as unknown as Record<string, unknown>)[k] = async (...a: unknown[]) => {
      const out = await was(...a);
      if (count(out)) sent.push(k);
      return out;
    };
  };
  spy('createUser', (out) => (out as { outcome: string }).outcome === 'created');
  spy('resend', () => true);
  const register = (c: Client, inviteCode: string, email = EMAIL, givenName = 'Bea') => c.post('/api/auth/register', { email, givenName, familyName: 'Alder', inviteCode });
  const confirm = async (c: Client, code = t.auth.lastCode(EMAIL)) => (await c.post('/api/auth/confirm', { email: EMAIL, code, password: PASSWORD })).status;
  const account = async () => (await t.db.query<{ person_id: string | null; given_name: string; status: string }>('SELECT person_id, given_name, status FROM fh.account WHERE email = $1', [EMAIL]));
  return { t, sent, register, confirm, account, here: new Client(t.app), elsewhere: new Client(t.app) };
}
const OK = { next: 'confirm' };

describe('who may replace a registration that waits for its code', () => {
  it('the same browser, with whatever invite: a new code, and the invite before is free again', async () => {
    const { t, sent, register, confirm, account, here } = world();
    const [first, second] = [await group(t), await group(t, 5, 'Voss cousins')];
    await register(here, first.code, EMAIL, 'Bee');
    const old = t.auth.lastCode(EMAIL);
    expect((await register(here, second.code)).body).toEqual(OK);
    expect(sent).toHaveLength(2);
    expect(await account()).toEqual([{ person_id: null, given_name: 'Bea', status: 'unlinked' }]);
    expect(await t.db.query('SELECT label, uses FROM fh.group_invite ORDER BY label')).toEqual([{ label: 'Alder cousins', uses: 0 }, { label: 'Voss cousins', uses: 1 }]);
    if (old !== t.auth.lastCode(EMAIL)) expect(await confirm(here, old)).toBe(400);
    expect(await confirm(here)).toBe(200);
  });

  it('another browser with the same group link changes nothing: the codes of the one who began go on working', async () => {
    const { t, sent, register, confirm, account, here, elsewhere } = world();
    const { code } = await group(t);
    await register(here, code);
    for (let i = 0; i < 40; i++) expect((await register(i % 2 ? elsewhere : new Client(t.app), code, EMAIL, 'Mal')).body).toEqual(OK);
    expect(sent).toHaveLength(1);
    expect(await account()).toEqual([{ person_id: null, given_name: 'Bea', status: 'unlinked' }]);
    expect(await confirm(elsewhere)).toBe(400);
    expect(await confirm(here)).toBe(200);
  });

  it('nor when the link is full: that answers like any full link, and only the browser that began gets a new code', async () => {
    const { t, sent, register, confirm, here, elsewhere } = world();
    const { code } = await group(t, 1);
    await register(here, code);
    const [mine, theirs] = [await register(elsewhere, code), await register(elsewhere, code, 'nobody@family.test')];
    expect([mine.status, mine.body]).toEqual([400, theirs.body]);
    expect(sent).toHaveLength(1);
    expect((await register(here, code)).body).toEqual(OK);
    expect(sent).toHaveLength(2);
    expect(await confirm(here)).toBe(200);
  });

  it('another browser with another group link, or with a person invite over a person invite\'s registration, changes nothing', async () => {
    const { t, sent, register, confirm, account, here, elsewhere } = world();
    await register(here, await inviteFor(t, 'bea'));
    for (const code of [(await group(t)).code, await inviteFor(t, 'uma')]) expect((await register(elsewhere, code, EMAIL, 'Mal')).body).toEqual(OK);
    expect(sent).toHaveLength(1);
    expect(await account()).toEqual([{ person_id: 'bea', given_name: 'Bea', status: 'pending' }]);
    expect(await confirm(here)).toBe(200);
  });

  it('a person invite takes the place of one made with a group link, from any browser', async () => {
    const { t, register, confirm, account, here, elsewhere } = world();
    const { code } = await group(t);
    await register(elsewhere, code, EMAIL, 'Mal');
    expect((await register(here, await inviteFor(t, 'bea'))).body).toEqual(OK);
    expect(await account()).toEqual([{ person_id: 'bea', given_name: 'Bea', status: 'pending' }]);
    expect(await t.db.query('SELECT uses FROM fh.group_invite')).toEqual([{ uses: 0 }]);
    // and the link cannot take it back
    await register(elsewhere, code, EMAIL, 'Mal');
    expect(await confirm(here)).toBe(200);
  });

  it('but not of one that was finished', async () => {
    const { t, register, confirm, account, here, elsewhere } = world();
    await register(here, (await group(t)).code);
    expect(await confirm(here)).toBe(200);
    expect((await register(elsewhere, await inviteFor(t, 'bea'), EMAIL, 'Mal')).body).toEqual(OK);
    expect(await account()).toEqual([{ person_id: null, given_name: 'Bea', status: 'unlinked' }]);
  });

  it('the same person invite again is its one holder, in whatever browser: a new code there', async () => {
    const { t, sent, register, confirm, here, elsewhere } = world();
    const code = await inviteFor(t, 'bea');
    await register(here, code);
    expect((await register(elsewhere, code)).body).toEqual(OK);
    expect(sent).toHaveLength(2);
    expect(await confirm(elsewhere)).toBe(200);
  });

  it('anyone with an invite, once its code has run out', async () => {
    const { t, register, confirm, here, elsewhere } = world();
    const { code } = await group(t);
    await register(elsewhere, code, EMAIL, 'Mal');
    t.advance(DAY - 60_000);
    await register(here, code);
    expect(await confirm(here)).toBe(400);
    t.advance(120_000);
    await register(here, code);
    expect(await confirm(here)).toBe(200);
  });
});

describe('how many codes an address is sent, and how long a link can hold it', () => {
  it('registering and asking again count together, and beyond the day\'s number the newest code still works', async () => {
    const { t, sent, register, confirm, here } = world();
    const code = await inviteFor(t, 'bea');
    for (let i = 0; i < 20; i++) expect((await register(here, code)).body).toEqual(OK);
    for (let i = 0; i < 5; i++) expect((await here.post('/api/auth/resend', { email: EMAIL })).body).toEqual({ ok: true });
    expect(sent).toHaveLength(6);
    expect(await confirm(here)).toBe(200);
  });

  it('group links cannot use up the day: two codes are left for whoever has an invite of their own', async () => {
    const { t, sent, register, confirm, here, elsewhere } = world();
    const { code } = await group(t);
    for (let i = 0; i < 10; i++) await register(elsewhere, code, EMAIL, 'Mal');
    for (let i = 0; i < 10; i++) await elsewhere.post('/api/auth/resend', { email: EMAIL });
    expect(sent).toHaveLength(4);
    await register(here, await inviteFor(t, 'bea'));
    expect(sent).toHaveLength(5);
    expect(await confirm(here)).toBe(200);
  });

  it('attempts that send nothing use nothing up', async () => {
    const { t, sent, register, here, elsewhere } = world();
    const { code } = await group(t);
    await register(here, code);
    for (let i = 0; i < 20; i++) await register(elsewhere, code);
    await here.post('/api/auth/resend', { email: EMAIL });
    expect(sent).toHaveLength(2);
  });

  it('one link holds one address three times in a week at most; a person invite is not held up by it', async () => {
    const { t, sent, register, confirm, account, here } = world();
    const { code } = await group(t);
    // (the week of the counter begins on a Thursday, UTC)
    while (new Date(t.now()).getUTCDay() !== 4) t.advance(DAY);
    for (let i = 0; i < 6; i++) {
      expect((await register(new Client(t.app), code, EMAIL, 'Mal')).body).toEqual(OK);
      t.advance(DAY + 1000);
    }
    expect(sent).toHaveLength(3);
    await register(here, await inviteFor(t, 'bea'));
    expect(await account()).toEqual([{ person_id: 'bea', given_name: 'Bea', status: 'pending' }]);
    expect(await confirm(here)).toBe(200);
  });

  it('whoever cannot go on is told what to do', async () => {
    const { t, register, here, elsewhere } = world();
    const { code } = await group(t);
    await register(here, code);
    await register(elsewhere, code);
    const r = await elsewhere.post('/api/auth/confirm', { email: EMAIL, code: t.auth.lastCode(EMAIL), password: PASSWORD });
    expect(r.body.error).toBe('invalid_code');
    for (const words of ['browser you registered with', 'a day after', 'invite of your own']) expect(r.body.message).toContain(words);
  });
});
