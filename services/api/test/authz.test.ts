/**
 * Ways past an approval that a security review found, each closed: "My story" changing what the family
 * already sees, an approval publishing what was not on screen, a proposal writing over someone else's
 * record, and what a decided or a waiting change says to people it is not for.
 */
import { describe, expect, it } from 'vitest';
import type { Client } from './fixtures';
import { goodSources, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const self = [{ kind: 'self' }];
const doc = [{ kind: 'link', url: 'https://example.org/register-7', title: 'A register' }];
const change = (c: Client, person: string, op: Record<string, unknown>, extra: Record<string, unknown> = {}) => c.post(`/api/people/${person}/profile/changes`, { op, ...extra });
const fields = (f: Record<string, unknown>, was: Record<string, unknown>) => ({ op: 'fields', fields: f, was });

async function world(o: Parameters<typeof makeApp>[0] = {}) {
  const t = makeApp({ extras: true, ...o });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
const decide = (admin: Client, id: string, body: Record<string, unknown> = {}) => admin.post(`/api/admin/suggestions/${id}/decision`, { decision: 'approve', ...body });
describe('answering a change of one\'s own page', () => {
  it('leaves to an administrator what has come to change something they recorded since it was sent', async () => {
    const { t, admin, bea, lee } = await world();
    await t.db.execute("UPDATE fh.person SET birth_place = NULL WHERE id = 'bea'");
    await t.db.execute('UPDATE fh.tree_version SET version = version + 1 WHERE id = 1');
    const sent = await change(lee, 'bea', fields({ born: { p: 'Tarrow' } }, { born: { p: null } }), { sources: self });
    expect(sent.body.change.needs).toBe('subject');
    expect((await change(admin, 'bea', fields({ born: { p: 'York' } }, { born: { p: null } }), { sources: doc })).status).toBe(200);
    const answer = await bea.post(`/api/me/approvals/${sent.body.change.id}`, { decision: 'approve', acceptCurrent: true });
    expect([answer.status, answer.body.change]).toEqual([200, expect.objectContaining({ state: 'waiting', needs: 'admin', critical: true, agreed: [expect.objectContaining({ role: 'subject' })] })]);
    expect((await admin.get('/api/people/bea')).body.person.born.p).toBe('York');
    // the administrator looks at it as it is now, and may keep it
    expect((await decide(admin, sent.body.change.id)).body.error).toBe('changed_since');
    expect((await decide(admin, sent.body.change.id, { acceptCurrent: true })).status).toBe(200);
    expect((await admin.get('/api/people/bea')).body.person.born.p).toBe('Tarrow');
  });
});

describe('who hears what', () => {
  it("keeps an administrator's note to the sender and the administrators", async () => {
    const { t, admin, bea, lee } = await world();
    const note = 'Between us: ask her brother.';
    const report = (await bea.post('/api/actions/act-order-cert/report', { answers: ['x'], sources: goodSources })).body.suggestion.id;
    await decide(admin, report, { note });
    const wall = (await t.app.deps.tree.get()).wallById.keys().next().value as string;
    const recheck = (await bea.post(`/api/walls/${wall}/recheck`, { outcome: 'nothing', result: 'Still nothing.', sources: goodSources })).body.suggestion.id;
    await decide(admin, recheck, { note });
    // a change to lee's page, sent by bea
    const home = (await change(bea, 'lee', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self })).body.change.id;
    await decide(admin, home, { decision: 'reject', note });
    for (const path of ['/api/actions/act-order-cert', `/api/walls/${wall}`]) {
      const read = async (c: Client) => (await c.get(path)).body.reports as { note?: string }[];
      expect((await read(lee)).map((r) => r.note), path).toEqual([undefined]);
      for (const c of [bea, admin]) expect((await read(c)).map((r) => r.note), path).toEqual([note]);
    }
    const history = async (c: Client) => JSON.stringify((await c.get('/api/people/lee/profile/history')).body);
    expect(await history(lee)).toContain('Not kept by an administrator');
    expect(await history(lee)).not.toContain('Between us');
    expect(await history(admin)).toContain('Between us');
  });

  it("names the sender by the record, not by what they call their account", async () => {
    const { t, bea, lee } = await world();
    expect((await lee.patch('/api/me', { givenName: 'Mia', familyName: 'Voss' })).status).toBe(200);
    const sent = await change(lee, 'bea', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self });
    const mail = t.outbox.find((m) => /suggested a change/.test(m.subject))!;
    expect(`${mail.subject}\n${mail.text}`).toContain('Lee Alder');
    expect((await bea.post(`/api/me/approvals/${sent.body.change.id}`, { decision: 'approve' })).status).toBe(200);
    await change(lee, 'lee', { op: 'life-add', item: { type: 'home', place: 'Harwell' } }, { sources: self });
    await lee.post('/api/me/story/events', { kind: 'other', text: 'Took up rowing' });
    await lee.post('/api/actions/act-order-cert/take');
    const titles = (await bea.get('/api/sources?q=statement')).body.sources.map((s: any) => s.title);
    expect(titles).toEqual([expect.stringMatching(/^Family statement by Lee Alder, /)]);
    const kept = JSON.stringify([mail, (await t.db.query('SELECT author_name FROM fh.suggestion')), (await t.db.query('SELECT reason, after FROM fh.change_log')), (await bea.get('/api/actions')).body]);
    expect(kept).not.toContain('Voss');
  });
});

describe('long texts', () => {
  it('are measured before anything is looked for in them', async () => {
    const { bea } = await world();
    const quick = async (run: () => Promise<{ status: number; body: { error?: string } }>, error: string) => {
      const at = performance.now();
      const r = await run();
      expect([r.status, r.body.error]).toEqual([400, error]);
      expect(performance.now() - at).toBeLessThan(1500);
    };
    const marks = '[^'.repeat(61_000);
    await quick(() => bea.post('/api/stories', { title: 'x', summary: 'abc', sources: goodSources, markdown: marks }), 'invalid_story');
    await quick(() => change(bea, 'bea', fields({ narrative: 'Hello.' }, { narrative: marks }), { sources: doc }), 'invalid_change');
    // and what the page showed is held to a size whatever it is of
    await quick(() => change(bea, 'bea', fields({ sex: 'F' }, { sex: 'U', more: new Array(30_000).fill('abc') })), 'invalid_change');
    await quick(() => change(bea, 'bea', { op: 'paragraph-edit', index: 0, text: 'Hello.', was: marks }, { sources: doc }), 'invalid_change');
  });
});
