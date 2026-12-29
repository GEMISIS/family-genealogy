/**
 * "Edit profile", phase 2 part A: a change to someone else's page, agreed by that person, a parent of an
 * account-less child, or an administrator (the owner's rules of 25 Dec 2026). Fixture family: bea and lee
 * are living adults; kit is a child (tom and ana's) with no account; gus has died; fay has no account.
 */
import { describe, expect, it } from 'vitest';
import type { Row } from '../src/db/types';
import type { Client, TestApp } from './fixtures';
import { inviteFor, makeApp, seedAccount, signIn, Client as C, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];
const register = [{ kind: 'link', url: 'https://example.org/register', title: 'Register' }];
const bornWas = { d: '12 Mar 1975', p: 'Leeds, England' };

async function world() {
  const t = makeApp({ memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}

const change = (c: Client, personId: string, body: unknown) => c.post(`/api/people/${personId}/profile/changes`, body);
const rows = (t: TestApp, sql: string, params: unknown[] = []) => t.db.query<Row>(sql, params);
const mails = (t: TestApp, start: string) => t.outbox.filter((m) => m.subject.startsWith(start));
const home = (place: string) => ({ op: { op: 'life-add', item: { type: 'home', place, fromYear: 1996 } }, sources: register });

describe("someone else's page", () => {
  it('a change to a critical fact that has a value: the person agrees, then an administrator decides; both are told', async () => {
    const { t, admin, bea, lee } = await world();
    // bea has not opened her branch to research: the change is sent for her approval all the same (rule 2)
    expect((await lee.get('/api/research/scope?personId=bea')).body.open).toBe(false);
    const p = (await lee.get('/api/people/bea/profile')).body;
    expect(p.can).toMatchObject({ edit: true, outcome: 'admin', approval: { needs: 'subject', by: [expect.objectContaining({ id: 'bea' })] } });
    expect([p.about.editable, p.born.onChange, p.born.alsoAdmin]).toEqual([false, 'subject', true]);
    const r = await change(lee, 'bea', { op: { op: 'fields', fields: { born: { d: '13 Mar 1975' } }, was: { born: bornWas } }, sources: register });
    expect(r.status).toBe(202);
    expect(r.body.change).toMatchObject({ state: 'waiting', needs: 'subject', waitingOn: [expect.objectContaining({ id: 'bea' })], canWithdraw: true });
    expect(mails(t, 'A relative suggested a change')).toHaveLength(1);
    expect(mails(t, 'A relative suggested a change')[0]).toMatchObject({ to: 'bea@family.test' });
    expect(mails(t, 'A relative suggested a change')[0].text).toContain('A relative who gives their name as “Lee Alder” suggested a change');
    // her inbox, and the count the app reads at start
    expect((await bea.get('/api/me')).body.approvalsWaiting).toBe(1);
    const inbox = (await bea.get('/api/me/approvals')).body;
    expect(inbox.count).toBe(1);
    expect(inbox.waiting[0]).toMatchObject({ summary: 'Born: 13 Mar 1975', before: { born: { d: '12 Mar 1975' } }, after: { born: { d: '13 Mar 1975' } }, by: { name: 'Lee Alder', person: expect.objectContaining({ id: 'lee' }) }, needs: 'subject', critical: true, unverified: false, sources: register });
    // she agrees: it now waits for an administrator as well, and says so to both of them
    const agreed = await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' });
    expect(agreed.status).toBe(200);
    expect(agreed.body.change).toMatchObject({ state: 'waiting', needs: 'admin', agreed: [expect.objectContaining({ role: 'subject', person: expect.objectContaining({ id: 'bea' }) })] });
    expect((await admin.get('/api/people/bea')).body.person.born.d).toBe('12 Mar 1975');
    expect((await bea.get('/api/me/approvals')).body).toMatchObject({ count: 0, agreed: [expect.objectContaining({ id: r.body.change.id })] });
    expect((await lee.get('/api/people/bea/profile')).body.pending[0]).toMatchObject({ needs: 'admin', agreed: true });
    // the administrators' queue reads it in words
    const queued = (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions.find((s: { id: string }) => s.id === r.body.change.id);
    expect(queued.profile).toMatchObject({ summary: 'Born: 13 Mar 1975', before: { born: { d: '12 Mar 1975' } }, after: { born: { d: '13 Mar 1975' } }, needs: 'admin', expected: [expect.objectContaining({ id: 'bea' })], agreed: [expect.objectContaining({ role: 'subject' })], critical: true });
    expect((await admin.post(`/api/admin/suggestions/${r.body.change.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await admin.get('/api/people/bea')).body.person.born.d).toBe('13 Mar 1975');
    expect((await rows(t, "SELECT site_fields FROM fh.person WHERE id = 'bea'"))[0].site_fields).toMatchObject({ 'born.d': { was: '12 Mar 1975' } });
    const logged = await rows(t, "SELECT reason FROM fh.change_log WHERE table_name = 'person' AND row_id = 'bea' AND suggestion_id = $1", [r.body.change.id]);
    expect(logged[0].reason).toMatch(/^Proposed by account .+; approved by an administrator/);
    expect(mails(t, 'Your suggested change was approved').map((m) => m.to)).toEqual(['lee@family.test']);
  });

  it('new information applies on the person\'s agreement alone, through the same planner', async () => {
    const { t, bea, lee } = await world();
    const r = await change(lee, 'bea', home('Harwell'));
    expect(r.status).toBe(202);
    expect(r.body.change.needs).toBe('subject');
    const ok = await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' });
    expect(ok.body.change).toMatchObject({ state: 'applied', decidedRole: 'subject' });
    const line = (await bea.get('/api/people/bea/profile')).body.life.find((l: { place: string }) => l.place === 'Harwell');
    expect(line).toMatchObject({ origin: 'site', type: 'home' });
    expect((await rows(t, 'SELECT contributed_by FROM fh.event WHERE id = $1', [line.id]))[0].contributed_by).toBe((await lee.get('/api/me')).body.user.sub);
    const logged = await rows(t, "SELECT reason, account_id FROM fh.change_log WHERE table_name = 'event' AND row_id = $1", [line.id]);
    expect(logged[0]).toMatchObject({ account_id: (await bea.get('/api/me')).body.user.sub });
    expect(logged[0].reason).toMatch(/agreed by the person/);
    expect(mails(t, 'Your suggested change was approved')).toHaveLength(1);
    // the sender's My suggestions shows how it ended
    expect((await lee.get('/api/suggestions')).body.suggestions[0]).toMatchObject({ id: r.body.change.id, status: 'approved', profile: { state: 'applied', by: { mine: true } } });
  });

  it('turning one down takes a reason, which the sender reads on the site and is told of by email; a waiting one can be withdrawn', async () => {
    const { t, bea, lee } = await world();
    const r = await change(lee, 'bea', home('Harwell'));
    expect((await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'reject' })).body.error).toBe('reason_required');
    expect((await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'reject', note: 'no' })).body.error).toBe('reason_required');
    const no = await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'reject', note: 'I never lived there.' });
    expect(no.body.change).toMatchObject({ state: 'declined', note: 'I never lived there.', decidedRole: 'subject' });
    expect((await lee.get('/api/suggestions')).body.suggestions[0]).toMatchObject({ status: 'rejected', note: 'I never lived there.' });
    /* a relative wrote the reason: it is read on the site, not in the email */
    expect(mails(t, 'Your suggested change was not accepted')[0].text).toContain('The reason given, and which change it was, are under My suggestions.');
    expect(mails(t, 'Your suggested change was not accepted')[0].text).not.toContain('I never lived there.');
    expect((await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve' })).status).toBe(409);
    // withdrawn: it leaves her inbox
    const again = await change(lee, 'bea', home('Tarrow'));
    expect((await bea.get('/api/me/approvals')).body.count).toBe(1);
    expect((await lee.post(`/api/suggestions/${again.body.change.id}/withdraw`)).status).toBe(200);
    expect((await bea.get('/api/me/approvals')).body.count).toBe(0);
  });

  it('a source is needed from anyone else; "I know this myself" is allowed and marked to be verified; About and the portrait are not theirs to change', async () => {
    const { bea, lee } = await world();
    expect((await change(lee, 'bea', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell' } } })).body.error).toBe('source_required');
    expect((await change(lee, 'bea', { op: { op: 'fields', fields: { about: 'My cousin.' }, was: { about: null } }, sources: register })).body.error).toBe('invalid_change');
    expect((await change(lee, 'bea', { op: { op: 'portrait', mediaId: 'm-gus' } })).body.error).toBe('invalid_change');
    await change(lee, 'bea', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, sources: self });
    expect((await bea.get('/api/me/approvals')).body.waiting[0]).toMatchObject({ unverified: true, critical: false });
  });

  it('nobody answers their own proposal, nor one that is not waiting for them', async () => {
    const { bea, lee } = await world();
    const mine = await change(lee, 'bea', home('Harwell'));
    expect((await lee.post(`/api/me/approvals/${mine.body.change.id}`, { decision: 'approve' })).status).toBe(404);
    const aboutFay = await change(lee, 'fay', home('Harwell'));
    expect(aboutFay.body.change.needs).toBe('admin');
    expect((await bea.post(`/api/me/approvals/${aboutFay.body.change.id}`, { decision: 'approve' })).status).toBe(404);
    expect((await lee.get('/api/me/approvals')).body.count).toBe(0);
  });

  it('a child without an account: a parent with a confirmed account answers, and a parent\'s own change counts as their agreement (rule 1 still holds)', async () => {
    const { t, admin, lee } = await world();
    const tom = await signUpRelative(t, await inviteFor(t, 'tom'), 'tom@family.test', 'Tom', 'Alder');
    const ana = await signUpRelative(t, await inviteFor(t, 'ana'), 'ana@family.test', 'Ana', 'Alder');
    // kit is marked as a minor (person.is_minor) and has no account
    expect((await tom.get('/api/people/kit/profile')).body.can).toMatchObject({ edit: true, outcome: 'at-once', approval: { needs: 'parent' } });
    const added = await change(tom, 'kit', home('York, England'));
    expect(added.status).toBe(200);
    expect(added.body.change).toMatchObject({ state: 'applied', decidedRole: 'parent' });
    const critical = await change(tom, 'kit', { op: { op: 'fields', fields: { born: { d: '3 May 2015' } }, was: { born: { d: '2015', p: 'York, England' } } }, sources: register });
    expect(critical.status).toBe(202);
    expect(critical.body.change).toMatchObject({ needs: 'admin', agreed: true });
    expect((await ana.get('/api/me/approvals')).body).toMatchObject({ count: 0, agreed: [expect.objectContaining({ id: critical.body.change.id })] });
    // someone else's change to kit's page goes to the parents
    const fromLee = await change(lee, 'kit', home('Leeds, England'));
    expect(fromLee.body.change.needs).toBe('parent');
    expect(mails(t, 'A relative suggested a change').map((m) => m.to).sort()).toEqual(['ana@family.test', 'tom@family.test']);
    expect((await ana.get('/api/me')).body.approvalsWaiting).toBe(1);
    expect((await ana.post(`/api/me/approvals/${fromLee.body.change.id}`, { decision: 'approve' })).body.change.state).toBe('applied');
    expect((await tom.get('/api/me/approvals')).body.count).toBe(0);
    expect((await admin.post(`/api/admin/suggestions/${critical.body.change.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await admin.get('/api/people/kit')).body.person.born.d).toBe('3 May 2015');
  });

  it('a child with an account answers for themselves: the parent does not', async () => {
    const { t, lee } = await world();
    const pip = await signUpRelative(t, await inviteFor(t, 'pip'), 'pip@family.test', 'Pip', 'Alder');
    await seedAccount(t, { email: 'roo@family.test', personId: 'roo', givenName: 'Roo', familyName: 'Alder' });
    const r = await change(lee, 'roo', home('Leeds, England'));
    expect(r.body.change.needs).toBe('subject');
    expect((await pip.get('/api/me/approvals')).body.count).toBe(0);
    expect((await change(pip, 'roo', home('York, England'))).status).toBe(202);
    const roo = new C(t.app);
    await signIn(t, roo, 'roo@family.test');
    expect((await roo.get('/api/me/approvals')).body.count).toBe(2);
  });

  it('someone who has died, or has no account, is answered by administrators only, and nobody is emailed', async () => {
    const { t, admin, lee } = await world();
    for (const id of ['gus', 'fay']) {
      const r = await change(lee, id, home('Harwell'));
      expect(r.status).toBe(202);
      expect(r.body.change).toMatchObject({ needs: 'admin', waitingOn: [] });
    }
    expect(mails(t, 'A relative suggested a change')).toEqual([]);
    const queue = (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions.filter((s: { kind: string }) => s.kind === 'profile');
    expect(queue.map((s: { profile: { needs: string } }) => s.profile.needs)).toEqual(['admin', 'admin']);
    // an administrator's "don't keep" needs no reason: the sender reads "Not kept by an administrator"; a reason given is told in the administrator's words
    expect((await admin.post(`/api/admin/suggestions/${queue[0].id}/decision`, { decision: 'reject' })).status).toBe(200);
    expect(mails(t, 'Your suggested change was not accepted')[0].text).toContain('Not kept by an administrator');
    await admin.post(`/api/admin/suggestions/${queue[1].id}/decision`, { decision: 'reject', note: 'Not this town.' });
    expect(mails(t, 'Your suggested change was not accepted')[1].text).toContain('\nThe administrator wrote: “Not this town.”\n');
  });

  it('a disabled account neither answers nor is emailed', async () => {
    const { t, admin, bea, lee } = await world();
    const sub = (await bea.get('/api/me')).body.user.sub;
    expect((await admin.post('/api/admin/hide', { kind: 'account', id: sub, reason: 'test' })).status).toBe(200);
    const r = await change(lee, 'bea', home('Harwell'));
    expect(r.body.change.needs).toBe('admin');
    expect(mails(t, 'A relative suggested a change')).toEqual([]);
  });

  it('a self-confirmed member cannot propose changes to other pages yet', async () => {
    const { t, lee } = await world();
    const sub = (await lee.get('/api/me')).body.user.sub as string;
    await t.db.execute("UPDATE fh.account SET link_state = 'self-confirmed' WHERE id = $1", [sub]);
    t.app.deps.forgetUser(sub);
    await lee.post('/api/auth/refresh');
    expect((await change(lee, 'bea', home('Harwell'))).body.error).toBe('link_unconfirmed');
  });
});

describe('contract fixes the pages asked for', () => {
  it('a person answer carries the sources its field citations and site-added lines cite; pictures have a usable address; a tag that makes a person names them', async () => {
    const { admin, bea } = await world();
    const r = await change(bea, 'bea', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell', fromYear: 1996 } }, sources: [{ kind: 'citation', title: 'Electoral register', citation: 'Harwell, 1996' }] });
    const n = r.body.profile.life.find((l: { place: string }) => l.place === 'Harwell').sources[0];
    expect((await admin.get('/api/people/bea')).body.sources.map((s: { n: number }) => s.n)).toContain(n);
    const gus = (await admin.get('/api/people/gus/profile')).body;
    expect(gus.header.pictures[0]).toMatchObject({ photo: 'p/a0b1c2.jpg', url: '/api/media/file/a0b1c2.jpg' });
    const made = await admin.post('/api/media/m-gus/tags', { newPerson: { name: 'Juno Reed', born: '1980' }, region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ personId: expect.any(String), person: { id: made.body.personId, name: 'Juno Reed' } });
  });
});

describe('an answer, and what happens to the record while it is given', () => {
  /** Runs `meanwhile` once, just before the transaction of the next answer begins: after all that was looked at outside it. */
  const before = (t: TestApp, meanwhile: () => Promise<unknown>) => {
    const { db } = t;
    const tx = db.tx.bind(db);
    db.tx = (async (fn: Parameters<typeof tx>[0]) => {
      db.tx = tx as typeof db.tx;
      await meanwhile();
      return tx(fn);
    }) as typeof db.tx;
  };

  it('a value an administrator records in between is not written over: the change then waits for one', async () => {
    const { t, admin, bea, lee } = await world();
    const r = await change(lee, 'bea', { op: { op: 'fields', fields: { wall: 'Her school is not known.' }, was: { wall: null } }, sources: register });
    expect(r.body.change).toMatchObject({ needs: 'subject' });
    before(t, async () => expect((await change(admin, 'bea', { op: { op: 'fields', fields: { wall: 'An administrator wrote this.' }, was: { wall: null } } })).status).toBe(200));
    // (she says to go ahead whatever the page says by now: that is hers to say of new information only)
    const answer = await bea.post(`/api/me/approvals/${r.body.change.id}`, { decision: 'approve', acceptCurrent: true });
    expect((await admin.get('/api/people/bea')).body.person.wall).toBe('An administrator wrote this.');
    expect(answer.body.change).toMatchObject({ state: 'waiting', needs: 'admin', critical: true, agreed: [expect.objectContaining({ role: 'subject' })] });
    expect(mails(t, 'Your change')).toEqual([]);
  });

  it('nor is a link that has come to rest on a document', async () => {
    const { t, admin, bea, lee } = await world();
    const link = { op: 'connection-add', relation: 'partner', other: { personId: 'pip' }, start: { d: '2001' } };
    expect((await change(admin, 'bea', { op: link })).body.applied).toBe(true);
    const pip = await signUpRelative(t, await inviteFor(t, 'pip'), 'pip@family.test', 'Pip', 'Alder');
    const r = await change(lee, 'bea', { op: { op: 'connection-edit', relation: 'partner', otherId: 'pip', start: { d: '2002' }, was: { start: { d: '2001', p: null } } }, sources: register });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const id = r.body.change.id as string;
    expect((await bea.post(`/api/me/approvals/${id}`, { decision: 'approve' })).body.change).toMatchObject({ state: 'waiting' });
    before(t, () => t.db.execute("INSERT INTO fh.citation (id, source_id, partnership_id, position, created_at, updated_at) VALUES ('doc', 's1', 'bea~pip', 0, now(), now())"));
    expect((await pip.post(`/api/me/approvals/${id}`, { decision: 'approve', acceptCurrent: true })).body.change).toMatchObject({ state: 'waiting', needs: 'admin' });
    expect((await rows(t, "SELECT start_date FROM fh.partnership WHERE id = 'bea~pip'"))[0].start_date).toBe('2001');
  });

  it('two sides that answer at once are both heard', async () => {
    const { t, admin, bea, lee } = await world();
    expect((await change(admin, 'bea', { op: { op: 'connection-add', relation: 'partner', other: { personId: 'pip' }, start: { d: '2001' } } })).body.applied).toBe(true);
    const pip = await signUpRelative(t, await inviteFor(t, 'pip'), 'pip@family.test', 'Pip', 'Alder');
    const id = (await change(lee, 'bea', { op: { op: 'connection-edit', relation: 'partner', otherId: 'pip', start: { d: '2002' }, was: { start: { d: '2001', p: null } } }, sources: register })).body.change.id as string;
    before(t, async () => expect((await pip.post(`/api/me/approvals/${id}`, { decision: 'approve' })).body.change).toMatchObject({ state: 'waiting' }));
    expect((await bea.post(`/api/me/approvals/${id}`, { decision: 'approve' })).body.change).toMatchObject({ state: 'applied' });
    expect((await rows(t, "SELECT start_date FROM fh.partnership WHERE id = 'bea~pip'"))[0].start_date).toBe('2002');
  });
});
