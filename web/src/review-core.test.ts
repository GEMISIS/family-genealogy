import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decisionOf, decisionsOf, footOf, groupsOf, hasStoryDraft, needsOwnAnswer, peopleNamed, pieceTitle, sectionsOf, setTitle, waitingOnPage } from './review-core.ts';
import type { Choice, Fate, OtherItem, PageItem, Piece, ReviewSet } from './review-core.ts';

const by = (name: string) => ({ name, person: { id: name.toLowerCase(), name }, mine: false });
let n = 0;
const item = (key: string, more: Partial<PageItem> = {}): PageItem => ({
  kind: 'profile', id: 'i' + ++n, personId: 'abel', person: { id: 'abel', name: 'Abel Rowan' }, summary: 's', before: null, after: null, sources: [], sourceLines: [], created: '2026-12-20T10:00:00Z',
  by: by('Clara'), state: 'waiting', needs: 'admin', expected: [], agreed: [], critical: false, unverified: false, key, setId: 'set-1', via: 'mcp', removal: false, ...more,
} as PageItem);
const free = (kind: string): OtherItem => ({ id: 'o' + ++n, kind, summary: 'Words', details: '', before: null, after: null, sources: [], created: '', by: by('Greta'), state: 'waiting', removal: false, setId: null, via: 'web' });
const piece = (choice: Choice = null, fate: Fate = null, more: Partial<PageItem> = {}): Piece => ({ item: item('life:new', more), choice, fate, note: '' });
const times = (k: number, f: () => Piece): Piece[] => Array.from({ length: k }, () => f());
const said = (p: Piece[], admin = true): string[] => { const f = footOf(p, admin); return [f.line, ...f.buttons.map((b) => b.label)]; };
const set = (over: Partial<ReviewSet> = {}): ReviewSet => ({ id: 'set-1', ref: 'set-1', summary: 'From the register', via: 'mcp', author: { name: 'Clara', person: null }, target: { kind: 'person', id: 'abel', name: 'Abel Rowan', url: '/people/abel' }, created: '2026-12-21T10:00:00Z', counts: { waiting: 2, applied: 0, declined: 0, withdrawn: 0 }, ...over });
const namesake = { candidates: [{ personId: 'hugh', name: 'Hugh Rowan' }] };

test('the foot, before anything is chosen', () => {
  assert.deepEqual(said(times(12, piece)), ['12 changes to look at.', 'Keep all 12', 'Don’t keep any']);
  assert.deepEqual(said(times(1, piece)), ['1 change to look at.', 'Keep it', 'Don’t keep it']);
  assert.deepEqual(said(times(3, piece), false), ['3 changes to look at.', 'Agree to all 3', 'Turn them all down']);
  assert.deepEqual(said(times(1, piece), false), ['1 change to look at.', 'Agree', 'Not right']);
});

test('the foot, once something is chosen', () => {
  const some = [...times(3, () => piece('keep')), piece('drop'), ...times(6, piece)];
  assert.deepEqual(said(some), ['Keep 3, don’t keep 1, 6 not looked at yet.', 'Save and keep the other 6', 'Save and don’t keep the other 6', 'Save these, leave the rest for later']);
  assert.deepEqual(said(some, false), ['Agree to 3, turn down 1, 6 not looked at yet.', 'Save and agree to the other 6', 'Save and turn down the other 6', 'Save these, leave the rest for later']);
  assert.deepEqual(said([piece('drop'), piece()]), ['Don’t keep 1, 1 not looked at yet.', 'Save and keep the other one', 'Save and don’t keep the other one', 'Save these, leave the rest for later']);
  assert.deepEqual(said([piece('drop'), piece('keep')]), ['Keep 1, don’t keep 1.', 'Save']);
});

test('the foot, after a save that left something', () => {
  assert.deepEqual(said([piece(null, 'kept'), piece(null, 'dropped'), piece(), piece()]), ['Saved: 1 kept, 1 not kept. 2 still waiting.', 'Keep the other 2', 'Don’t keep the other 2', 'Close']);
  assert.deepEqual(said([piece(null, 'kept'), piece(null, 'moved')]), ['Saved: 1 kept. One has changed since: say above what to do with it.', 'Close']);
  assert.deepEqual(said([piece(null, 'agreed'), piece()], false), ['Saved: 1 agreed. 1 still waiting.', 'Agree to the other one', 'Turn down the other one', 'Close']);
});

test('a death report and a possible namesake are never kept with the rest', () => {
  const own = piece(null, null, namesake), death = piece(null, null, { deathReport: true }), plain = piece();
  assert.ok(needsOwnAnswer(own.item) && needsOwnAnswer(death.item) && !needsOwnAnswer(plain.item));
  assert.deepEqual(said([own, death, plain]), ['3 changes to look at. 2 need their own answer, above.', 'Keep the other one', 'Don’t keep any']);
  assert.deepEqual(decisionsOf([own, death, plain], 'keep-all').map((d) => d.id), [plain.item.id]);
  assert.equal(decisionsOf([own, death, plain], 'drop-all').length, 3);
  assert.deepEqual(said([own]), ['1 change to look at. It needs its own answer, above.', 'Close']);
  assert.deepEqual(said([own, piece('keep')]), ['Keep 1, 1 not looked at yet (1 needs its own answer).', 'Save and don’t keep the other one', 'Save these, leave the rest for later']);
});

test('what one press sends: only what is on screen, by name', () => {
  const kept = piece('keep'), dropped = { ...piece('drop'), note: ' Not him ' }, rest = piece(), done = piece(null, 'kept');
  const all = [kept, dropped, rest, done];
  const chosen = [{ id: kept.item.id, decision: 'keep' }, { id: dropped.item.id, decision: 'decline', note: 'Not him' }];
  assert.deepEqual(decisionsOf(all, 'save-later'), chosen);
  assert.deepEqual(decisionsOf(all, 'save-keep'), [...chosen, { id: rest.item.id, decision: 'keep' }]);
  assert.deepEqual(decisionsOf(all, 'save-drop', 'No source'), [...chosen, { id: rest.item.id, decision: 'decline', note: 'No source' }]);
  assert.deepEqual(decisionsOf(all, 'close'), []);
  assert.deepEqual(decisionOf({ ...piece('keep', null, namesake), who: 'new' }), { id: 'i' + n, decision: 'keep', allowDuplicate: true });
  assert.deepEqual(decisionOf({ ...piece('keep', null, namesake), who: 'hugh' }), { id: 'i' + n, decision: 'keep', existingPersonId: 'hugh' });
});

test('pieces stand under the page’s own headings, in its order', () => {
  const got = sectionsOf([free('correction'), item('connection:child:new'), item('life:new'), item('field:evidence'), item('field:born'), item('name:new'), item('field:name'), item('picture:m1'), free('journey')]);
  assert.deepEqual(got.map((s) => [s.title, s.items.length]), [['Name and picture', 2], ['Dates and places', 1], ['The record', 1], ['A life over time', 1], ['Family', 1], ['Pictures', 1], ['Journeys', 1], ['Other suggestions', 1]]);
  assert.equal(pieceTitle(item('field:born', { before: { born: { d: '1984' } }, after: { born: { d: '3 May 1984' } } })), 'Date of birth');
  assert.equal(pieceTitle(item('person:new', { after: { newPerson: { name: 'Hugh Rowan', born: '1947' } } })), 'Someone new');
  assert.equal(pieceTitle(free('correction')), 'Words');
});

test('a block for each thing sent together, and for each sender of the rest; only what waits', () => {
  const a = item('life:new'), gone = item('life:new', { state: 'applied' }), web = { setId: null, via: 'web' as const };
  const g = groupsOf([
    { set: set(), items: [a, gone] },
    { set: set({ id: null, ref: 'page:abel', summary: '3 suggestions' }), items: [item('field:born', web), item('life:new', { ...web, by: by('Greta') }), item('field:died', web), a] },
  ]);
  assert.deepEqual(g.map((x) => [x.from, x.summary, x.assistant, x.items.length]), [['Clara', 'From the register', true, 1], ['Clara', '', false, 2], ['Greta', '', false, 1]]);
});

test('the count on a page, and the rows of the queue', () => {
  const sets = [set(), set({ id: null, ref: 'page:abel', counts: { waiting: 3, applied: 0, declined: 0, withdrawn: 0 } }), set({ id: 'set-2', ref: 'set-2', target: { kind: 'person', id: 'hugh', name: 'Hugh Rowan', url: null } })];
  assert.equal(waitingOnPage(sets, 'abel', [item('life:new'), item('connection:child:hugh', { setId: 'set-2' }), item('life:new', { setId: null })]), 6);
  assert.equal(setTitle(sets[0]), 'Abel Rowan’s page');
  assert.equal(setTitle(set({ target: { kind: 'new-person', id: null, name: 'Orla Finch', url: null } })), 'Someone new: Orla Finch');
  assert.equal(setTitle(set({ target: { kind: 'journey', id: null, name: 'To Ohio', url: null } })), 'A new journey: To Ohio');
  assert.equal(setTitle(set({ target: { kind: 'other', id: null, name: null, url: null } })), 'From the register');
});

test('whom a review names: the person each piece is about, and those inside the changes', () => {
  assert.deepEqual(peopleNamed([item('life:new'), free('other')]), ['abel']);
  /* a life story: the links of both sides, of its paragraphs, and whom a new picture shows */
  const story = item('field:narrative', {
    before: { narrative: 'With [Gus](person:gus).' }, after: { narrative: 'With [Kit](person:kit) and [Kit](person:kit).' },
    lifeStory: { blocks: [{ op: 'changed', before: '[Hal](person:hal)', after: '[Ned](person:ned)' }], refs: { people: { val: {} } }, newPictures: [{ id: 'p1', people: ['tom'] }] },
  } as unknown as Partial<PageItem>);
  assert.deepEqual(peopleNamed([story]), ['abel', 'gus', 'kit', 'hal', 'ned', 'val', 'tom']);
});

test('whom a suggestion names: a journey, a fact, an idea for a story, what it replaces, a change to a page', () => {
  assert.deepEqual(peopleNamed([{ ...free('journey'), after: { journey: { people: [{ id: 'bea' }, {}] } } }, { personId: 'ivy', wallId: 'sam', proposed: { fact: { type: 'occupation', person: 'mia' } }, replaces: { subject: 'tom' } }]), ['bea', 'ivy', 'sam', 'mia', 'tom']);
  assert.deepEqual(peopleNamed([{ proposed: { pitch: { people: ['gus', 7] } } }, { kind: 'profile', profile: { personId: 'kit', before: { narrative: '[Hal](person:hal)' } } }]), ['gus', 'kit', 'hal']);
  assert.deepEqual(peopleNamed([{ proposed: { journey: 'soon', born: { d: '1872' } }, replaces: null }, { personId: null }]), []);
});

test('a story draft is told apart, since the story pages draw it', () => {
  assert.ok(hasStoryDraft([free('other'), { proposed: { story: { markdown: 'Once.' } } }]));
  assert.ok(hasStoryDraft([{ ...free('story'), after: { story: { body: [] } } }]));
  assert.ok(!hasStoryDraft([free('story-pitch'), { proposed: { pitch: {} } }, { proposed: { story: { title: 'x' } } }]));
});
