/* The text of a story, or of a life story, in the rich editor (richtext.ts), with a schema that is exactly their
   grammar (story-md.ts). A picture shows as the picture with its caption under it, a card as the card, a
   source as its small number, a link to a person as a link, a quote with a line for who it is from. Pictures, cards
   and source marks are whole things: they are chosen, moved and taken away, never typed into.

   Loaded with the editor, as part of its chunk (story-desk.ts imports it when one is opened). */
import { Fragment, Schema, Slice } from 'prosemirror-model';
import type { Mark, Node as PNode, NodeSpec } from 'prosemirror-model';
import { NodeSelection, Plugin, TextSelection } from 'prosemirror-state';
import type { Command, EditorState, Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { EditorView, NodeView } from 'prosemirror-view';
import { joinBackward } from 'prosemirror-commands';
import { isMark, safeHref } from './md.ts';
import type { Run } from './md.ts';
import { linkRange, schema as base, setKind } from './richtext.ts';
import type { ExtraTool, RichExtension } from './richtext.ts';
import { parseStory, personOf, rewriteStory, wordsOf } from './story-md.ts';
import type { CardKind, SourceMark, StoryDoc } from './story-md.ts';
import { isKey, numbered } from './story-sources.ts';

const same = (name: string): NodeSpec => (base.spec.nodes as unknown as { get(k: string): NodeSpec }).get(name);
const mark = (name: string): NonNullable<ConstructorParameters<typeof Schema>[0]['marks']> => (base.spec.marks as unknown as { get(k: string): never }).get(name);
const attr = (el: HTMLElement, name: string): string => el.getAttribute(name) || '';

export const storySchema = new Schema({
  nodes: {
    doc: same('doc'),
    paragraph: same('paragraph'),
    big: same('big'),
    heading: same('heading'),
    blockquote: { group: 'block', content: 'quote_text+ quote_by', defining: true, isolating: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
    quote_text: { content: 'inline*', parseDOM: [{ tag: 'p', context: 'blockquote/', priority: 60 }], toDOM: () => ['p', 0] },
    quote_by: { content: 'inline*', defining: true, parseDOM: [{ tag: 'p[data-by]', priority: 70 }], toDOM: () => ['p', { class: 'st-by', 'data-by': '1' }, 0] },
    bullet_list: same('bullet_list'),
    ordered_list: same('ordered_list'),
    list_item: same('list_item'),
    /* `ref`: "picture:<id>" or "upload:<id>"; what is in it is the caption */
    picture: {
      group: 'block', content: 'inline*', isolating: true, defining: true, selectable: true, attrs: { ref: { validate: 'string' } },
      parseDOM: [{ tag: 'figure[data-ref]', contentElement: 'figcaption', getAttrs: (el) => (/^(picture|upload):[^()\s]+$/.test(attr(el, 'data-ref')) ? { ref: attr(el, 'data-ref') } : false) }],
      toDOM: (n) => ['figure', { 'data-ref': String(n.attrs.ref) }, ['figcaption', 0]],
    },
    card: {
      group: 'block', atom: true, selectable: true, attrs: { card: { validate: 'string' }, id: { validate: 'string' }, note: { default: '', validate: 'string' } },
      parseDOM: [{ tag: 'div[data-card]', getAttrs: (el) => (/^(person|place|journey)$/.test(attr(el, 'data-card')) && attr(el, 'data-id') ? { card: attr(el, 'data-card'), id: attr(el, 'data-id'), note: attr(el, 'data-note') } : false) }],
      toDOM: (n) => ['div', { 'data-card': String(n.attrs.card), 'data-id': String(n.attrs.id), 'data-note': String(n.attrs.note) }],
    },
    text: { group: 'inline' },
    source: {
      /* `mark`: the number of a source of the record, or the key of a new one */
      group: 'inline', inline: true, atom: true, selectable: true, marks: '', attrs: { mark: { validate: 'number|string' } },
      parseDOM: [{ tag: 'sup[data-source]', getAttrs: (el) => { const s = attr(el, 'data-source'); return /^[1-9]\d{0,8}$/.test(s) ? { mark: Number(s) } : isKey(s) ? { mark: s } : false; } }],
      toDOM: (n) => ['sup', { 'data-source': String(n.attrs.mark) }],
    },
  },
  marks: {
    link: {
      attrs: { href: {} }, inclusive: false,
      parseDOM: [{ tag: 'a[href]', getAttrs: (el) => { const to = attr(el, 'href'), href = personOf(to) ? to : safeHref(to); return href ? { href } : false; } }],
      toDOM: (m) => ['a', { href: String(m.attrs.href), rel: 'noopener noreferrer', ...(personOf(String(m.attrs.href)) ? { class: 'st-who' } : {}) }, 0],
    },
    strong: mark('strong'),
    em: mark('em'),
  },
} as ConstructorParameters<typeof Schema>[0]);
const N = storySchema.nodes, M = storySchema.marks;

/* ---------- between the story's tree and the editor's ---------- */

const inlineOf = (runs: readonly Run[]): PNode[] => runs.filter((r) => r.text || isMark(r)).map((r) => {
  if (isMark(r)) return N.source.create({ mark: r.note ?? r.key });
  const marks: Mark[] = [];
  if (r.href) marks.push(M.link.create({ href: r.href }));
  if (r.b) marks.push(M.strong.create());
  if (r.i) marks.push(M.em.create());
  return storySchema.text(r.text.replace(/\n/g, ' '), marks);
});
export function toEditor(tree: StoryDoc): PNode {
  const blocks = tree.map((b): PNode => {
    switch (b.type) {
      case 'ul': case 'ol': return N[b.type === 'ul' ? 'bullet_list' : 'ordered_list'].create(b.type === 'ol' && b.start !== undefined ? { order: b.start } : null, b.items.map((r) => N.list_item.create(null, N.paragraph.create(null, inlineOf(r)))));
      case 'quote': return N.blockquote.create(null, [...b.paras.map((r) => N.quote_text.create(null, inlineOf(r))), N.quote_by.create(null, inlineOf(b.by || []))]);
      case 'picture': return N.picture.create({ ref: b.ref }, inlineOf(b.caption));
      case 'card': return N.card.create({ card: b.card, id: b.id, note: b.note || '' });
      default: return N[b.type === 'big' ? 'big' : b.type === 'h' ? 'heading' : 'paragraph'].create(null, inlineOf(b.runs));
    }
  });
  if (!blocks.length || needsAfter(blocks[blocks.length - 1])) blocks.push(N.paragraph.create());
  return N.doc.create(null, blocks);
}
function runsOf(node: PNode): Run[] {
  const out: Run[] = [];
  node.forEach((c) => {
    if (c.type === N.source) { const mark = c.attrs.mark as SourceMark; out.push({ text: '', ...(typeof mark === 'number' ? { note: mark } : { key: mark }) }); return; }
    const link = c.marks.find((m) => m.type === M.link);
    out.push({ text: c.text || '', ...(c.marks.some((m) => m.type === M.strong) ? { b: true as const } : {}), ...(c.marks.some((m) => m.type === M.em) ? { i: true as const } : {}), ...(link ? { href: String(link.attrs.href) } : {}) });
  });
  return out;
}
export function fromEditor(doc: PNode): StoryDoc {
  const out: StoryDoc = [];
  doc.forEach((n) => {
    if (n.type === N.bullet_list || n.type === N.ordered_list) {
      const items: Run[][] = [];
      n.forEach((li) => { items.push(runsOf(li.child(0))); });
      out.push(n.type === N.bullet_list ? { type: 'ul', items } : { type: 'ol', items, start: Number(n.attrs.order) });
    } else if (n.type === N.blockquote) {
      const paras: Run[][] = [];
      let by: Run[] = [];
      n.forEach((q) => { if (q.type === N.quote_by) by = runsOf(q); else paras.push(runsOf(q)); });
      out.push({ type: 'quote', paras, by });
    } else if (n.type === N.picture) out.push({ type: 'picture', ref: String(n.attrs.ref), caption: runsOf(n) });
    else if (n.type === N.card) out.push({ type: 'card', card: n.attrs.card as CardKind, id: String(n.attrs.id), note: String(n.attrs.note) });
    else out.push({ type: n.type === N.big ? 'big' : n.type === N.heading ? 'h' : 'p', runs: runsOf(n) });
  });
  return out;
}

/* ---------- whole things: pictures, cards and quotes ---------- */

const whole = (n: PNode | null | undefined): boolean => !!n && (n.type === N.picture || n.type === N.card || n.type === N.blockquote);
/* there is always a line to write on after one of these */
const needsAfter = whole;

/** Where the top block the cursor is in stands. */
function topAt(state: EditorState): { node: PNode; at: number } {
  const s = state.selection;
  if (s instanceof NodeSelection && s.$from.depth === 0) return { node: s.node, at: s.from };
  const at = s.$to.depth ? s.$to.before(1) : Math.min(s.to, state.doc.content.size - (state.doc.lastChild as PNode).nodeSize);
  return { node: state.doc.nodeAt(at) as PNode, at };
}
/** Puts a picture or a card after the block the cursor is in (in place of an empty line); writing goes on on the line after it. */
export function insertBlock(view: EditorView, node: PNode): void {
  const { node: top, at } = topAt(view.state), empty = top.type === N.paragraph && !top.content.size, tr = view.state.tr;
  const to = empty ? at : at + top.nodeSize;
  if (empty) tr.replaceWith(at, at + top.nodeSize, node); else tr.insert(to, node);
  const after = to + node.nodeSize, next = tr.doc.nodeAt(after);
  if (!next || next.type !== N.paragraph) tr.insert(after, N.paragraph.create());
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
  view.focus();
}
export const pictureNode = (ref: string, caption: readonly Run[] | string): PNode => N.picture.create({ ref }, inlineOf(typeof caption === 'string' ? (caption ? [{ text: caption }] : []) : caption));
export const cardNode = (card: CardKind, id: string, note = ''): PNode => N.card.create({ card, id, note });

/** The mark of a source, where the cursor is (after what is chosen); false when that source is cited there already. */
export function insertSource(view: EditorView, mark: SourceMark): boolean {
  let { selection } = view.state;
  if (!selection.$to.parent.inlineContent) selection = TextSelection.near(selection.$to, -1);
  /* it stands against the word it supports, not after the space that follows */
  let at = selection.to;
  const before = selection.$to.parent.textBetween(0, selection.$to.parentOffset, '', '\ufffc');
  if (selection.empty && /\S[ \u00a0]$/.test(before) && selection.$to.parentOffset === selection.$to.parent.content.size) at--;
  /* the marks that stand here together, on both sides of the cursor */
  const $at = view.state.doc.resolve(at), i = $at.index(), kids = $at.parent;
  let a = $at.textOffset ? -1 : i - 1, z = $at.textOffset ? kids.childCount : i;
  for (; a >= 0 && kids.child(a).type === N.source; a--) if (kids.child(a).attrs.mark === mark) return false;
  for (; z < kids.childCount && kids.child(z).type === N.source; z++) if (kids.child(z).attrs.mark === mark) return false;
  const tr = view.state.tr.insert(at, N.source.create({ mark }));
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(selection.to))).scrollIntoView());
  view.focus();
  return true;
}
/** Every mark in the text, in the order it is read, with where it stands. */
export function sourceMarks(doc: PNode): { mark: SourceMark; at: number }[] {
  const out: { mark: SourceMark; at: number }[] = [];
  doc.descendants((n, at) => { if (n.type === N.source) out.push({ mark: n.attrs.mark as SourceMark, at }); });
  return out;
}
/** All of it as it would be copied, pictures, cards and numbers included: the HTML gives it back in this editor, and the
    words anywhere else. */
export function copyOf(view: EditorView): { html: string; text: string } {
  const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.content.size));
  return { html: dom.innerHTML, text: wordsOf(fromEditor(view.state.doc)) };
}
/** Another source in place of the one marked at `at`. */
export function replaceSource(view: EditorView, at: number, mark: SourceMark): void {
  const tr = view.state.tr.setNodeMarkup(at, null, { mark });
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)));
  view.focus();
}
export function removeSource(view: EditorView, at: number): void { view.dispatch(view.state.tr.delete(at, at + 1)); view.focus(); }
/** Takes every mark of one source out of the text, in one step. */
export function removeSources(view: EditorView, mark: SourceMark): void {
  const tr = view.state.tr;
  sourceMarks(tr.doc).filter((x) => x.mark === mark).reverse().forEach((x) => { tr.delete(x.at, x.at + 1); });
  if (tr.docChanged) view.dispatch(tr);
}
/** The cursor after the mark at `at`. */
export function afterSource(view: EditorView, at: number): void { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at + 1))); }
/** The numbers and titles on the marks are read again. */
export function refreshSources(view: EditorView): void { view.dispatch(view.state.tr.setMeta('addToHistory', false)); }
/** The words chosen (or the link the cursor is in) that a link to a person would be put on. */
export function chosenWords(state: EditorState): { from: number; to: number; words: string; person: string } | null {
  const at = linkRange(state), { from, to, $from, $to } = state.selection;
  if (at && personOf(at.href)) return { from: at.from, to: at.to, words: state.doc.textBetween(at.from, at.to), person: personOf(at.href) };
  if (from === to || !$from.sameParent($to) || !$from.parent.inlineContent) return null;
  const words = state.doc.textBetween(from, to).trim();
  return words ? { from, to, words, person: '' } : null;
}
/** Makes words a link to someone; without any chosen, their name is written, linked. */
export function linkPerson(view: EditorView, at: { from: number; to: number } | null, id: string, name: string): void {
  const link = M.link.create({ href: 'person:' + id }), tr = view.state.tr;
  let end: number;
  if (at) { tr.removeMark(at.from, at.to, M.link).addMark(at.from, at.to, link); end = at.to; }
  else {
    let { selection } = view.state;
    if (!selection.$to.parent.inlineContent) selection = TextSelection.near(selection.$to, -1);
    tr.insert(selection.to, storySchema.text(name, [link]));
    end = selection.to + name.length;
  }
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end)).scrollIntoView());
  view.focus();
}
export function unlink(view: EditorView, at: { from: number; to: number }): void { view.dispatch(view.state.tr.removeMark(at.from, at.to, M.link)); view.focus(); }

/** Moves the block at `at` one place up or down; false when there is nowhere to go. */
function move(view: EditorView, at: number, by: -1 | 1): boolean {
  const { doc } = view.state, node = doc.nodeAt(at);
  if (!node) return false;
  const i = doc.resolve(at).index(0), other = doc.maybeChild(i + by);
  if (!other || (by > 0 && i + by === doc.childCount - 1 && other.type === N.paragraph && !other.content.size)) return false;
  const tr = view.state.tr.delete(at, at + node.nodeSize), to = by < 0 ? at - other.nodeSize : at + other.nodeSize;
  tr.insert(to, node);
  view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, to)).scrollIntoView());
  return true;
}
function take(view: EditorView, at: number): void {
  const node = view.state.doc.nodeAt(at);
  if (!node) return;
  const tr = view.state.tr.delete(at, at + node.nodeSize);
  view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(at, tr.doc.content.size)))));
  view.focus();
}

/* ---------- keys ---------- */

const select = (state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, at: number): true => { if (dispatch) dispatch(state.tr.setSelection(NodeSelection.create(state.doc, at)).scrollIntoView()); return true; };
/* a line to write on after the block that starts at `at`: the empty one that is there, or a new one */
const lineAfter = (state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, at: number): true => {
  if (!dispatch) return true;
  const end = at + (state.doc.nodeAt(at) as PNode).nodeSize, next = state.doc.nodeAt(end), tr = state.tr;
  if (!next || next.type !== N.paragraph || next.content.size) tr.insert(end, N.paragraph.create());
  dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView());
  return true;
};
const enter: Command = (state, dispatch) => {
  const s = state.selection, { $from } = s;
  if (s instanceof NodeSelection && s.node.type === N.source) return true;
  if (s instanceof NodeSelection && $from.depth === 0) return lineAfter(state, dispatch, s.from);
  const kind = $from.parent.type;
  if (kind === N.picture || kind === N.quote_by) return lineAfter(state, dispatch, $from.before(1));
  if (kind !== N.quote_text) return false;
  /* another paragraph of the quote */
  if (!s.empty || $from.parent.content.size) {
    if (!$from.sameParent(s.$to)) return false;
    if (dispatch) dispatch(state.tr.deleteSelection().split($from.pos, 1, [{ type: N.quote_text }]).scrollIntoView());
    return true;
  }
  const quote = $from.node(1), i = $from.index(1);
  /* an empty line at the end of a quote: on to who said it. An empty quote: an ordinary line again */
  if (quote.childCount === 2) return setKind('paragraph')(state, dispatch);
  if (i !== quote.childCount - 2) return false;
  if (dispatch) { const tr = state.tr.delete($from.before(), $from.after()); dispatch(tr.setSelection(TextSelection.create(tr.doc, $from.before() + 1)).scrollIntoView()); }
  return true;
};
const back: Command = (state, dispatch, view) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset || !$from.parent.isTextblock) return false;
  const kind = $from.parent.type;
  if (kind === N.picture) return select(state, dispatch, $from.before(1));
  if (kind === N.quote_by) { if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, $from.before() - 1))); return true; }
  if (kind === N.quote_text) return $from.index(1) ? joinBackward(state, dispatch, view) : setKind('paragraph')(state, dispatch);
  if ($from.depth !== 1) return false;
  const i = $from.index(0), prev = i ? state.doc.child(i - 1) : null;
  if (kind !== N.paragraph || !whole(prev)) return false;
  /* an empty line goes (unless it is the last), and what stands before it is chosen; a second press takes it away */
  const at = $from.before(1) - (prev as PNode).nodeSize;
  if ($from.parent.content.size || i === state.doc.childCount - 1) return select(state, dispatch, at);
  if (dispatch) { const tr = state.tr.delete($from.before(1), $from.after(1)); dispatch(tr.setSelection(NodeSelection.create(tr.doc, at)).scrollIntoView()); }
  return true;
};
const forward: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parentOffset < $from.parent.content.size) return false;
  const kind = $from.parent.type;
  if (kind === N.picture || kind === N.quote_by) return true;
  if (kind === N.quote_text) return $from.index(1) === $from.node(1).childCount - 2;
  const end = $from.after(1);
  return $from.depth === 1 && whole(state.doc.nodeAt(end)) ? select(state, dispatch, end) : false;
};

const PLACE: Record<string, string> = { picture: 'Write a caption (optional)', quote_by: 'Who said or wrote it, where and when (optional)' };
/* the number a reader will see on each mark, kept right as marks come, go and move */
const numbers = (host: StoryTextHost): Plugin => new Plugin({
  props: {
    decorations(state) {
      const all = sourceMarks(state.doc), list = numbered(all.map((x) => x.mark));
      return DecorationSet.create(state.doc, all.map((x) => Decoration.node(x.at, x.at + 1, {}, { no: list.find((c) => c.mark === x.mark)?.no, title: host.source(x.mark) })));
    },
    handleClickOn(view, _pos, node, at, _e, direct) { if (!direct || node.type !== N.source) return false; host.cite(view, at); return true; },
    /* a new source belongs to its own draft */
    transformPasted: (slice, view) => {
      const known = new Set(sourceMarks(view.state.doc).map((x) => x.mark));
      const clean = (f: Fragment): Fragment => { const out: PNode[] = []; f.forEach((n) => { if (n.type === N.source && typeof n.attrs.mark === 'string' && !known.has(n.attrs.mark) && !host.source(n.attrs.mark)) return; out.push(n.isLeaf ? n : n.copy(clean(n.content))); }); return Fragment.from(out); };
      return new Slice(clean(slice.content), slice.openStart, slice.openEnd);
    },
  },
});
const plugins = [
  new Plugin({
    appendTransaction(trs, _old, state): Transaction | null {
      return trs.some((t) => t.docChanged) && needsAfter(state.doc.lastChild) ? state.tr.insert(state.doc.content.size, N.paragraph.create()) : null;
    },
    props: {
      decorations(state) {
        const out: Decoration[] = [], { doc } = state;
        if (doc.childCount === 1 && doc.child(0).type === N.paragraph && !doc.child(0).content.size) out.push(Decoration.node(0, doc.child(0).nodeSize, { class: 'st-empty', 'data-ph': 'Start writing here' }));
        doc.descendants((n, at) => { if (PLACE[n.type.name] && !n.content.size) out.push(Decoration.node(at, at + n.nodeSize, { class: 'st-empty', 'data-ph': PLACE[n.type.name] })); return !n.isTextblock; });
        return DecorationSet.create(doc, out);
      },
      /* a mark is not typed over: what is typed goes after it (below); typing while a picture or a card is chosen writes after it, never in its place (a phone's keyboard says so
         only with `beforeinput`) */
      handleDOMEvents: {
        beforeinput: (view, e) => {
          const s = view.state.selection;
          if (s instanceof NodeSelection && s.node.type === N.source && /^insert(Text|CompositionText|ReplacementText)$/.test(e.inputType)) { afterSource(view, s.from); return false; }
          if (!(s instanceof NodeSelection) || s.$from.depth !== 0 || !/^insert(Text|CompositionText|ReplacementText)$/.test(e.inputType)) return false;
          e.preventDefault();
          lineAfter(view.state, view.dispatch, s.from);
          if (e.data) view.dispatch(view.state.tr.insertText(e.data));
          return true;
        },
      },
      handleTextInput(view, _from, _to, text) {
        const s = view.state.selection;
        if (s instanceof NodeSelection && s.node.type === N.source) { view.dispatch(view.state.tr.insertText(text, s.to, s.to)); return true; }
        if (!(s instanceof NodeSelection) || s.$from.depth !== 0) return false;
        lineAfter(view.state, view.dispatch, s.from);
        view.dispatch(view.state.tr.insertText(text));
        return true;
      },
    },
  }),
];

/* ---------- how they show ---------- */

export interface StoryTextHost {
  /** what is being written ("story", "life story"), and the most characters it can have */
  it: string;
  max: number;
  /** the picture behind a reference, or null when it is not there any more */
  picture(ref: string): { src: string; alt: string } | null;
  /** a card as HTML ('' when what it names is not there any more) */
  card(kind: CardKind, id: string, note: string): string;
  /** the title of a source ('' when it is not known: a mark pasted from another draft is not put in) */
  source(mark: SourceMark): string;
  /** a mark was chosen: what it is, and what can be done with it */
  cite(view: EditorView, at: number): void;
  /** the line of words under a card is changed in its dialog */
  note(view: EditorView, at: number): void;
  press(tool: string, view: EditorView): void;
  /** said for a screen reader */
  say(words: string): void;
}

const WORD: Record<string, string> = { picture: 'Picture', person: 'Person', place: 'Place to visit', journey: 'Journey' };
const ic = (d: string): string => '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + d + '</svg>';
/* the strip over a picture or a card: what it is, and its buttons */
function strip(kind: string, note: boolean): string {
  const word = WORD[kind], b = (act: string, label: string, inner: string): string => '<button type="button" class="st-b" data-st="' + act + '" aria-label="' + label + '" title="' + label + '">' + inner + '</button>';
  return '<span class="st-kind">' + word + '</span>' + (note ? b('note', 'Change the line of words on this card', 'Words') : '') +
    b('up', 'Move up', ic('<path d="M12 19V5M6 11l6-6 6 6"/>')) + b('down', 'Move down', ic('<path d="M12 5v14M6 13l6 6 6-6"/>')) + b('remove', 'Remove', ic('<path d="M6 6l12 12M18 6L6 18"/>'));
}

function wholeView(node: PNode, view: EditorView, getPos: () => number | undefined, host: StoryTextHost): NodeView {
  const picture = node.type === N.picture, dom = document.createElement(picture ? 'figure' : 'div'), bar = document.createElement('div'), body = document.createElement('div');
  const cap = picture ? document.createElement('figcaption') : null;
  dom.className = 'st-whole ' + (picture ? 'st-pic' : 'st-card');
  bar.className = 'st-strip'; bar.contentEditable = 'false';
  body.className = 'st-body'; body.contentEditable = 'false';
  /* nothing in a card is followed or pressed here: a press on it chooses it */
  body.inert = true;
  let now = node;
  const draw = (): void => {
    if (picture) {
      const p = host.picture(String(now.attrs.ref));
      body.replaceChildren();
      if (p) { const img = document.createElement('img'); img.src = p.src; img.alt = p.alt; body.append(img); }
      else { const t = document.createElement('p'); t.className = 'st-gone'; t.textContent = 'This picture is not there any more. Remove it, or choose another.'; body.append(t); }
    } else body.innerHTML = host.card(now.attrs.card as CardKind, String(now.attrs.id), String(now.attrs.note)) || '<p class="st-gone">This is not in the record any more. Remove it.</p>';
  };
  bar.innerHTML = strip(picture ? 'picture' : String(node.attrs.card), !picture);
  draw();
  dom.append(bar, body);
  if (cap) dom.append(cap);
  bar.addEventListener('mousedown', (e) => { e.preventDefault(); });
  bar.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-st]') : null, at = getPos();
    if (!b || at === undefined) return;
    const word = WORD[picture ? 'picture' : String(now.attrs.card)], act = b.dataset.st;
    if (act === 'remove') { take(view, at); host.say(word + ' removed.'); }
    else if (act === 'note') host.note(view, at);
    else host.say(move(view, at, act === 'up' ? -1 : 1) ? word + ' moved ' + act + '.' : 'It is ' + (act === 'up' ? 'first' : 'last') + ' already.');
  });
  return {
    dom, ...(cap ? { contentDOM: cap } : {}),
    update(next) {
      if (next.type !== now.type) return false;
      const redraw = JSON.stringify(next.attrs) !== JSON.stringify(now.attrs);
      now = next;
      if (redraw) { bar.innerHTML = strip(picture ? 'picture' : String(now.attrs.card), !picture); draw(); }
      return true;
    },
    selectNode() { dom.classList.add('ProseMirror-selectednode'); },
    deselectNode() { dom.classList.remove('ProseMirror-selectednode'); },
    stopEvent: (e) => e.target instanceof Node && bar.contains(e.target),
    ignoreMutation: (m) => !(cap && (m.type === 'selection' || cap.contains(m.target))),
  };
}

const TOOLS: readonly ExtraTool[] = [
  { id: 'picture', words: 'Picture', name: 'Add a picture', icon: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4 3.5 2.5L16 12l4.5 4"/>' },
  { id: 'person', words: 'Person', name: 'Link to a person, or show their card', icon: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-4 3.6-5.8 7-5.8s6.200 1.800 7 5.800"/>' },
  { id: 'source', words: 'Source', name: 'Add a source after these words', key: 'Alt+F', icon: '<path d="M6 4h9l3 3v13H6z"/><path d="M9.500 11h5.500M9.500 15h5.500"/>' },
  { id: 'place', words: 'Place', name: 'Add a place to visit', icon: '<path d="M12 21s6.500-6 6.500-11a6.500 6.500 0 0 0-13 0c0 5 6.500 11 6.500 11z"/><circle cx="12" cy="10" r="2.400"/>' },
  { id: 'journey', words: 'Journey', name: 'Add a journey', icon: '<circle cx="6" cy="18" r="2.200"/><circle cx="18" cy="6" r="2.200"/><path d="M8.200 17.500C15 16.500 9 8 15.800 6.500" stroke-dasharray="3 3"/>' },
];

export function storyText(host: StoryTextHost): RichExtension {
  return {
    schema: storySchema, it: host.it, max: host.max,
    read: (md) => toEditor(parseStory(md)),
    write: (doc, saved) => rewriteStory(fromEditor(doc), saved),
    tools: TOOLS,
    press: (tool, view) => { host.press(tool, view); },
    ownLink: (href) => (personOf(href) ? 'person' : ''),
    /* the keys other editors have for a footnote */
    keys: { 'Mod-Alt-f': (_state, _dispatch, view) => { if (view) host.press('source', view); return true; }, Enter: (state, dispatch, view) => { const s = state.selection; if (view && s instanceof NodeSelection && s.node.type === N.source) { host.cite(view, s.from); return true; } return enter(state, dispatch, view); }, 'Shift-Enter': enter, Backspace: back, 'Mod-Backspace': back, Delete: forward },
    plugins: [numbers(host), ...plugins],
    nodeViews: {
      picture: (node, view, getPos) => wholeView(node, view, getPos as () => number | undefined, host),
      card: (node, view, getPos) => wholeView(node, view, getPos as () => number | undefined, host),
      source: (_node, _view, _getPos, decorations) => {
        const dom = document.createElement('sup');
        dom.className = 'st-src';
        let said = '';
        const draw = (all: readonly Decoration[]): void => {
          const d = all.map((x) => x.spec as { no?: number; title?: string }).find((x) => x.no) || {};
          said = 'Source ' + (d.no ?? '') + (d.title ? ': ' + d.title : '');
          dom.textContent = String(d.no ?? '');
          dom.title = said;
          dom.setAttribute('aria-label', said);
        };
        draw(decorations);
        return {
          dom, ignoreMutation: () => true,
          update: (next, all) => { if (next.type !== N.source) return false; draw(all); return true; },
          selectNode() { dom.classList.add('ProseMirror-selectednode'); host.say(said + '. Press Enter to change it.'); },
          deselectNode() { dom.classList.remove('ProseMirror-selectednode'); },
        };
      },
    },
  };
}
