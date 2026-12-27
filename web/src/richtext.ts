/* The editor of a life story: the words as they will show, never their markdown. ProseMirror, with a schema that
   is exactly md.ts's subset, so nothing else can be typed or pasted in. Loaded only when someone opens it
   (profile-story.ts), as a chunk of its own.

   `mountRichText(box, …)` puts a toolbar, the small form for a link, the text and a count into `box`; what is
   there is read back as markdown (`value()`), every block nobody changed exactly as it was saved.

   A story of the Stories section is written in the same editor with a wider schema and more tools: `ext`
   (story-text.ts), which gives both. Without it everything here is the life story's. */
import { Fragment, Schema } from 'prosemirror-model';
import type { Mark, MarkType, Node as PNode, NodeType } from 'prosemirror-model';
import { EditorState, Plugin, TextSelection } from 'prosemirror-state';
import type { Command, Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import type { NodeViewConstructor } from 'prosemirror-view';
import { baseKeymap, chainCommands, toggleMark } from 'prosemirror-commands';
import { history, redo, redoDepth, undo, undoDepth } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { inputRules, undoInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { splitListItem } from 'prosemirror-schema-list';
import { NARRATIVE_MAX, parse, rewrite, safeHref } from './md.ts';
import type { Block, Doc, Run } from './md.ts';

export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] },
    big: { group: 'block', content: 'inline*', defining: true, parseDOM: [{ tag: 'h1' }, { tag: 'p.p-summary', priority: 60 }], toDOM: () => ['p', { class: 'p-summary' }, 0] },
    heading: { group: 'block', content: 'inline*', defining: true, parseDOM: ['h2', 'h3', 'h4', 'h5', 'h6'].map((tag) => ({ tag })), toDOM: () => ['h2', { class: 'p-story-h' }, 0] },
    blockquote: { group: 'block', content: 'inline*', defining: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
    bullet_list: { group: 'block', content: 'list_item+', definingForContent: true, parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] },
    /* `order`: the number it starts at */
    ordered_list: {
      group: 'block', content: 'list_item+', definingForContent: true, attrs: { order: { default: 1, validate: 'number' } },
      parseDOM: [{ tag: 'ol', getAttrs: (el) => { const n = Number(el.getAttribute('start') || 1); return { order: Number.isInteger(n) && n >= 0 && n < 1e9 ? n : 1 }; } }],
      toDOM: (n) => ['ol', n.attrs.order === 1 ? {} : { start: String(n.attrs.order) }, 0],
    },
    list_item: { content: 'paragraph', defining: true, parseDOM: [{ tag: 'li' }], toDOM: () => ['li', 0] },
    text: { group: 'inline' },
  },
  marks: {
    link: {
      attrs: { href: {} }, inclusive: false,
      parseDOM: [{ tag: 'a[href]', getAttrs: (el) => { const href = safeHref(el.getAttribute('href') || ''); return href ? { href } : false; } }],
      toDOM: (m) => ['a', { href: String(m.attrs.href), rel: 'noopener noreferrer' }, 0],
    },
    strong: {
      parseDOM: [{ tag: 'strong' },
        /* Google Docs wraps all it copies in a <b> that is not bold */
        { tag: 'b', getAttrs: (el) => el.style.fontWeight !== 'normal' && null },
        { style: 'font-weight', getAttrs: (v) => /^(bold(er)?|[6-9]00)$/.test(v) && null }],
      toDOM: () => ['strong', 0],
    },
    em: { parseDOM: [{ tag: 'em' }, { tag: 'i', getAttrs: (el) => el.style.fontStyle !== 'normal' && null }, { style: 'font-style=italic' }], toDOM: () => ['em', 0] },
  },
});
const N = schema.nodes, M = schema.marks;

/* ---------- between md.ts's tree and the editor's ---------- */

/* a line break kept in a saved paragraph shows as a space; a block left alone is saved with it still */
const textsOf = (runs: readonly Run[]): PNode[] => runs.filter((r) => r.text).map((r) => {
  const marks: Mark[] = [];
  if (r.href) marks.push(M.link.create({ href: r.href }));
  if (r.b) marks.push(M.strong.create());
  if (r.i) marks.push(M.em.create());
  return schema.text(r.text.replace(/\n/g, ' '), marks);
});
const NODE: Record<'p' | 'big' | 'h' | 'quote', string> = { p: 'paragraph', big: 'big', h: 'heading', quote: 'blockquote' };

function toEditor(tree: Doc): PNode {
  const blocks = tree.map((b: Block) => ('items' in b
    ? N[b.type === 'ul' ? 'bullet_list' : 'ordered_list'].create(b.type === 'ol' && b.start !== undefined ? { order: b.start } : null, b.items.map((r) => N.list_item.create(null, N.paragraph.create(null, textsOf(r)))))
    : N[NODE[b.type]].create(null, textsOf(b.runs))));
  return N.doc.create(null, blocks.length ? blocks : [N.paragraph.create()]);
}

function runsOf(node: PNode): Run[] {
  const out: Run[] = [];
  node.forEach((c) => {
    const link = c.marks.find((m) => m.type === M.link);
    out.push({ text: c.text || '', ...(c.marks.some((m) => m.type === M.strong) ? { b: true as const } : {}), ...(c.marks.some((m) => m.type === M.em) ? { i: true as const } : {}), ...(link ? { href: String(link.attrs.href) } : {}) });
  });
  return out;
}

function fromEditor(doc: PNode): Doc {
  const out: Doc = [];
  doc.forEach((n) => {
    if (n.type === N.bullet_list || n.type === N.ordered_list) {
      const items: Run[][] = [];
      n.forEach((li) => { items.push(runsOf(li.child(0))); });
      out.push(n.type === N.bullet_list ? { type: 'ul', items } : { type: 'ol', items, start: Number(n.attrs.order) });
    } else out.push({ type: n.type === N.big ? 'big' : n.type === N.heading ? 'h' : n.type === N.blockquote ? 'quote' : 'p', runs: runsOf(n) });
  });
  return out;
}

/* ---------- what kind each line is ---------- */

export type Kind = 'paragraph' | 'big' | 'heading' | 'blockquote' | 'bullet_list' | 'ordered_list';
const KINDS: readonly string[] = ['paragraph', 'big', 'heading', 'blockquote', 'bullet_list', 'ordered_list'];
const isList = (n: PNode): boolean => n.type.name === 'bullet_list' || n.type.name === 'ordered_list';
/* `by`: the line of a story's quote that says who it is from; 'keep': a story's picture or card, which has no kind to change */
interface Line { kind: Kind | 'keep'; text: PNode; from: number; to: number; touched: boolean; number: number; by?: true }

/* The lines of the top blocks the selection is in, lists beside them included (they join), with the positions
   of their words; `touched`: the selection is in this one. */
function linesAt(state: EditorState): { lines: Line[]; from: number; to: number } {
  const { from, to, empty } = state.selection, tops: { n: PNode; at: number }[] = [];
  state.doc.forEach((n, at) => { tops.push({ n, at }); });
  let a = tops.findIndex((t) => t.at + t.n.nodeSize > from), b = a;
  if (a < 0) a = b = tops.length - 1;
  while (b + 1 < tops.length && tops[b + 1].at < to) b++;
  while (a > 0 && isList(tops[a - 1].n)) a--;
  while (b + 1 < tops.length && isList(tops[b + 1].n)) b++;
  const lines: Line[] = [];
  const add = (kind: Kind | 'keep', text: PNode, at: number, number = 1, by?: true): void => {
    const s = at + 1, e = at + text.nodeSize - 1;
    /* a selection that only reaches the very start of a line has not taken it */
    lines.push({ kind, text, from: s, to: e, number, touched: kind !== 'keep' && e >= from && s <= to && (empty || s < to), ...(by ? { by } : {}) });
  };
  for (const t of tops.slice(a, b + 1)) {
    if (isList(t.n)) t.n.forEach((li, off, i) => { add(t.n.type.name as Kind, li.child(0), t.at + 1 + off + 1, Number(t.n.attrs.order ?? 1) + i); });
    else if (KINDS.indexOf(t.n.type.name) < 0) add('keep', t.n, t.at);
    else if (t.n.isTextblock) add(t.n.type.name as Kind, t.n, t.at);
    else t.n.forEach((q, off) => { add('blockquote', q, t.at + 1 + off, 1, q.type.name === 'quote_by' ? true : undefined); });
  }
  return { lines, from: tops[a].at, to: tops[b].at + tops[b].n.nodeSize };
}

/** The kind every line of the selection has, or null when they differ. */
function kindAt(state: EditorState): Kind | null {
  const k = linesAt(state).lines.filter((l) => l.touched).map((l) => l.kind);
  return k.length && k[0] !== 'keep' && k.every((x) => x === k[0]) ? k[0] : null;
}

/** The chosen lines become `kind`; choosing what they already are makes them ordinary paragraphs. One step. */
export function setKind(kind: Kind): Command {
  return (state, dispatch) => {
    const want: Kind = kindAt(state) === kind ? 'paragraph' : kind;
    const { lines, from, to } = linesAt(state);
    if (!lines.some((l) => l.touched && l.kind !== want)) return false;
    if (!dispatch) return true;
    const N = state.schema.nodes, quoteText: NodeType | undefined = N.quote_text;
    const nodes: PNode[] = [], starts: number[] = [];
    let at = from;
    const kindOf = (l: Line): Kind | 'keep' => (l.touched ? want : l.kind);
    for (let i = 0; i < lines.length;) {
      const k = kindOf(lines[i]), alone = lines[i].by && !lines[i].text.content.size;
      /* the empty line of a quote that is no longer one */
      if (alone) { starts.push(at + 1); i++; continue; }
      if (k === 'keep') { nodes.push(lines[i].text); starts.push(at + 1); i++; }
      else if (k === 'blockquote' && quoteText && !lines[i].by) {
        /* a story's quote: its paragraphs, then the line that says who it is from */
        const parts: PNode[] = [];
        let inner = at + 1, by: PNode | null = null;
        const put = (n: PNode): void => { parts.push(n); starts.push(inner + 1); inner += n.nodeSize; };
        while (i < lines.length && kindOf(lines[i]) === 'blockquote' && !by) {
          const l = lines[i++];
          if (l.by) by = l.text;
          put((l.by ? N.quote_by : quoteText).create(null, l.text.content));
        }
        if (!by) parts.push(N.quote_by.create());
        nodes.push(N.blockquote.create(null, parts));
      } else if (k === 'bullet_list' || k === 'ordered_list') {
        /* a numbered list whose first lines were taken off it goes on from where it was */
        const items: PNode[] = [], first = lines[i].number;
        let inner = at + 1;
        for (; i < lines.length && kindOf(lines[i]) === k; i++) {
          const item = N.list_item.create(null, N.paragraph.create(null, lines[i].text.content));
          items.push(item);
          starts.push(inner + 2);
          inner += item.nodeSize;
        }
        nodes.push(N[k].create(k === 'ordered_list' ? { order: first } : null, items));
      } else {
        nodes.push(N[k === 'blockquote' && lines[i].by ? 'paragraph' : k].create(null, lines[i].text.content));
        starts.push(at + 1);
        i++;
      }
      at += nodes[nodes.length - 1].nodeSize;
    }
    if (!nodes.length) nodes.push(N.paragraph.create());
    const tr = state.tr.replaceWith(from, to, Fragment.from(nodes));
    /* the cursor stays on the same letter */
    const moved = (pos: number): number => {
      let n = lines.findIndex((l) => pos <= l.to);
      if (n < 0) n = lines.length - 1;
      return starts[n] + Math.max(0, Math.min(pos - lines[n].from, lines[n].text.content.size));
    };
    tr.setSelection(TextSelection.between(tr.doc.resolve(moved(state.selection.anchor)), tr.doc.resolve(moved(state.selection.head))));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/* lists of one kind that come to stand side by side are one list, as they will show */
const joinLists = new Plugin({
  appendTransaction(trs, _old, state): Transaction | null {
    if (!trs.some((t) => t.docChanged)) return null;
    const at: number[] = [];
    let prev: PNode | null = null;
    state.doc.forEach((n, pos) => { if (prev && isList(n) && prev.type === n.type) at.push(pos); prev = n; });
    const tr = state.tr;
    /* from the end, so that the places before stay right: two lists of one kind can always be joined */
    for (const pos of at.reverse()) tr.join(pos);
    return tr.steps.length ? tr : null;
  },
});

/* Enter on an empty heading or quote leaves it; Backspace at the start of a line takes its look (or bullet) off */
const emptyToText: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.content.size || $from.parent.type.name === 'paragraph' && $from.depth === 1) return false;
  return setKind('paragraph')(state, dispatch);
};
const plainAtStart: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset || ($from.parent.type.name === 'paragraph' && $from.depth === 1)) return false;
  return setKind('paragraph')(state, dispatch);
};

/* ---------- pasting: from Word, a web page or an email, only what the schema holds ---------- */

const BLOCKS = 'p,div,li,h1,h2,h3,h4,h5,h6,blockquote,ul,ol,table,tr,td,th,pre,section,article,header,footer';

/** The clipboard's HTML made plain enough for the schema (fonts and colours go anyway: nothing reads them). */
export function cleanPaste(html: string): string {
  const d = new DOMParser().parseFromString(html, 'text/html'), body = d.body;
  const all = (sel: string): HTMLElement[] => Array.from(body.querySelectorAll<HTMLElement>(sel));
  const unwrap = (e: Element): void => { e.replaceWith(...Array.from(e.childNodes)); };
  all('script,style,meta,link,title,img,svg,picture,video,audio,iframe,object,embed,canvas,noscript,template,button,input,select,textarea').forEach((e) => { e.remove(); });
  /* Word's lists are paragraphs with the bullet typed into them */
  let list: HTMLElement | null = null;
  all('p').forEach((p) => {
    if (!/mso-list:\s*l/i.test(p.getAttribute('style') || '') && !/MsoListParagraph/.test(p.className)) { list = null; return; }
    const marker = Array.from(p.querySelectorAll<HTMLElement>('span')).find((s) => /mso-list:\s*ignore/i.test(s.getAttribute('style') || ''));
    const tag = marker && /^\s*(\d+|[a-z]|[ivx]+)[.)]/i.test(marker.textContent || '') ? 'ol' : 'ul';
    if (marker) marker.remove();
    if (!list || list.localName !== tag || list.nextElementSibling !== p) { list = d.createElement(tag); p.before(list); }
    const li = d.createElement('li');
    li.append(...Array.from(p.childNodes));
    list.append(li);
    p.remove();
  });
  /* a table becomes a line for each row */
  all('tr').forEach((tr) => {
    const p = d.createElement('p');
    Array.from(tr.children).forEach((cell) => {
      cell.querySelectorAll(BLOCKS).forEach((e) => { e.after(' '); unwrap(e); });
      if (p.textContent) p.append(' ');
      p.append(...Array.from(cell.childNodes));
    });
    tr.replaceWith(p);
  });
  all('table,tbody,thead,tfoot,caption,colgroup,col').forEach(unwrap);
  /* a list inside a list: its lines follow the line they were under */
  all('li li').reverse().forEach((li) => {
    const outer = li.parentElement && li.parentElement.closest('li');
    if (!outer) return;
    const inner = li.parentElement!;
    outer.after(li);
    if (!inner.children.length) inner.remove();
  });
  /* a quote or a list line holding paragraphs: one quote or line for each */
  all('blockquote, li').forEach((q) => {
    const kids = Array.from(q.children).filter((c) => /^(p|div)$/.test(c.localName));
    if (!kids.length) return;
    if (q.localName === 'li') { kids.forEach((c, i) => { if (i) c.before(' '); unwrap(c); }); return; }
    kids.forEach((c) => { const one = d.createElement('blockquote'); one.append(...Array.from(c.childNodes)); q.before(one); c.remove(); });
    if (!(q.textContent || '').trim()) q.remove();
  });
  /* a line break ends the paragraph: there are no lines broken inside one */
  all('br').forEach((br) => {
    const block = br.closest<HTMLElement>('p,div,h1,h2,h3,h4,h5,h6,blockquote,li');
    if (!block || block === (body as HTMLElement) || br.classList.contains('Apple-interchange-newline')) { br.replaceWith(' '); return; }
    if (block.localName === 'li') { br.replaceWith(' '); return; }
    const range = d.createRange();
    range.setStartAfter(br);
    range.setEnd(block, block.childNodes.length);
    const rest = block.cloneNode(false) as HTMLElement;
    rest.append(range.extractContents());
    br.remove();
    if ((rest.textContent || '').trim()) block.after(rest);
  });
  return body.innerHTML;
}

/* ---------- the toolbar ---------- */

const svg = (d: string): string => '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + d + '</svg>';
const ICON = {
  bold: '<b aria-hidden="true">B</b>',
  italic: '<i aria-hidden="true">I</i>',
  big: '<span class="rt-big-i" aria-hidden="true">A</span>',
  heading: '<span class="rt-h-i" aria-hidden="true">H</span>',
  bullets: svg('<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6h.01M4 12h.01M4 18h.01" stroke-width="3"/>'),
  numbers: svg('<path d="M10 6h10M10 12h10M10 18h10"/><path d="M3.5 4.5L5 4v5M3.5 14.5c1-1.2 3-.6 2 .8L3.5 19h2.8" stroke-width="1.5"/>'),
  quote: svg('<path d="M10 7H6a1 1 0 0 0-1 1v4h4c0 3-1.5 4.5-4 5M19 7h-4a1 1 0 0 0-1 1v4h4c0 3-1.5 4.5-4 5"/>'),
  link: svg('<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.6 1.6"/><path d="M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.6-1.6"/>'),
  undo: svg('<path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6"/>'),
  redo: svg('<path d="M15 7l5 5-5 5"/><path d="M20 12H10a6 6 0 0 0-6 6"/>'),
};
type Tool = keyof typeof ICON;
/* [what it does, its words, its name where the words are short, its keys] */
const TOOLS: readonly (readonly [Tool, string, string, string])[] = [
  ['bold', 'Bold', '', 'B'], ['italic', 'Italic', '', 'I'], ['big', 'Large text', '', ''], ['heading', 'Heading', '', ''],
  ['bullets', 'Bullets', 'Bullet list', ''], ['numbers', 'Numbers', 'Numbered list', ''], ['quote', 'Quote', '', ''], ['link', 'Link', '', 'K'],
  ['undo', 'Undo', '', 'Z'], ['redo', 'Redo', '', 'Shift+Z'],
];
const KIND: Partial<Record<Tool, Kind>> = { big: 'big', heading: 'heading', bullets: 'bullet_list', numbers: 'ordered_list', quote: 'blockquote' };
const mac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);
const tool = ([t, words, name, key]: (typeof TOOLS)[number]): string => {
  const label = name || words;
  return '<button type="button" class="rt-b" data-rt="' + t + '"' + (name ? ' aria-label="' + name + '"' : '') + ' title="' + label + (key ? ' (' + (mac() ? '⌘' : 'Ctrl+') + key + ')' : '') + '"' +
    (t === 'undo' || t === 'redo' ? '' : ' aria-pressed="false"') + (t === 'link' ? ' aria-expanded="false" aria-controls="rt-link"' : '') + '><span class="rt-ic">' + ICON[t] + '</span><span class="rt-w">' + words + '</span></button>';
};

/** One more tool of a wider editor: a button in a second row, which asks for what it adds in a dialog. */
export interface ExtraTool { id: string; words: string; icon: string; name: string; key?: string }
const extra = (t: ExtraTool): string => '<button type="button" class="rt-b" data-rt="' + t.id + '" aria-label="' + t.name + '" title="' + t.name + (t.key ? ' (' + (mac() ? '⌘' + t.key.replace('Alt+', '⌥') : 'Ctrl+' + t.key) + ')' : '') + '" aria-haspopup="dialog"><span class="rt-ic">' + svg(t.icon) + '</span><span class="rt-w">' + t.words + '</span></button>';

/** What a wider editor adds (story-text.ts). */
export interface RichExtension {
  schema: Schema;
  /** the most characters that can be saved */
  max: number;
  read(md: string): PNode;
  write(doc: PNode, saved: string): string;
  tools: readonly ExtraTool[];
  press(tool: string, view: EditorView): void;
  /** a link that is this editor's own (to a person): changed with its own tool */
  ownLink(href: string): string;
  /** tried before the editor's own keys */
  keys: Record<string, Command>;
  plugins: readonly Plugin[];
  nodeViews: Record<string, NodeViewConstructor>;
}

const boxHtml = (tools: readonly ExtraTool[]): string => '<div class="rt-bar"><div class="rt-tools" role="group" aria-label="Formatting">' + TOOLS.map(tool).join('') + '</div>' +
  (tools.length ? '<div class="rt-tools rt-add" role="group" aria-label="Add to the story">' + tools.map(extra).join('') + '</div>' : '') +
  '<div class="rt-link" id="rt-link" role="group" aria-label="Link" hidden>' +
  '<div class="field rt-words"><label for="rt-words">Words to show</label><input id="rt-words" type="text" autocomplete="off"></div>' +
  '<div class="field"><label for="rt-url">Web address</label><input id="rt-url" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…" aria-describedby="rt-url-err"><p class="field-err" id="rt-url-err" role="alert" hidden></p></div>' +
  '<div class="rt-link-b"><button type="button" class="btn small" data-rt="link-ok">Add link</button><button type="button" class="btn quiet small" data-rt="link-remove">Remove link</button><button type="button" class="btn quiet small" data-rt="link-cancel">Cancel</button></div></div></div>' +
  '<div class="rt-area"></div><p class="rt-count" aria-live="polite" hidden></p>';

/** A web address as typed ("www.example.org" too), or '' when it is not one. */
function address(typed: string): string {
  const t = typed.trim();
  if (/^https?:\/\//i.test(t)) return safeHref(t);
  return /^[^\s/:@]+\.[a-z]{2,}(?=$|[/?#:])/i.test(t) ? safeHref('https://' + t) : '';
}

/** The stretch of the link the selection is in, if it is in one. */
export function linkRange(state: EditorState): { from: number; to: number; href: string } | null {
  const { $from, from, to, empty } = state.selection, parent = $from.parent, start = $from.start();
  const spans: { from: number; to: number; href: string }[] = [];
  parent.forEach((c, off) => {
    const m = c.marks.find((x) => x.type.name === 'link');
    if (!m) return;
    const href = String(m.attrs.href), a = start + off, last = spans[spans.length - 1];
    if (last && last.to === a && last.href === href) last.to = a + c.nodeSize; else spans.push({ from: a, to: a + c.nodeSize, href });
  });
  return spans.find((s) => (empty ? from >= s.from && from <= s.to : from < s.to && to > s.from)) || null;
}

const has = (state: EditorState, type: MarkType): boolean => {
  const { from, to, empty, $from } = state.selection;
  return empty ? !!type.isInSet(state.storedMarks || $from.marks()) : state.doc.rangeHasMark(from, to, type);
};

export interface RichEditor {
  /** The markdown of what is in the editor. */
  value(): string;
  /** Puts other words in (Undo brings the ones before back). */
  replace(md: string): void;
  /** What is saved now: a block that still says what it said there is written as it was. */
  base(md: string): void;
  /** A link still being typed is put in first; false when its address is not one (the form says so). */
  settle(): boolean;
  focus(): void;
  destroy(): void;
  view: EditorView;
}

export function mountRichText(box: HTMLElement, o: { value: string; label: string; onChange(md: string): void; ext?: RichExtension }): RichEditor {
  const ext = o.ext, S = ext ? ext.schema : schema, N = S.nodes, M = S.marks, MAX = ext ? ext.max : NARRATIVE_MAX;
  const read = ext ? ext.read : (md: string): PNode => toEditor(parse(md)), write = ext ? ext.write : (doc: PNode, was: string): string => rewrite(fromEditor(doc), was);
  box.innerHTML = boxHtml(ext ? ext.tools : []);
  box.classList.toggle('rt-wide', !!ext);
  const $ = <T extends HTMLElement = HTMLElement>(s: string): T => box.querySelector<T>(s) as T;
  const linkBox = $('.rt-link'), words = $<HTMLInputElement>('#rt-words'), url = $<HTMLInputElement>('#rt-url'), urlErr = $('#rt-url-err'), count = $('.rt-count');
  let editing: { from: number; to: number } | null = null, saved = o.value;

  const listRule = (re: RegExp, type: 'bullet_list' | 'ordered_list') => wrappingInputRule(re, N[type]);
  const openLinkKey: Command = () => { openLink(); return true; };
  const keys = { ...baseKeymap };
  /* Escape belongs to the dialog */
  delete keys.Escape;
  const enter = chainCommands(splitListItem(N.list_item), emptyToText, baseKeymap.Enter);
  const plugins = [
    ...(ext ? [keymap(ext.keys), ...ext.plugins] : []),
    inputRules({ rules: [listRule(/^\s*([-*•])\s$/, 'bullet_list'), listRule(/^\s*1[.)]\s$/, 'ordered_list')] }),
    keymap({ 'Mod-z': undo, 'Shift-Mod-z': redo, 'Mod-y': redo, 'Mod-b': toggleMark(M.strong), 'Mod-i': toggleMark(M.em), 'Mod-k': openLinkKey,
      Enter: enter, 'Shift-Enter': enter, Backspace: chainCommands(undoInputRule, plainAtStart, baseKeymap.Backspace) }),
    keymap(keys),
    history(),
    joinLists,
  ];

  const view = new EditorView($('.rt-area'), {
    state: EditorState.create({ doc: read(o.value), plugins }),
    ...(ext ? { nodeViews: ext.nodeViews } : {}),
    attributes: { class: 'rt-text p-story', role: 'textbox', 'aria-multiline': 'true', 'aria-label': o.label, spellcheck: 'true', autocapitalize: 'sentences' },
    /* what was copied in this editor is what it holds already */
    transformPastedHTML: (html) => (ext && /data-pm-slice/.test(html) ? html : cleanPaste(html)),
    /* the cursor is kept clear of the toolbar above and of Save below */
    scrollMargin: { top: 130, bottom: 90, left: 0, right: 0 },
    scrollThreshold: { top: 130, bottom: 90, left: 0, right: 0 },
    handleDOMEvents: {
      /* a link in the text is edited, never followed */
      click: (_v, e) => { if (e.target instanceof Element && e.target.closest('a')) e.preventDefault(); return false; },
      /* Escape belongs to the dialog: ProseMirror would otherwise keep it to itself */
      keydown: (_v, e) => e.key === 'Escape',
    },
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr));
      if (tr.docChanged) { closeLink(); changed(); }
      pressed();
    },
  });

  const value = (): string => write(view.state.doc, saved);
  function changed(): void {
    const md = value();
    tell(md);
    o.onChange(md);
  }
  function tell(md: string): void {
    const n = md.length, over = n > MAX, f = (x: number): string => x.toLocaleString('en-US');
    count.hidden = n <= MAX * 0.9;
    count.classList.toggle('over', over);
    /* a story the research wrote may be longer than can be saved: said plainly, and nothing is cut */
    const say = count.hidden ? '' : over ? 'This is too long to save. Shorten it by ' + f(n - MAX) + ' characters to save a change (' + f(n) + ' of ' + f(MAX) + ').' : f(n) + ' of ' + f(MAX) + ' characters';
    if (count.textContent !== say) count.textContent = say;
  }
  function pressed(): void {
    const s = view.state, kind = kindAt(s), link = linkRange(s), own = ext && link ? ext.ownLink(link.href) : '';
    box.querySelectorAll<HTMLButtonElement>('.rt-b').forEach((b) => {
      const t = b.dataset.rt as Tool;
      const on = t === 'bold' ? has(s, M.strong) : t === 'italic' ? has(s, M.em) : t === 'link' ? !!link && !own : KIND[t] === kind;
      if (own && b.dataset.rt === own) b.setAttribute('aria-pressed', 'true'); else if (ext && !KIND[t] && b.hasAttribute('aria-haspopup')) b.removeAttribute('aria-pressed');
      if (b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', String(on));
      /* said, not switched off: a button that is switched off loses a keyboard's place */
      const off = (t === 'undo' && !undoDepth(s)) || (t === 'redo' && !redoDepth(s));
      b.setAttribute('aria-disabled', String(off));
    });
  }

  /* ---------- the link's small form ---------- */
  function openLink(): void {
    const at = linkRange(view.state), { from, to } = view.state.selection, own = ext && at ? ext.ownLink(at.href) : '';
    if (ext && own) { ext.press(own, view); return; }
    editing = at ? { from: at.from, to: at.to } : { from, to };
    linkBox.hidden = false;
    $('[data-rt="link"]').setAttribute('aria-expanded', 'true');
    /* with no words chosen, they are asked for too */
    $('.rt-words').hidden = !!at || from !== to;
    words.value = '';
    url.value = at ? at.href : '';
    urlErr.hidden = true;
    url.removeAttribute('aria-invalid');
    $('[data-rt="link-ok"]').textContent = at ? 'Save link' : 'Add link';
    $('[data-rt="link-remove"]').hidden = !at;
    (at || from !== to ? url : words).focus();
    linkBox.scrollIntoView({ block: 'nearest' });
  }
  function closeLink(): void {
    if (linkBox.hidden) return;
    linkBox.hidden = true;
    editing = null;
    words.value = url.value = '';
    $('[data-rt="link"]').setAttribute('aria-expanded', 'false');
  }
  function applyLink(): boolean {
    if (!editing) return true;
    const href = address(url.value);
    if (!href) {
      urlErr.textContent = url.value.trim() ? 'That does not look like a web address. It should look like https://example.org.' : 'Paste or type the web address.';
      urlErr.hidden = false;
      url.setAttribute('aria-invalid', 'true');
      url.focus();
      return false;
    }
    const { from, to } = editing, mark = M.link.create({ href });
    let tr = view.state.tr, end = to;
    if (from === to) {
      const text = words.value.trim() || url.value.trim();
      tr = tr.replaceSelectionWith(S.text(text, [...(view.state.storedMarks || view.state.selection.$from.marks()).filter((m) => m.type !== M.link), mark]), false);
      end = from + text.length;
    } else tr = tr.removeMark(from, to, M.link).addMark(from, to, mark);
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end)).scrollIntoView());
    closeLink();
    view.focus();
    return true;
  }
  function removeLink(): void {
    if (!editing) return;
    view.dispatch(view.state.tr.removeMark(editing.from, editing.to, M.link));
    closeLink();
    view.focus();
  }
  url.addEventListener('input', () => { urlErr.hidden = true; url.removeAttribute('aria-invalid'); });
  linkBox.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); applyLink(); }
    /* Escape closes the small form, not the dialog */
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLink(); view.focus(); }
  });

  /* a press on a tool leaves the cursor (and a phone's keyboard) where it is */
  $('.rt-tools').addEventListener('mousedown', (e) => { e.preventDefault(); });
  box.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-rt]') : null;
    if (!b || b.getAttribute('aria-disabled') === 'true') return;
    const t = b.dataset.rt || '';
    if (t === 'link-ok') { applyLink(); return; }
    if (t === 'link-remove') { removeLink(); return; }
    if (t === 'link-cancel') { closeLink(); view.focus(); return; }
    if (ext && ext.tools.some((x) => x.id === t)) { closeLink(); ext.press(t, view); return; }
    if (t === 'link') { if (linkBox.hidden) openLink(); else { closeLink(); view.focus(); } return; }
    const kind = KIND[t as Tool];
    const run: Command = kind ? setKind(kind) : t === 'bold' ? toggleMark(M.strong) : t === 'italic' ? toggleMark(M.em) : t === 'undo' ? undo : redo;
    run(view.state, view.dispatch, view);
    view.focus();
    pressed();
  });

  /* a phone's keyboard coming up: the line being written is brought back into sight */
  const onSize = (): void => { setTimeout(() => { if (!view.isDestroyed && view.hasFocus()) view.dispatch(view.state.tr.scrollIntoView()); }, 60); };
  const vp = window.visualViewport;
  if (vp) vp.addEventListener('resize', onSize);
  tell(value());
  pressed();

  return {
    view,
    value,
    base: (md) => { saved = md; },
    replace: (md) => {
      const next = read(md);
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.content));
    },
    settle: () => (linkBox.hidden || !url.value.trim() ? (closeLink(), true) : applyLink()),
    focus: () => { view.focus(); },
    destroy: () => { if (vp) vp.removeEventListener('resize', onSize); if (!view.isDestroyed) view.destroy(); },
  };
}
