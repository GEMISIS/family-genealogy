/* The markdown the site's texts are written in: a person's life story as the research writes one, and the words of
   every longer document (story-md.ts, which a story and a life story written on the site are read with).

     blocks   a paragraph; "# " large text (the italic line at the top of a page); "## " a heading;
              "- " a list; "1. " a numbered list; "> " a quote
     inline   **bold**, *italic*, [words](http… address), and a backslash before any ASCII punctuation

   No raw HTML (angle brackets are text), no images, tables or code. The rules are the server's
   (services/api/src/core/narrative.ts; docs/spec.md "Life story in one document"), which composes stories and
   derives the older summary and paragraphs from them: what is read here must be read the same way there.

   Pure (no page needed, so tested without one): `parse` to a small tree, `renderDoc` to HTML with everything
   escaped, `serialise` back to markdown, and `rewrite`, which keeps every block nobody changed exactly as it
   was written.

   A story, and a life story since it takes the same format, is this and a little more (pictures, cards, links to
   people, source marks, who a quote is from): story-md.ts, which reads and writes its words through the `Dialect` at
   the end of "reading", and is what the pages and the editor use. How a life story is drawn with it is life-md.ts;
   a document of this subset alone is drawn there exactly as `renderDoc` draws it here (life-md.test.ts). */
/** The longest narrative that can be saved (the server's). A story the research wrote may be longer: it reads,
    and must be shortened to be saved. */
export const NARRATIVE_MAX = 20000;

/** A stretch of words with one look: bold, italic, a link. A line break in it shows as a space. (In a
    story only, the mark of a source, which has no words and no look of its own: `note`, a source of the record by its
    number, or `key`, one that comes with the draft.) */
export interface Run { text: string; b?: true; i?: true; href?: string; note?: number; key?: string }
/** Whether a run is the mark of a source. */
export const isMark = (r: Pick<Run, 'note' | 'key'>): boolean => r.note !== undefined || r.key !== undefined;
/* the same mark, and nothing else of the run */
const markOf = (r: Pick<Run, 'note' | 'key'>): Pick<Run, 'note' | 'key'> => (r.note !== undefined ? { note: r.note } : { key: r.key });
export type Block =
  | { type: 'p' | 'big' | 'h' | 'quote'; runs: Run[] }
  | { type: 'ul' | 'ol'; items: Run[][]; start?: number };
export type Doc = Block[];

/** An address a link may have (http and https only), else ''. */
export function safeHref(url: string): string {
  const t = url.trim();
  return t.length <= 2000 && /^https?:\/\/[^\s/][^\s]*$/i.test(t) && !/[\u0000-\u001f\u007f]/.test(t) ? t : '';
}

/* ---------- reading ---------- */

/** White space that runs together (a no-break space is a character). */
const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\f' || c === '\v';
const PUNCT = /^[!-/:-@[-`{-~]$/;
/* the white space a text ends with */
function endSpace(s: string): string {
  let k = s.length;
  while (k && isSpace(s[k - 1])) k--;
  return s.slice(k);
}
interface Ch { c: string; b: boolean; i: boolean; href?: string; note?: number; key?: string; at?: number }

/** What a kind of document allows in its words besides bold and italic. */
export interface Dialect {
  /** the address a link may have as kept, else '' */
  href(url: string): string;
  /** whether "[words](address)" is a link when it is read */
  link(url: string): boolean;
  /** "[^12]" is the mark of source 12 of the record, "[^mill-ledger]" of a source that comes with the draft */
  notes: boolean;
  /** further lines of plain words that would be read as something else: written so that they are not */
  guard(line: string): string;
}
export const LIFE: Dialect = { href: safeHref, link: (url) => /^https?:\/\/[^/]/i.test(url), notes: false, guard: (l) => l };
interface Stars { at: number; len: number; rem: number; open: boolean; close: boolean; b: boolean; i: boolean }

/* where each "[" closes, found in one pass */
function brackets(src: string): Map<number, number> {
  const open: number[] = [], closes = new Map<number, number>();
  for (let k = 0; k < src.length; k++) {
    if (src[k] === '\\') k++;
    else if (src[k] === '[') open.push(k);
    else if (src[k] === ']' && open.length) closes.set(open.pop()!, k);
  }
  return closes;
}

/* how an address a link may have begins, in its first eight characters */
const ADDRESS_START = /^(?:https?:\/\/|person:)/i;

/* "[words](http://…)" from `from`, whose "]" is at `k`; null: these are only characters */
function linkAt(src: string, from: number, k: number | undefined, d: Dialect): { words: string; href: string; end: number } | null {
  if (k === undefined || src[k + 1] !== '(') return null;
  let href = '', open = 0;
  for (let j = k + 2; j < src.length && href.length <= 2000; j++) {
    let c = src[j];
    if (c === '\\' && PUNCT.test(src[j + 1] || '')) c = src[++j];
    else if (/\s/.test(c)) return null;
    else if (c === '(') open++;
    else if (c === ')' && open-- === 0) return d.link(href) ? { words: src.slice(from + 1, k), href, end: j + 1 } : null;
    href += c;
    if (href.length === 8 && !ADDRESS_START.test(href)) return null;
  }
  return null;
}

/* the words of one block, a character at a time: asterisks are paired as CommonMark pairs them (its "multiple
   of three" rule included), opening before a non-space and closing after one */
function inline(src: string, d: Dialect = LIFE): Ch[] {
  if (!d.notes) return looks(src, d);
  /* the marks of sources are taken out first (the server reads the words without them) and put back where they stood */
  const notes: { at: number; mark: Pick<Run, 'note' | 'key'> }[] = [];
  let bare = '', from = 0;
  for (const m of src.matchAll(/\\.|\[\^(\d{1,9}|[a-z][a-z0-9-]{0,31})\]/gs)) {
    if (m[1] === undefined) continue;
    bare += src.slice(from, m.index);
    from = m.index + m[0].length;
    notes.push({ at: bare.length, mark: /^\d/.test(m[1]) ? { note: Number(m[1]) } : { key: m[1] } });
  }
  if (!notes.length) return looks(src, d);
  bare += src.slice(from);
  const read = looks(bare, d), out: Ch[] = [];
  let k = 0;
  const put = (): void => { out.push({ c: '\ufffc', b: false, i: false, ...notes[k++].mark }); };
  for (const x of read) {
    while (k < notes.length && notes[k].at <= (x.at ?? 0)) put();
    out.push(x);
  }
  while (k < notes.length) put();
  return out;
}
function looks(src: string, dialect: Dialect, depth = 0, base = 0): Ch[] {
  const nodes: (Ch | Stars)[] = [], closes = brackets(src);
  const ch = (c: string, at: number): Ch => ({ c, b: false, i: false, at: base + at });
  for (let k = 0; k < src.length;) {
    const c = String.fromCodePoint(src.codePointAt(k)!);
    if (c === '\\' && (src[k + 1] === '\n' || PUNCT.test(src[k + 1] || ''))) { nodes.push(ch(src[k + 1], k)); k += 2; continue; }
    if (c === '*') {
      let z = k;
      while (src[z] === '*') z++;
      nodes.push({ at: base + k, len: z - k, rem: z - k, open: !isSpace(src[z] ?? ' '), close: !isSpace(src[k - 1] ?? ' '), b: false, i: false });
      k = z;
      continue;
    }
    if (c === '[' && depth < 3) {
      const link = linkAt(src, k, closes.get(k), dialect);
      if (link) {
        for (const x of looks(link.words || link.href, dialect, depth + 1, link.words ? base + k + 1 : base + k)) nodes.push({ ...x, href: link.href });
        k = link.end;
        continue;
      }
    }
    nodes.push(ch(c, k));
    k += c.length;
  }
  const openers: number[] = [], pairs: { from: number; to: number; s: 'b' | 'i' }[] = [];
  nodes.forEach((d, at) => {
    if (!('len' in d)) return;
    while (d.close && d.rem > 0) {
      let j = openers.length - 1;
      for (; j >= 0; j--) {
        const o = nodes[openers[j]] as Stars;
        if (!((o.close || d.open) && (o.len + d.len) % 3 === 0 && !(o.len % 3 === 0 && d.len % 3 === 0))) break;
      }
      if (j < 0) break;
      const o = nodes[openers[j]] as Stars, n = o.rem >= 2 && d.rem >= 2 ? 2 : 1;
      pairs.push({ from: openers[j] + 1, to: at, s: n === 2 ? 'b' : 'i' });
      o.rem -= n;
      d.rem -= n;
      openers.length = j + (o.rem > 0 ? 1 : 0);
    }
    if (d.open && d.rem > 0) openers.push(at);
  });
  /* everything between a pair has its look: set in one pass, however many pairs are inside one another */
  for (const s of ['b', 'i'] as const) {
    const step = new Int32Array(nodes.length + 1);
    for (const p of pairs) if (p.s === s) { step[p.from]++; step[p.to]--; }
    for (let k = 0, inside = 0; k < nodes.length; k++) if ((inside += step[k])) nodes[k][s] = true;
  }
  /* stars that paired with nothing are stars */
  return nodes.flatMap((n) => ('len' in n ? Array.from({ length: n.rem }, () => ({ c: '*', b: n.b, i: n.i, at: n.at })) : [n]));
}

/* ---------- the tree kept tidy ---------- */

/* Trimmed; a stretch of space with a line break in it is one line break; space is bold or italic only when the
   words on both sides are. */
function tidy(list: readonly Ch[]): Run[] {
  const kept: Ch[] = [];
  for (let a = 0; a < list.length;) {
    if (!isSpace(list[a].c)) { kept.push(list[a++]); continue; }
    let z = a, broken = false;
    for (; z < list.length && isSpace(list[z].c); z++) if (list[z].c === '\n') broken = true;
    const before = kept[kept.length - 1], after = list[z];
    if (before && after) {
      const look = { b: before.b && after.b, i: before.i && after.i };
      /* a space is in a link only where it was written inside one, so two links to one address stay two */
      for (const x of broken ? [{ ...list[a], c: '\n' }] : list.slice(a, z)) kept.push({ ...x, ...look });
    }
    a = z;
  }
  const out: Run[] = [];
  for (const x of kept) {
    const last = out[out.length - 1];
    if (isMark(x)) { out.push({ text: '', ...markOf(x) }); continue; }
    if (last && !isMark(last) && !!last.b === x.b && !!last.i === x.i && last.href === x.href) last.text += x.c;
    else out.push({ text: x.c, ...(x.b ? { b: true as const } : {}), ...(x.i ? { i: true as const } : {}), ...(x.href ? { href: x.href } : {}) });
  }
  return out;
}

/* control characters, and those that turn the direction of text round: the server refuses them */
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** One block's words as they are kept. */
export function tidyRuns(runs: readonly Run[], d: Dialect = LIFE): Run[] {
  const chars: Ch[] = [];
  for (const r of runs) {
    if (isMark(r)) { if (d.notes) chars.push({ c: '\ufffc', b: false, i: false, ...markOf(r) }); continue; }
    const href = r.href ? d.href(r.href) : '';
    for (const c of r.text.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(CONTROLS, '')) chars.push({ c, b: !!r.b, i: !!r.i, href: href || undefined });
  }
  return tidy(chars);
}

/** Empty blocks and list items dropped; lists of one kind side by side joined. */
export function normalise(doc: Doc): Doc {
  const out: Doc = [];
  for (const b of doc) {
    if ('items' in b) {
      const items = b.items.map((r) => tidyRuns(r)).filter((r) => r.length), last = out[out.length - 1];
      if (!items.length) continue;
      if (last && 'items' in last && last.type === b.type) last.items.push(...items);
      else out.push({ type: b.type, items, ...(b.type === 'ol' && b.start !== undefined && b.start !== 1 ? { start: b.start } : {}) });
    } else {
      const runs = tidyRuns(b.runs);
      if (runs.length) out.push({ type: b.type, runs });
    }
  }
  return out;
}

/* ---------- blocks ---------- */

type Type = Block['type'];
/* a paragraph, a heading, a quote's paragraph or one item of a list */
export interface Unit { type: Type; runs: Run[]; n?: number; lines: string[]; gap: string; at: number }

/** A document's lines, as they are read. */
export const linesOf = (md: string): string[] => String(md || '').replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(CONTROLS, '').split('\n');
/** The words of one line, or of lines that belong together. */
export const readRuns = (src: string, d: Dialect): Run[] => tidy(inline(src, d));

/* the server's reading of the lines into blocks (`at`: the line a unit starts on, from 0) */
export function unitsOf(md: string, d: Dialect = LIFE): Unit[] {
  const found: (Unit & { text: string[] })[] = [];
  let open: (Unit & { text: string[] }) | null = null, gap = '\n\n', at = -1;
  const start = (type: Type, line: string, text: string, n?: number): Unit & { text: string[] } => {
    const u = { type, lines: [line], text: [text.trim()], runs: [], gap, at, ...(n !== undefined ? { n } : {}) };
    found.push(u);
    gap = '\n';
    return u;
  };
  for (const line of linesOf(md)) {
    let m: RegExpExecArray | null;
    at++;
    if (!line.trim()) { open = null; gap = '\n\n'; }
    else if ((m = /^ {0,3}(#{1,2})(?:[ \t]+(.*))?$/.exec(line))) { start(m[1] === '#' ? 'big' : 'h', line, m[2] || ''); open = null; }
    else if ((m = /^ {0,3}-(?:[ \t]+(.*))?$/.exec(line))) open = start('ul', line, m[1] || '');
    /* only a list that starts at 1 may break into a paragraph ("…in the year\n1872. He…") */
    else if ((m = /^ {0,3}(\d{1,9})\.(?:[ \t]+(.*))?$/.exec(line)) && (open?.type !== 'p' || Number(m[1]) === 1)) open = start('ol', line, m[2] || '', Number(m[1]));
    else if ((m = /^ {0,3}>(?:[ \t]+(.*))?$/.exec(line))) {
      const text = (m[1] || '').trim();
      /* an empty line of a quote parts its paragraphs */
      if (!text) { gap = open?.type === 'quote' ? '\n>\n' : '\n\n'; open = null; }
      else if (open?.type === 'quote') { open.lines.push(line); open.text.push(text); }
      else open = start('quote', line, text);
    } else if (open) { open.lines.push(line); open.text.push(line.trim()); }
    else open = start('p', line, line);
  }
  return found.map(({ text, ...u }) => ({ ...u, runs: tidy(inline(text.join('\n'), d)) })).filter((u) => u.runs.length);
}

export function parse(md: string): Doc {
  const doc: Doc = [];
  for (const u of unitsOf(md)) {
    const last = doc[doc.length - 1];
    if (u.type === 'ul' || u.type === 'ol') {
      /* a list is numbered on from its first item */
      if (last && 'items' in last && last.type === u.type) last.items.push(u.runs);
      else doc.push({ type: u.type, items: [u.runs], ...(u.type === 'ol' && u.n !== 1 ? { start: u.n } : {}) });
    } else doc.push({ type: u.type, runs: u.runs });
  }
  return doc;
}

/* ---------- writing ---------- */

type Kind = 'href' | 'b' | 'i';
interface Open { kind: Kind; href: string }

/* an address as written: its brackets need a backslash only when they do not pair */
function address(url: string): string {
  let open = 0;
  for (const c of url) if (c === '(') open++; else if (c === ')' && --open < 0) break;
  return url.replace(open ? /[\\()]/g : /\\/g, '\\$&');
}

/* as the server composes: the longer-lasting mark outside, and spaces outside the marks */
function marked(runs: readonly Run[]): string {
  const has = (r: Run, m: Open): boolean => (m.kind === 'href' ? r.href === m.href : !!r[m.kind]);
  const lasts = (from: number, m: Open): number => { let n = from; while (n < runs.length && has(runs[n], m)) n++; return n - from; };
  const stack: Open[] = [];
  let out = '';
  const closer = (m: Open): string => (m.kind === 'b' ? '**' : m.kind === 'i' ? '*' : '](' + address(m.href) + ')');
  const closeTo = (n: number): void => {
    if (stack.length <= n) return;
    const space = endSpace(out);
    out = out.slice(0, out.length - space.length);
    while (stack.length > n) out += closer(stack.pop()!);
    out += space;
  };
  const text = (s: string): string => s.replace(/[\\*[\]]/g, '\\$&');
  runs.forEach((r, at) => {
    if (isMark(r)) { closeTo(0); out += '[^' + (r.note ?? r.key) + ']'; return; }
    let keep = 0;
    while (keep < stack.length && has(r, stack[keep])) keep++;
    closeTo(keep);
    const space = /^[ \t\n\f\v]*/.exec(r.text)![0];
    out += text(space);
    if (space.length === r.text.length) return;
    const want: Open[] = [];
    if (r.href) want.push({ kind: 'href', href: r.href });
    if (r.b) want.push({ kind: 'b', href: '' });
    if (r.i) want.push({ kind: 'i', href: '' });
    want.filter((m) => !stack.some((s) => s.kind === m.kind)).map((m) => ({ m, n: lasts(at, m) })).sort((a, b) => b.n - a.n)
      .forEach(({ m }) => { stack.push(m); out += m.kind === 'href' ? '[' : closer(m); });
    out += text(r.text.slice(space.length));
  });
  closeTo(0);
  return out;
}

/* what can be seen of the looks: not those of a space */
const seen = (runs: readonly Run[]): string => runs.map((r) => (isMark(r) ? '^' + (r.note ?? r.key) + '^' : '') + Array.from(r.text, (c) => (isSpace(c) ? ' ' : c + (r.b ? 'B' : '') + (r.i ? 'I' : '') + (r.href || ''))).join('')).join('');

/* marks that cross in a way asterisks cannot say: an italic is given up where it is also bold (as the server
   does), then every italic, then every look; never a word, and never a link */
export function writeRuns(runs: readonly Run[], d: Dialect = LIFE): string {
  const without = (f: (r: Run) => Run): readonly Run[] => tidyRuns(runs.map((r) => (isMark(r) ? r : f(r))), d);
  const tries = [() => runs, () => without((r) => (r.b ? { ...r, i: undefined } : r)), () => without((r) => ({ ...r, i: undefined }))];
  for (const t of tries) {
    const kept = t(), out = marked(kept);
    if (seen(tidy(inline(out, d))) === seen(kept)) return out;
  }
  return marked(without((r) => ({ text: r.text, href: r.href })));
}

/* a line of plain words that would be read as a block of another kind */
const asWords = (l: string): string => (/^[#>]/.test(l) || /^-(?=[\s-]|$)/.test(l) ? '\\' + l : l.replace(/^(\d{1,9})\.(?=\s|$)/, '$1\\.'));

export function writeUnit(type: Type, runs: readonly Run[], n: number, d: Dialect = LIFE): string {
  /* a heading is one line, and a "#" at its end would read as the mark that closes one */
  if (type === 'big' || type === 'h') return (type === 'big' ? '# ' : '## ') + writeRuns(runs, d).replace(/\n/g, ' ').replace(/(\s)(#+)$/, '$1\\$2');
  const lines = writeRuns(runs, d).split('\n').map((l) => l.trim());
  const mark = type === 'ul' ? '- ' : type === 'ol' ? n + '. ' : type === 'quote' ? '> ' : '';
  return lines.map((l, i) => (i ? (type === 'quote' ? '> ' : '') + d.guard(asWords(l)) : mark ? mark + l : d.guard(asWords(l)))).join('\n');
}

const unitsIn = (doc: Doc): { type: Type; runs: Run[]; n: number }[] => doc.flatMap((b): { type: Type; runs: Run[]; n: number }[] => ('items' in b
  ? b.items.map((runs, i) => ({ type: b.type, runs, n: (b.type === 'ol' ? b.start ?? 1 : 1) + i }))
  : [{ type: b.type, runs: b.runs, n: 0 }]));
/* what stands between two blocks written anew */
const between = (a: Type, b: Type): string => (a === b && (a === 'ul' || a === 'ol') ? '\n' : a === 'quote' && b === 'quote' ? '\n>\n' : '\n\n');

/** The markdown of a tree ('' when there is nothing in it). */
export function serialise(doc: Doc): string {
  const units = unitsIn(normalise(doc));
  return units.map((u, i) => (i ? between(units[i - 1].type, u.type) : '') + writeUnit(u.type, u.runs, u.n)).join('');
}

/* a block, as the editor holds it: a line break there is a space */
const keyOf = (u: { type: Type; runs: readonly Run[] }): string => u.type + JSON.stringify(u.runs.map((r) => [r.text.replace(/\n/g, ' '), !!r.b, !!r.i, r.href || '']));
const shape = (doc: Doc): string => JSON.stringify(doc.map((b) => ('items' in b ? [b.type, b.start ?? 1, b.items.map((r) => keyOf({ type: b.type, runs: r }))] : keyOf(b))));

/** The markdown of a tree that was read from `was` and perhaps changed: every block nobody changed stays
    exactly as it was written, so that one small edit changes one part, and no edit at all gives `was` back. */
export function rewrite(doc: Doc, was: string): string {
  const now = normalise(doc), want = shape(now);
  if (want === shape(parse(was))) return was;
  const old = unitsOf(was), units = unitsIn(now);
  const a = old.map(keyOf), b = units.map(keyOf), w = b.length + 1;
  /* the longest run of blocks that both have, in order */
  const best = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i * w + j] = a[i] === b[j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
  const from: number[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) from[j++] = i++;
    else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) i++;
    else j++;
  }
  /* a changed block stands where an old one stood: between the same kept blocks, as many new as old */
  const slot = from.slice();
  for (let j = 0, i = 0; j <= units.length; j++) {
    if (j < units.length && from[j] === undefined) continue;
    const next = j < units.length ? from[j] : old.length;
    let first = j;
    while (first > 0 && from[first - 1] === undefined) first--;
    if (next - i === j - first) for (let n = first; n < j; n++) slot[n] = i + n - first;
    i = next + 1;
  }
  const out = units.map((u, j) => {
    const had = from[j] === undefined ? null : old[from[j]], there = slot[j] === undefined ? null : old[slot[j]];
    const gap = !j ? '' : there && there.type === u.type && slot[j - 1] === slot[j] - 1 ? there.gap : between(units[j - 1].type, u.type);
    return gap + (had ? had.lines.join('\n') : writeUnit(u.type, u.runs, u.n));
  }).join('');
  /* a block kept as written may read otherwise beside new neighbours: then all of it is written anew */
  return shape(parse(out)) === want ? out : serialise(now);
}

/** Markdown as `serialise` would write it: two that say the same are equal. */
export const canonical = (md: string | null | undefined): string => serialise(parse(md || ''));

/* ---------- drawing ---------- */

const ENT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ENT[c]);

function grouped(runs: readonly Run[], key: (r: Run) => string, wrap: (k: string, inner: string) => string, inner: (r: readonly Run[]) => string): string {
  let out = '';
  for (let from = 0; from < runs.length;) {
    const k = key(runs[from]);
    let to = from + 1;
    while (to < runs.length && key(runs[to]) === k) to++;
    const x = inner(runs.slice(from, to));
    out += k ? wrap(k, x) : x;
    from = to;
  }
  return out;
}

/** `after`: what a review puts behind each link, given where it goes and its words (review-links.ts). */
export function renderRuns(runs: readonly Run[], after?: (href: string, words: string) => string): string {
  const italic = (rs: readonly Run[]): string => grouped(rs, (r) => (r.i ? '1' : ''), (_, x) => '<em>' + x + '</em>', (r) => r.map((x) => esc(x.text)).join(''));
  const bold = (rs: readonly Run[]): string => grouped(rs, (r) => (r.b ? '1' : ''), (_, x) => '<strong>' + x + '</strong>', italic);
  /* an address that is not http(s) never becomes a link: its words stand as words */
  const whole = (rs: readonly Run[]): string => grouped(rs, (r) => (r.href ? safeHref(r.href) : ''), (href, x) => '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + x + '</a>', bold);
  if (!after) return whole(runs);
  let out = '';
  for (let from = 0, to = 0; from < runs.length; from = to) {
    const href = safeHref(runs[from].href || '');
    for (to = from + 1; to < runs.length && safeHref(runs[to].href || '') === href;) to++;
    const some = runs.slice(from, to);
    out += whole(some) + (href ? after(href, some.map((r) => r.text).join('')) : '');
  }
  return out;
}

export function renderDoc(doc: Doc): string {
  return doc.map((b) => {
    if ('items' in b) return '<' + b.type + (b.type === 'ol' && b.start !== undefined && b.start !== 1 ? ' start="' + Number(b.start) + '"' : '') + '>' + b.items.map((r) => '<li>' + renderRuns(r) + '</li>').join('') + '</' + b.type + '>';
    const x = renderRuns(b.runs);
    return b.type === 'big' ? '<p class="p-summary">' + x + '</p>' : b.type === 'h' ? '<h2 class="p-story-h">' + x + '</h2>' : b.type === 'quote' ? '<blockquote>' + x + '</blockquote>' : '<p>' + x + '</p>';
  }).join('');
}

/* ---------- from the older fields ---------- */

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = (s: string): string => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
  if (e[0] !== '#') return NAMED[e] ?? all;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
});

/* a paragraph of the research: words with <b> and <i> (or <strong>, <em>) and <br> */
function oldRuns(html: string): Run[] {
  const out: Run[] = [];
  let b = 0, i = 0;
  html.split(/(<\/?(?:b|strong|i|em)\s*>|<br\s*\/?>)/i).forEach((part, k) => {
    if (k % 2 === 0) { out.push({ text: decode(part), ...(b > 0 ? { b: true as const } : {}), ...(i > 0 ? { i: true as const } : {}) }); return; }
    const [, shut, name] = /^<(\/?)([a-z]+)/i.exec(part)!, by = shut ? -1 : 1;
    if (/^br$/i.test(name)) out.push({ text: '\n' });
    else if (/^(b|strong)$/i.test(name)) b = Math.max(0, b + by);
    else i = Math.max(0, i + by);
  });
  return out;
}

/** The narrative that says what a summary and paragraphs say, as the server composes it (md.test.ts holds the
    two together). The pages do not need it: the server serves the narrative. */
export function compose(summary: string | null | undefined, paragraphs: readonly string[] | null | undefined): string {
  const line = (summary || '').replace(/(?<!\s)\s*\n\s*/g, ' ').trim();
  return serialise([...(line ? [{ type: 'big' as const, runs: [{ text: line }] }] : []), ...(paragraphs || []).map((p) => ({ type: 'p' as const, runs: oldRuns(p) }))]);
}
