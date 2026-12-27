/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/* The story's text between its document and the editor, and the keys that keep it whole (story-text.ts). No page:
   ProseMirror's state alone. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import type { Command, Transaction } from 'prosemirror-state';
import type { DecorationSet, EditorView } from 'prosemirror-view';
import { baseKeymap, chainCommands } from 'prosemirror-commands';
import { setKind } from './richtext.ts';
import { STORY_MAX, marksOf, parseStory, rewriteStory, serialiseStory } from './story-md.ts';
import { chosenWords, fromEditor, insertSource, removeSource, removeSources, replaceSource, sourceMarks, storyText, toEditor } from './story-text.ts';

const ext = storyText({ it: 'story', max: STORY_MAX, picture: () => null, card: () => '', source: () => '', cite: () => undefined, note: () => undefined, press: () => undefined, say: () => undefined });
const EVERYTHING = '# Big *line*\n\n## A heading\n\nWhen **bees** came, [Gus](person:gus) ran.[^1] See [this](https://example.org/a).\n\n- a\n- b [^2]\n\n3. c\n4. d\n\n> One.\n>\n> Two.\n> — Ada, 1950 [^2]\n\n![Cap *it*](picture:p-1)\n\n::person ned | He kept it\n\n::place v1\n\n::journey j-1\n\nThe end.';

/* the state with the cursor after `words` (or, with `to`, those words chosen) */
function at(md: string, words: string, o: { start?: boolean; all?: boolean } = {}): EditorState {
  const doc = toEditor(parseStory(md));
  let a = -1;
  doc.descendants((n, pos) => { const i = n.isText ? (n.text || '').indexOf(words) : -1; if (i >= 0 && a < 0) a = pos + i; });
  const z = a + words.length;
  return EditorState.create({ doc, selection: TextSelection.create(doc, o.start || o.all ? a : z, o.start ? a : z), plugins: [...ext.plugins] });
}
const press = (s: EditorState, key: string): EditorState => { let out = s; const own = ext.keys[key], base = baseKeymap[key]; (own ? chainCommands(own, base) : base)(s, (tr) => { out = s.apply(tr); }); return out; };
const run = (s: EditorState, c: Command): EditorState => { let out = s; c(s, (tr) => { out = s.apply(tr); }); return out; };
const type = (s: EditorState, text: string): EditorState => s.apply(s.tr.insertText(text));
const md = (s: EditorState): string => serialiseStory(fromEditor(s.doc));

test('a story goes into the editor and comes back the same', () => {
  assert.equal(serialiseStory(fromEditor(toEditor(parseStory(EVERYTHING)))), EVERYTHING);
  const odd = 'One\nline.\n\n\n![](picture:a)\nTwo';
  assert.equal(rewriteStory(fromEditor(toEditor(parseStory(odd))), odd), odd);
  toEditor(parseStory(EVERYTHING)).check();
  assert.equal(serialiseStory(fromEditor(toEditor([]))), '');
});

test('there is a line to write on after a picture, a card or a quote at the end', () => {
  for (const end of ['![](picture:a)', '::person b', '> c']) assert.equal(toEditor(parseStory('x\n\n' + end)).lastChild?.type.name, 'paragraph');
});

test('Enter in a quote parts it, on an empty line goes on to who said it, and from there leaves it', () => {
  let s = press(at('> One.', 'One.'), 'Enter');
  s = press(type(s, 'Two.'), 'Enter');
  s = press(s, 'Enter');
  assert.equal(s.selection.$from.parent.type.name, 'quote_by');
  s = type(press(type(s, 'Ada'), 'Enter'), 'After.');
  assert.equal(md(s), '> One.\n>\n> Two.\n> — Ada\n\nAfter.');
  s.doc.check();
});

test('Enter in a caption, or on a picture, goes to the line after it', () => {
  assert.equal(md(type(press(at('![cap](picture:a)\n\nold', 'ca'), 'Enter'), 'new')), '![cap](picture:a)\n\nnew\n\nold');
  let s = at('::person b\n\nold', 'old');
  s = s.apply(s.tr.setSelection(NodeSelection.create(s.doc, 0)));
  assert.equal(md(type(press(s, 'Enter'), 'new')), '::person b\n\nnew\n\nold');
});

test('Backspace chooses the picture or card before, and a second one takes it away; a caption is not joined to the text', () => {
  let s = press(at('a\n\n::person b\n\nold', 'old', { start: true }), 'Backspace');
  assert.ok(s.selection instanceof NodeSelection);
  assert.equal(md(s), 'a\n\n::person b\n\nold');
  assert.equal(md(press(s, 'Backspace')), 'a\n\nold');
  s = press(at('a\n\n![cap](picture:x)\n\nb', 'cap', { start: true }), 'Backspace');
  assert.ok(s.selection instanceof NodeSelection);
  assert.equal(md(press(at('![cap](picture:x)\n\nb', 'cap'), 'Delete')), '![cap](picture:x)\n\nb');
  assert.equal(md(press(at('> q\n> — by\n\nb', 'q'), 'Delete')), '> q\n> — by\n\nb');
  assert.ok(press(at('b\n\n::place v', 'b'), 'Delete').selection instanceof NodeSelection);
});

test('Quote makes a quote with a line for who said it, and takes it off again without losing words', () => {
  const quote = setKind('blockquote'), made = run(at('one\n\ntwo\n\nthree', 'two'), quote);
  assert.equal(made.doc.child(1).childCount, 2);
  assert.equal(md(made), 'one\n\n> two\n\nthree');
  assert.equal(md(run(made, quote)), 'one\n\ntwo\n\nthree');
  assert.equal(md(run(at('> q\n> — Ada', 'q'), quote)), 'q\n\nAda');
  assert.equal(md(run(at('> a\n>\n> b\n> — Ada', 'a'), quote)), 'a\n\n> b\n> — Ada');
  made.doc.check();
});

test('a change of look passes over pictures and cards', () => {
  const s = at('one\n\n![c](picture:p)\n\n::person b\n\ntwo', 'one'), all = s.apply(s.tr.setSelection(TextSelection.create(s.doc, 1, s.doc.content.size - 1)));
  assert.equal(md(run(all, setKind('heading'))), '## one\n\n![c](picture:p)\n\n::person b\n\n## two');
  assert.equal(md(run(all, setKind('bullet_list'))), '- one\n\n![c](picture:p)\n\n::person b\n\n- two');
});

test('the words a link to a person goes on', () => {
  assert.equal(chosenWords(at('hello Gus', 'Gus', { all: true }).reconfigure({}))?.words, 'Gus');
  assert.equal(chosenWords(at('hello Gus', 'Gus')), null);
  assert.deepEqual(chosenWords(at('hello [Gus](person:gus) there', 'Gu')), { from: 7, to: 10, words: 'Gus', person: 'gus' });
});

/* a stand-in for the page: what is done to the text, without drawing it */
const viewOf = (s: EditorState): EditorView => { const v = { state: s, dispatch(tr: Transaction) { v.state = v.state.apply(tr); }, focus: () => undefined }; return v as unknown as EditorView; };
const numbersOf = (s: EditorState): unknown[] => { const set = ext.plugins[0].props.decorations?.call(ext.plugins[0], s) as DecorationSet; return set.find().map((d) => (d.spec as { no: number }).no); };

test('a mark goes against the word before the cursor, once, and shows the reader’s number', () => {
  const v = viewOf(at('One.[^40] Two. ', 'Two.'));
  assert.equal(insertSource(v, 'mill-ledger'), true);
  assert.equal(insertSource(v, 'mill-ledger'), false, 'not twice in one place');
  assert.equal(insertSource(v, 40), true);
  assert.equal(md(v.state), 'One.[^40] Two.[^mill-ledger][^40]');
  assert.deepEqual(numbersOf(v.state), [1, 2, 1]);
  /* the first of them gone, the others count anew */
  removeSource(v, sourceMarks(v.state.doc)[0].at);
  assert.deepEqual(numbersOf(v.state), [1, 2]);
  replaceSource(v, sourceMarks(v.state.doc)[0].at, 7);
  assert.equal(md(v.state), 'One. Two.[^7][^40]');
  removeSources(v, 40);
  assert.equal(md(v.state), 'One. Two.[^7]');
  v.state.doc.check();
});

test('a mark in every kind of place comes back as it was', () => {
  const all = '# Big[^a]\n\n- x[^b][^3]\n\n> q[^a]\n> — by [^c]\n\n![cap[^3]](picture:p)';
  assert.equal(serialiseStory(fromEditor(toEditor(parseStory(all)))), all);
  assert.deepEqual(sourceMarks(toEditor(parseStory(all))).map((x) => x.mark), marksOf(parseStory(all)));
});
