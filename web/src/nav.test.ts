/* npx tsx --test web/src/nav.test.ts   (the site's addresses: web/src/nav-core.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MISSING, RAW_NAMES, birthYear, buildSlugs, clickTarget, heldNames, isAppPath, isInviteWord, isRoute, namesFor, pathToRoute, peopleIn, routeToPath, slugBase, slugName, slugSearch, slugWords } from './nav-core.ts';
import type { SlugPerson } from './nav-core.ts';

const FAMILY: SlugPerson[] = [
  { id: 'abel', name: 'Abel Rowan', years: '1915 – 1990' },
  { id: 'clara', name: 'Clara Linden', years: 'Living' },
  { id: 'mabel-sedge', name: 'Mabel Sedge', born: { d: '3 May 1882' } },
];
const names = namesFor(FAMILY);

/* every route the router knows, with its clean path (the family above for the people in them) */
const TABLE: Array<[string, string]> = [
  ['home', '/'], ['people', '/people'], ['p-abel', '/people/abel-rowan-1915'], ['p-clara', '/people/clara-linden'], ['edit-abel', '/people/abel-rowan-1915/edit'],
  ['tree', '/tree'], ['tree-abel', '/tree/abel-rowan-1915'], ['tree-pedigree', '/tree/pedigree'],
  ['tree-pedigree-abel', '/tree/pedigree/abel-rowan-1915'], ['tree-pedigree-abel/mabel-sedge', '/tree/pedigree/abel-rowan-1915/mabel-sedge-1882'],
  ['times', '/places'], ['service', '/places/wars'],
  ['journeys', '/journeys'], ['journey-j-12', '/journeys/j-12'],
  ['stories', '/stories'], ['stories-places', '/stories/places'], ['s-the-crossing', '/stories/the-crossing'], ['s-places', '/stories/story/places'],
  ['stories-write', '/stories/write'], ['stories-write-the-crossing', '/stories/write/the-crossing'], ['stories-edit-the-crossing', '/stories/the-crossing/edit'], ['stories-edit-places', '/stories/story/places/edit'],
  ['photos', '/photos'], ['photo-m12', '/photos/m12'], ['photos-of-abel', '/photos/of/abel-rowan-1915'],
  ['sources', '/sources'], ['walls', '/trail'], ['wall-abel', '/trail/abel'], ['help', '/help'], ['help-new', '/help/new'], ['help-act-order', '/help/act-order'],
  ['shared-Ab3_x-9Zk', '/shared/Ab3_x-9Zk'],
  ['account', '/account'], ['account-signin', '/account/signin'], ['my-story', '/my-story'], ['my-story-moves', '/my-story/moves'],
  /* old addresses of the former Suggest a change page: still routes, which the router sends on */
  ['suggest', '/suggest'], ['suggest-photo', '/suggest/photo'], ['suggest-abel', '/suggest/about/abel-rowan-1915'],
  ['mine', '/my-suggestions'], ['mine-approved', '/my-suggestions/approved'], ['approvals', '/changes-to-my-page'], ['approvals-agreed', '/changes-to-my-page/agreed'], ['setup', '/setup'],
  ['admin', '/admin'], ['admin-users', '/admin/users'], ['admin-identity', '/admin/identity'], ['admin-hidden', '/admin/hidden'], ['admin-people', '/admin/people'],
  ['admin-person-abel', '/admin/people/abel-rowan-1915'], ['admin-unsourced', '/admin/unsourced'], ['admin-contributions', '/admin/contributions'], ['admin-invites', '/admin/invites'],
  ['admin-changes', '/admin/changes'], ['admin-changes?table=person&row=abel', '/admin/changes?table=person&row=abel'],
  ['admin-sources', '/admin/sources'], ['admin-sources?upload=u1', '/admin/sources?upload=u1'],
  ['login', '/login'], ['register', '/register'], ['forgot', '/forgot-password'], ['reset', '/reset-password'], ['confirm', '/confirm'], ['join', '/join'], ['helped', '/new-password'], ['authenticator', '/authenticator'], ['second-step', '/second-step'], ['change-address', '/change-address'], ['address-back', '/address-back'],
  ['signin-code', '/login/code'], ['signin-setup', '/login/setup'], ['signin-password', '/login/password'],
];

test('the address table, both ways, for every route', () => {
  for (const [route, path] of TABLE) {
    assert.equal(routeToPath(route, names), path, 'route ' + route);
    const [p, q] = path.split('?');
    assert.equal(pathToRoute(p, q ? '?' + q : '', names), route, 'path ' + path);
  }
});

test('old addresses reach the page they always did', () => {
  assert.equal(routeToPath('places', names), '/places');
  assert.equal(routeToPath('gallery', names), '/photos');
  assert.equal(routeToPath('visit', names), '/stories/places');
  assert.equal(routeToPath('story-the-crossing', names), '/stories/the-crossing');
  assert.equal(routeToPath('research', names), '/trail');
  /* a person by id, as the old #p-<id> links and /people/<id> name them: the same person, written out by name */
  assert.equal(pathToRoute('/people/abel', '', names), 'p-abel');
  assert.equal(routeToPath(pathToRoute('/people/abel', '', names) || '', names), '/people/abel-rowan-1915');
  /* trailing slashes and /index.html */
  assert.equal(pathToRoute('/photos/', '', names), 'photos');
  assert.equal(pathToRoute('/index.html', '', names), 'home');
});

test('nothing links to the former Suggest a change page', () => {
  const dir = import.meta.dirname;
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => join(dir, f)).concat(join(dir, '..', 'index.html'));
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /href="#suggest|go\('suggest|data-nav="suggest"/, f);
  /* the old addresses still name routes, so that the router can send them on */
  assert.equal(pathToRoute('/suggest/about/abel-rowan-1915', '', names), 'suggest-abel');
  assert.equal(pathToRoute('/suggest/journey', '', names), 'suggest-journey');
});

test('routes are told from in-page anchors by the table', () => {
  for (const w of ['main', 'src-3', 'tm-list', 'route', '', 'register-ABCD2345EFGH', 'admin-nonsense', 'account-Signin']) assert.equal(isRoute(w), false, w);
  for (const [route] of TABLE) assert.equal(isRoute(route), true, route);
  assert.ok(isInviteWord('register-ABCD2345EFGH'));
  assert.equal(routeToPath('register-ABCD2345EFGH'), null, 'an invite code never goes into a path');
  /* every href="#…" written in the app's sources is either a route or one of the known anchors */
  const dir = import.meta.dirname, anchors = new Set(['main', 'src-']);
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => join(dir, f)).concat(join(dir, '..', 'index.html'));
  for (const f of files) {
    for (const m of readFileSync(f, 'utf8').matchAll(/href="#([a-z][a-z-]*)/g)) {
      const w = m[1];
      if (anchors.has(w) || w === 'route') continue;
      /* a prefix written before a value ("#p-' + id"): a route once the value is there */
      assert.ok(isRoute(w) || isRoute(w + 'x'), f + ': href="#' + w + '"');
    }
  }
});

test('paths that are not the app: the API, assets, the invite page, files', () => {
  for (const p of ['/api/me', '/oauth/authorize', '/mcp', '/.well-known/x', '/dist/main.js', '/dist/chunks', '/css/site.css', '/img/a', '/js/config.js', '/geo/x', '/data', '/p/x', '/invite', '/robots.txt', '/people/abel.json']) {
    assert.equal(isAppPath(p), false, p);
    assert.equal(pathToRoute(p, ''), null, p);
  }
  for (const p of ['/', '/people', '/nothing-here', '/people/abel/extra']) assert.equal(isAppPath(p), true, p);
  assert.equal(pathToRoute('/nothing-here', ''), MISSING);
  assert.equal(pathToRoute('/people/abel/extra', ''), MISSING);
  assert.equal(pathToRoute('/people/abel/edit/more', ''), MISSING);
  assert.equal(pathToRoute('/changes-to-my-page/other', ''), MISSING);
  /* a person whose slug would be "edit" gets a tag, so /people/edit is never ambiguous with the edit address */
  assert.equal(pathToRoute('/people/abel-rowan-1915/edit', '', names), 'edit-abel');
  assert.equal(pathToRoute('/account/Signin', ''), MISSING);
});

test('slugs: ASCII words, accents folded, punctuation dropped, the year when there is one', () => {
  assert.equal(slugWords('Zoë Ångström-Ødegård'), 'zoe-angstrom-odegard');
  assert.equal(slugWords('  Jean-Luc O’Brien, Jr. '), 'jean-luc-obrien-jr');
  assert.equal(slugWords('Straße Łukasz Þór'), 'strasse-lukasz-thor');
  assert.equal(slugBase({ id: 'x', name: 'Abel Rowan', years: '1915 – 1990' }), 'abel-rowan-1915');
  assert.equal(slugBase({ id: 'x', name: 'Clara Linden', years: 'Living' }), 'clara-linden');
  assert.equal(slugBase({ id: 'x', name: 'Clara Linden', years: 'b. 1961' }), 'clara-linden-1961');
  assert.equal(slugBase({ id: 'x', name: 'Old Rowan', years: 'd. 1890' }), 'old-rowan', 'a death year is not a birth year');
  assert.equal(birthYear({ id: 'x', name: 'A', born: { d: 'abt 1850' }, years: '1851 – 1900' }), '1850');
  assert.equal(slugBase({ id: 'x', name: '???' }), 'person');
});

test('namesakes, reserved words and ids each get a stable tag; a new person changes no one else\'s address', () => {
  const twins: SlugPerson[] = [{ id: 'abel', name: 'Abel Rowan', years: '1915' }, { id: 'abel2', name: 'Abel Rowan', years: '1915' }, { id: 'clara', name: 'Clara Linden' }];
  const s = buildSlugs(twins);
  assert.equal(s.get('abel'), 'abel-rowan-1915-abel');
  assert.equal(s.get('abel2'), 'abel-rowan-1915-abel2');
  assert.equal(s.get('clara'), 'clara-linden');
  /* a long id is tagged with a short hash of it */
  const long = buildSlugs([{ id: 'I0000123456789', name: 'Abel Rowan' }, { id: 'I0000987654321', name: 'Abel Rowan' }]);
  for (const v of long.values()) assert.match(v, /^abel-rowan-[0-9a-z]{6}$/);
  assert.notEqual(long.get('I0000123456789'), long.get('I0000987654321'));
  /* a reserved word, or somebody else's id, as a slug */
  assert.equal(buildSlugs([{ id: 'q1', name: 'Pedigree' }]).get('q1'), 'pedigree-q1');
  assert.equal(buildSlugs([{ id: 'q1', name: 'Clara Linden' }, { id: 'clara-linden', name: 'Someone Else' }]).get('q1'), 'clara-linden-q1');
  assert.equal(buildSlugs([{ id: 'clara-linden', name: 'Clara Linden' }]).get('clara-linden'), 'clara-linden', 'one\'s own id is no clash');
  /* order does not matter, and adding an unrelated person changes nobody */
  const before = buildSlugs(FAMILY), after = buildSlugs([{ id: 'zed', name: 'Zed Alder', years: '1950' }, ...FAMILY.slice().reverse()]);
  for (const p of FAMILY) assert.equal(after.get(p.id), before.get(p.id));
  /* slugs are unique */
  const all = buildSlugs([...twins, { id: 'abel-rowan-1915-abel', name: 'X' }]);
  assert.equal(new Set(all.values()).size, all.size);
});

test('a slug that matches nobody: its words for the search box, and it passes through as it is', () => {
  assert.equal(slugSearch('abel-rowen-1915'), 'abel rowen');
  /* the name an address with a year is made of, for someone whose year was put right since */
  assert.deepEqual(['gus-rowan-1950', 'gus-rowan-1950-gus', 'gus-rowan', 'gus', '1950'].map(slugName), ['gus-rowan', 'gus-rowan', null, null, null]);
  assert.equal(names.id('abel-rowen-1915'), 'abel-rowen-1915');
  assert.equal(pathToRoute('/people/abel-rowen-1915', '', names), 'p-abel-rowen-1915');
  /* without the index (signed out) the words pass through, and are resolved once it is here */
  assert.equal(pathToRoute('/people/abel-rowan-1915', '', RAW_NAMES), 'p-abel-rowan-1915');
  assert.equal(routeToPath('p-abel-rowan-1915', names), '/people/abel-rowan-1915');
  assert.equal(pathToRoute('/people/abel-rowan-1915', '', names), 'p-abel');
});

test('a shared link: its page is the app\'s, the address a preview is read from is the API\'s', () => {
  assert.equal(pathToRoute('/shared', ''), MISSING);
  assert.equal(pathToRoute('/shared/a/b', ''), MISSING);
  assert.equal(isAppPath('/shared/Ab3_x-9Zk'), true);
  // a picture's id may have a dot or a hyphen, as a file's name does, and its address is still a page
  for (const id of ['rowan--mill.1915', 'abel_rowan.jpg', 'rowan--abel-rowan-headstone']) assert.equal(pathToRoute('/photos/' + id, ''), 'photo-' + id, id);
  assert.equal(isAppPath('/s/Ab3_x-9Zk'), false);
});

test('clicks: plain left clicks on app links move in place; everything else is the browser\'s', () => {
  const here = 'https://family.example/photos';
  const c = (href: string | null, o: Partial<Parameters<typeof clickTarget>[0]> = {}): string | null => clickTarget({ href, button: 0, mods: false, ...o }, here);
  assert.equal(c('/people/abel-rowan-1915'), '/people/abel-rowan-1915');
  assert.equal(c('#p-abel'), '#p-abel');
  assert.equal(c('https://family.example/tree'), '/tree');
  assert.equal(c('/admin/changes?table=person'), '/admin/changes?table=person');
  assert.equal(c('#main'), null);
  assert.equal(c('#src-2'), null);
  assert.equal(c('#'), null);
  assert.equal(c('/photos#main'), null, 'an anchor on this page');
  assert.equal(c('/people/x', { mods: true }), null);
  assert.equal(c('/people/x', { button: 1 }), null);
  assert.equal(c('/people/x', { target: '_blank' }), null);
  assert.equal(c('/people/x', { download: true }), null);
  assert.equal(c('/people/x', { rel: 'noopener external' }), null);
  assert.equal(c('https://elsewhere.example/people'), null);
  assert.equal(c('/api/media/file/x'), null);
  assert.equal(c('/invite#ABCD2345EFGH'), null);
  assert.equal(c('/oauth/connections'), null);
  assert.equal(c('/dist/share-card.png'), null);
  assert.equal(c(null), null);
});

test('slugs as people arrive one by one: known both ways once held, passed through before and after', () => {
  const n = heldNames();
  assert.equal(n.id('gus-rowan-1950'), 'gus-rowan-1950');
  n.put('gus', 'gus-rowan-1950');
  assert.deepEqual([n.id('gus-rowan-1950'), n.id('gus'), n.id('gus%2Drowan-1950'), n.slug('gus'), n.slug('abe')], ['gus', 'gus', 'gus', 'gus-rowan-1950', 'abe']);
  /* a namesake was added, or a year put right: the address changed, and the old one leads to them for the rest of the visit */
  n.put('gus', 'gus-rowan-1950-gus');
  assert.deepEqual([n.id('gus-rowan-1950'), n.id('gus-rowan-1950-gus'), n.slug('gus')], ['gus', 'gus', 'gus-rowan-1950-gus']);
  /* the old word is someone else's now: letting go of the first does not lose it */
  n.put('abe', 'gus-rowan-1950'); n.drop('gus');
  assert.deepEqual([n.id('gus-rowan-1950'), n.id('gus-rowan-1950-gus')], ['abe', 'gus-rowan-1950-gus']);
  n.all(new Map([['kit', 'kit-rowan']]));
  assert.deepEqual([n.slug('abe'), n.id('kit-rowan')], ['abe', 'kit']);
  n.all(new Map([['kit', 'kit-rowan-1911']]));
  assert.deepEqual([n.id('kit-rowan'), n.id('kit-rowan-1911')], ['kit', 'kit']);
  /* signed out: nothing is known of anyone */
  n.all(new Map());
  assert.equal(n.id('kit-rowan'), 'kit-rowan');
});

test('the people a route names: its page cannot be drawn before they are known', () => {
  const cases: [string, string[]][] = [
    ['p-gus', ['gus']], ['edit-gus-rowan-1950', ['gus-rowan-1950']], ['tree', []], ['tree-gus', ['gus']], ['tree-pedigree', []], ['tree-pedigree-gus', ['gus']], ['tree-pedigree-gus/abe', ['gus', 'abe']],
    ['photos-of-gus', ['gus']], ['photos', []], ['photo-gus', []], ['admin-person-gus', ['gus']], ['admin-people', []], ['suggest-gus', ['gus']], ['suggest-photo', []], ['suggest', []], ['people', []], ['s-gus', []], ['account-research', []],
  ];
  for (const [route, who] of cases) assert.deepEqual(peopleIn(route), who, route);
});
