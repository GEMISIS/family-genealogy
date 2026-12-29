/* npx tsx --test web/src/setup-waiting.test.ts   (somebody who waits for an administrator: the setup goes on, the page
   after its last step, "not them", and what the administrator sees and presses)

   The pages are the app's own (setup.ts, story.ts, admin-accounts.ts), in the small page of test-dom.ts; the server is a
   few answers of the shapes the API gives (services/api/test/waiting-setup.test.ts has the API's own side). Everybody is invented. */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { page } from './test-dom.ts';

type Json = Record<string, unknown>;
type Answer = unknown[] | Json | { status: number; body: Json };
interface App {
  st: Json & { user: Json; meta: Json };
  A: Record<string, unknown>;
  v: { setup(n: number): void; adminIdentity(n: number): void; adminUsers(n: number): void; adminContributions(n: number): void };
}

/* what was asked of the server, and what it answers: by method and address, without the query */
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
const { st, A, v } = await load('./core.ts');
for (const file of ['./setup.ts', './story.ts', './admin-accounts.ts']) await load(file);
/* the router's part, as far as these pages ask for it */
Object.assign(A, { current: () => true, gated: () => st.user.settled === false, drawHeader: () => undefined, reloadIndex: () => Promise.resolve(), route: () => undefined, need: () => Promise.resolve(), settle: () => Promise.resolve() });

const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((r) => { setTimeout(r, 0); }); };
const press = async (label: string): Promise<void> => { page.button(label).click(); await settle(); };
const posts = (path: string): (Json | null)[] => asked.filter((x) => x.call === 'POST ' + path).map((x) => x.body);
const at = (): string => page.text(page.el('main'));

const NONE = { homes: 0, events: 0, pictures: 0 };
const CLAIM = { id: 'r1', status: 'pending', kind: 'claim', note: '', created: '2026-12-01T10:00:00Z', decidedAt: null, details: { claim: true, name: 'Bea Alder', born: '1975' } };
const STEPS = ['confirm-identity', 'details', 'research', 'picture', 'life'];
/** The setup of somebody who waits, at a step. */
const waits = (state: string, identity: Json = { request: CLAIM, added: NONE }): Json =>
  ({ state, settled: false, selfContributions: 'approve-first', steps: STEPS.map((id, i) => ({ id, status: state === 'done' || i < STEPS.indexOf(state) ? 'done' : id === state ? 'current' : 'todo' })), identity: { mode: 'waiting', ...identity } });
const STORY = { personId: 'waiting x', events: [], pictures: [], contribution: null, mode: 'approve-first' };

beforeEach(() => {
  asked.length = 0;
  st.user = { sub: 'u1', email: 'rowan@family.test', givenName: 'Rowan', familyName: 'Linden', birthSurname: '', personId: null, linkStatus: 'none', isAdmin: false, unlinked: true, settled: false, setup: 'confirm-identity' };
  server = { 'GET /api/me/story': STORY, 'GET /api/admin/names': { people: [], pictures: [], branches: [] } };
});

test('having said who they are, they are on the second step, not at a dead end', async () => {
  server['GET /api/setup'] = { ...waits('confirm-identity'), identity: { mode: 'find', approvalFirst: true } };
  server['POST /api/setup/identity/search'] = { candidates: [{ ref: 'ref-1', name: 'Bea Alder', birthYear: 1975, parents: ['Gus Alder'] }], attemptsLeft: 5 };
  server['POST /api/setup/identity/claim'] = waits('details');
  v.setup(1); await settle();
  page.el('su-name').value = 'Bea Alder';
  page.el('su-born').value = '1975';
  await press('Look for me');
  assert.match(at(), /Bea Alder/);
  await press('This is me');
  assert.match(page.text(page.el('dlg')), /Meanwhile, carry on/);
  await press('Yes, this is me');
  assert.deepEqual(posts('/api/setup/identity/claim'), [{ ref: 'ref-1' }]);
  assert.match(at(), /Tell the family about yourself/);
  assert.match(at(), /An administrator checks that you are Bea Alder/);
  assert.equal(page.el('sn-given').value, 'Rowan');
  /* the step is one that can be done: it is saved, and the next one follows */
  server['GET /api/setup'] = waits('research');
  page.el('sn-form').fire('submit'); await settle();
  assert.deepEqual(posts('/api/setup/step'), [{ step: 'details', action: 'done' }]);
  assert.match(at(), /May relatives research your branch/);
});

test('after the last step: where things stand, three ways to add more, and "Check again"', async () => {
  server['GET /api/setup'] = waits('done', { request: CLAIM, added: { homes: 2, events: 1, pictures: 1 } });
  server['POST /api/setup/step'] = waits('done');
  v.setup(1); await settle();
  assert.match(at(), /An administrator will confirm it is you/);
  assert.match(at(), /Everything you added is saved: 2 homes, 1 life event and 1 picture/);
  for (const [label, words] of [['Add to my life', /Your life so far/], ['My picture', /Your profile picture/], ['My details', /Your details|given name/i]] as const) {
    await press(label);
    assert.match(at(), words, label);
    /* and back again */
    await press('Skip');
  }
  /* a move of theirs is an event of their life: the family's journeys are not asked for, and nothing speaks of them */
  await press('Add to my life');
  assert.doesNotMatch(at(), /Moves and journeys/);
  assert.equal(asked.some((x) => /suggestions|journeys/.test(x.call)), false);

  await press('Finish');
  assert.match(at(), /Thank you/);
  await press('Check again');
  assert.match(at(), /No answer yet/);
  /* decided meanwhile: another request is there, and the page is another one */
  server['GET /api/setup'] = waits('done', { request: { ...CLAIM, id: 'r2', kind: 'request', details: { name: 'Rowan Linden', relation: 'A daughter of Hal', birthSurname: '', born: '', parents: '', spouse: '', notThem: { name: 'Bea Alder', note: '' } } }, added: NONE });
  await press('Check again');
  assert.match(at(), /You were not matched with the Bea Alder in the tree/);
});

test('"not them": nothing is lost, and they are asked how they are related', async () => {
  const details = { name: 'Rowan Linden', birthSurname: '', born: '1976', parents: '', spouse: '', relation: '', notThem: { name: 'Bea Alder', note: 'Bea is in Tarrow.' } };
  const request = { ...CLAIM, id: 'r2', kind: 'request', details };
  server['GET /api/setup'] = waits('done', { request, added: { homes: 1, events: 0, pictures: 0 } });
  v.setup(1); await settle();
  assert.match(at(), /How are you related to the family\?/);
  assert.match(at(), /the Bea Alder in the family tree is somebody else/);
  assert.match(at(), /“Bea is in Tarrow.”/);
  assert.match(at(), /Nothing is lost/);
  assert.equal(page.el('su-r-name').value, 'Rowan Linden');
  await press('Send to the administrators');
  assert.match(page.text(page.el('su-r-relation-err')), /how you are related/);
  assert.deepEqual(posts('/api/setup/identity/request'), []);
  page.el('su-r-relation').value = 'A daughter of Hal';
  server['POST /api/setup/identity/request'] = waits('done', { request: { ...request, details: { ...details, relation: 'A daughter of Hal' } }, added: { homes: 1, events: 0, pictures: 0 } });
  await press('Send to the administrators');
  assert.equal(posts('/api/setup/identity/request')[0]?.relation, 'A daughter of Hal');
  assert.match(at(), /Thank you/);
  assert.match(at(), /Change what you wrote about how you are related/);
});

/* ---------- the administrator's side ---------- */
const REQUEST = { id: 'r2', sub: 'u1', email: 'rowan@family.test', kind: 'request', created: '2026-12-01T10:00:00Z', added: { homes: 1, events: 2, pictures: 1 }, candidates: [], details: { name: 'Rowan Linden', birthSurname: '', born: '1976', parents: 'Hal Voss', spouse: '', relation: 'A cousin' } };
const queue = (requests: Json[]): Json => ({ selfConfirmed: [], requests, total: requests.length, more: null });
async function identity(requests: Json[]): Promise<void> {
  st.user = { ...st.user, sub: 'admin', isAdmin: true, settled: true, personId: 'mia' };
  server['GET /api/admin/identity'] = queue(requests);
  v.adminIdentity(1); await settle();
}
const DECIDE = '/api/admin/identity/requests/r2/decision';

test('a claim says what they have added, and is one tap: approve, or not them', async () => {
  const claim = { ...REQUEST, id: 'r1', kind: 'claim', details: CLAIM.details, claim: { personId: 'bea', name: 'Bea Alder', birthYear: 1975, parents: ['Gus Alder'], hasAccount: false } };
  await identity([claim]);
  assert.match(at(), /rowan@family\.test says they are Bea Alder/);
  assert.match(at(), /Has added 1 home, 2 life events, 1 picture meanwhile/);
  page.button('Not them');
  server['POST /api/admin/identity/requests/r1/decision'] = { id: 'r1', status: 'approved', sub: 'u1', personId: 'bea', settled: true };
  await press('Approve');
  assert.deepEqual(posts('/api/admin/identity/requests/r1/decision'), [{ decision: 'approve' }]);
  assert.match(at(), /rowan@family\.test is now Bea Alder in the tree/);
});

test('a request is added as a new person in one tap, with what they wrote on the line', async () => {
  await identity([REQUEST]);
  assert.match(at(), /Has added 1 home, 2 life events, 1 picture meanwhile/);
  assert.match(at(), /As a new person\nRowan Linden, born 1976, recorded as living/);
  server['POST ' + DECIDE] = { id: 'r2', status: 'approved', sub: 'u1', personId: 'rowan-linden', settled: true };
  await press('Add as a new person');
  assert.deepEqual(posts(DECIDE), [{ decision: 'approve', person: { name: 'Rowan Linden', sex: 'U', status: 'confirmed', born: { d: '1976' } } }]);
  assert.match(at(), /Rowan Linden was added to the tree.*The family record is open to them/);
});

test('somebody of that name is there already: it says so, and adds a second person only when told to', async () => {
  await identity([REQUEST]);
  server['POST ' + DECIDE] = (body) => (body.allowDuplicate ? { id: 'r2', status: 'approved', sub: 'u1', personId: 'rowan-linden-2', settled: true } : { status: 409, body: { error: 'namesake_exists', message: 'There is already a Rowan Linden in the record. Link the account to that person, or send {allowDuplicate: true} to add a second person of that name.', candidates: [] } });
  await press('Add as a new person');
  assert.match(page.text(page.el('dlg')), /^There is already a Rowan Linden in the record\. Add a second person anyway\?/);
  await press('Go back');
  assert.equal(posts(DECIDE).length, 1);
  await press('Add as a new person');
  await press('Add a second person');
  assert.equal(posts(DECIDE).at(-1)?.allowDuplicate, true);
  assert.match(at(), /Rowan Linden was added to the tree/);
});

test('the form is there for changing details first, and a refusal is said in place', async () => {
  await identity([REQUEST]);
  server['POST ' + DECIDE] = { status: 400, body: { error: 'invalid_input', message: 'A name can be at most 200 characters.' } };
  await press('Add as a new person');
  assert.match(at(), /A name can be at most 200 characters\./);
  await press('Change details first');
  assert.equal(page.el('idn-n-r2-name').value, 'Rowan Linden');
  page.el('idn-n-r2-name').value = 'Rowan Voss Linden';
  server['POST ' + DECIDE] = { id: 'r2', status: 'approved', sub: 'u1', personId: 'rowan', settled: true };
  await press('Add to the tree and link the account');
  assert.equal((posts(DECIDE).at(-1)?.person as Json).name, 'Rowan Voss Linden');
});

test('with likely entries above, it asks first, and names the closest', async () => {
  await identity([{ ...REQUEST, candidates: [{ personId: 'val', name: 'Val Linden', born: 1976, died: null, living: true, minor: false, parents: [], hasAccount: false, match: 'name-and-year' }] }]);
  page.button('Link to this person');
  await press('None of these: add as a new person');
  assert.match(page.text(page.el('dlg')), /^There is already a Val Linden in the record\. Add a second person anyway\?/);
  assert.deepEqual(posts(DECIDE), []);
});

test('what is left of an account that was removed can be decided, and says whose it is not any more', async () => {
  st.user = { ...st.user, sub: 'admin', isAdmin: true, settled: true, personId: 'mia' };
  server['GET /api/admin/contributions'] = { contributions: [{ id: 'k1', status: 'pending', note: '', created: null, decidedAt: null, by: { sub: 'u1', name: 'A member', email: '', gone: true }, personId: 'bea', personName: 'Bea Alder', events: [{ id: 'e1', kind: 'work', date: '1995', year: 1995, endYear: null, place: '', text: 'Began at the mill', review: 'pending', status: 'pending' }], pictures: [] }] };
  v.adminContributions(1); await settle();
  assert.match(at(), /from A member \(their account has been removed\)/);
  assert.doesNotMatch(at(), /can change it and send it again/);
  assert.match(at(), /Kept with the decision: nobody is told/);
  page.button('Approve it');
});

test('removing an account says what stays', async () => {
  st.user = { ...st.user, sub: 'admin', isAdmin: true, settled: true, personId: 'mia' };
  const account = { sub: 'u1', email: 'bea@family.test', name: 'Bea Alder', birthSurname: '', status: 'CONFIRMED', isAdmin: false, created: '', personId: 'bea', personName: 'Bea Alder', unlinked: false, linkStatus: 'confirmed', settled: true, setup: 'done', researchConsent: false, researchConsentAt: null, mfa: null, mfaSetAt: null, mfaResetAt: null, lastSeenAt: null, invitedBy: null };
  server['GET /api/admin/users'] = [account];
  server['GET /api/admin/users/unlinked'] = [];
  v.adminUsers(1); await settle();
  await press('Manage');
  await press('Remove the account');
  assert.match(at(), /that an administrator approved stay on the page they are on, and those still waiting stay under Contributions/);
});
