/* npx tsx --test web/src/setup-join.test.ts   (somebody who is not in the tree adds themselves through a relative: the
   screens in their order, "not listed", somebody of the same name, the note for the administrators; and what the
   administrator sees and presses)

   As setup-waiting.test.ts: the app's own pages in the small page of test-dom.ts, and a server of a few answers (the API's
   own side is services/api/test/joining.test.ts). Everybody is invented. */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { page } from './test-dom.ts';

type Json = Record<string, unknown>;
type Answer = unknown[] | Json | { status: number; body: Json };
interface App {
  st: Json & { user: Json; meta: Json; P: Json };
  A: Record<string, unknown>;
  u: { pill(p: Json): string; chip(p: Json): string };
  v: { setup(n: number): void; adminIdentity(n: number): void };
}
const asked: { call: string; body: Json | null }[] = [];
let server: Record<string, Answer | ((body: Json) => Answer)> = {};
page.open({ mode: 'api', title: 'The Linden family history' });
Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: async (url: string, init: { method?: string; body?: string } = {}) => {
  const call = (init.method || 'GET') + ' ' + new URL(url, 'http://localhost').pathname, body = init.body ? JSON.parse(init.body) as Json : null;
  asked.push({ call, body });
  const found = server[call], a = typeof found === 'function' ? found(body || {}) : found ?? {};
  const [status, answer] = 'status' in a && typeof a.status === 'number' ? [a.status, a.body] : [200, a];
  return new Response(JSON.stringify(answer), { status: status as number, headers: { 'content-type': 'application/json' } });
} });
/* (by names the compiler does not follow: the app's own types are checked by web/tsconfig.json, with all its modules) */
const load = (file: string): Promise<App> => import(file) as Promise<App>;
const { st, A, u, v } = await load('./core.ts');
for (const file of ['./setup.ts', './story.ts', './admin-accounts.ts']) await load(file);
Object.assign(A, { current: () => true, gated: () => st.user.settled === false, drawHeader: () => undefined, reloadIndex: () => Promise.resolve(), route: () => undefined, need: () => Promise.resolve(), settle: () => Promise.resolve() });

const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((r) => { setTimeout(r, 0); }); };
const press = async (label: string): Promise<void> => { page.button(label).click(); await settle(); };
const posts = (path: string): (Json | null)[] => asked.filter((x) => x.call === 'POST ' + path).map((x) => x.body);
const at = (): string => page.text(page.el('main'));
const heading = (): string => page.text(page.el('su-h'));
const fill = (id: string, value: string): void => { page.el(id).value = value; };

const STEPS = ['confirm-identity', 'details', 'research', 'picture', 'life'].map((id, i) => ({ id, status: i ? 'todo' : 'current' }));
const FIND = { state: 'confirm-identity', settled: false, selfContributions: 'approve-first', steps: STEPS, identity: { mode: 'find', mayJoin: true } };
const IN = { ...FIND, state: 'details', settled: true, identity: { mode: 'settled' } };
const SEARCH = '/api/setup/relative/search', CHOOSE = '/api/setup/relative/choose', JOIN = '/api/setup/relative/join';
const person = (name: string, birthYear: number | null = null, deathYear: number | null = null, parents: string[] = []): Json => ({ name, birthYear, deathYear, died: deathYear !== null, parents });
const finds = (...list: Json[]): void => { server['POST ' + SEARCH] = { candidates: list.map((x, i) => ({ ref: 'kin-' + i, ...x })), more: false, attemptsLeft: 5 }; };
const chooses = (relation: string, relative: Json, more: Json = {}): void => { server['POST ' + CHOOSE] = { choice: 'c-1', relation, relative, parents: [], sides: [], ...more }; };

beforeEach(() => {
  asked.length = 0;
  page.el('dlg-ok').textContent = '';
  st.user = { sub: 'u1', email: 'rowan@family.test', givenName: 'Rowan', familyName: 'Linden', birthSurname: '', personId: null, linkStatus: 'none', isAdmin: false, unlinked: true, settled: false, setup: 'confirm-identity' };
  A.settle = () => { st.user = { ...st.user, personId: 'rowan-linden', linkStatus: 'pending', settled: true, unlinked: undefined }; return Promise.resolve(); };
  server = { 'GET /api/me/story': { personId: 'rowan-linden', events: [], pictures: [], contribution: null, mode: 'approve-first' }, 'GET /api/admin/names': { people: [], pictures: [], branches: [] }, 'GET /api/setup': FIND, 'POST /api/setup/identity/search': { candidates: [], attemptsLeft: 5 }, ['POST ' + JOIN]: IN };
});

/** Looked for themselves, and nobody matches: the way in. */
async function notFound(): Promise<void> {
  v.setup(1); await settle();
  fill('su-name', 'Rowan Linden'); fill('su-born', '1999');
  await press('Look for me');
  assert.match(at(), /Nobody matches/);
  await press('Add me to the tree');
  assert.equal(heading(), 'Who in the family are you related to?');
}
async function relative(pick: string, name: string): Promise<void> {
  await press(pick);
  fill('su-k-name', name);
  await press('Look for them');
}

test('a child of somebody: what they are, who that is, a card, themselves; and they are in', async () => {
  finds(person('Val Linden', 1970, null, ['Gus Linden', 'Ivy Voss']));
  chooses('parent', person('Val Linden', 1970));
  await notFound();
  for (const words of ['My mother or father', 'My husband, wife or partner', 'My grandmother or grandfather', 'My uncle or aunt', 'I do not know who to pick']) page.button(words);
  await press('My mother or father');
  assert.equal(heading(), 'Who is your mother or father?');
  await press('Look for them');
  assert.match(page.text(page.el('su-k-name-err')), /Enter their full name/);
  fill('su-k-name', 'Val');
  await press('Look for them');
  assert.match(page.text(page.el('su-k-name-err')), /a first name and a surname/);
  assert.deepEqual(posts(SEARCH), []);
  fill('su-k-name', 'Val Linden');
  await press('Look for them');
  assert.deepEqual(posts(SEARCH), [{ relation: 'parent', name: 'Val Linden' }]);
  assert.match(at(), /Is this them\?\s+Val Linden\s+Born\s+1970\s+Parents\s+Gus Linden and Ivy Voss/);
  await press('This is my mother or father');
  assert.deepEqual(posts(CHOOSE), [{ ref: 'kin-0' }]);
  assert.equal(heading(), 'And who are you?');
  assert.match(at(), /You are added as a child of Val Linden/);
  assert.match(at(), /with a note that an administrator has not confirmed it yet/);
  /* what they had typed is there already */
  assert.equal(page.el('su-j-name').value, 'Rowan Linden');
  assert.equal(page.el('su-j-born').value, '1999');
  fill('su-j-sex', 'F');
  await press('Add me to the family tree');
  assert.deepEqual(posts(JOIN), [{ choice: 'c-1', name: 'Rowan Linden', born: '1999', sex: 'F' }]);
  assert.match(at(), /Tell the family about yourself/);
  assert.match(at(), /You are in: the family record is open to you/);
});

test('a husband, wife or partner: no question about a parent', async () => {
  finds(person('Kit Voss', 1998));
  chooses('spouse', person('Kit Voss', 1998));
  await notFound();
  await relative('My husband, wife or partner', 'Kit Voss');
  await press('This is my husband, wife or partner');
  assert.match(at(), /You are added as the husband, wife or partner of Kit Voss/);
  await press('Add me to the family tree');
  assert.equal(posts(JOIN).length, 1);
});

test('a grandparent: which of their children, or one who is not listed', async () => {
  finds(person('Gus Linden', 1940, 2010));
  chooses('grandparent', person('Gus Linden', 1940, 2010), { parents: [{ ref: 'p-0', name: 'Val Linden', birthYear: 1970, deathYear: null, of: 'Gus Linden' }] });
  await notFound();
  await relative('My grandmother or grandfather', 'Gus Linden');
  assert.match(at(), /Died\s+2010/);
  await press('This is my grandmother or grandfather');
  assert.equal(heading(), 'Which of these is your mother or father?');
  assert.match(at(), /Val Linden\s*born 1970/);
  await press('Val Linden');
  assert.match(at(), /as a child of Val Linden, and a grandchild of Gus Linden/);
  await press('Back');
  await press('My parent is not listed');
  assert.equal(heading(), 'What is the name of your mother or father?');
  assert.throws(() => page.el('su-p-side'));
  await press('Next');
  assert.match(page.text(page.el('su-p-name-err')), /Enter their full name/);
  fill('su-p-name', 'Ned Linden'); fill('su-p-sex', 'M'); fill('su-p-living', 'yes');
  await press('Next');
  assert.match(at(), /as a child of Ned Linden, who is added too, and a grandchild of Gus Linden/);
  await press('Add me to the family tree');
  assert.deepEqual(posts(JOIN).at(-1)?.parent, { name: 'Ned Linden', sex: 'M', living: true });
});

test('an aunt by marriage: the brothers and sisters of both; not listed: whose, and what happens if nobody can tell', async () => {
  finds(person('Bea Linden', 1950));
  chooses('uncle-aunt', person('Bea Linden', 1950), { parents: [{ ref: 'p-0', name: 'Sam Linden', birthYear: null, deathYear: null, of: 'Hal Linden' }], sides: [{ ref: 's-0', name: 'Bea Linden' }, { ref: 's-1', name: 'Hal Linden' }] });
  await notFound();
  await relative('My uncle or aunt', 'Bea Linden');
  await press('This is my uncle or aunt');
  assert.match(at(), /the brothers and sisters of Bea Linden, and of Hal Linden/);
  assert.match(at(), /Sam Linden\s*brother or sister of Hal Linden/);
  await press('My parent is not listed');
  fill('su-p-name', 'Ned Linden');
  await press('Next');
  assert.match(page.text(page.el('su-p-side-err')), /whose brother or sister/);
  fill('su-p-side', 's-1');
  await press('Next');
  assert.match(at(), /If we cannot tell where Ned Linden belongs in the tree, an administrator puts you in the right place/);
  await press('Add me to the family tree');
  assert.deepEqual(posts(JOIN).at(-1)?.parent, { name: 'Ned Linden', side: 's-1' });
});

test('with nobody listed, the name of the parent is asked at once', async () => {
  finds(person('Tom Thorne', 1950));
  chooses('uncle-aunt', person('Tom Thorne', 1950), { sides: [{ ref: 's-0', name: 'Tom Thorne' }] });
  await notFound();
  await relative('My uncle or aunt', 'Tom Thorne');
  await press('This is my uncle or aunt');
  assert.equal(heading(), 'What is the name of your mother or father?');
});

test('somebody of that name is there: "this is me" is the claim, "someone else" goes on', async () => {
  finds(person('Val Linden', 1970)); chooses('parent', person('Val Linden', 1970));
  server['POST ' + JOIN] = (body) => (body.allowDuplicate ? IN : { status: 409, body: { error: 'namesake_exists', message: 'x', candidates: [{ ref: 'me-0', name: 'Rowan Linden', birthYear: 1998, parents: ['Val Linden'] }] } });
  server['POST /api/setup/identity/claim'] = { status: 409, body: { error: 'person_taken', message: 'x' } };
  await notFound();
  await relative('My mother or father', 'Val Linden');
  await press('This is my mother or father');
  await press('Add me to the family tree');
  assert.equal(heading(), 'Is one of these you?');
  assert.match(at(), /Rowan Linden\s+Born\s+1998\s+Parents\s+Val Linden/);
  await press('This is me');
  await press('Yes, this is me');
  assert.deepEqual(posts('/api/setup/identity/claim'), [{ ref: 'me-0' }]);
  assert.match(at(), /already linked to an account/);
  await press('No, I am someone else');
  assert.equal(posts(JOIN).at(-1)?.allowDuplicate, true);
  assert.match(at(), /Tell the family about yourself/);
});

test('what goes wrong is said where it can be put right, and nothing typed is lost', async () => {
  finds(person('Val Linden', 1970)); chooses('parent', person('Val Linden', 1970));
  await notFound();
  await relative('My mother or father', 'Val Linden');
  await press('This is my mother or father');
  server['POST ' + JOIN] = { status: 400, body: { error: 'impossible_years', message: 'Val Linden was born in 1970, so they cannot be the mother or father of somebody born in 1975.' } };
  fill('su-j-name', 'Rowan Voss');
  await press('Add me to the family tree');
  assert.match(page.text(page.el('su-j-born-err')), /cannot be the mother or father/);
  assert.equal(page.el('su-j-name').value, 'Rowan Voss');
  server['POST ' + JOIN] = { status: 400, body: { error: 'invalid_choice', message: 'x' } };
  await press('Add me to the family tree');
  assert.equal(heading(), 'Who is your mother or father?');
  assert.match(at(), /That choice has run out/);
  assert.equal(page.el('su-k-name').value, 'Val Linden');
  /* the last search of the day: the administrators are the way on */
  server['POST ' + SEARCH] = { status: 429, body: { error: 'too_many_attempts', message: 'x' } };
  await press('Look for them');
  assert.match(at(), /That is enough searches for today\. Tell the administrators how you are related/);
});

test('they can name nobody: the note for the administrators, from every page, and the way back', async () => {
  finds();
  await notFound();
  await press('I do not know who to pick');
  assert.equal(heading(), 'Tell the administrators who you are');
  assert.equal(page.el('su-r-name').value, 'Rowan Linden');
  await press('Back to the search');
  await press('Look for me');
  await press('Add me to the tree');
  await relative('My uncle or aunt', 'Tom Thorne');
  assert.match(at(), /Nobody of that name/);
  await press('I cannot find anybody');
  assert.equal(heading(), 'Tell the administrators who you are');
});

test('whoever waits already is offered it too; whoever was said no to is told kindly, and is not', async () => {
  const request = { id: 'r2', status: 'pending', kind: 'request', note: '', created: '2026-12-01T10:00:00Z', decidedAt: null, details: { name: 'Rowan Linden', birthSurname: '', born: '', parents: '', spouse: '', relation: 'A cousin' } };
  server['GET /api/setup'] = { ...FIND, state: 'done', identity: { mode: 'waiting', request, added: { homes: 0, events: 0, pictures: 0 }, mayJoin: true } };
  v.setup(1); await settle();
  await press('Add yourself through them');
  assert.equal(heading(), 'Who in the family are you related to?');
  assert.throws(() => page.button('Skip for now'));
  await press('Back');
  assert.match(at(), /An administrator has to add you to the tree first/);
  const notThem = { name: 'Rowan Linden', note: '', added: { relation: 'grandparent', relative: 'Gus Linden' } };
  server['GET /api/setup'] = { ...FIND, state: 'done', identity: { mode: 'waiting', request: { ...request, details: { ...request.details, relation: '', notThem } }, added: { homes: 1, events: 0, pictures: 0 } } };
  v.setup(1); await settle();
  assert.match(at(), /could not place you in the family tree as a grandchild of Gus Linden\. So the entry you had made for yourself has been taken off the tree again/);
  assert.match(at(), /Nothing is lost/);
  assert.throws(() => page.button('Add yourself through them'));
});

test('the mark: on the pill in place of the grade, and under the name on a chip', () => {
  assert.match(u.pill({ id: 'x', status: 'probable', unconfirmed: 'self' }), /Added themselves · not yet confirmed/);
  assert.match(u.pill({ id: 'x', status: 'probable', unconfirmed: 'named' }), /Named by a new member · not yet confirmed/);
  st.user = { ...st.user, personId: 'x' };
  assert.match(u.pill({ id: 'x', status: 'probable', unconfirmed: 'self' }), /You added yourself · not yet confirmed/);
  assert.match(u.pill({ id: 'x', status: 'probable' }), />Probable</);
  assert.match(u.chip({ id: 'x', name: 'Rowan Linden', unconfirmed: 'self' }), /Not yet confirmed/);
  assert.doesNotMatch(u.chip({ id: 'x', name: 'Rowan Linden' }), /confirmed/);
});

/* ---------- the administrator's side ---------- */
const LINK = '/api/admin/users/u1/link';
const ADDED = { sub: 'u1', email: 'rowan@family.test', name: 'Rowan Linden', personId: 'rowan-linden', personName: 'Rowan Linden', since: '2026-12-01T10:00:00Z', birthYear: 1999, parents: ['Ned Linden'], added: { homes: 1, events: 0, pictures: 0, onPage: 0, waiting: 1 }, details: { name: 'Rowan Linden', birthSurname: '', born: '1999', parents: '' }, candidates: [], namesakes: [],
  join: { relation: 'grandparent', sex: 'F', placed: true, relative: { personId: 'gus', name: 'Gus Linden' }, parent: { personId: 'ned', name: 'Ned Linden', made: true }, siblingOf: null } };
async function identity(...links: Json[]): Promise<void> {
  st.user = { ...st.user, sub: 'admin', isAdmin: true, settled: true, personId: 'mia' };
  server['GET /api/admin/identity'] = { selfConfirmed: links, requests: [], total: 0, more: null };
  v.adminIdentity(1); await settle();
}

test('the line says as what, through whom, and who else has the name; each relation in its words', async () => {
  await identity(ADDED);
  assert.match(at(), /Rowan Linden \(rowan@family\.test\) added themselves as a granddaughter of Gus Linden through Ned Linden \(added with them\)/);
  assert.match(at(), /Has added 1 home\. 1 waiting under Contributions\./);
  const join = ADDED.join;
  for (const [change, words] of [
    [{ relation: 'parent', parent: null }, /as the daughter of Gus Linden/], [{ relation: 'spouse', parent: null }, /as married to, or the partner of, Gus Linden/], [{ relation: 'uncle-aunt', sex: null }, /as a niece or nephew of Gus Linden through Ned Linden/],
    [{ relation: 'uncle-aunt', sex: 'M', placed: false, parent: { personId: null, name: 'Ned Linden', made: false } }, /as a nephew of Gus Linden: not placed.*is tied to nobody yet\. Their mother or father, they say, is Ned Linden, a brother or sister of Gus Linden\. Add the connection on their page/s],
  ] as const) {
    await identity({ ...ADDED, join: { ...join, ...change } });
    assert.match(at(), words);
  }
  await identity({ ...ADDED, namesakes: [{ personId: 'r-2', name: 'Rowan Linden', born: 1950, died: 2001, living: false, minor: false, parents: [], hasAccount: false, match: 'name' }] });
  assert.match(at(), /There is another of that name in the tree: Rowan Linden \(born 1950, died 2001\)/);
});

test('yes in one tap; "Not them" says what goes, and what stays', async () => {
  await identity(ADDED);
  server['POST ' + LINK] = { ok: true, personId: 'rowan-linden', linkStatus: 'confirmed' };
  await press('Yes, that is them');
  assert.deepEqual(posts(LINK), [{ confirm: true, personId: 'rowan-linden' }]);
  assert.match(at(), /Rowan Linden is confirmed, and is in the tree like everybody else/);
  await identity(ADDED);
  server['POST ' + LINK] = { ok: true, personId: null, linkStatus: 'none', left: { personId: 'rowan-linden', onPage: 0, changes: 0, gone: { parent: { name: 'Ned Linden', stays: true } } } };
  await press('Not them');
  assert.match(page.text(page.el('dlg')), /Take Rowan Linden off the tree again\?.*the entry they added is removed, with Ned Linden, the parent they named/s);
  page.el('dlg-ok').click(); await settle();
  assert.deepEqual(posts(LINK).at(-1), { unlink: true, personId: 'rowan-linden', unconfirmed: true });
  assert.match(at(), /The entry they had added is out of the tree again\. Ned Linden, the parent they had named, stays/);
});

test('"They are someone else" is somebody who is in the tree: there is nobody to add', async () => {
  await identity({ ...ADDED, candidates: [{ personId: 'val', name: 'Val Linden', born: 1999, died: null, living: true, minor: false, parents: [], hasAccount: false, match: 'name-and-year' }] });
  await press('They are someone else');
  assert.match(at(), /the entry they made for themselves is taken off the tree/);
  assert.throws(() => page.button('None of these: add as a new person'));
  server['POST ' + LINK] = { ok: true, personId: 'val', linkStatus: 'confirmed', left: { personId: 'rowan-linden', onPage: 0, changes: 0, gone: { parent: { name: 'Ned Linden', stays: false } } } };
  await press('Link to this person');
  assert.deepEqual(posts(LINK), [{ set: 'val', from: 'rowan-linden', unconfirmed: true }]);
  assert.match(at(), /out of the tree again, and so is Ned Linden/);
});
