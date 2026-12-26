/* npx tsx --test web/src/profile-core.test.ts   ("Edit profile" without the page: web/src/profile-core.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { entryKey, itemKey, approvalWords, changeRows, confirmer, lineWords, namesAnd, outcomeOf, promptWords, reasonProblem, sentWords, waitingFor, linkWaitWords, linkWhat, marriedWhen, twoParentsWords, unusualWords, aboutChange, aboutHeading, bornChange, changeWaits, changeWords, countWords, headerChange, lineChanged, lineWas, opNoun, outcomeWords, ownOf, pictureUrl, resultWords, sectionOf, sentWhen, sourceOf, sourceSaid, splitFields, statementOnly, waitingWords } from './profile-core.ts';
import type { ChangeView, LifeItem, ProfileChangeItem, SourceDraft } from './profile-core.ts';

const home: LifeItem = { id: 'self-1', type: 'home', kind: 'residence', title: '', date: '', end: '', fromYear: 1980, toYear: 1990, place: 'Millbrook, Ohio', text: '', organization: '', sources: [], origin: 'self', editable: true };
const job: LifeItem = { id: 'occ-1', type: 'work', kind: 'work', title: 'Teacher', date: '1990', end: '1995', fromYear: 1990, toYear: 1995, place: '', text: '', organization: 'Millbrook High', sources: [], origin: 'site', editable: true };

test('the header sends only what changed, each with the value shown', () => {
  const shown = { name: 'Kit Alder', birthSurname: null, sex: 'F' as const };
  assert.equal(headerChange(shown, { name: ' Kit Alder ', birthSurname: '', sex: 'F' }), null);
  assert.deepEqual(headerChange(shown, { name: 'Kit Rowan', birthSurname: 'Alder', sex: 'F' }), { op: 'fields', fields: { name: 'Kit Rowan', birthSurname: 'Alder' }, was: { name: 'Kit Alder', birthSurname: null } });
  assert.deepEqual(headerChange({ ...shown, birthSurname: 'Alder' }, { name: 'Kit Alder', birthSurname: '', sex: 'U' }), { op: 'fields', fields: { birthSurname: null, sex: 'U' }, was: { birthSurname: 'Alder', sex: 'F' } });
});

test('one field to a request', () => {
  const op = headerChange({ name: 'A', birthSurname: null, sex: 'F' }, { name: 'B', birthSurname: 'C', sex: 'M' });
  assert.ok(op);
  const parts = splitFields(op);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts[2], { op: 'fields', fields: { sex: 'M' }, was: { sex: 'F' } });
});

test('About: emptied is null; the same text is no change', () => {
  assert.equal(aboutChange('Hello', ' Hello \n'), null);
  assert.deepEqual(aboutChange('Hello', ''), { op: 'fields', fields: { about: null }, was: { about: 'Hello' } });
  assert.deepEqual(aboutChange(null, 'New'), { op: 'fields', fields: { about: 'New' }, was: { about: null } });
});

test('Born: date and place compared apart; the codes go with a changed place; was is {d, p}', () => {
  const shown = { d: '1950', p: 'Millbrook, Ohio', cc: 'US', rg: 'OH' };
  assert.equal(bornChange(shown, '1950', { text: 'Millbrook, Ohio', cc: 'US', rg: 'OH' }), null);
  assert.deepEqual(bornChange(shown, '3 May 1950', { text: 'Millbrook, Ohio', cc: 'US', rg: 'OH' }), { op: 'fields', fields: { born: { d: '3 May 1950' } }, was: { born: { d: '1950', p: 'Millbrook, Ohio' } } });
  assert.deepEqual(bornChange({}, '', { text: 'Leeds, England', cc: 'GB', rg: 'ENG' }), { op: 'fields', fields: { born: { p: 'Leeds, England', cc: 'GB', rg: 'ENG' } }, was: { born: { d: null, p: null } } });
  assert.deepEqual(bornChange(shown, '1950', { text: '', cc: '', rg: '' })?.fields, { born: { p: null } });
});

test('a line: was is what was shown; changed only when something differs', () => {
  assert.deepEqual(Object.keys(lineWas(home)).sort(), ['date', 'end', 'fromYear', 'kind', 'organization', 'place', 'text', 'title', 'toYear', 'type']);
  assert.equal(lineChanged(home, { type: 'home', place: 'Millbrook, Ohio', fromYear: 1980, toYear: 1990 }), false);
  assert.equal(lineChanged(home, { type: 'home', place: { name: 'Millbrook, Ohio', cc: 'US' }, fromYear: 1980, toYear: 1991 }), true);
  assert.equal(lineChanged(job, { type: 'work', title: 'Teacher', organization: 'Millbrook High', date: '1990', end: '1995' }), false);
  assert.equal(lineChanged(job, { type: 'work', title: 'Head teacher', organization: 'Millbrook High', date: '1990', end: '1995' }), true);
});

test('each change belongs to a section', () => {
  const life = [home, job];
  assert.equal(sectionOf({ op: 'fields', fields: { born: { d: '1950' } }, was: {} }, life), 'born');
  assert.equal(sectionOf({ op: 'fields', fields: { about: 'x' }, was: {} }, life), 'about');
  assert.equal(sectionOf({ op: 'fields', fields: { sex: 'F' }, was: {} }, life), 'header');
  assert.equal(sectionOf({ op: 'portrait', mediaId: 'm1' }, life), 'header');
  assert.equal(sectionOf({ op: 'name-add', name: { kind: 'nickname', full: 'Kitty' } }, life), 'names');
  assert.equal(sectionOf({ op: 'life-add', item: { type: 'home', place: 'X' } }, life), 'homes');
  assert.equal(sectionOf({ op: 'life-remove', id: 'occ-1', reason: 'wrong' }, life), 'work');
  assert.equal(sectionOf({ op: 'life-remove', id: 'gone', reason: 'wrong' }, life), 'events');
});

test('a change in words, and the waiting chip', () => {
  assert.equal(changeWords({ op: 'fields', fields: { born: { d: '3 May 1950', p: 'Millbrook' } }, was: {} }), 'born 3 May 1950, Millbrook');
  assert.equal(changeWords({ op: 'life-add', item: { type: 'home', place: 'Leeds', fromYear: 1980, toYear: 1990 } }), 'home in Leeds, 1980 to 1990');
  assert.equal(changeWords({ op: 'life-remove', id: 'self-1', reason: 'x' }, [home]), 'taking away the home in Millbrook, Ohio');
  const now = Date.parse('2026-12-25T15:00:00Z');
  const c: ChangeView = { id: 's1', summary: '', op: { op: 'fields', fields: { born: { d: '1950' } }, was: {} }, sources: [], created: '2026-12-25T09:00:00Z', by: { name: 'Kit', mine: true }, state: 'waiting', waitingOn: [], canWithdraw: true };
  assert.equal(waitingWords(c, [], now), 'Waiting for an administrator: born 1950 (you sent this today).');
  assert.equal(sentWhen('2026-12-24T22:00:00Z', now), 'yesterday');
  assert.equal(sentWhen('2026-05-03T10:00:00Z', now), 'on 3 May 2026');
});

test('what the top of edit mode says, and whether a change waits', () => {
  assert.match(outcomeWords({ edit: true, outcome: 'at-once' }), /^New things you add show straight away\. Changes to what is already on your page are checked by an administrator first\.$/);
  assert.match(outcomeWords({ edit: true, outcome: 'admin', why: 'link_unconfirmed' }), /administrator/);
  const at = { edit: true, outcome: 'at-once' as const }, adm = { edit: true, outcome: 'admin' as const };
  assert.equal(changeWaits({ onChange: 'admin' }, true, at), true);
  assert.equal(changeWaits({ onChange: 'admin' }, false, at), false, 'an empty field filled in is new information');
  assert.equal(changeWaits({ onChange: 'at-once' }, true, adm), false);
  assert.equal(changeWaits({}, true, at), false, 'no flag: the page-level outcome');
  assert.equal(changeWaits(undefined, true, adm), true);
});

test('one line for a save of several changes', () => {
  assert.equal(resultWords(['your home'], ['your date of birth']), 'Saved your home. Your date of birth was sent to an administrator.');
  assert.equal(resultWords(['your name', 'your sex'], []), 'Saved your name and your sex.');
  assert.equal(resultWords([], ['your name']), 'Sent. An administrator will check it.');
  assert.equal(resultWords([], []), 'Nothing had changed.');
  assert.equal(opNoun({ op: 'fields', fields: { born: { d: '1950' } }, was: {} }), 'your date of birth');
  assert.equal(opNoun({ op: 'life-edit', id: 'x', item: { type: 'home', place: 'X' } }), 'your home');
});

test('About: the count, and its heading', () => {
  assert.equal(countWords(12, 1200), '12 of 1,200 characters');
  assert.equal(countWords(1210, 1200), '10 characters too many (1,210 of 1,200)');
  assert.equal(aboutHeading({ by: { id: 'k', name: 'Kit Alder' }, own: true }, 'Kit', false), 'In Kit’s own words');
  assert.equal(aboutHeading({ by: { id: 'k', name: 'Kit Alder' }, own: true }, 'Kit', true), 'In your own words');
  assert.equal(aboutHeading({ by: { id: 'l', name: 'Lee Alder' }, own: false }, 'Kit', false), 'Written by Lee Alder');
});

test('reading the person answer, and picture addresses', () => {
  assert.deepEqual(ownOf({ about: { text: 'Hi', by: { id: 'k', name: 'Kit' }, own: true }, fieldSources: { born: [100001, 'x', -2], name: [] } }), { about: { text: 'Hi', by: { id: 'k', name: 'Kit' }, own: true }, fieldSources: { born: [100001] } });
  assert.deepEqual(ownOf({ about: null }), { about: null, fieldSources: {} });
  assert.deepEqual(ownOf('nonsense'), { about: null, fieldSources: {} });
  assert.equal(pictureUrl('p/abc.jpg'), '/api/media/file/abc.jpg');
  assert.equal(pictureUrl('/api/media/file/abc.jpg'), '/api/media/file/abc.jpg');
  assert.equal(pictureUrl('p/../x'), '');
  assert.equal(pictureUrl(null), '');
});

test('a fact known only by family statements', () => {
  const S = { 1: { kind: 'vital' }, 100001: { kind: 'family-statement', checked: 'statement' } };
  assert.equal(statementOnly([100001], S), true);
  assert.equal(statementOnly([100001, 1], S), false);
  assert.equal(statementOnly([], S), false);
  assert.equal(statementOnly([5], S), false, 'unknown sources say nothing');
});

test('"How do you know?": what each choice sends, and what stops it', () => {
  const d: SourceDraft = { choice: 'self', url: '', linkTitle: '', title: '', citation: '', quote: '', sourceKind: '', n: null, note: '' };
  assert.deepEqual(sourceOf(d), { ref: { kind: 'self' }, problems: [] });
  assert.deepEqual(sourceOf({ ...d, note: 'I was there' }).ref, { kind: 'self', note: 'I was there' });
  assert.deepEqual(sourceOf({ ...d, choice: 'link' }).problems.map((p) => p.part), ['url', 'linkTitle']);
  assert.deepEqual(sourceOf({ ...d, choice: 'link', url: 'javascript:alert(1)', linkTitle: 'x' }).problems.map((p) => p.part), ['url']);
  assert.deepEqual(sourceOf({ ...d, choice: 'link', url: 'https://example.org/obit', linkTitle: 'Obituary', quote: 'born in <Leeds>' }).ref, { kind: 'link', url: 'https://example.org/obit', title: 'Obituary', quote: 'born in <Leeds>' });
  assert.deepEqual(sourceOf({ ...d, choice: 'citation', title: 'Birth certificate', citation: 'GRO 1950 Q2', sourceKind: 'vital' }).ref, { kind: 'citation', title: 'Birth certificate', citation: 'GRO 1950 Q2', sourceKind: 'vital' });
  assert.deepEqual(sourceOf({ ...d, choice: 'citation', title: 'x', citation: 'y', sourceKind: 'family-statement' }).ref, { kind: 'citation', title: 'x', citation: 'y' });
  assert.deepEqual(sourceOf({ ...d, choice: 'citation', title: '<b>' }).problems.map((p) => p.part), ['title', 'citation']);
  assert.deepEqual(sourceOf({ ...d, choice: 'existing' }).problems.map((p) => p.part), ['n']);
  assert.deepEqual(sourceOf({ ...d, choice: 'existing', n: 12, note: 'p. 4' }).ref, { kind: 'existing', n: 12, note: 'p. 4' });
  assert.equal(sourceSaid({ kind: 'existing', n: 12 }, { 12: 'Census 1900' }), 'Source 12: Census 1900');
  assert.equal(sourceSaid({ kind: 'self' }), 'I know this myself');
});

const greta = { id: 'greta', name: 'Greta Voss' }, emil = { id: 'emil', name: 'Emil Linden' };

test('someone else\'s page: who will be asked, who confirms, what the section says after sending', () => {
  const subj = { edit: true, outcome: 'admin' as const, approval: { needs: 'subject' as const, by: [greta] } };
  const par = { edit: true, outcome: 'admin' as const, approval: { needs: 'parent' as const, by: [emil, greta] } };
  const adm = { edit: true, outcome: 'admin' as const, approval: { needs: 'admin' as const, by: [] } };
  const own = { edit: true, outcome: 'at-once' as const, approval: { needs: 'parent' as const, by: [emil] } };
  assert.equal(approvalWords(subj, 'Greta'), 'Greta will be asked to agree to each change.');
  assert.equal(approvalWords(par, 'Tess'), 'Emil and Greta will be asked to agree to each change to Tess’s page.');
  assert.equal(approvalWords(adm, 'Abel'), 'An administrator checks each change.');
  assert.equal(approvalWords(own, 'Tess'), 'New things you add show straight away; an administrator checks changes to what is already there.');
  assert.match(approvalWords({ edit: false, why: 'link_unconfirmed', outcome: 'admin' }, 'Greta'), /once an administrator has confirmed/);
  assert.equal(confirmer(subj), 'Greta');
  assert.equal(confirmer(adm), 'an administrator');
  assert.equal(sentWords(subj), 'Sent. Greta will be asked to agree to it.');
  assert.equal(sentWords(adm, 2), 'Sent. An administrator will check them.');
  assert.equal(namesAnd(['A', 'B', 'C']), 'A, B and C');
});

test('who a waiting change waits for', () => {
  assert.equal(waitingFor({ needs: 'subject', waitingOn: [greta] }), 'Waiting for Greta to agree');
  assert.equal(waitingFor({ needs: 'admin', agreed: true, waitingOn: [] }, 'Greta'), 'Greta agreed. Waiting for an administrator');
  assert.equal(waitingFor({ needs: 'admin', waitingOn: [] }), 'Waiting for an administrator');
});

test('a change before and after, in words', () => {
  assert.deepEqual(changeRows({ before: { born: { d: '1984' } }, after: { born: { d: '3 May 1984' } } }), [{ label: 'Date of birth', before: '1984', after: '3 May 1984' }]);
  assert.deepEqual(changeRows({ before: { born: { d: '1984', p: 'Dunmere' } }, after: { born: { d: '1985', p: 'Leeds' } } }), [{ label: 'Born', before: '1984, Dunmere', after: '1985, Leeds' }]);
  assert.deepEqual(changeRows({ before: { sex: 'F' }, after: { sex: 'U' } }), [{ label: 'Sex', before: 'Female', after: 'Not recorded' }]);
  assert.deepEqual(changeRows({ before: { birthSurname: null }, after: { birthSurname: 'Voss' } }), [{ label: 'Surname at birth', before: '', after: 'Voss' }]);
  assert.deepEqual(changeRows({ before: null, after: { kind: 'married', full: 'Clara Rowan', fromYear: 2010 } }), [{ label: 'Married name', before: '', after: 'Clara Rowan, from 2010' }]);
  assert.deepEqual(changeRows({ before: { type: 'home', place: 'Leeds', fromYear: 1980, toYear: 1990 }, after: null }), [{ label: 'Home', before: 'Leeds, 1980 to 1990', after: '' }]);
  assert.deepEqual(changeRows({ before: null, after: { type: 'work', title: 'Teacher', organization: 'Millbrook High', date: '1990', place: { name: 'Millbrook', cc: 'US' } } }), [{ label: 'Work', before: '', after: 'Teacher, Millbrook High, Millbrook, 1990' }]);
  assert.equal(lineWords({ type: 'event', title: 'Confirmed', date: '1998' }), 'Confirmed, 1998');
});

test('what became of a change, for its sender', () => {
  const base: ProfileChangeItem = { id: 's', personId: 'greta', person: greta, summary: 'Born: 1950', before: null, after: null, sources: [], sourceLines: [], created: '', by: { name: 'Clara', person: null, mine: true }, state: 'waiting', needs: 'subject', expected: [greta], agreed: [], critical: false, unverified: false };
  assert.equal(outcomeOf(base), 'Waiting for Greta to agree.');
  assert.equal(outcomeOf({ ...base, agreed: [{ person: greta, role: 'subject', at: null }], needs: 'admin' }), 'Greta agreed. Waiting for an administrator.');
  assert.equal(outcomeOf({ ...base, state: 'declined', decidedRole: 'subject', note: 'Wrong year' }), 'Not accepted by Greta: “Wrong year”');
  assert.equal(outcomeOf({ ...base, state: 'applied', decidedRole: 'admin' }), 'Approved by an administrator. It shows on the page.');
  assert.equal(outcomeOf({ ...base, state: 'withdrawn' }), 'You took it back.');
});

test('the reason for turning a change down, and the prompt', () => {
  assert.match(reasonProblem('no'), /at least 3/);
  assert.equal(reasonProblem('That is not correct'), '');
  assert.match(reasonProblem('x'.repeat(301)), /At most 300/);
  assert.match(reasonProblem('a <b>'), /Plain text/);
  assert.equal(promptWords(1), 'A suggested change to your page is waiting for you.');
  assert.equal(promptWords(2), '2 suggested changes to your page are waiting for you.');
});

test('a line of the profile and its entry in "A life over time" share a key', () => {
  assert.equal(itemKey({ type: 'home', fromYear: 2002, title: '', text: '', place: 'Millbrook, Ohio' }), entryKey({ type: 'self', kind: 'residence', year: 2002, text: '', placeText: 'Millbrook, Ohio' }));
  assert.equal(itemKey({ type: 'home', fromYear: null, title: '', text: '', place: 'Harwell, Ohio' }), entryKey({ type: 'home', kind: 'residence', year: null, text: '', placeText: 'Harwell, Ohio' }));
  assert.equal(itemKey({ type: 'work', fromYear: 2009, title: 'Music teacher', text: '', place: '' }), entryKey({ type: 'occupation', kind: 'occupation', year: 2009, text: 'Music teacher', placeText: '', occupation: { title: 'Music teacher' } }));
  assert.equal(itemKey({ type: 'event', fromYear: 2002, title: 'Graduated', text: '', place: 'Dunmere' }), entryKey({ type: 'milestone', kind: 'education', year: 2002, text: 'Graduated', placeText: 'Dunmere', milestone: { title: 'Graduated' } }));
  assert.equal(entryKey({ type: 'picture', kind: 'picture', year: 2000, text: '', placeText: '' }), null);
});

test('the research\'s words for a birth or death in the life view match the timeline line', () => {
  assert.equal(entryKey({ type: 'fact', kind: 'birth', year: 1915, text: 'Born at Millbrook', placeText: 'Millbrook, Ohio' }), itemKey({ type: 'event', fromYear: 1915, title: 'Born at Millbrook', text: 'Born at Millbrook', place: '' }));
  assert.equal(entryKey({ type: 'fact', kind: 'birth', year: 1984, text: '', placeText: 'Dunmere' }), null);
});

test('the new facts: their section, their words, before and after', () => {
  assert.equal(sectionOf({ op: 'fields', fields: { died: { d: '1955' } }, was: {} }, []), 'died');
  assert.equal(sectionOf({ op: 'fields', fields: { living: false }, was: {} }, []), 'died');
  assert.equal(sectionOf({ op: 'fields', fields: { summary: 'x' }, was: {} }, []), 'text');
  assert.equal(sectionOf({ op: 'paragraph-edit', index: 1, text: 'x', was: 'y' }, []), 'para');
  assert.equal(changeWords({ op: 'fields', fields: { died: { d: '1955', p: 'Leeds' }, living: false }, was: {} }), 'died 1955, Leeds; has died');
  assert.equal(changeWords({ op: 'paragraph-remove', index: 0, reason: 'x', was: 'y' }), 'taking away a paragraph');
  assert.deepEqual(changeRows({ before: { died: { d: '9 Oct 1955' } }, after: { died: { d: '8 Oct 1955' } } }), [{ label: 'Date of death', before: '9 Oct 1955', after: '8 Oct 1955' }]);
  assert.deepEqual(changeRows({ before: { index: 1, text: 'Old' }, after: { index: 1, text: 'New' } }), [{ label: 'A paragraph of the life story', before: 'Old', after: 'New' }]);
  assert.deepEqual(changeRows({ before: { status: 'confirmed' }, after: { status: 'probable' } }), [{ label: 'How sure the record is', before: 'Confirmed', after: 'Probable' }]);
  assert.equal(changeWaits({ onChange: 'subject' }, true, { edit: true, outcome: 'admin' }), true);
});

test('a link: what saving does, the chip while it waits, and the marriage line', () => {
  const base = { admin: false, own: true, remove: false, add: null, onChange: 'subject' as const, first: 'Clara', other: 'Greta' };
  assert.equal(linkWhat({ ...base, admin: true, remove: true }), 'Shows straight away. It is kept in the change log.');
  assert.match(linkWhat({ ...base, remove: true }), /^An administrator checks every removal/);
  assert.match(linkWhat({ ...base, add: 'new' }), /someone new/);
  assert.equal(linkWhat(base), 'It shows once Greta agrees. An administrator answers if nobody can for them.');
  assert.equal(linkWhat({ ...base, own: false, alsoAdmin: true }), 'It shows once Clara and Greta agree and an administrator has checked it.');
  const greta = [{ id: 'greta-voss', name: 'Greta Voss' }];
  assert.equal(linkWaitWords({ needs: 'subject', waitingOn: greta }, 'clara-linden'), 'Waiting for Greta to agree');
  assert.equal(linkWaitWords({ needs: 'subject', waitingOn: greta }, 'greta-voss'), 'Waiting for your answer');
  assert.equal(linkWaitWords({ needs: 'admin', waitingOn: [] }), 'Waiting for an administrator');
  /* the sender's own side counts as agreed: a link's words never say so */
  const op = { op: 'connection-remove' as const, relation: 'parent' as const, otherId: 'x', reason: '' };
  assert.equal(waitingFor({ needs: 'admin', agreed: true, waitingOn: [], op }), 'Waiting for an administrator');
  assert.equal(twoParentsWords('parent', 'Tess'), 'Tess already has two birth parents on record. Choose another kind: adoptive, step or foster parent.');
  assert.equal(unusualWords('Greta', 'Tess', 2000, 2011), 'Greta would have been 11 when Tess was born. Is that right?');
  assert.equal(marriedWhen('12 June 1950, Millbrook', '12 June 1950', ''), '12 June 1950, Millbrook');
  assert.equal(marriedWhen('12 June 1950, Millbrook', '1951', ''), '1951, Millbrook');
  assert.equal(marriedWhen('12 June 1950 (by licence)', '1951', ''), '1951');
  assert.equal(marriedWhen('Millbrook', '1951', ''), '1951, Millbrook');
  assert.equal(marriedWhen('12 June 1950, Millbrook', '1951', 'Ohio'), '1951, Ohio');
  assert.equal(marriedWhen('at Millbrook', '', ''), 'at Millbrook');
  assert.equal(marriedWhen('12 June 1950', '', ''), '');
});
