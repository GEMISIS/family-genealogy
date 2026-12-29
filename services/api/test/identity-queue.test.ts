/**
 * Requests to be added to the tree, and claims that wait: one per account at a time however many are sent at once,
 * a few a day, and a queue for the administrators that a flood of them does not slow down.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createGroupInvite } from '../src/core/invites';
import type { Snapshot } from '../src/core/snapshot';
import type { LikelyPerson } from '../src/core/setup';
import { IDENTITY_PAGE, IDENTITY_REQUESTS_PER_DAY, likelyPeople, nameScore, strictName } from '../src/core/setup';
import { yearIn } from '../src/db/records';
import type { TestApp } from './fixtures';
import { Client, makeApp, signInAdmin, signUpRelative } from './fixtures';

async function stranger(t: TestApp, email = 'cous@family.test'): Promise<Client> {
  const g = await createGroupInvite(t.db, { label: 'Alder cousins', expiresDays: 30, maxUses: 10 }, 'admin-1', t.now());
  return signUpRelative(t, g.code, email, 'Cous', 'In', { confirmIdentity: false });
}
const ask = (c: Client, i: number | string = 1) => c.post('/api/setup/identity/request', { name: `Hal Thorne ${i}`, relation: 'A cousin.' });
const pending = async (t: TestApp) => (await t.db.query("SELECT id FROM fh.identity_request WHERE status = 'pending'")).length;

describe('one request at a time, a few a day', () => {
  it('two hundred at once leave one', async () => {
    const t = makeApp();
    const c = await stranger(t);
    const all = await Promise.all(Array.from({ length: 200 }, (_, i) => ask(c, i)));
    expect(all.filter((r) => r.status === 200)).toHaveLength(1);
    expect(new Set(all.filter((r) => r.status !== 200).map((r) => r.body.error))).toEqual(new Set(['already_requested']));
    expect(await pending(t)).toBe(1);
    const admin = await signInAdmin(t);
    expect((await admin.get('/api/admin/notices')).body.notices).toHaveLength(1);
  });

  it('claims sent at once, with a request among them, end in one: the account is linked, and nothing waits', async () => {
    const t = makeApp();
    const c = await stranger(t);
    // (each search replaces the handles of the one before, and each handle works once: they are put back for every claim)
    const take = t.kv.take.bind(t.kv);
    t.kv.take = async <T,>(pk: string, sk: string) => (pk.startsWith('IDFIND#') ? ({ pk, sk, refs: { mine: 'bea' } } as T) : take(pk, sk)) as never;
    const all = await Promise.all([...Array.from({ length: 30 }, () => c.post('/api/setup/identity/claim', { ref: 'mine' })), ask(c)]);
    expect(all.slice(0, 30).filter((r) => r.status === 200)).toHaveLength(1);
    expect(await pending(t)).toBe(0);
    expect(await t.db.query("SELECT person_id, link_state FROM fh.account WHERE email = 'cous@family.test'")).toEqual([{ person_id: 'bea', link_state: 'self-confirmed' }]);
    expect(await t.db.query("SELECT 1 FROM fh.person WHERE id LIKE 'waiting%'")).toEqual([]);
  });

  it('after a decision another may be sent, a few times a day', async () => {
    const t = makeApp();
    const [admin, c] = [await signInAdmin(t), await stranger(t)];
    const answers: number[] = [];
    for (let i = 0; i < IDENTITY_REQUESTS_PER_DAY + 2; i++) {
      answers.push((await ask(c, i)).status);
      for (const r of (await admin.get('/api/admin/identity')).body.requests) await admin.post(`/api/admin/identity/requests/${r.id}/decision`, { decision: 'decline' });
    }
    expect(answers).toEqual([...Array(IDENTITY_REQUESTS_PER_DAY).fill(200), 429, 429]);
    t.advance(86400_000);
    expect((await c.post('/api/auth/refresh')).status).toBe(200);
    expect((await ask(c)).status).toBe(200);
  });
});

describe('the administrators\' queue', () => {
  it('comes a page at a time, oldest first, with how many there are', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const n = IDENTITY_PAGE + 7;
    for (let i = 0; i < n; i++) {
      const id = String(i).padStart(4, '0');
      await t.db.execute("INSERT INTO fh.account (id, email, role, status, setup_state, created_at, updated_at) VALUES ($1, $2, 'member', 'unlinked', 'confirm-identity', now(), now())", [`acc${id}`, `a${id}@family.test`]);
      await t.db.execute("INSERT INTO fh.identity_request (id, account_id, status, details, created_at, updated_at) VALUES ($1, $2, 'pending', $3, now(), now())", [`req${id}`, `acc${id}`, { name: 'Bea Alder', born: '1975' }]);
    }
    const first = (await admin.get('/api/admin/identity')).body;
    expect([first.requests.length, first.total, first.more]).toEqual([IDENTITY_PAGE, n, `req${String(IDENTITY_PAGE - 1).padStart(4, '0')}`]);
    expect(first.requests[0].candidates[0]).toMatchObject({ personId: 'bea', match: 'name-and-year' });
    const second = (await admin.get(`/api/admin/identity?after=${first.more}`)).body;
    expect([second.requests.length, second.total, second.more]).toEqual([7, n, null]);
    expect(new Set([...first.requests, ...second.requests].map((r: { id: string }) => r.id)).size).toBe(n);
    expect((await admin.get('/api/admin/identity?after=%27x')).status).toBe(400);
  });

  /** Everyone looked at, as it was done before: what the shorter way has to agree with. */
  function byLookingAtEveryone(snap: Snapshot, typed: { name: string; birthSurname?: string; born?: string }): string[] {
    const year = yearIn(typed.born ?? '');
    const whole = (s: string) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, ' ').trim();
    return snap.index.people
      .map((p, i) => {
        const theirs = yearIn(p.born?.d), score = nameScore(typed, p), strict = strictName(typed, p);
        const tier = year !== null && theirs === year && score ? 0 : strict && (theirs === null || year === null) ? 1 : strict ? 2 : -1;
        return { i, id: p.id, tier, score, same: [p.name, ...(p.aka ?? [])].some((n) => whole(n) === whole(typed.name)) };
      })
      .filter((x) => x.tier >= 0)
      .sort((a, b) => a.tier - b.tier || Number(b.same) - Number(a.same) || b.score - a.score || a.i - b.i)
      .slice(0, 10)
      .map((x) => x.id);
  }

  it('finds the same entries as looking at everyone does: names, slips of the pen, other names, short forms', async () => {
    const people = JSON.parse(readFileSync(new URL('../../../sample/site/data/people.json', import.meta.url), 'utf8')) as { name: string; aka?: string[]; born?: { d?: string } }[];
    const t = makeApp({ raw: { ...(await import('./fixtures')).fixtureRaw() } });
    const snaps = [await t.app.deps.tree.get(), { index: { people: people.map((p, i) => ({ id: `s${i}`, ...p })), parents: people.map(() => []) } } as unknown as Snapshot];
    let found = 0;
    for (const snap of snaps) {
      for (const p of snap.index.people) {
        for (const name of [p.name, ...(p.aka ?? [])]) {
          const w = name.split(' '), last = w[w.length - 1];
          const slips = [name, `${w[0]} ${last}`, `${w[0].slice(0, -1)} ${last}`, `${w[0]}x ${last}`, `${w[0].slice(0, 3)} ${last}`, `${w[0]} ${last.slice(1)}`, `Jr ${w[0]} ${last}`, `${last} ${w[0]}`];
          for (const typed of slips) {
            for (const born of ['', p.born?.d ?? '1950', '1701']) {
              const got = likelyPeople(snap, { name: typed, born }, new Set()).map((x: LikelyPerson) => x.personId);
              expect(got, `${typed} ${born}`).toEqual(byLookingAtEveryone(snap, { name: typed, born }));
              found += got.length;
            }
          }
        }
      }
    }
    expect(found).toBeGreaterThan(200);
  });

  it('reads the names of everyone once for a version of the record, not once for every request', () => {
    let reads = 0;
    const first = ['Rowan', 'Linden', 'Voss', 'Sedge', 'Thorne', 'Alder', 'Bea', 'Ivy', 'Sam', 'Mia'];
    const people = Array.from({ length: 5000 }, (_, i) => ({ id: `p${i}`, get name() { reads++; return `${first[i % 10]}${String.fromCharCode(97 + (i % 23))} Name${String.fromCharCode(97 + (i % 19))}ton`; } }));
    const snap = { index: { people, parents: people.map(() => []) } } as unknown as Snapshot;
    likelyPeople(snap, { name: 'Nobody Atall' }, new Set());
    reads = 0;
    for (let i = 0; i < 100; i++) likelyPeople(snap, { name: 'Quentin Nowhere' }, new Set());
    expect(reads).toBe(0);
    likelyPeople(snap, { name: 'Beaa Nameaton' }, new Set());
    expect(reads).toBeLessThan(5000);
  });
});
