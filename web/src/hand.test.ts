/* npx tsx --test web/src/hand.test.ts   (who has controls to change what, what the pages say a change does, and the two
   switches of an assistant with what its member decides themselves: hand.ts, profile-core.ts, account-connect.ts)

   As setup-waiting.test.ts: the app's own pages in the small page of test-dom.ts. Everybody is invented. */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { page } from './test-dom.ts';
import { approvalWords, linkWhat, outcomeWords } from './profile-core.ts';
import type { ProfileEdit } from './profile-core.ts';

type Json = Record<string, unknown>;
interface App { st: Json & { user: Json; meta: Json; stories: Json[] }; A: Record<string, unknown>; v: { stories(): void }; u: Json }
const asked: { call: string; body: Json | null }[] = [];
let server: Record<string, unknown> = {};
page.open({ mode: 'api', title: 'The Linden family history' });
Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: async (url: string, init: { method?: string; body?: string } = {}) => {
  const call = (init.method || 'GET') + ' ' + new URL(url, 'http://localhost').pathname;
  asked.push({ call, body: init.body ? JSON.parse(init.body) as Json : null });
  return new Response(JSON.stringify(server[call] ?? {}), { status: 200, headers: { 'content-type': 'application/json' } });
} });
const load = <T>(file: string): Promise<T> => import(file) as Promise<T>;
const { st, A, v, u } = await load<App>('./core.ts');
await load('./stories.ts');
const { anyPage, approveFirst } = await load<{ anyPage(): boolean; approveFirst(): boolean }>('./hand.ts');
const { connectHtml, wireConnect } = await load<{ connectHtml(admin: boolean): string; wireConnect(url: string, to: () => void): void }>('./account-connect.ts');
Object.assign(A, { current: () => true, need: () => Promise.resolve(), reloadIndex: () => Promise.resolve() });
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((r) => { setTimeout(r, 0); }); };
const shown = (): string => page.text(page.el('main'));

const member = (linkStatus: string, more: Json = {}): Json => ({ sub: 'u1', email: 'kit@family.test', givenName: 'Kit', familyName: 'Linden', personId: 'kit', linkStatus, isAdmin: false, settled: true, ...more });
beforeEach(() => { asked.length = 0; server = {}; st.user = member('confirmed'); st.meta = {}; st.stories = []; });

test('whoever an administrator has confirmed may change any page; nobody else has a control beyond their own', () => {
  assert.equal(anyPage(), true);
  st.user = member('pending');
  assert.equal(anyPage(), false);
  st.user = member('none', { personId: null, isAdmin: true });
  assert.equal(anyPage(), true);
  st.user = member('confirmed');
  assert.equal(approveFirst(), false);
  st.meta = { approveFirst: true };
  assert.equal(approveFirst(), true);
  st.user = member('confirmed', { isAdmin: true });
  assert.equal(approveFirst(), false, 'an administrator waits for nobody');
});

test('the stories: a confirmed member writes one, which joins the others at once; somebody nobody has confirmed is offered nothing', () => {
  v.stories();
  assert.match(shown(), /It joins the stories here as soon as you save it\./);
  assert.match(shown(), /Write a story/);
  st.user = member('pending');
  v.stories();
  assert.doesNotMatch(shown(), /Write a story|administrator/);
  st.user = member('confirmed');
  st.meta = { approveFirst: true };
  v.stories();
  assert.match(shown(), /An administrator reads it and adds it to the stories here\./);
});

test('what an editor says a change does', () => {
  const direct: ProfileEdit['can'] = { edit: true, outcome: 'at-once', direct: true };
  const said = 'What you change shows straight away. It is kept in the change log.';
  assert.equal(outcomeWords(direct), said);
  assert.equal(approvalWords(direct, 'Greta'), said);
  assert.equal(approvalWords({ edit: false, why: 'link_unconfirmed', outcome: 'admin' }, 'Greta'), 'You can change other pages once an administrator has confirmed who you are in the tree.');
  for (const what of [{ remove: true, add: null }, { remove: false, add: 'new' as const }, { remove: false, add: 'person' as const }]) {
    assert.equal(linkWhat({ admin: false, direct: true, own: false, onChange: 'at-once', first: 'Greta', other: 'Emil', ...what }), 'Shows straight away. It is kept in the change log.');
  }
  /* a link that has to go to an administrator says so */
  assert.match(linkWhat({ admin: false, direct: true, own: false, remove: false, add: 'person', onChange: 'admin', first: 'Greta', other: 'Emil' }), /administrator/);
});

const HELPER = { id: 'c1', name: 'Helper', host: null, connectedAt: '2026-12-01T10:00:00Z', lastUsedAt: null, admin: false, changes: false, to: { host: 'claude.ai', kind: 'known', assistant: 'Claude', recorded: true } };
const SET = { id: 'set-1', ref: 'set-1', summary: 'What the register says', via: 'mcp', author: { name: 'Kit Linden', person: null }, target: { kind: 'person', id: 'greta', name: 'Greta Voss', url: '/people/greta' }, created: '2026-12-02T10:00:00Z', counts: { waiting: 2, applied: 0, declined: 0, withdrawn: 0 } };
async function tab(admin: boolean): Promise<void> {
  st.user = member('confirmed', { isAdmin: admin });
  (u as { show(html: string): void }).show('<div id="ac">' + connectHtml(admin) + '</div>');
  wireConnect('https://family.test/mcp', () => undefined);
  await settle();
}
const flip = async (id: string, on: boolean): Promise<void> => { const b = page.el(id); b.checked = on; b.fire('change'); await settle(); };

test('the assistant tab: a member has one switch for each assistant, an administrator two, all off', async () => {
  server = { 'GET /api/me/connections': [HELPER], 'GET /api/me/assistant-changes': { sets: [] } };
  await tab(false);
  assert.match(shown(), /May make changes without review/);
  assert.doesNotMatch(shown(), /May act as an administrator/);
  assert.match(shown(), /An assistant can never remove a person, or turn its own switches on\./);
  assert.equal(page.el('cx-changes-0').checked, false);
  assert.equal(page.el('cx-sent').hidden, true, 'nothing waits, so nothing is said of it');
  await tab(true);
  assert.match(shown(), /May act as an administrator/);
  assert.match(shown(), /May make changes without review/);
});

test('turning it on is asked before it is sent, once more for an address the site does not know; turning it off is not', async () => {
  const patches = (): (Json | null)[] => asked.filter((x) => x.call === 'PATCH /api/me/connections/c1').map((x) => x.body);
  server = { 'GET /api/me/connections': [HELPER], 'GET /api/me/assistant-changes': { sets: [] } };
  await tab(false);
  await flip('cx-changes-0', true);
  assert.match(page.text(page.el('dlg')), /Let Helper make changes without review\?/);
  assert.match(page.text(page.el('dlg')), /shows to the family straight away/);
  assert.deepEqual(patches(), []);
  page.button('Turn it on').click(); await settle();
  assert.deepEqual(patches(), [{ changes: true }]);
  assert.match(shown(), /Saved: Helper may make changes without review\./);
  await flip('cx-changes-0', false);
  assert.deepEqual(patches(), [{ changes: true }, { changes: false }]);

  asked.length = 0;
  server = { ...server, 'GET /api/me/connections': [{ ...HELPER, to: { host: 'elsewhere.example', kind: 'other', assistant: null, recorded: true } }] };
  await tab(false);
  await flip('cx-changes-0', true);
  page.button('Turn it on').click(); await settle();
  assert.match(page.text(page.el('dlg')), /Do you know elsewhere\.example\?/);
  assert.deepEqual(patches(), []);
  page.button('Yes, turn it on').click(); await settle();
  assert.deepEqual(patches(), [{ changes: true }]);
});

test('what an assistant sent is listed for its member to look at', async () => {
  server = { 'GET /api/me/connections': [HELPER], 'GET /api/me/assistant-changes': { sets: [SET] } };
  await tab(false);
  assert.equal(page.el('cx-sent').hidden, false);
  assert.match(shown(), /What your assistant sent/);
  assert.match(shown(), /Greta Voss’s page/);
  assert.match(shown(), /2 changes/);
  /* where an administrator approves first it is theirs alone */
  st.meta = { approveFirst: true };
  await tab(false);
  assert.doesNotMatch(shown(), /What your assistant sent|May make changes without review/);
});
