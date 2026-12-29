/**
 * No request of a member's can keep the server busy with one text: every route that takes something from a member or a
 * visitor, taken from the table of routes itself, is sent texts made to be slow to read, as long as a body may be. A new
 * route that is written to has to say here what it reads (`BODIES`); what a page asks with (`?q=`) is found in the code.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIELDS, ITEM_KEYS, OPS } from '../src/mcp/update';
import { FACTS, PROPOSABLE_FACTS } from '../src/db/facts';
import { MAX_BODY_BYTES, MAX_LONG_BODY_BYTES } from '../src/http';
import { routes } from '../src/router';
import { createGroupInvite } from '../src/core/invites';
import { Client, PASSWORD, fixtureRaw, goodSources, inviteFor, makeApp, signIn, signUpRelative } from './fixtures';
import { best, bound } from './quick';
import { slowTexts } from './slow';

/* eslint-disable @typescript-eslint/no-explicit-any */
const LIMIT_MS = 1500;
/** Stands where the slow text goes. One body is sent for every place it stands in. */
const T = '§';
const src = [{ kind: 'link', title: 'A page', url: 'https://example.org/a' }];
const each = (base: Record<string, unknown>, keys: readonly string[]) => keys.map((k) => ({ ...base, [k]: T }));
const change = (op: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ op, sources: src, ...more });
const evidence = { op: 'fields', fields: { evidence: 'Read there.' } };
const sourced = (make: (sources: unknown[]) => Record<string, unknown>, kind?: string) => ['title', 'url', 'citation', 'quote', 'note'].map((k) => make([{ ...(kind ? { kind } : {}), title: 'A page', ...(k === 'citation' ? { kind: kind && 'citation' } : { url: 'https://example.org/a' }), [k]: T }]));
const suggestion = { personId: 'gus', kind: 'correction', field: 'born', proposed: '1851', summary: 'The register says 1851', details: 'Read there.', sources: goodSources };
const story = { title: 'The mill', markdown: 'They sold the mill.', summary: 'They sell the mill', sources: goodSources };

const BODIES: Record<string, unknown[]> = {
  'POST /api/auth/login': each({ email: 'gus@family.test', password: PASSWORD }, ['email', 'password']),
  'POST /api/auth/register': each({ email: 'new@family.test', password: PASSWORD, givenName: 'Lee', familyName: 'Alder', inviteCode: 'x' }, ['email', 'password', 'givenName', 'familyName', 'birthSurname', 'inviteCode']),
  'POST /api/auth/confirm': each({ email: 'gus@family.test', code: '123456' }, ['email', 'code']),
  'POST /api/auth/resend': each({}, ['email']),
  'POST /api/auth/forgot': each({}, ['email']),
  'POST /api/auth/reset': each({ email: 'gus@family.test', code: '123456', password: PASSWORD }, ['email', 'code', 'password']),
  'POST /api/auth/new-password': each({ password: PASSWORD }, ['password']),
  'POST /api/auth/invitation': each({}, ['code']),
  'POST /api/auth/join': each({ code: 'x', password: PASSWORD }, ['code', 'password']),
  'POST /api/auth/new-password-link': each({ link: 'x', password: PASSWORD }, ['link', 'password']),
  'POST /api/auth/app/setup': each({}, ['current']),
  'POST /api/auth/second-step': each({ choice: 'email' }, ['choice', 'current']),
  'POST /api/auth/address': each({ email: 'new@family.test', current: PASSWORD }, ['email', 'current']),
  'POST /api/auth/address/confirm': each({}, ['code']),
  'POST /api/auth/address-back': each({}, ['link']),
  'POST /api/auth/app/verify': each({}, ['code']),
  'POST /api/auth/password': each({ current: PASSWORD, password: PASSWORD }, ['current', 'password']),
  'POST /api/auth/mfa/code': each({}, ['code']),
  'POST /api/auth/mfa/email': each({}, ['email']),
  'POST /api/auth/mfa/setup/totp': each({}, ['code']),
  'POST /api/auth/mfa/setup/verify': each({}, ['code']),
  'PATCH /api/me': each({}, ['givenName', 'familyName', 'birthSurname']),
  'PUT /api/me/start': each({}, ['personId']),
  'POST /api/me/tokens': each({}, ['label']),
  'PATCH /api/me/tokens/:id': each({}, ['admin']),
  'PATCH /api/me/connections/:id': each({}, ['admin']),
  'POST /api/me/approvals/:id': each({ decision: 'decline' }, ['decision', 'note']),
  'POST /api/me/approvals/decisions': [{ decisions: each({ id: 'x', decision: 'decline' }, ['id', 'decision', 'note']).slice(0, 1) }, { decisions: [{ id: 'x', decision: 'decline', note: T }] }],
  'POST /api/me/story/events': each({ kind: 'work', title: 'Smith', date: '1990', place: 'Leeds', text: 'x' }, ['kind', 'title', 'date', 'end', 'place', 'text']),
  'PATCH /api/me/story/events/:id': each({}, ['kind', 'title', 'date', 'end', 'place', 'text']),
  'POST /api/me/story/pictures': each({ uploadId: 'x' }, ['uploadId', 'caption', 'date', 'place']),
  'PATCH /api/me/story/pictures/:id': each({}, ['caption', 'date', 'place']),
  'POST /api/setup/identity': each({}, ['confirm']),
  'POST /api/setup/identity/search': each({ name: 'Lee Alder', born: '1990' }, ['name', 'birthSurname', 'born', 'parentName']),
  'POST /api/setup/identity/claim': each({}, ['ref']),
  'POST /api/setup/relative/search': each({ relation: 'parent', name: 'Lee Alder' }, ['relation', 'name', 'born', 'parentName']),
  'POST /api/setup/relative/choose': each({}, ['ref']),
  'POST /api/setup/relative/join': each({ choice: 'swept', name: 'Rowan Linden', parent: { name: 'Ned Voss' } }, ['choice', 'name', 'born', 'birthSurname', 'sex']),
  'POST /api/setup/identity/request': each({ name: 'Lee Alder', relation: 'A cousin' }, ['name', 'birthSurname', 'born', 'parents', 'spouse', 'relation']),
  'POST /api/setup/step': each({ step: 'details', action: 'done' }, ['step', 'action']),
  'POST /api/setup/research': each({}, ['consent']),
  'POST /api/uploads': each({ name: 'a.jpg', type: 'image/jpeg', size: 10 }, ['name', 'type']),
  'POST /api/places/near': each({ lat: 40, lon: -80 }, ['lat', 'lon', 'year', 'limit']),
  'POST /api/shares': each({ kind: 'person', id: 'gus' }, ['kind', 'id', 'note', 'title']),
  'POST /api/media/:id/tags': each({ personId: 'gus' }, ['personId', 'label', 'reason', 'name', 'text']),
  'PATCH /api/media/:id/tags/:personId': each({}, ['label', 'reason', 'name', 'text']),
  'POST /api/media/:id/tags/:personId/replace': each({ with: 'gus' }, ['with', 'personId', 'label', 'reason']),
  'POST /api/suggestions': [
    ...each(suggestion, ['personId', 'kind', 'field', 'proposed', 'summary', 'details']),
    { ...suggestion, current: T },
    { ...suggestion, proposed: { d: T, p: 'Leeds' } },
    { ...suggestion, proposed: { d: '1851', p: T } },
    ...sourced((sources) => ({ ...suggestion, sources })),
    ...PROPOSABLE_FACTS.flatMap((type) => FACTS[type].cols.map((c) => ({ ...suggestion, kind: 'fact', fact: { type, person: 'gus', title: 'Smith', full: 'Una Voss', [c.f]: T } }))),
    ...['title', 'kind', 'from', 'to', 'depart', 'means', 'vessel', 'route', 'summary', 'evidence'].map((k) => ({ ...suggestion, kind: 'journey', journey: { title: 'To York', kind: 'migration', from: 'Leeds', to: 'York', people: [{ id: 'gus' }], [k]: T } })),
    { ...suggestion, kind: 'story', story: { ...story, markdown: T } },
    ...['pitch', 'why', 'opening'].map((k) => ({ kind: 'story-pitch', pitch: { pitch: 'They sell the mill and walk to the sea.', why: 'Nobody knows why they went that winter.', [k]: T } })),
  ],
  'POST /api/people': [
    ...each({ name: 'Una Voss', link: { personId: 'gus', relation: 'child' }, sources: src }, ['name', 'given', 'middle', 'surname', 'suffix', 'nickname', 'birthSurname', 'birthMiddle', 'born', 'died', 'sex', 'note']),
    ...sourced((sources) => ({ name: 'Una Voss', link: { personId: 'gus', relation: 'child' }, sources }), 'link'),
  ],
  'POST /api/people/:id/profile/changes': [
    ...FIELDS.flatMap((f) => (['born', 'died'].includes(f) ? [{ d: T }, { p: T }] : [T]).map((v) => change({ op: 'fields', fields: { [f]: v } }))),
    ...Object.entries(OPS).flatMap(([op, keys]) => each({ op, relation: 'partner', other: { personId: 'ada' } }, keys).map((o) => change(o))),
    ...Object.entries(ITEM_KEYS).flatMap(([type, keys]) => each({ type, title: 'Work', place: 'Leeds', kind: 'other' }, keys).map((item) => change({ op: 'life-add', item }))),
    ...['paragraph-add', 'paragraph-edit', 'summary'].map((op) => change({ op, text: T })),
    change({ op: 'name-add', name: { kind: 'married', full: T } }),
    ...['name', 'born', 'died'].map((k) => change({ op: 'connection-add', relation: 'child', other: { newPerson: { name: 'Una Voss', [k]: T } } })),
    change(evidence, { note: T }),
    change(evidence, { was: T }),
    ...sourced((sources) => change(evidence, { sources }), 'link'),
  ],
  'POST /api/stories': [...each(story, ['title', 'kicker', 'dek', 'markdown', 'summary', 'details']), ...sourced((sources) => ({ ...story, sources }))],
  'PUT /api/stories/:slug': each({ ...story, version: 'x' }, ['title', 'markdown', 'summary', 'version']),
  'POST /api/actions': [...each({ title: 'Read the register', question: 'Who was she?', kind: 'free-online-retry', value: 'high', steps: ['Read it'] }, ['title', 'question', 'kind', 'why', 'cost', 'time']), { title: 'Read the register', question: 'Who was she?', kind: 'free-online-retry', steps: [T] }],
  'POST /api/actions/:id/notes': each({}, ['text']),
  'POST /api/actions/:id/report': [{ answers: [T], sources: goodSources }, { answers: ['x'], details: T, sources: goodSources }],
  'POST /api/people/:id/searches': each({ where: 'Tarrow register', terms: 'Alder', result: 'nothing' }, ['where', 'url', 'terms', 'result', 'date', 'coverage', 'note']),
  'POST /api/walls/:id/recheck': each({ result: 'Nothing found', sources: goodSources }, ['result', 'outcome', 'details']),
};
/** Written to with nothing but the address. */
const NOTHING_SENT = ['POST /api/auth/logout', 'POST /api/auth/refresh', 'POST /api/actions/:id/take', 'POST /api/actions/:id/release', 'POST /api/me/sign-out-everywhere', 'POST /api/shares/:id/stop', 'POST /api/suggestions/:id/withdraw', 'POST /api/me/connections/:id'];
const PARAMS: Record<string, string> = { media: 'm-gus', id: 'lee', personId: 'gus', slug: 'the-alders', n: '1', token: 'x', name: 'x.jpg' };
const LONG = ['POST /api/people/:id/profile/changes', 'POST /api/stories', 'PUT /api/stories/:slug'];

const filled = (v: unknown, text: string): unknown => (v === T ? text : Array.isArray(v) ? v.map((x) => filled(x, text)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filled(x, text)])) : v);
const addressOf = (path: string): string => path.replace(/:(\w+)/g, (_, k: string) => (path.startsWith('/api/actions') ? 'act-retry-page' : path.startsWith('/api/walls') ? 'abe' : path.startsWith('/api/media') && k === 'id' ? PARAMS.media! : (PARAMS[k] ?? 'x')));

async function world() {
  const t = makeApp({ raw: fixtureRaw(), extras: true });
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  // someone who joined with a group link and has not said who they are yet: the setup's questions are for them
  const { code } = await createGroupInvite(t.db, { label: 'Cousins', expiresDays: 7, maxUses: 3 }, 'fixture-admin', t.now());
  const stranger = new Client(t.app);
  await stranger.post('/api/auth/register', { email: 'x@example.test', password: PASSWORD, givenName: 'Una', familyName: 'Voss', inviteCode: code });
  await stranger.post('/api/auth/confirm', { email: 'x@example.test', code: t.auth.lastCode('x@example.test'), password: PASSWORD });
  await signIn(t, stranger, 'x@example.test');
  const slow: string[] = [];
  const timed = async (what: string, run: () => Promise<{ status: number }>) => {
    const from = performance.now();
    const { status } = await run();
    // (one that took long is asked again, against how busy the machine is: something else may have had the processor)
    if (performance.now() - from > LIMIT_MS) {
      const limit = bound(LIMIT_MS);
      const ms = await best(limit, run);
      if (ms > limit) slow.push(`${what}: ${Math.round(ms)} ms`);
    }
    expect(status, what).toBeLessThan(500);
  };
  return { t, lee, stranger, slow, timed };
}

describe('what a member sends to the site', () => {
  it('every route that is written to is swept here', () => {
    const open = routes.filter((r) => r.access !== 'admin' && r.method !== 'GET' && r.method !== 'DELETE').map((r) => `${r.method} ${r.path}`);
    expect(open.filter((r) => !(r in BODIES) && !NOTHING_SENT.includes(r))).toEqual([]);
  });

  it('no text in what is written takes long to read', async () => {
    const { t, lee, stranger, slow, timed } = await world();
    const visitor = new Client(t.app);
    for (const [route, bodies] of Object.entries(BODIES)) {
      const [method, path] = route.split(' ') as [string, string];
      const who = path.startsWith('/api/auth/') ? visitor : /^\/api\/setup\/(identity|relative)/.test(path) ? stranger : lee;
      // as much as fits a body with the rest of it, and as much as the longer and the shorter fields may hold
      const whole = Math.floor((LONG.includes(route) ? MAX_LONG_BODY_BYTES : MAX_BODY_BYTES) * 0.9);
      for (const max of [whole, 5900, 590, 118]) {
        const texts = slowTexts(max);
        for (const [i, body] of bodies.entries()) {
          // many places are read by the same code: each is sent every eighth text, and all of them every text
          for (const [n, text] of texts.entries()) {
            if (max > 500 && (n + i) % (bodies.length > 8 ? 8 : 3)) continue;
            const cut = Buffer.byteLength(JSON.stringify(text)) > whole ? text.slice(0, Math.floor(whole / 6)) : text;
            await timed(`${route} [${i}] ${max} ${JSON.stringify(text.slice(0, 10))}`, () => who.send(method, addressOf(path), filled(body, cut)));
          }
        }
      }
    }
    expect(slow).toEqual([]);
  }, 600_000);

  it('no text in what is asked for takes long to read', async () => {
    const { lee, slow, timed } = await world();
    const dir = new URL('../src/routes/', import.meta.url);
    const keys = [...new Set(readdirSync(dir).flatMap((f) => [...readFileSync(new URL(f, dir), 'utf8').matchAll(/(?:query|\bq)\.(\w+)/g)].map((m) => m[1]!)))].filter((k) => !['length', 'trim', 'execute'].includes(k));
    expect(keys).toContain('q');
    const texts = slowTexts(6000).filter((_x, i) => i % 2 === 0);
    for (const r of routes) {
      if (r.access === 'admin' || r.method !== 'GET') continue;
      // (of the names of the query one at a time, those the file of the route reads would do: all of them cost little)
      for (const [i, k] of keys.entries()) {
        const query = { ...(r.path.endsWith('/namesakes') ? { name: 'Gus Alder' } : {}), ...(r.path.endsWith('/relationship') ? { a: 'gus', b: 'ada' } : {}), [k]: texts[(i * 7) % texts.length]! };
        await timed(`${r.path}?${k}`, () => lee.get(`${addressOf(r.path)}?${new URLSearchParams(query)}`));
      }
      if (/search|pictures|namesakes|known|journeys$|sources$|walls$|people$/.test(r.path)) {
        for (const k of ['q', 'name', 'ids', 'place']) for (const text of texts) await timed(`${r.path}?${k} ${JSON.stringify(text.slice(0, 10))}`, () => lee.get(`${addressOf(r.path)}?${new URLSearchParams({ [k]: text })}`));
      }
      if (r.path.includes(':')) for (const text of texts.slice(0, 8)) await timed(`${r.path} ${JSON.stringify(text.slice(0, 10))}`, () => lee.get(r.path.replace(/:\w+/g, encodeURIComponent(text))));
    }
    expect(slow).toEqual([]);
  }, 600_000);
});
