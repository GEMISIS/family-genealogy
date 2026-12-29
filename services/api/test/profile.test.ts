/**
 * "Edit profile", phase 1: a member changes their own page (header, About, born, homes, life events,
 * work) and says how they know; an administrator's change applies to anyone; nothing about anyone
 * else is accepted from a member. Uses the fixture family (bea is a living adult with an account).
 */
import { describe, expect, it } from 'vitest';
import { importWorkspace } from '../src/db/importer';
import type { Row } from '../src/db/types';
import type { Client, TestApp } from './fixtures';
import { fixtureRaw, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];
const bornWas = { d: '12 Mar 1975', p: 'Leeds, England' };

async function world() {
  const t = makeApp({ memberChanges: 'approve-first' });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  return { t, admin, bea };
}

const change = (c: Client, personId: string, body: unknown) => c.post(`/api/people/${personId}/profile/changes`, body);
const born = (c: Client, d: string, sources: unknown = self, was: unknown = bornWas) => change(c, 'bea', { op: { op: 'fields', fields: { born: { d } }, was: { born: was } }, sources });
const rows = (t: TestApp, sql: string, params: unknown[] = []) => t.db.query<Row>(sql, params);
/** An administrator empties bea's date and place of birth: setting them again is new information. */
const emptyBorn = (admin: Client) => admin.patch('/api/admin/people/bea', { fields: { born: { d: null, p: null } } });
const nothing = { d: null, p: null };

describe('edit my profile', () => {
  it('an own edit applies at once, is logged with the record before and after under its change, and is marked for the import', async () => {
    const { t, admin, bea } = await world();
    await emptyBorn(admin);
    const r = await born(bea, '13 Mar 1975', self, nothing);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ applied: true, change: { state: 'applied', by: { mine: true }, decidedRole: 'self' } });
    expect(r.body.profile.born).toMatchObject({ value: { d: '13 Mar 1975' }, editable: true, onChange: 'admin', parts: { d: 'admin', p: 'at-once' } });
    const n = r.body.profile.born.sources[0] as number;
    expect(r.body.profile.sources[String(n)]).toMatchObject({ kind: 'family-statement', checked: 'statement' });
    // the page everyone reads has it, with the source beside the field
    const page = (await admin.get('/api/people/bea')).body;
    expect(page.person.born.d).toBe('13 Mar 1975');
    expect(page.fieldSources).toEqual({ born: [n] });
    // one change-log entry for the record, carrying the change's id, with before and after
    const log = await rows(t, 'SELECT before, after, suggestion_id, account_id FROM fh.change_log WHERE table_name = $1 AND row_id = $2 AND suggestion_id = $3', ['person', 'bea', r.body.change.id]);
    expect(log).toHaveLength(1);
    expect((log[0].before as { born?: { d?: string } }).born?.d).toBeUndefined();
    expect(log[0].after).toMatchObject({ born: { d: '13 Mar 1975' } });
    expect((await rows(t, "SELECT site_fields FROM fh.person WHERE id = 'bea'"))[0].site_fields).toMatchObject({ 'born.d': { by: (await bea.get('/api/me')).body.user.sub } });
    // it is not something sent for a decision: My suggestions does not list it; the administrators hear of it once a day
    expect((await bea.get('/api/suggestions')).body.suggestions).toEqual([]);
    await change(bea, 'bea', { op: { op: 'fields', fields: { about: 'Papers.' }, was: { about: null } } });
    const notices = (await admin.get('/api/admin/notices')).body.notices.filter((x: { type: string }) => x.type === 'profile-applied');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ personId: 'bea' });
    // and a new build of the research that changes her keeps the date she gave
    const raw = fixtureRaw();
    await importWorkspace(t.db, { ...raw, people: raw.people.map((p) => (p.id === 'bea' ? { ...p, summary: 'Keeps the family papers, and the bees.' } : p)) }, { nowMs: t.now() });
    t.app.deps.tree.invalidate();
    expect((await admin.get('/api/people/bea')).body.person).toMatchObject({ born: { d: '13 Mar 1975' }, summary: 'Keeps the family papers, and the bees.' });
  });

  it('a date of birth needs a source; "I know this myself" is one family statement per author per day', async () => {
    const { t, admin, bea } = await world();
    await emptyBorn(admin);
    expect((await born(bea, '13 Mar 1975', [], nothing)).body.error).toBe('source_required');
    // About needs none
    expect((await change(bea, 'bea', { op: { op: 'fields', fields: { about: 'I keep the papers.' }, was: { about: null } } })).status).toBe(200);
    const first = (await born(bea, '13 Mar 1975', self, nothing)).body.profile.born.sources[0];
    const placed = await change(bea, 'bea', { op: { op: 'fields', fields: { born: { p: 'Leeds, England' } }, was: { born: nothing } }, sources: [{ kind: 'self', note: 'My birth certificate is in a drawer.' }] });
    expect(placed.body.profile.born.sources).toEqual([first]);
    expect(first).toBeGreaterThan(100_000);
    const source = (await rows(t, 'SELECT title, kind, checked, access, origin FROM fh.source WHERE number = $1', [first]))[0];
    expect(source).toMatchObject({ kind: 'family-statement', checked: 'statement', access: 'private', origin: `statement:bea:${new Date(t.now()).toISOString().slice(0, 10)}` });
    expect(source.title).toMatch(/^Family statement by Bea Alder, \d+ \w+ \d{4}$/);
    expect((await rows(t, "SELECT note FROM fh.citation WHERE person_id = 'bea' AND field = 'born'"))[0].note).toMatch(/How they know: My birth certificate/);
    t.advance(86400_000);
    await bea.post('/api/auth/refresh');
    const named = await change(bea, 'bea', { op: { op: 'name-add', name: { kind: 'married', full: 'Bea Rowan' } }, sources: self });
    const third = named.body.profile.header.names.find((n: { full: string }) => n.full === 'Bea Rowan').sources[0];
    expect(third).not.toBe(first);
    // a link is a source of its own, found again by its address
    const linked = await change(bea, 'bea', { op: { op: 'name-add', name: { kind: 'birth', full: 'Beatrice Alder' } }, sources: [{ kind: 'link', url: 'https://example.org/register', title: 'Register' }] });
    expect(linked.body.profile.header.names.find((n: { full: string }) => n.full === 'Beatrice Alder').sources).toEqual([1]);
    expect((await born(bea, '17 Mar 1975', [{ kind: 'upload', uploadId: 'x' }])).body.error).toBe('invalid_source');
  });

  it('a member whose link is only self-confirmed waits for an administrator, who applies it through the same path', async () => {
    const { t, admin, bea } = await world();
    const sub = (await bea.get('/api/me')).body.user.sub as string;
    await t.db.execute("UPDATE fh.account SET link_state = 'self-confirmed' WHERE id = $1", [sub]);
    t.app.deps.forgetUser(sub);
    await bea.post('/api/auth/refresh');
    expect((await bea.get('/api/people/bea/profile')).body.can).toEqual({ edit: true, why: 'link_unconfirmed', outcome: 'admin' });
    const r = await born(bea, '13 Mar 1975');
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ applied: false, change: { state: 'waiting', canWithdraw: true } });
    expect((await admin.get('/api/people/bea')).body.person.born.d).toBe('12 Mar 1975');
    // one waiting change per part of the page and sender
    expect((await born(bea, '14 Mar 1975')).body.error).toBe('already_pending');
    expect((await bea.get('/api/people/bea/profile')).body.pending.map((c: { id: string }) => c.id)).toEqual([r.body.change.id]);
    expect((await bea.get('/api/suggestions')).body.suggestions.map((s: { id: string; kind: string }) => [s.id, s.kind])).toEqual([[r.body.change.id, 'profile']]);
    const decided = await admin.post(`/api/admin/suggestions/${r.body.change.id}/decision`, { decision: 'approve' });
    expect(decided.status).toBe(200);
    expect((await admin.get('/api/people/bea')).body.person.born.d).toBe('13 Mar 1975');
    expect((await rows(t, 'SELECT decided_role FROM fh.suggestion WHERE id = $1', [r.body.change.id]))[0].decided_role).toBe('admin');
    expect((await rows(t, "SELECT count(*)::int AS n FROM fh.change_log WHERE suggestion_id = $1 AND table_name = 'person'", [r.body.change.id]))[0].n).toBe(1);
  });

  it("a member's change to another person's page waits (About is never theirs); an administrator's change applies at once, to anyone", async () => {
    const { t, admin, bea } = await world();
    const r = await change(bea, 'gus', { op: { op: 'fields', fields: { about: 'My father.' }, was: { about: null } } });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('invalid_change');
    expect((await bea.get('/api/people/gus/profile')).body.can).toEqual({ edit: true, outcome: 'admin', approval: { needs: 'admin', by: [] } });
    const done = await change(admin, 'gus', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell', fromYear: 1960, toYear: 1970 } } });
    expect(done.status).toBe(200);
    expect(done.body.change.decidedRole).toBe('admin');
    const home = done.body.profile.life.find((l: { type: string; place: string }) => l.type === 'home' && l.place === 'Harwell');
    expect(home).toMatchObject({ origin: 'site', editable: true, fromYear: 1960, toYear: 1970 });
    expect((await rows(t, 'SELECT origin, grade, contributed_by FROM fh.event WHERE id = $1', [home.id]))[0]).toMatchObject({ origin: 'site', grade: 'probable' });
  });

  it('refuses a street address, for a home and for a birthplace', async () => {
    const { bea } = await world();
    expect((await change(bea, 'bea', { op: { op: 'life-add', item: { type: 'home', place: '12 Mill Lane, Harwell' } }, sources: self })).body.error).toBe('street_address');
    expect((await change(bea, 'bea', { op: { op: 'fields', fields: { born: { p: '3 Mill Road, Leeds' } }, was: { born: bornWas } }, sources: self })).body.error).toBe('street_address');
  });

  it('a change to a page that has moved on since it was opened is refused (409 changed_since); one the page already holds changes nothing', async () => {
    const { t, admin, bea } = await world();
    await admin.patch('/api/admin/people/bea', { fields: { born: { d: '1 Apr 1975' } } });
    const r = await born(bea, '13 Mar 1975');
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: 'changed_since', now: { born: { d: '1 Apr 1975', p: 'Leeds, England' } } });
    const logged = (await rows(t, "SELECT count(*)::int AS n FROM fh.change_log WHERE row_id = 'bea'"))[0].n;
    const same = await born(bea, '1 Apr 1975', self, { d: '9 Sep 1999' });
    expect(same.status).toBe(200);
    expect((await rows(t, "SELECT count(*)::int AS n FROM fh.change_log WHERE row_id = 'bea'"))[0].n).toBe(logged);
  });

  it('a value the person defines for themselves, replacing a different one, keeps the earlier value as a rival (once an administrator has applied it)', async () => {
    const { t, admin, bea } = await world();
    const waiting = await born(bea, '13 Mar 1975');
    expect(waiting.status).toBe(202);
    await admin.post(`/api/admin/suggestions/${waiting.body.change.id}/decision`, { decision: 'approve' });
    expect(await rows(t, "SELECT field, value_text, preferred_text, origin FROM fh.alternate_fact WHERE subject_id = 'bea'")).toEqual([{ field: 'birth_date', value_text: '12 Mar 1975', preferred_text: '13 Mar 1975', origin: 'site' }]);
    // with a document as its source, it simply replaces it
    const doc = await born(bea, '14 Mar 1975', [{ kind: 'citation', title: 'Birth certificate', citation: 'General Register Office, 1975' }], { d: '13 Mar 1975', p: 'Leeds, England' });
    await admin.post(`/api/admin/suggestions/${doc.body.change.id}/decision`, { decision: 'approve' });
    expect((await rows(t, "SELECT count(*)::int AS n FROM fh.alternate_fact WHERE subject_id = 'bea'"))[0].n).toBe(1);
    const page = (await bea.get('/api/people/bea')).body;
    expect(page.person.born.d).toBe('14 Mar 1975');
    expect(page.alternates.map((a: { value: string }) => a.value)).toEqual(['12 Mar 1975']);
  });

  it('the birthplace takes the country and region the place control found', async () => {
    const { t, admin, bea } = await world();
    await emptyBorn(admin);
    const r = await change(bea, 'bea', { op: { op: 'fields', fields: { born: { p: 'Harwell, Ohio', cc: 'US', rg: 'OH' } }, was: { born: nothing } }, sources: self });
    expect(r.status).toBe(200);
    expect((await rows(t, "SELECT birth_place, birth_country, birth_region FROM fh.person WHERE id = 'bea'"))[0]).toEqual({ birth_place: 'Harwell, Ohio', birth_country: 'US', birth_region: 'OH' });
  });

  it('About, the birth surname, other names, homes, life events and work: added, changed and removed, the research\'s lines left alone', async () => {
    const { t, admin, bea } = await world();
    const about = await change(bea, 'bea', { op: { op: 'fields', fields: { about: 'I keep the papers and the bees.', birthSurname: 'Alder' }, was: { about: null, birthSurname: null } }, sources: self });
    expect(about.body.profile.about).toMatchObject({ value: 'I keep the papers and the bees.', own: true, by: { id: 'bea' } });
    expect((await admin.get('/api/people/bea')).body.about).toEqual({ text: 'I keep the papers and the bees.', by: expect.objectContaining({ id: 'bea' }), own: true });
    const name = await change(bea, 'bea', { op: { op: 'name-add', name: { kind: 'nickname', full: 'Bee' } } });
    const nick = name.body.profile.header.names.find((n: { full: string }) => n.full === 'Bee');
    expect(nick).toMatchObject({ kind: 'nickname', origin: 'site', editable: true });
    expect((await change(bea, 'bea', { op: { op: 'name-add', name: { kind: 'married', full: 'Bea Rowan' } } })).body.error).toBe('source_required');
    expect((await change(bea, 'bea', { op: { op: 'name-remove', id: nick.id, reason: 'x' } })).body.error).toBe('reason_required');
    expect((await change(bea, 'bea', { op: { op: 'name-remove', id: nick.id, reason: 'Nobody calls me that.' } })).body.profile.header.names.some((n: { full: string }) => n.full === 'Bee')).toBe(false);

    const home = await change(bea, 'bea', { op: { op: 'life-add', item: { type: 'home', place: { name: 'Harwell, Ohio', cc: 'US', rg: 'OH' }, fromYear: 1996, toYear: 2004 } }, sources: self });
    const h = home.body.profile.life.find((l: { place: string }) => l.place === 'Harwell, Ohio');
    expect(h).toMatchObject({ type: 'home', origin: 'self', editable: true, fromYear: 1996, toYear: 2004 });
    expect((await rows(t, "SELECT country, region FROM fh.place WHERE name = 'Harwell, Ohio'"))[0]).toEqual({ country: 'US', region: 'OH' });
    // My story lists it too: the same row
    expect((await bea.get('/api/me/story')).body.events.map((e: { id: string; review: string }) => [e.id, e.review])).toContainEqual([h.id, 'approved']);
    const was = { place: 'Harwell, Ohio', fromYear: 1996, toYear: 2004 };
    const edited = await change(bea, 'bea', { op: { op: 'life-edit', id: h.id, was, item: { type: 'home', place: 'Harwell, Ohio', fromYear: 1997, toYear: 2004 } }, sources: self });
    expect(edited.body.profile.life.find((l: { id: string }) => l.id === h.id).fromYear).toBe(1997);
    expect((await change(bea, 'bea', { op: { op: 'life-edit', id: h.id, was, item: { type: 'home', place: 'Harwell, Ohio', fromYear: 1998 } }, sources: self })).body.error).toBe('changed_since');
    const logged = await rows(t, "SELECT action FROM fh.change_log WHERE table_name = 'event' AND row_id = $1 ORDER BY id", [h.id]);
    expect(logged.map((l) => l.action)).toEqual(['create', 'update']);

    const work = await change(bea, 'bea', { op: { op: 'life-add', item: { type: 'work', title: 'Archivist', organization: 'County Record Office', date: '1998', end: '2010', place: 'Leeds, England' } }, sources: self });
    const w = work.body.profile.life.find((l: { type: string }) => l.type === 'work');
    expect(w).toMatchObject({ title: 'Archivist', organization: 'County Record Office', origin: 'site', editable: true });
    expect((await rows(t, 'SELECT grade, origin FROM fh.occupation WHERE id = $1', [w.id]))[0]).toEqual({ grade: 'probable', origin: 'site' });
    const event = await change(bea, 'bea', { op: { op: 'life-add', item: { type: 'event', kind: 'education', title: 'Degree in history', date: '1997' } }, sources: self });
    const e = event.body.profile.life.find((l: { kind: string }) => l.kind === 'education');
    expect(e).toMatchObject({ type: 'event', title: 'Degree in history', origin: 'site', editable: true });
    expect((await rows(t, 'SELECT origin, grade, contributed_by, import_hash FROM fh.event WHERE id = $1', [e.id]))[0]).toMatchObject({ origin: 'milestone', grade: 'probable', import_hash: null });
    expect((await change(bea, 'bea', { op: { op: 'life-remove', id: w.id, reason: 'Entered twice.' } })).body.profile.life.some((l: { id: string }) => l.id === w.id)).toBe(false);
    // the research's own lines can be changed too, after an administrator's check
    const research = (await bea.get('/api/people/bea/profile')).body.life.find((l: { origin: string }) => l.origin === 'research');
    expect(research).toMatchObject({ editable: true, onChange: 'admin' });
    expect((await change(bea, 'bea', { op: { op: 'life-remove', id: research.id, reason: 'Not true.' } })).status).toBe(202);
  });

  it('the portrait is chosen among the pictures of the page', async () => {
    const { admin } = await world();
    expect((await change(admin, 'gus', { op: { op: 'portrait', mediaId: 'm-odd' } })).body.error).toBe('invalid_change');
    const r = await change(admin, 'gus', { op: { op: 'portrait', mediaId: 'm-gus' } });
    expect(r.status).toBe(200);
    expect(r.body.profile.header.pictures).toEqual([expect.objectContaining({ mediaId: 'm-gus', chosen: true, canBePortrait: true })]);
  });

  describe("rule 1: new information at once, a change to a critical piece after an administrator's check", () => {
    it('changing a date of birth on record waits in the administrators\' queue; approved, it applies with its mark; turned down, the reason is kept', async () => {
      const { t, admin, bea } = await world();
      const r = await born(bea, '13 Mar 1975');
      expect(r.status).toBe(202);
      expect(r.body).toMatchObject({ applied: false, change: { state: 'waiting', canWithdraw: true, summary: 'Born: 13 Mar 1975' } });
      expect((await admin.get('/api/people/bea')).body.person.born.d).toBe('12 Mar 1975');
      expect((await bea.get('/api/people/bea/profile')).body.pending.map((c: { id: string }) => c.id)).toEqual([r.body.change.id]);
      const queue = (await admin.get('/api/admin/suggestions?status=pending')).body.suggestions;
      expect(queue.find((x: { id: string }) => x.id === r.body.change.id)).toMatchObject({ kind: 'profile', personId: 'bea', status: 'pending' });
      expect((await admin.post(`/api/admin/suggestions/${r.body.change.id}/decision`, { decision: 'approve' })).status).toBe(200);
      expect((await admin.get('/api/people/bea')).body.person.born.d).toBe('13 Mar 1975');
      expect((await rows(t, "SELECT site_fields FROM fh.person WHERE id = 'bea'"))[0].site_fields).toMatchObject({ 'born.d': { was: '12 Mar 1975' } });
      // a second one, turned down with a reason: nothing changes and the member reads why
      const again = await born(bea, '14 Mar 1975', self, { d: '13 Mar 1975', p: 'Leeds, England' });
      expect(again.status).toBe(202);
      await admin.post(`/api/admin/suggestions/${again.body.change.id}/decision`, { decision: 'reject', note: 'The certificate says the 13th.' });
      expect((await admin.get('/api/people/bea')).body.person.born.d).toBe('13 Mar 1975');
      expect((await bea.get('/api/suggestions')).body.suggestions.find((x: { id: string }) => x.id === again.body.change.id)).toMatchObject({ status: 'rejected', note: 'The certificate says the 13th.' });
      // a waiting change can be taken back
      const third = await born(bea, '15 Mar 1975', self, { d: '13 Mar 1975', p: 'Leeds, England' });
      expect((await bea.post(`/api/suggestions/${third.body.change.id}/withdraw`)).status).toBe(200);
      expect((await bea.get('/api/people/bea/profile')).body.pending).toEqual([]);
    });

    it('About and the portrait apply at once even when changed', async () => {
      const { t, bea } = await world();
      await change(bea, 'bea', { op: { op: 'fields', fields: { about: 'First words.' }, was: { about: null } } });
      const changed = await change(bea, 'bea', { op: { op: 'fields', fields: { about: 'Other words.' }, was: { about: 'First words.' } } });
      expect(changed.status).toBe(200);
      expect(changed.body.profile.about).toMatchObject({ value: 'Other words.', onChange: 'at-once' });
      await t.db.execute("INSERT INTO fh.media_person (media_id, person_id, is_profile_picture, position, person_position, created_at, updated_at) VALUES ('m-gus', 'bea', false, 1, 1, now(), now())");
      const portrait = await change(bea, 'bea', { op: { op: 'portrait', mediaId: 'm-gus' } });
      expect(portrait.status).toBe(200);
      expect(portrait.body.profile.header.pictures).toEqual([expect.objectContaining({ mediaId: 'm-gus', chosen: true })]);
    });

    it('a home the member added on their word edits at once; one the research wrote, or one resting on a document, waits', async () => {
      const { t, admin, bea } = await world();
      const life = async () => (await bea.get('/api/people/bea/profile')).body.life as { id: string; type: string; place: string; origin: string; onChange: string; fromYear: number | null }[];
      const own = (await change(bea, 'bea', { op: { op: 'life-add', item: { type: 'home', place: 'Harwell', fromYear: 1996 } }, sources: self })).body.profile.life.find((l: { place: string }) => l.place === 'Harwell');
      expect(own.onChange).toBe('at-once');
      expect((await change(bea, 'bea', { op: { op: 'life-edit', id: own.id, item: { type: 'home', place: 'Harwell', fromYear: 1997 } }, sources: self })).status).toBe(200);
      const documented = (await change(bea, 'bea', { op: { op: 'life-add', item: { type: 'home', place: 'Tarrow', fromYear: 2005 } }, sources: [{ kind: 'citation', title: 'Electoral register', citation: 'Tarrow, 2005' }] })).body.profile.life.find((l: { place: string }) => l.place === 'Tarrow');
      expect(documented.onChange).toBe('admin');
      expect((await change(bea, 'bea', { op: { op: 'life-remove', id: documented.id, reason: 'Wrong town.' } })).status).toBe(202);
      // the research's home (her `lived`): the edit waits, and once approved the record loses it and the site has the edited one
      const research = (await life()).find((l) => l.origin === 'research' && l.type === 'home')!;
      expect(research).toMatchObject({ place: 'Leeds', onChange: 'admin' });
      const waiting = await change(bea, 'bea', { op: { op: 'life-edit', id: research.id, item: { type: 'home', place: 'Leeds, England', fromYear: 1975, toYear: 1996 } }, sources: self });
      expect(waiting.status).toBe(202);
      expect((await admin.post(`/api/admin/suggestions/${waiting.body.change.id}/decision`, { decision: 'approve' })).status).toBe(200);
      const after = await life();
      expect(after.some((l) => l.origin === 'research' && l.type === 'home')).toBe(false);
      expect(after.find((l) => l.place === 'Leeds, England')).toMatchObject({ origin: 'self', fromYear: 1975 });
      expect((await rows(t, "SELECT lived, site_fields FROM fh.person WHERE id = 'bea'"))[0]).toMatchObject({ lived: null, site_fields: { lived: { was: 'Leeds' } } });
    });

    it('a name the member added is removed at once; one of the record waits, and once approved leaves the record for good', async () => {
      const { t, admin, bea } = await world();
      await admin.patch('/api/admin/people/bea', { fields: { aka: ['Bea Fenwick'] } });
      const own = (await change(bea, 'bea', { op: { op: 'name-add', name: { kind: 'nickname', full: 'Bee' } } })).body.profile.header.names;
      const nick = own.find((n: { full: string }) => n.full === 'Bee');
      const record = own.find((n: { full: string }) => n.full === 'Bea Fenwick');
      expect([nick.onChange, record.onChange, record.editable]).toEqual(['at-once', 'admin', true]);
      expect((await change(bea, 'bea', { op: { op: 'name-remove', id: nick.id, reason: 'Nobody calls me that.' } })).status).toBe(200);
      const waits = await change(bea, 'bea', { op: { op: 'name-remove', id: record.id, reason: 'That was a cousin.' } });
      expect(waits.status).toBe(202);
      await admin.post(`/api/admin/suggestions/${waits.body.change.id}/decision`, { decision: 'approve' });
      expect((await admin.get('/api/people/bea')).body.person.aka).toBeUndefined();
      expect(await rows(t, "SELECT 1 FROM fh.person_name WHERE person_id = 'bea' AND full_text = 'Bea Fenwick'")).toEqual([]);
    });

    it('the page says beforehand what saving each field will do', async () => {
      const { t, admin, bea } = await world();
      const p = (await bea.get('/api/people/bea/profile')).body;
      expect(p.can).toEqual({ edit: true, outcome: 'at-once' });
      expect([p.header.name.onChange, p.header.birthSurname.onChange, p.header.sex.onChange, p.about.onChange, p.born.onChange, p.born.parts]).toEqual(['admin', 'at-once', 'admin', 'at-once', 'admin', { d: 'admin', p: 'admin' }]);
      // an administrator's own changes apply at once; a self-confirmed member's always wait
      const a = (await admin.get('/api/people/bea/profile')).body;
      expect([a.header.name.onChange, a.born.parts]).toEqual(['at-once', { d: 'at-once', p: 'at-once' }]);
      const sub = (await bea.get('/api/me')).body.user.sub as string;
      await t.db.execute("UPDATE fh.account SET link_state = 'self-confirmed' WHERE id = $1", [sub]);
      t.app.deps.forgetUser(sub);
      await bea.post('/api/auth/refresh');
      const s = (await bea.get('/api/people/bea/profile')).body;
      expect([s.about.onChange, s.header.birthSurname.onChange]).toEqual(['admin', 'admin']);
    });

    it('one save that holds new information and a critical change is split: the new part applies, the rest waits', async () => {
      const { t, admin, bea } = await world();
      const r = await change(bea, 'bea', { op: { op: 'fields', fields: { birthSurname: 'Alder', name: 'Beatrice Alder' }, was: { birthSurname: null, name: 'Bea Alder' } }, sources: self });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ applied: true, change: { state: 'applied', op: { fields: { birthSurname: 'Alder' } } } });
      expect(r.body.waiting).toHaveLength(1);
      expect(r.body.waiting[0]).toMatchObject({ state: 'waiting', op: { fields: { name: 'Beatrice Alder' } } });
      expect(r.body.profile.header).toMatchObject({ birthSurname: { value: 'Alder' }, name: { value: 'Bea Alder' } });
      expect(r.body.profile.pending.map((c: { id: string }) => c.id)).toEqual([r.body.waiting[0].id]);
      await admin.post(`/api/admin/suggestions/${r.body.waiting[0].id}/decision`, { decision: 'approve' });
      expect((await rows(t, "SELECT display_name, birth_surname FROM fh.person WHERE id = 'bea'"))[0]).toEqual({ display_name: 'Beatrice Alder', birth_surname: 'Alder' });
      // the date and the place of birth are split the same way
      await admin.patch('/api/admin/people/bea', { fields: { born: { p: null } } });
      const born2 = await change(bea, 'bea', { op: { op: 'fields', fields: { born: { d: '13 Mar 1975', p: 'Leeds, England' } }, was: { born: { d: '12 Mar 1975', p: null } } }, sources: self });
      expect(born2.status).toBe(200);
      expect(born2.body.profile.born.value).toMatchObject({ d: '12 Mar 1975', p: 'Leeds, England' });
      expect(born2.body.waiting[0].op.fields).toEqual({ born: { d: '13 Mar 1975' } });
    });
  });
});
