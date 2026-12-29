/* npx tsx --test web/src/searches.test.ts   ("What has been searched" on a person's page, and the dialog that adds one)

   The section and the dialog are the app's own (searches.ts, send-dialog.ts), in the small page of test-dom.ts; the server is
   a few answers of the shapes the API gives (services/api/test/searches.test.ts has the API's own side). Everybody is invented. */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { page } from './test-dom.ts';
import type { El } from './test-dom.ts';

type Json = Record<string, unknown>;
interface App { st: Json & { user: Json; P: Json }; A: Record<string, unknown>; v: { searched(box: El, personId: string, trail: unknown): void } }

const asked: { call: string; body: Json | null }[] = [];
let server: Record<string, { status: number; body: Json } | Json> = {};
/** Holds the next answers back until it is called. */
let letGo: (() => void) | null = null, held: Promise<void> | null = null;
page.open({ mode: 'api', title: 'The Linden family history' });
Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: async (url: string, init: { method?: string; body?: string } = {}) => {
  const call = (init.method || 'GET') + ' ' + new URL(url, 'http://localhost').pathname;
  asked.push({ call, body: init.body ? JSON.parse(init.body) as Json : null });
  if (held) await held;
  const a = server[call] ?? {}, [status, answer] = typeof a.status === 'number' ? [a.status, a.body] : [200, a];
  return new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } });
} });
const load = (file: string): Promise<App & Record<string, never>> => import(file) as Promise<App & Record<string, never>>;
const { st, A, v } = await load('./core.ts');
await load('./searches.ts');
const { searchedHtml } = await load('./searches.ts') as unknown as { searchedHtml(list: unknown[], add: boolean): string };
/* (whose page it is: the page holds them) */
(await load('./people-cache.ts') as unknown as { held: { learn(x: unknown): void } }).held.learn({ rev: 1, as: null, people: [{ id: 'ada', slug: 'ada-rowan-1850', name: 'Ada Rowan', years: '1850 – 1920', sex: 'F', parents: [], spouses: [] }] });
Object.assign(A, { current: () => true, gated: () => false, need: () => Promise.resolve(), hasEveryone: () => false });
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await new Promise((r) => { setTimeout(r, 0); }); };

const ONE = { from: 'site', id: 'rs-1', where: 'Tarrow marriage index', url: 'https://example.org/marriages', terms: 'Rowan, 1868 to 1875', result: 'nothing', date: '2026-12-07', times: 3, coverage: 'every result', note: 'The years 1871 and 1872 are missing.', by: 'Bea Alder', assistant: true };
const MINE = { from: 'site', id: 'rs-2', where: 'Dunmere wills', terms: 'Rowan', result: 'nothing new', date: '2026-12-01', times: 1, by: 'you', mine: true, removable: true };
const box = (): El => page.el('p-searched');
const draw = (searches: unknown[], ready = true): void => { page.el('main').innerHTML = '<article class="person"><div id="p-main"><div class="p-searched" id="p-searched"></div></div></article>'; v.searched(box(), 'ada', { ready, searches }); };

beforeEach(() => {
  asked.length = 0; held = null;
  server = {};
  document.getElementById('sd-dlg')?.remove();
  st.user = { sub: 'u1', personId: 'gus', linkStatus: 'confirmed', isAdmin: false };
});

test('nothing where nothing was searched, or before the site has a place for it', () => {
  draw([]);
  assert.equal(box().innerHTML, '');
  v.searched(box(), 'ada', undefined);
  assert.equal(box().innerHTML, '');
});

test('each search says where, for what, what was there, how thorough it was, how often and who', () => {
  draw([ONE, MINE]);
  const said = page.text(box());
  assert.match(said, /What has been searched/);
  for (const words of ['Tarrow marriage index', 'Rowan, 1868 to 1875', 'Nothing found · searched 3 times, last on 7 December 2026', 'Every result was read. The years 1871 and 1872 are missing.', 'By Bea Alder, through an assistant', 'Nothing the record did not have · searched on 1 December 2026', 'By you']) assert.ok(said.includes(words), words + ' in ' + said);
  /* the address is a link, and nothing it holds becomes markup */
  assert.equal(box().querySelector('a')?.getAttribute('href'), 'https://example.org/marriages');
  assert.ok(!searchedHtml([{ ...ONE, terms: '<b>x</b>', url: 'javascript:x' }], false).match(/<b>x<|javascript:/));
  /* only one's own can be taken out */
  assert.deepEqual(box().querySelectorAll('[data-rm]').map((b) => b.dataset.rm), ['rs-2']);
});

test('a long list is folded to one line; a short one is open', () => {
  draw([ONE, MINE]);
  assert.equal(box().querySelector('details'), null);
  draw([1, 2, 3, 4].map((n) => ({ ...ONE, id: 'rs-' + n, terms: 'Rowan ' + n })));
  const fold = box().querySelector('details');
  assert.ok(fold && !fold.hasAttribute('open'));
  assert.match(page.text(fold.querySelector('summary') as El), /What has been searched \(4\)/);
});

test('only who may change the page is offered to add one, and nobody while the site is being updated', () => {
  const offered = (): boolean => !!box().querySelector('#ps-look');
  draw([ONE]);
  assert.ok(offered());
  draw([ONE], false);
  assert.ok(!offered());
  st.user = { ...st.user, linkStatus: 'pending' };
  draw([ONE]);
  assert.ok(!offered());
  st.user = { ...st.user, personId: 'ada' };
  draw([ONE]);
  assert.ok(offered());
});

test('the dialog: what is missing is said at its field; while it saves nothing in it can be changed; then the list has it', async () => {
  draw([ONE]);
  page.button('I looked somewhere and found nothing').click(); await settle();
  const dialog = page.el('sd-dlg');
  assert.match(page.text(dialog), /I looked and found nothing/);
  assert.match(page.text(dialog), /Shows straight away/);
  assert.match(page.text(dialog), /Where did you look for Ada Rowan\? If you did find something, add it to the page instead/);
  page.el('sd-form').fire('submit'); await settle();
  assert.match(page.text(dialog), /Say where you looked/);
  assert.match(page.text(dialog), /Say what you looked for/);
  assert.deepEqual(asked.filter((x) => x.call.startsWith('POST')), []);
  page.el('sd-l-where').value = 'Harwell register';
  page.el('sd-l-terms').value = 'Rowan, 1840 to 1860';
  page.el('sd-l-for').value = 'birth';
  page.el('sd-l-far').value = 'first page';
  page.el('sd-l-day').value = '2026-12-02';
  server['POST /api/people/ada/searches'] = { applied: true, before: null, search: MINE };
  server['GET /api/people/ada/searches'] = { ready: true, searches: [{ ...MINE, where: 'Harwell register' }, ONE] };
  held = new Promise((r) => { letGo = r; });
  page.el('sd-form').fire('submit'); await settle();
  assert.equal(page.el('sd-ok').textContent, 'Saving…');
  assert.ok(['sd-ok', 'sd-no', 'sd-x', 'sd-l-where'].every((id) => page.el(id).disabled));
  letGo?.(); held = null; await settle();
  assert.deepEqual(asked.find((x) => x.call.startsWith('POST'))?.body, { where: 'Harwell register', terms: 'Rowan, 1840 to 1860', result: 'nothing', date: '2026-12-02', coverage: 'first page', questions: ['birth'] });
  assert.equal(document.getElementById('sd-dlg'), null);
  assert.match(page.text(box()), /Harwell register[\s\S]*Saved\. Nobody has to look there again\./);
});

test('a refusal is said in the dialog, with everything as it was', async () => {
  draw([ONE]);
  page.button('I looked somewhere').click(); await settle();
  page.el('sd-l-where').value = 'Harwell register';
  page.el('sd-l-terms').value = 'Rowan';
  server['POST /api/people/ada/searches'] = { status: 429, body: { error: 'too_many_searches', message: 'At most 150 searches can be reported in one day.' } };
  page.el('sd-form').fire('submit'); await settle();
  assert.match(page.text(page.el('sd-dlg')), /At most 150 searches/);
  assert.equal(page.el('sd-l-where').value, 'Harwell register');
  assert.ok(!page.el('sd-ok').disabled);
});

test('taking one out is asked first, and the last one takes the section with it', async () => {
  draw([MINE]);
  server['GET /api/people/ada/searches'] = { ready: true, searches: [] };
  page.button('Take it out').click(); await settle();
  assert.match(page.text(page.el('dlg')), /Take this search out\?[\s\S]*Dunmere wills/);
  assert.deepEqual(asked.filter((x) => x.call.startsWith('DELETE')), []);
  page.el('dlg-ok').click(); await settle();
  assert.deepEqual(asked.map((x) => x.call), ['DELETE /api/searches/rs-2', 'GET /api/people/ada/searches']);
  assert.equal(box().innerHTML, '');
});
