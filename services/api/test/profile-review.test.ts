/**
 * "Edit profile": the review of suggested changes, page by page — an administrator's "don't keep" without a
 * reason, the queue grouped by page, waiting changes tied to the facts they are about, decisions in bulk,
 * the page's history (who suggested, who agreed, who kept or declined), and attribution beside each fact.
 */
import { describe, expect, it } from 'vitest';
import type { Client } from './fixtures';
import { inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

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
const home = (place: string) => ({ op: { op: 'life-add', item: { type: 'home', place } }, sources: register });

describe('reviewing suggested changes', () => {
  it('an administrator\'s "don\'t keep" needs no reason; the sender reads "Not kept by an administrator", or the reason when one is given', async () => {
    const { admin, lee } = await world();
    const a = await change(lee, 'fay', home('Harwell'));
    const b = await change(lee, 'fay', home('Tarrow'));
    expect((await admin.post(`/api/admin/suggestions/${a.body.change.id}/decision`, { decision: 'reject' })).status).toBe(200);
    await admin.post(`/api/admin/suggestions/${b.body.change.id}/decision`, { decision: 'reject', note: 'Another family.' });
    const mine = (await lee.get('/api/suggestions')).body.suggestions;
    const byId = (id: string) => mine.find((s: { id: string }) => s.id === id);
    expect(byId(a.body.change.id).profile).toMatchObject({ state: 'declined', outcome: 'Not kept by an administrator', decidedRole: 'admin', decidedBy: { name: 'Mia Březina' } });
    expect(byId(a.body.change.id).note).toBeUndefined();
    expect(byId(b.body.change.id).profile).toMatchObject({ outcome: 'Not kept by an administrator: Another family.', note: 'Another family.' });
  });

  it('the queue lists the pages with changes waiting: how many, from whom, since when, and whether one is a death report or a new person', async () => {
    const { admin, bea, lee } = await world();
    await change(lee, 'fay', home('Harwell'));
    await change(lee, 'fay', home('Tarrow'));
    await change(lee, 'bea', { op: { op: 'fields', fields: { living: false }, was: { living: true } }, sources: register });
    await change(bea, 'bea', { op: { op: 'connection-add', relation: 'child', other: { newPerson: { name: 'Juno Reed', born: '2004' } } }, sources: self });
    const pages = (await admin.get('/api/admin/profile-changes/pages')).body.pages;
    const fay = pages.find((p: { personId: string }) => p.personId === 'fay');
    expect(fay).toMatchObject({ person: expect.objectContaining({ id: 'fay' }), waiting: 2, from: [{ name: 'Lee Alder', person: expect.objectContaining({ id: 'lee' }), accountId: expect.any(String) }], oldest: expect.any(String), deathReport: false, newPerson: false, forAdmin: 2 });
    expect(pages.find((p: { personId: string }) => p.personId === 'bea')).toMatchObject({ waiting: 2, deathReport: true, newPerson: true });
    expect((await lee.get('/api/admin/profile-changes/pages')).status).toBe(403);
  });

  it('the profile carries each waiting change as a full item tied to its fact, new ones with where they would appear; a death report only for administrators', async () => {
    const { t, admin, bea, lee } = await world();
    // (a second apart each, so that they keep their order)
    const sent = async (body: unknown) => {
      t.advance(1000);
      return (await change(lee, 'bea', body)).body.change.id as string;
    };
    const ids = [
      await sent({ op: { op: 'fields', fields: { born: { d: '13 Mar 1975' } }, was: { born: bornWas } }, sources: register }),
      await sent(home('Harwell')),
      await sent({ op: { op: 'paragraph-add', text: 'Bea taught at the school.', index: 0 }, sources: register }),
      await sent({ op: { op: 'connection-add', relation: 'partner', other: { personId: 'lee' }, allowUnusual: true }, sources: register }),
    ];
    t.advance(1000);
    const report = (await change(lee, 'bea', { op: { op: 'fields', fields: { living: false }, was: { living: true } }, sources: register })).body.change.id;
    const forBea = (await bea.get('/api/people/bea/profile')).body.review;
    expect(forBea.map((i: { id: string }) => i.id)).toEqual(ids);
    expect(forBea.map((i: { key: string; appearsIn?: string; position?: number }) => [i.key, i.appearsIn ?? null, i.position ?? null])).toEqual([
      ['field:born', null, null],
      ['life:new', 'life', null],
      ['field:narrative', 'paragraphs', 0],
      ['connection:partner:lee', 'connections', null],
    ]);
    expect(forBea[0]).toMatchObject({ summary: 'Born: 13 Mar 1975', before: { born: { d: '12 Mar 1975' } }, after: { born: { d: '13 Mar 1975' } }, proposedBy: { name: 'Lee Alder' }, needs: 'subject' });
    expect(forBea[0].proposedBy.accountId).toBeUndefined();
    const forAdmin = (await admin.get('/api/people/bea/profile')).body.review;
    expect(forAdmin.map((i: { id: string }) => i.id)).toEqual([...ids, report]);
    expect(forAdmin[4]).toMatchObject({ key: 'field:living', deathReport: true });
    expect((await lee.get('/api/people/bea/profile')).body.review.map((i: { id: string }) => i.id)).toEqual([...ids, report]);
  });

  it('decisions in bulk: each on its own, all or nothing, and reported (kept, not kept, changed since, decided already); the same in the person\'s inbox', async () => {
    const { admin, bea, lee } = await world();
    const born = (await change(lee, 'bea', { op: { op: 'fields', fields: { born: { d: '13 Mar 1975' } }, was: { born: bornWas } }, sources: register })).body.change.id;
    const homeId = (await change(lee, 'bea', home('Harwell'))).body.change.id;
    const summary = (await change(lee, 'bea', { op: { op: 'fields', fields: { summary: 'A teacher.' }, was: { summary: 'Keeps the family papers.' } }, sources: register })).body.change.id;
    // the page moves on before the review
    await change(admin, 'bea', { op: { op: 'fields', fields: { summary: 'An archivist.' }, was: { summary: 'Keeps the family papers.' } } });
    const r = await admin.post('/api/admin/profile-changes/decisions', { decisions: [{ id: born, decision: 'keep' }, { id: homeId, decision: 'decline' }, { id: summary, decision: 'keep' }, { id: born, decision: 'keep' }, { id: 'nothing-here', decision: 'keep' }] });
    expect(r.status).toBe(200);
    expect(r.body.results.map((x: { id: string; outcome: string }) => [x.id, x.outcome])).toEqual([[born, 'applied'], [homeId, 'declined'], [summary, 'changed_since'], [born, 'already_decided'], ['nothing-here', 'refused']]);
    expect(r.body.results[2].now).toEqual({ summary: 'An archivist.' });
    expect((await admin.get('/api/people/bea')).body.person).toMatchObject({ born: { d: '13 Mar 1975' }, summary: 'An archivist.' });
    // the person answers several at once in her inbox
    const x = (await change(lee, 'bea', home('Tarrow'))).body.change.id;
    const y = (await change(lee, 'bea', home('York, England'))).body.change.id;
    const mine = await bea.post('/api/me/approvals/decisions', { decisions: [{ id: x, decision: 'approve' }, { id: y, decision: 'reject', note: 'Never lived there.' }, { id: y, decision: 'approve' }] });
    expect(mine.body.results.map((o: { outcome: string }) => o.outcome)).toEqual(['applied', 'declined', 'already_decided']);
  });

  it('the page\'s history: who suggested, who agreed, who kept or declined, and why; each reader sees what they may', async () => {
    const { t, admin, bea, lee } = await world();
    const kept = (await change(lee, 'bea', { op: { op: 'fields', fields: { born: { d: '13 Mar 1975' } }, was: { born: bornWas } }, sources: register })).body.change.id;
    await bea.post(`/api/me/approvals/${kept}`, { decision: 'approve' });
    await admin.post(`/api/admin/suggestions/${kept}/decision`, { decision: 'approve' });
    t.advance(1000);
    const declined = (await change(lee, 'bea', home('Harwell'))).body.change.id;
    await bea.post(`/api/me/approvals/${declined}`, { decision: 'reject', note: 'Never lived there.' });
    // a report that she has died, turned down: never shown to her or to other members
    t.advance(1000);
    const report = (await change(lee, 'bea', { op: { op: 'fields', fields: { living: false }, was: { living: true } }, sources: register })).body.change.id;
    await admin.post(`/api/admin/suggestions/${report}/decision`, { decision: 'reject' });
    t.advance(1000);
    const own = (await change(bea, 'bea', { op: { op: 'fields', fields: { about: 'My words.' }, was: { about: null } } })).body.change.id;

    const forAdmin = (await admin.get('/api/people/bea/profile/history')).body;
    expect(forAdmin.changes.map((c: { id: string }) => c.id)).toEqual([own, report, declined, kept]);
    expect(forAdmin.next).toBeNull();
    const k = forAdmin.changes[3];
    expect(k).toMatchObject({ state: 'applied', key: 'field:born', before: { born: { d: '12 Mar 1975' } }, after: { born: { d: '13 Mar 1975' } }, proposedBy: { name: 'Lee Alder', accountId: expect.any(String) }, agreedBy: [{ name: 'Bea Alder', role: 'subject', side: expect.objectContaining({ id: 'bea' }) }], decidedBy: { name: 'Mia Březina' }, decidedRole: 'admin', outcome: 'Kept by an administrator', sourceLines: [{ title: 'Register', url: 'https://example.org/register' }] });
    expect(forAdmin.changes[0]).toMatchObject({ proposedBy: { name: 'Bea Alder' }, decidedBy: { name: 'Bea Alder' }, decidedRole: 'self', outcome: 'Changed by the person themselves' });
    const forBea = (await bea.get('/api/people/bea/profile/history')).body.changes;
    expect(forBea.map((c: { id: string }) => c.id)).toEqual([own, declined, kept]);
    expect(forBea[1]).toMatchObject({ state: 'declined', note: 'Never lived there.', decidedBy: { name: 'Bea Alder' }, decidedRole: 'subject' });
    const tom = await signUpRelative(t, await inviteFor(t, 'tom'), 'tom@family.test', 'Tom', 'Alder');
    const forTom = (await tom.get('/api/people/bea/profile/history')).body.changes;
    expect(forTom.map((c: { id: string }) => c.id)).toEqual([own, kept]);
    expect(JSON.stringify(forTom)).not.toMatch(/never lived|accountId|@family\.test/i);
    expect((await tom.get('/api/people/nobody/profile/history')).status).toBe(404);
  });

  it('the history pages on past a row the reader may not see: full pages, `next` while older ones remain', async () => {
    const { t, admin, bea, lee } = await world();
    // 53 changes she may see, and among the newest a turned-down report that she has died
    const sent: string[] = [];
    let about: string | null = null;
    for (let n = 1; n <= 53; n++) {
      t.advance(1000);
      sent.unshift((await change(bea, 'bea', { op: { op: 'fields', fields: { about: `Words ${n}.` }, was: { about } } })).body.change.id);
      about = `Words ${n}.`;
      if (n === 30) {
        t.advance(1000);
        const report = (await change(lee, 'bea', { op: { op: 'fields', fields: { living: false }, was: { living: true } }, sources: register })).body.change.id;
        await admin.post(`/api/admin/suggestions/${report}/decision`, { decision: 'reject' });
      }
    }
    const pages = async (c: Client) => {
      const out: string[][] = [];
      let next: string | null = null;
      do {
        const body: { changes: { id: string }[]; next: string | null } = (await c.get(`/api/people/bea/profile/history${next ? `?cursor=${next}` : ''}`)).body;
        out.push(body.changes.map((x) => x.id));
        next = body.next;
      } while (next);
      return out;
    };
    expect(await pages(bea)).toEqual([sent.slice(0, 50), sent.slice(50)]);
    expect((await pages(admin)).map((p) => p.length)).toEqual([50, 4]);
  }, 60_000);

  it('a removal carries its sender\'s reason, apart from the decider\'s, wherever the change is read', async () => {
    const { t, admin, bea, lee } = await world();
    const why = 'She never lived there.';
    await change(admin, 'bea', home('Harwell'));
    const line = (await bea.get('/api/people/bea/profile')).body.life.find((l: { place: string }) => l.place === 'Harwell');
    const id = (await change(lee, 'bea', { op: { op: 'life-remove', id: line.id, reason: why } })).body.change.id;
    const find = (list: { id: string }[]) => list.find((x) => x.id === id);
    expect(find((await bea.get('/api/people/bea/profile')).body.review)).toMatchObject({ reason: why });
    expect(find((await bea.get('/api/me/approvals')).body.waiting)).toMatchObject({ reason: why });
    const queued = (await admin.get('/api/admin/suggestions')).body.suggestions.find((s: { id: string }) => s.id === id);
    expect(queued.profile).toMatchObject({ reason: why });
    await admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'reject', note: 'The register says otherwise.' });
    // the decider's words are for the sender and the administrators
    const hers = find((await bea.get('/api/people/bea/profile/history')).body.changes);
    expect(hers).toMatchObject({ reason: why, outcome: 'Not kept by an administrator' });
    expect(hers).not.toHaveProperty('note');
    expect(find((await admin.get('/api/people/bea/profile/history')).body.changes)).toMatchObject({ reason: why, note: 'The register says otherwise.' });
    // emptying About: the reason is the change's note
    await change(bea, 'bea', { op: { op: 'fields', fields: { about: 'My words.' }, was: { about: null } } });
    const emptied = await change(admin, 'bea', { op: { op: 'fields', fields: { about: null }, was: { about: 'My words.' } }, note: 'Not fit for the page.' });
    const history = (await bea.get('/api/people/bea/profile/history')).body.changes;
    expect(history.find((x: { id: string }) => x.id === emptied.body.change.id)).toMatchObject({ reason: 'Not fit for the page.' });
    // nothing but a removal has one
    expect(history.filter((x: { reason?: string }) => x.reason)).toHaveLength(2);
    // other members read what was applied without the reasons; a removal's sender still reads their own
    const again = (await change(lee, 'bea', { op: { op: 'life-remove', id: line.id, reason: why } })).body.change.id;
    await admin.post(`/api/admin/suggestions/${again}/decision`, { decision: 'approve' });
    const tom = await signUpRelative(t, await inviteFor(t, 'tom'), 'tom@family.test', 'Tom', 'Alder');
    const forTom = (await tom.get('/api/people/bea/profile/history')).body.changes;
    expect(forTom.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([again, emptied.body.change.id]));
    expect(forTom.filter((x: { reason?: string }) => x.reason)).toEqual([]);
    const forLee = (await lee.get('/api/people/bea/profile/history')).body.changes;
    expect(forLee.filter((x: { reason?: string }) => x.reason).map((x: { id: string }) => x.id)).toEqual([again]);
  });

  it('each fact says who suggested and who kept its latest change made on the site; research facts say nothing', async () => {
    const { admin, bea, lee } = await world();
    const h = (await change(lee, 'bea', home('Harwell'))).body.change.id;
    await admin.post(`/api/admin/suggestions/${h}/decision`, { decision: 'approve' });
    await change(admin, 'bea', { op: { op: 'fields', fields: { summary: 'An archivist.' }, was: { summary: 'Keeps the family papers.' } } });
    const p = (await bea.get('/api/people/bea/profile')).body;
    const line = p.life.find((l: { place: string }) => l.place === 'Harwell');
    expect(line.attribution).toMatchObject({ proposedBy: { name: 'Lee Alder', person: expect.objectContaining({ id: 'lee' }) }, decidedBy: { name: 'Mia Březina' }, decidedRole: 'admin', when: expect.any(String), changeId: h });
    expect(p.facts.find((f: { key: string }) => f.key === line.key).attribution).toMatchObject({ changeId: h });
    expect(p.texts.summary.attribution).toMatchObject({ proposedBy: { name: 'Mia Březina' }, decidedBy: { name: 'Mia Březina' }, decidedRole: 'admin' });
    expect(p.header.name.attribution).toBeUndefined();
    expect(JSON.stringify(p)).not.toContain('@family.test');
  });
});
