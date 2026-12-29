/**
 * Picture tag requests beyond add, move and remove: "this is someone else" as one request, someone who is
 * not in the tree yet, and the reason (and email) when a request is turned down.
 */
import { describe, expect, it } from 'vitest';
import type { Mailer } from '../src/ports';
import { renderTagDeclined } from '../src/core/notices';
import type { TestApp } from './fixtures';
import { inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

async function world(opts: Parameters<typeof makeApp>[0] = { extras: true }) {
  const t = makeApp({ memberChanges: 'approve-first', ...opts });
  const admin = await signInAdmin(t);
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  return { t, admin, lee, bea };
}

const region = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
const ids = (tags: { person: { id: string } }[]) => tags.map((x) => x.person.id);
const decide = (admin: Awaited<ReturnType<typeof world>>['admin'], id: string, body: Record<string, unknown>) => admin.post(`/api/admin/suggestions/${id}/decision`, body);
/** The emails saying a tag request was turned down (signing up sends security notices too). */
const declinedMail = (t: TestApp) => t.outbox.filter((m) => m.subject.startsWith('Your name suggestion for a photograph'));
const people = async (t: TestApp) => (await t.db.query<{ id: string }>('SELECT id FROM fh.person ORDER BY id')).map((r) => r.id);
const indexIds = (body: unknown): string[] => {
  const list = (Array.isArray(body) ? body : ((body as { people?: unknown[] }).people ?? [])) as { id: string }[];
  return list.map((p) => p.id);
};

describe('"this is someone else" as one request', () => {
  it('waits as one row; approving it puts the right person in the box, keeping its region and place in the row', async () => {
    const { t, admin, lee, bea } = await world();
    // the box names Gus, first in the row, with words written there
    await admin.patch('/api/media/m-gus/tags/gus', { region, order: 1, label: 'G.' });
    const asked = await bea.post('/api/media/m-gus/tags/gus/replace', { personId: 'ned' });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(asked.body).toMatchObject({ applied: false, suggestionId: expect.any(String) });
    expect(ids(asked.body.tags)).toEqual(['gus']);
    expect(asked.body.pending).toEqual([
      { id: asked.body.suggestionId, op: 'replace', person: expect.objectContaining({ id: 'ned', name: 'Ned Alder' }), replaces: expect.objectContaining({ id: 'gus', name: 'Gus Alder' }), newPerson: null, region: null, label: null, order: null, mine: true, created: expect.any(String) },
    ]);
    // one row for the administrator, filed under the right person
    const queue = (await admin.get('/api/admin/suggestions')).body.suggestions;
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ kind: 'tag', personId: 'ned', summary: 'Change the tag of Gus Alder to Ned Alder in a picture', proposed: { tag: { op: 'replace', mediaId: 'm-gus', personId: 'ned', replacesId: 'gus' } } });
    // one request per person and picture: neither person of the replace can be asked about again meanwhile
    expect((await bea.post('/api/media/m-gus/tags', { personId: 'ned' })).body.error).toBe('already_pending');
    expect((await bea.del('/api/media/m-gus/tags/gus')).body.error).toBe('already_pending');
    expect((await bea.post('/api/media/m-gus/tags/gus/replace', { personId: 'ada' })).body.error).toBe('already_pending');
    // another member is not held up by bea's request
    expect((await lee.post('/api/media/m-gus/tags/gus/replace', { personId: 'ada' })).status).toBe(202);

    const ok = await decide(admin, asked.body.suggestionId, { decision: 'approve' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = (await lee.get('/api/media/m-gus')).body;
    expect(after.tags).toEqual([{ person: expect.objectContaining({ id: 'ned' }), region, label: 'G.', order: 1 }]);
    // Gus leaves the list of people; his portrait, cut from this picture, stays
    expect(after.media).toMatchObject({ people: ['ned'], avatarFor: 'gus' });
    // what still waits for lee is his own request about the same box
    expect(after.pending).toMatchObject([{ op: 'replace', person: { id: 'ada' }, replaces: { id: 'gus' }, mine: true }]);
    // both changes are in the change log, linked to the one request
    const log = await t.db.query<{ action: string; row_id: string; suggestion_id: string }>("SELECT action, row_id, suggestion_id FROM fh.change_log WHERE table_name = 'media_person' AND suggestion_id IS NOT NULL ORDER BY id");
    expect(log.map((l) => [l.action, l.row_id, l.suggestion_id])).toEqual([['delete', 'm-gus~gus', asked.body.suggestionId], ['create', 'm-gus~ned', asked.body.suggestionId]]);
    // the approval sends no email
    expect(declinedMail(t)).toEqual([]);
    // lee's request about the same box can no longer be applied
    const late = (await admin.get('/api/admin/suggestions')).body.suggestions[0];
    expect((await decide(admin, late.id, { decision: 'approve' })).body.error).toBe('conflict');
  });

  it('gives the box to someone already listed in the picture, and takes a new region when one is sent', async () => {
    const { admin, lee } = await world();
    await admin.post('/api/media/m-gus/tags', { personId: 'ada' });
    await admin.patch('/api/media/m-gus/tags/gus', { region });
    const other = { x: 0.5, y: 0.5, w: 0.2, h: 0.2 };
    const asked = await lee.post('/api/media/m-gus/tags/gus/replace', { personId: 'ada', region: other });
    expect(asked.status).toBe(202);
    expect(asked.body.pending[0]).toMatchObject({ op: 'replace', region: other });
    await decide(admin, asked.body.suggestionId, { decision: 'approve' });
    const after = (await lee.get('/api/media/m-gus')).body;
    expect(after.tags).toEqual([{ person: expect.objectContaining({ id: 'ada' }), region: other, label: null, order: null }]);
  });

  it('turned down: the picture stays as it was; the reason is required, kept, shown to the member only, logged and emailed once', async () => {
    const { t, admin, lee, bea } = await world();
    await admin.patch('/api/media/m-gus/tags/gus', { region });
    const asked = await bea.post('/api/media/m-gus/tags/gus/replace', { personId: 'ned' });
    const id = asked.body.suggestionId;
    for (const body of [{ decision: 'reject' }, { decision: 'reject', note: '' }, { decision: 'reject', note: 'no' }, { decision: 'reject', note: 'x'.repeat(301) }]) {
      const r = await decide(admin, id, body);
      expect([r.status, r.body.error], JSON.stringify(body).slice(0, 60)).toEqual([400, 'reason_required']);
    }
    expect(declinedMail(t)).toEqual([]);
    const no = await decide(admin, id, { decision: 'reject', note: 'That is Gus: the hives are his.' });
    expect(no.status, JSON.stringify(no.body)).toBe(200);
    expect(no.body.suggestion).toMatchObject({ status: 'rejected', note: 'That is Gus: the hives are his.' });

    // the picture is unchanged
    const seen = (await bea.get('/api/media/m-gus')).body;
    expect(seen.tags).toEqual([{ person: expect.objectContaining({ id: 'gus' }), region, label: null, order: null }]);
    expect(seen.pending).toEqual([]);
    // the member sees the reason with the request, on the picture and in their suggestions
    expect(seen.declined).toEqual([
      { id, op: 'replace', person: expect.objectContaining({ id: 'ned' }), replaces: expect.objectContaining({ id: 'gus' }), newPerson: null, region: null, label: null, order: null, created: expect.any(String), decidedAt: expect.any(String), note: 'That is Gus: the hives are his.' },
    ]);
    const mine = (await bea.get('/api/suggestions')).body.suggestions;
    expect(mine).toMatchObject([{ id, kind: 'tag', status: 'rejected', note: 'That is Gus: the hives are his.' }]);
    expect(mine[0].decidedBy).toBeUndefined();
    // nobody else does
    expect((await lee.get('/api/media/m-gus')).body.declined).toEqual([]);
    expect((await lee.get('/api/suggestions')).body.suggestions).toEqual([]);
    // the change log keeps who, when and why
    const audit = await t.db.query<{ account_id: string; table_name: string; row_id: string; reason: string; detail: Record<string, unknown> }>("SELECT account_id, table_name, row_id, reason, detail FROM fh.change_log WHERE action = 'tag-request-declined'");
    expect(audit).toEqual([{ account_id: expect.any(String), table_name: 'suggestion', row_id: id, reason: 'That is Gus: the hives are his.', detail: { op: 'replace', newPerson: false } }]);
    // and the member is told once, by email: the reason and a button to the photograph, nobody's name
    expect(declinedMail(t)).toHaveLength(1);
    const [mail] = declinedMail(t);
    expect(mail.to).toBe('bea@family.test');
    expect(mail.subject).toMatch(/^Your name suggestion for a photograph was not accepted · /);
    expect(mail.text).toContain('Why: That is Gus: the hives are his.');
    expect(mail.text).toMatch(/\/photos\/m-gus\b/);
    expect(mail.html).toMatch(/href="https?:\/\/[^"]+\/photos\/m-gus"/);
    expect(mail.text).not.toMatch(/Ned|Bea|Lee/);
    // a second decision is refused and sends nothing more
    expect((await decide(admin, id, { decision: 'reject', note: 'Again, no.' })).body.error).toBe('already_decided');
    expect(declinedMail(t)).toHaveLength(1);
  });

  it('can be withdrawn like any other request, without an email', async () => {
    const { t, admin, bea } = await world();
    const asked = await bea.post('/api/media/m-gus/tags/gus/replace', { personId: 'ned' });
    expect((await bea.del(`/api/media/m-gus/tags/pending/${asked.body.suggestionId}`)).body).toEqual({ ok: true });
    const seen = (await bea.get('/api/media/m-gus')).body;
    expect(seen.pending).toEqual([]);
    // withdrawn is not turned down
    expect(seen.declined).toEqual([]);
    expect((await admin.get('/api/admin/suggestions')).body.suggestions).toEqual([]);
    expect(declinedMail(t)).toEqual([]);
  });

  it('applies an administrator\'s replace at once, and refuses what does not fit', async () => {
    const { admin, bea } = await world();
    await admin.patch('/api/media/m-gus/tags/gus', { region, order: 2 });
    const done = await admin.post('/api/media/m-gus/tags/gus/replace', { personId: 'ned', label: 'N. A.' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.applied).toBe(true);
    expect(done.body.tags).toEqual([{ person: expect.objectContaining({ id: 'ned' }), region, label: 'N. A.', order: 2 }]);
    // gus is no longer tagged; nobody tagged cannot be replaced
    expect((await admin.post('/api/media/m-gus/tags/gus/replace', { personId: 'ada' })).status).toBe(404);
    expect((await bea.post('/api/media/m-gus/tags/ada/replace', { personId: 'gus' })).status).toBe(404);
    // the same person, nobody, both, or someone not in the record
    for (const body of [{ personId: 'ned' }, {}, { personId: 'ada', newPerson: { name: 'Olive Alder' } }, { personId: '<x>' }]) {
      const r = await bea.post('/api/media/m-gus/tags/ned/replace', body);
      expect([r.status, r.body.error], JSON.stringify(body)).toEqual([400, 'invalid_tag']);
    }
    expect((await bea.post('/api/media/m-gus/tags/ned/replace', { personId: 'nobody' })).status).toBe(404);
    expect((await bea.get('/api/suggestions')).body.suggestions).toEqual([]);
  });
});

describe('someone who is not in the tree yet', () => {
  const olive = { name: 'Olive Alder', born: 'about 1925', sex: 'F', relative: { relativeId: 'ned', relation: 'sibling' }, note: 'Grandad Ned always called her his little sister.' };

  it('waits for an administrator, who approves by creating the person: graded probable, not living, attached, in the index', async () => {
    const { t, admin, lee, bea } = await world();
    const before = await people(t);
    const asked = await bea.post('/api/media/m-gus/tags', { newPerson: olive, region });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    expect(asked.body.pending).toEqual([{ id: asked.body.suggestionId, op: 'add', person: null, replaces: null, newPerson: olive, region, label: null, order: null, mine: true, created: expect.any(String) }]);
    expect(await people(t)).toEqual(before);
    // the same name twice on one picture waits once
    expect((await bea.post('/api/media/m-gus/tags', { newPerson: { name: 'olive  ALDER' } })).body.error).toBe('already_pending');
    // the administrator sees the proposal with the entries it may already be
    const queue = (await admin.get('/api/admin/suggestions')).body.suggestions;
    expect(queue[0]).toMatchObject({ kind: 'tag', personId: 'ned', summary: 'Tag Olive Alder (not in the tree yet) in a picture', proposed: { tag: { op: 'add', newPerson: olive } }, candidates: expect.any(Array) });
    expect((await admin.get('/api/media/m-gus')).body.pending[0].candidates).toEqual(expect.any(Array));
    // the member's own view carries no candidates
    expect((await bea.get('/api/suggestions')).body.suggestions[0].candidates).toBeUndefined();
    expect((await bea.get('/api/media/m-gus')).body.pending[0].candidates).toBeUndefined();

    const ok = await decide(admin, asked.body.suggestionId, { decision: 'approve' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const made = ok.body.suggestion.proposed.outcome;
    expect(made).toEqual({ personId: expect.stringMatching(/^olive-alder/), created: true, attached: true });
    // a real entry: in the index once the tree reloads, with the sibling's parents
    expect(indexIds((await lee.get('/api/index')).body)).toContain(made.personId);
    const p = (await lee.get(`/api/people/${made.personId}`)).body.person;
    expect(p).toMatchObject({ name: 'Olive Alder', sex: 'F', status: 'probable', born: { d: 'about 1925' }, parents: ['sam', 'eve'] });
    expect(p.living).toBeUndefined();
    expect(p.evidence).toContain('Grandad Ned always called her his little sister.');
    // tagged in the box
    expect((await lee.get('/api/media/m-gus')).body.tags).toContainEqual({ person: expect.objectContaining({ id: made.personId, name: 'Olive Alder' }), region, label: null, order: null });
    // the change log names who proposed her, linked to the request
    const log = await t.db.query<{ action: string; suggestion_id: string; reason: string }>("SELECT action, suggestion_id, reason FROM fh.change_log WHERE table_name = 'person' AND row_id = $1", [made.personId]);
    expect(log).toEqual([{ action: 'create', suggestion_id: asked.body.suggestionId, reason: expect.stringContaining('Bea Alder') }]);
    // the member sees who it went to
    expect((await bea.get('/api/suggestions')).body.suggestions[0]).toMatchObject({ status: 'approved', proposed: { outcome: { personId: made.personId, created: true } } });
  });

  it('approves by linking someone already in the record instead: nobody is made', async () => {
    const { t, admin, bea } = await world();
    const before = await people(t);
    const asked = await bea.post('/api/media/m-gus/tags', { newPerson: { name: 'Edward Alder', born: '1920' } });
    expect(asked.status).toBe(202);
    // only for a request that names someone new
    expect((await decide(admin, asked.body.suggestionId, { decision: 'approve', existingPersonId: 'nobody' })).body.error).toBe('invalid_person');
    const ok = await decide(admin, asked.body.suggestionId, { decision: 'approve', existingPersonId: 'ned' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.suggestion.proposed.outcome).toEqual({ personId: 'ned', created: false });
    expect(await people(t)).toEqual(before);
    expect(ids((await bea.get('/api/media/m-gus')).body.tags)).toEqual(['gus', 'ned']);
    // a plain request cannot be approved with a person
    const plain = await bea.post('/api/media/m-gus/tags', { personId: 'ada' });
    expect((await decide(admin, plain.body.suggestionId, { decision: 'approve', existingPersonId: 'ned' })).body.error).toBe('invalid_decision');
  });

  it('refuses to make a namesake without allowDuplicate, with the candidates; makes one with it', async () => {
    const { t, admin, bea } = await world();
    const asked = await bea.post('/api/media/m-gus/tags', { newPerson: { name: 'Ned Alder', born: '1950' } });
    const refused = await decide(admin, asked.body.suggestionId, { decision: 'approve' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('namesake_exists');
    expect(refused.body.candidates[0]).toMatchObject({ personId: 'ned', name: 'Ned Alder', match: 'name' });
    // still waiting, and nothing was made
    expect((await admin.get('/api/admin/suggestions')).body.suggestions.map((s: { id: string }) => s.id)).toEqual([asked.body.suggestionId]);
    expect((await people(t)).filter((id) => id.startsWith('ned-alder'))).toEqual([]);
    const ok = await decide(admin, asked.body.suggestionId, { decision: 'approve', allowDuplicate: true, person: { name: 'Ned Alder', born: 'about 1950', sex: 'M' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const id = ok.body.suggestion.proposed.outcome.personId;
    expect(id).toMatch(/^ned-alder/);
    const p = (await bea.get(`/api/people/${id}`)).body.person;
    expect(p).toMatchObject({ name: 'Ned Alder', sex: 'M', born: { d: 'about 1950' }, parents: [], spouses: [] });
  });

  it('turned down: nobody is made, and the reason reaches the member', async () => {
    const { t, admin, bea } = await world();
    const before = await people(t);
    const asked = await bea.post('/api/media/m-gus/tags', { newPerson: olive });
    expect((await decide(admin, asked.body.suggestionId, { decision: 'reject', note: 'Ned was an only child.' })).status).toBe(200);
    expect(await people(t)).toEqual(before);
    const seen = (await bea.get('/api/media/m-gus')).body;
    expect(seen.declined).toMatchObject([{ op: 'add', person: null, newPerson: olive, note: 'Ned was an only child.' }]);
    expect(declinedMail(t).map((m) => m.to)).toEqual(['bea@family.test']);
  });

  it('attaches to the relative with the relation stated, through the usual link rules, or leaves them unattached', async () => {
    const { admin, lee } = await world();
    // a child of lee (his own branch)
    const child = await lee.post('/api/media/m-gus/tags', { newPerson: { name: 'Moss Alder', relative: { relativeId: 'lee', relation: 'child' }, living: true } });
    expect(child.status, JSON.stringify(child.body)).toBe(202);
    const kid = (await decide(admin, child.body.suggestionId, { decision: 'approve' })).body.suggestion.proposed.outcome.personId;
    expect((await lee.get(`/api/people/${kid}`)).body.person).toMatchObject({ parents: ['lee'], living: 1, status: 'probable' });
    // a spouse: one partnership, seen from both sides
    const wife = await lee.post('/api/media/m-gus/tags', { newPerson: { name: 'Rue Fern', relative: { relativeId: 'ike', relation: 'spouse' } } });
    const rue = (await decide(admin, wife.body.suggestionId, { decision: 'approve' })).body.suggestion.proposed.outcome.personId;
    expect((await lee.get(`/api/people/${rue}`)).body.person.spouses).toEqual([{ id: 'ike' }]);
    expect((await lee.get('/api/people/ike')).body.person.spouses.map((s: { id: string }) => s.id)).toContain(rue);
    // a parent of ike (he has one on record): the link is graded like the person, not like ike
    const mum = await lee.post('/api/media/m-gus/tags', { newPerson: { name: 'Iris Alder', relative: { relativeId: 'ike', relation: 'parent' } } });
    const iris = (await decide(admin, mum.body.suggestionId, { decision: 'approve' })).body.suggestion.proposed.outcome.personId;
    expect((await lee.get('/api/people/ike')).body.person.parents).toEqual(['abe', iris]);
    const links = (await admin.get(`/api/admin/people/ike`)).body.parentLinks;
    expect(links.find((l: { parentId: string }) => l.parentId === iris)).toMatchObject({ kind: 'birth', grade: 'probable' });
    expect(links.find((l: { parentId: string }) => l.parentId === 'abe')).toMatchObject({ grade: 'confirmed' });
    // someone with two parents cannot take a third
    expect((await lee.post('/api/media/m-gus/tags', { newPerson: { name: 'Ash Alder', relative: { relativeId: 'pip', relation: 'parent' } } })).body.error).toBe('invalid_tag');
    // "other", and nobody named: unattached
    const far = await lee.post('/api/media/m-gus/tags', { newPerson: { name: 'Bram Alder', relative: { relativeId: 'ray', relation: 'other' } } });
    const alone = await lee.post('/api/media/m-gus/tags', { newPerson: { name: 'Cora Vale' } });
    expect((await admin.get('/api/admin/suggestions')).body.suggestions.find((s: { id: string }) => s.id === alone.body.suggestionId).personId).toBeNull();
    expect([far.status, alone.status]).toEqual([202, 202]);
    for (const asked of [far, alone]) {
      const r = await decide(admin, asked.body.suggestionId, { decision: 'approve' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const out = r.body.suggestion.proposed.outcome;
      expect(out.attached).toBe(false);
      expect((await lee.get(`/api/people/${out.personId}`)).body.person).toMatchObject({ parents: [], spouses: [] });
    }
  });

  it('keeps to the branch rule for the relative named, and checks what is sent', async () => {
    const { bea } = await world();
    // hal's branch is closed
    const closed = await bea.post('/api/media/m-gus/tags', { newPerson: { name: 'Ida Fenn', relative: { relativeId: 'hal', relation: 'spouse' } } });
    expect([closed.status, closed.body.error]).toEqual([403, 'branch_closed']);
    const bad: unknown[] = [
      { newPerson: { name: 'O' } },
      { newPerson: { name: '<b>Olive</b>' } },
      { newPerson: { name: 'x'.repeat(121) } },
      { newPerson: 'Olive Alder' },
      { newPerson: { name: 'Olive Alder', sex: 'female' } },
      { newPerson: { name: 'Olive Alder', born: 'x'.repeat(121) } },
      { newPerson: { name: 'Olive Alder', note: 'x'.repeat(301) } },
      { newPerson: { name: 'Olive Alder', relative: { relativeId: 'ned', relation: 'cousin' } } },
      { newPerson: { name: 'Olive Alder', relative: { relativeId: 'ned' } } },
      { newPerson: { name: 'Olive Alder', died: '1990', living: true } },
      { newPerson: { name: 'Olive Alder' }, personId: 'ned' },
    ];
    for (const body of bad) {
      const r = await bea.post('/api/media/m-gus/tags', body);
      expect([r.status, r.body.error], JSON.stringify(body).slice(0, 80)).toEqual([400, 'invalid_tag']);
    }
    expect((await bea.post('/api/media/m-gus/tags', { newPerson: { name: 'Olive Alder', relative: { relativeId: 'nobody', relation: 'child' } } })).status).toBe(404);
    expect((await bea.get('/api/suggestions')).body.suggestions).toEqual([]);
  });

  it('an administrator makes the person and the tag at once, under the same namesake rule; a replace can name someone new', async () => {
    const { t, admin, lee } = await world();
    const refused = await admin.post('/api/media/m-gus/tags', { newPerson: { name: 'Gus Alder' }, region });
    expect([refused.status, refused.body.error]).toEqual([409, 'namesake_exists']);
    expect(refused.body.candidates[0]).toMatchObject({ personId: 'gus' });
    expect((await people(t)).filter((id) => id.startsWith('gus-alder'))).toEqual([]);
    const made = await admin.post('/api/media/m-gus/tags', { newPerson: { name: 'Gus Alder', born: '1980' }, region, allowDuplicate: true });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ applied: true, personId: expect.stringMatching(/^gus-alder/) });
    expect(made.body.tags).toContainEqual({ person: expect.objectContaining({ id: made.body.personId }), region, label: null, order: null });
    expect(indexIds((await lee.get('/api/index')).body)).toContain(made.body.personId);

    const swapped = await admin.post(`/api/media/m-gus/tags/${made.body.personId}/replace`, { newPerson: { name: 'Juno Reed', relative: { relativeId: 'gus', relation: 'child' } } });
    expect(swapped.status, JSON.stringify(swapped.body)).toBe(200);
    const juno = swapped.body.personId;
    expect(swapped.body.tags.find((x: { person: { id: string } }) => x.person.id === juno)).toMatchObject({ region });
    expect(ids(swapped.body.tags)).not.toContain(made.body.personId);
    expect((await lee.get(`/api/people/${juno}`)).body.person).toMatchObject({ parents: ['gus'], status: 'probable' });
    const log = await t.db.query<{ reason: string }>("SELECT reason FROM fh.change_log WHERE table_name = 'person' AND row_id = $1", [juno]);
    expect(log).toEqual([{ reason: 'Named in a picture by an administrator' }]);
  });

  it('a member\'s replace can name someone new; approval makes them and moves the box in one go', async () => {
    const { admin, bea } = await world();
    await admin.patch('/api/media/m-gus/tags/gus', { region });
    const asked = await bea.post('/api/media/m-gus/tags/gus/replace', { newPerson: { name: 'Olive Alder' } });
    expect(asked.status).toBe(202);
    expect(asked.body.pending[0]).toMatchObject({ op: 'replace', person: null, replaces: { id: 'gus' }, newPerson: { name: 'Olive Alder' } });
    expect((await admin.get('/api/admin/suggestions')).body.suggestions[0]).toMatchObject({ personId: 'gus', summary: 'Change the tag of Gus Alder to Olive Alder (not in the tree yet) in a picture' });
    // linking the person the box names now is no answer
    expect((await decide(admin, asked.body.suggestionId, { decision: 'approve', existingPersonId: 'gus' })).body.error).toBe('invalid_person');
    const ok = await decide(admin, asked.body.suggestionId, { decision: 'approve' });
    const id = ok.body.suggestion.proposed.outcome.personId;
    expect((await bea.get('/api/media/m-gus')).body.tags).toEqual([{ person: expect.objectContaining({ id }), region, label: null, order: null }]);
  });
});

describe('the email when a request is turned down', () => {
  it('a mailer that fails leaves the answer as it was', async () => {
    const failing: Mailer = {
      async send() {
        throw Object.assign(new Error('refused for bea@family.test'), { name: 'MessageRejected' });
      },
    };
    const { t, admin, bea } = await world({ extras: true, mailer: failing });
    const asked = await bea.post('/api/media/m-gus/tags', { personId: 'ned' });
    const no = await decide(admin, asked.body.suggestionId, { decision: 'reject', note: 'Not him, sorry.' });
    expect(no.status).toBe(200);
    expect(no.body.suggestion).toMatchObject({ status: 'rejected', note: 'Not him, sorry.' });
    expect(t.log.some((l) => JSON.stringify(l).includes('notice_failed'))).toBe(true);
    expect(JSON.stringify(t.log)).not.toContain('bea@family.test');
  });

  it('other suggestions are turned down as before: a note is optional and nobody is emailed', async () => {
    const { t, admin, lee } = await world();
    const s = await lee.post('/api/suggestions', { kind: 'correction', personId: 'lee', summary: 'My birth year', sources: [{ title: 'Certificate', citation: 'Held by Lee' }] });
    expect((await decide(admin, s.body.suggestion.id, { decision: 'reject' })).status).toBe(200);
    expect(declinedMail(t)).toEqual([]);
  });

  it('an administrator\'s assistant cannot turn down what a member asked: it waits, and nobody is told anything', async () => {
    const { t, admin, bea } = await world();
    await admin.patch('/api/media/m-gus/tags/gus', { region });
    const asked = await bea.post('/api/media/m-gus/tags/gus/replace', { personId: 'ned' });
    const { token } = (await admin.post('/api/me/tokens', { label: 'Agent', admin: true })).body;
    const helper = (await t.app.deps.bearerUser({ method: 'POST', path: '/mcp', query: {}, headers: { authorization: `Bearer ${token}` }, cookies: {}, body: null }))!;
    for (const decision of ['reject', 'approve']) await expect(t.app.deps.suggestions.decide(helper, asked.body.suggestionId, { decision, note: 'Written by a machine.' }, { via: 'mcp' })).rejects.toMatchObject({ status: 403, code: 'sent_by_others' });
    expect(declinedMail(t)).toEqual([]);
    expect((await t.app.deps.suggestions.get(asked.body.suggestionId))?.status).toBe('pending');
  });

  it('renders the reason as text, never as markup', () => {
    const out = renderTagDeclined({ siteTitle: 'The Alder Family', siteOrigin: 'https://family.example/' }, { mediaId: 'm 1', reason: 'Not <b>him</b> & not her', by: { role: 'admin', via: 'web' } });
    expect(out.subject).toBe('Your name suggestion for a photograph was not accepted · The Alder Family');
    expect(out.html).toContain('Not &lt;b&gt;him&lt;/b&gt; &amp; not her');
    expect(out.html).toContain('href="https://family.example/photos/m%201"');
    expect(out.text).toContain('https://family.example/photos/m%201');
  });
});
