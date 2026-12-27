/**
 * What a story, or a life story, points at that nobody is shown: a picture, a person or a journey an administrator
 * hid or removed. The text is handed out without it (a picture's id is made from its file name, and a card names
 * whom it is of), and a text written against what was handed out gets it back where it stood: whoever writes was
 * never told of it, so leaving it out is not asking for it to go. Shown again, it is in its place.
 *
 * A picture or a card is a line of its own, and goes with its caption or note. A link to a person is its words.
 *
 * `withoutUnseen` and `keepUnseen` are pure. Every reader of a stored text goes through the first
 * (db/story-writer.ts, db/tree-store.ts, core/profile-changes.ts, core/hidden-changes.ts), every writer of one
 * through the second.
 */
import { selectIn } from '../db/sync';
import type { Queryable } from '../db/types';
import { PERSON_HREF, brackets, common, lines } from './narrative';
import { parseStoryMd, storyMdRefs } from './story-md';

/** Whether something may be shown. */
export interface Shown {
  person(id: string): boolean;
  media(id: string): boolean;
  journey(id: string): boolean;
}

/** Looks up what these texts (and these pictures and people beside them) point at. */
export async function shownIn(q: Queryable, texts: readonly unknown[], also: { media?: readonly unknown[]; people?: readonly unknown[] } = {}): Promise<Shown> {
  const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
  const refs = texts.filter(isText).map(storyMdRefs);
  const there = async (table: string, ids: unknown[]): Promise<(id: string) => boolean> => {
    const wanted = [...new Set(ids.filter(isText))];
    const found = new Set(wanted.length ? (await selectIn<{ id: string }>(q, `SELECT id FROM fh.${table}`, 'id', wanted, 'AND hidden_at IS NULL')).map((r) => r.id) : []);
    return (id) => found.has(id);
  };
  return {
    person: await there('person', [...refs.flatMap((r) => r.people), ...(also.people ?? [])]),
    media: await there('media', [...refs.flatMap((r) => r.media), ...(also.media ?? [])]),
    journey: await there('journey', refs.flatMap((r) => r.journeys)),
  };
}

/** Lines taken out of a text: `after` is the number of the line with words before them (-1: none). */
interface Cut {
  lines: string[];
  after: number;
}
/** A link that is only its words, which are from one place of the seen text to another (a line with words, by its number, and a column). */
interface Unlinked {
  words: string;
  href: string;
  from: [line: number, col: number];
  to: [line: number, col: number];
}
interface Seen {
  text: string;
  cuts: Cut[];
  links: Unlinked[];
}

const blank = (l: string): boolean => !l.trim();

/** The links of one block to people who are not shown: where each `[` and its `](person:…)` stand in it. */
function deadLinks(md: string, shown: Shown): { open: number; close: number; end: number }[] {
  if (!md.includes(`](${PERSON_HREF}`)) return [];
  return [...brackets(md)].flatMap(([open, close]) => {
    const target = /^\]\(person:([^()\s]+)\)/.exec(md.slice(close, close + 300));
    return target && !shown.person((target[1] as string).replace(/\\(.)/g, '$1')) ? [{ open, close, end: close + target[0].length }] : [];
  });
}

function look(md: string, shown: Shown): Seen {
  const all = lines(md).split('\n');
  const cut = new Set<number>();
  const text = [...all];
  // where the pieces of a link stood: line of `all`, and column in the line as it is seen
  const links: Unlinked[] = [];
  for (const b of parseStoryMd(md)) {
    const first = b.line - 1;
    if (b.picture ? !shown.media(b.picture.id) : b.card && (b.card.type === 'person' ? !shown.person(b.card.id) : b.card.type === 'journey' && !shown.journey(b.card.id))) {
      cut.add(first);
      continue;
    }
    if (b.card || b.wrong) continue;
    const dead = deadLinks(b.md, shown);
    if (!dead.length) continue;
    const gone = dead.flatMap((d) => [[d.open, d.open + 1], [d.close, d.end]] as const).sort((x, y) => x[0] - y[0]);
    const seen = (at: number): number => at - gone.reduce((n, [from, to]) => n + (to <= at ? to - from : 0), 0);
    let left = '';
    let at = 0;
    for (const [from, to] of gone) {
      left += b.md.slice(at, from);
      at = to;
    }
    left += b.md.slice(at);
    const place = (k: number): [number, number] => {
      const before = left.slice(0, k).split('\n');
      return [first + before.length - 1, (before[before.length - 1] as string).length];
    };
    for (const d of dead) links.push({ words: left.slice(seen(d.open + 1), seen(d.close)), href: b.md.slice(d.close, d.end), from: place(seen(d.open + 1)), to: place(seen(d.close)) });
    left.split('\n').forEach((l, i) => (text[first + i] = l));
  }
  if (!cut.size && !links.length) return { text: md, cuts: [], links };

  const out: string[] = [];
  const cuts: Cut[] = [];
  const numberOf = new Map<number, number>();
  let said = -1;
  for (let i = 0; i < all.length; i++) {
    if (!cut.has(i)) {
      if (!blank(text[i] as string)) numberOf.set(i, ++said);
      out.push(text[i] as string);
      continue;
    }
    // one after another with nothing between them, they are one
    let last = i;
    for (let k = i + 1; k < all.length && (cut.has(k) || blank(all[k] as string)); k++) if (cut.has(k)) last = k;
    cuts.push({ lines: all.slice(i, last + 1), after: said });
    // (of the empty lines on both sides, one side's are left)
    if (!out.length || blank(out[out.length - 1] as string)) while (last + 1 < all.length && blank(all[last + 1] as string)) last++;
    i = last;
  }
  while (out.length && blank(out[out.length - 1] as string)) out.pop();
  const at = ([line, col]: [number, number]): [number, number] => [numberOf.get(line) ?? -1, col];
  return { text: out.join('\n'), cuts, links: links.map((l) => ({ ...l, from: at(l.from), to: at(l.to) })).filter((l) => l.from[0] >= 0 && l.to[0] >= 0) };
}

/** A stored text as it may be read. */
export const withoutUnseen = (md: string, shown: Shown): string => look(md, shown).text;

/** Lines of one text × lines of the other above which what is between their like beginnings and ends is not compared. */
const COMPARE_MAX = 1_000_000;

/** Which line of `a` each line of `b` is. */
function alike(a: readonly string[], b: readonly string[]): Map<number, number> {
  const out = new Map<number, number>();
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) out.set(head, head++);
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  for (let k = 1; k <= tail; k++) out.set(b.length - k, a.length - k);
  const [x, y] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)];
  if (x.length * y.length <= COMPARE_MAX) for (const [j, i] of common(x, y)) out.set(head + j, head + i);
  return out;
}

/**
 * `sent`, written against `stored` as `withoutUnseen` gives it, with what its writer was not shown put back: a
 * picture or a card after the block it followed (or the nearest one before it that is left), a link on its words
 * where they still stand. The same text again is `stored` to the letter.
 */
export function keepUnseen(stored: string, sent: string, shown: Shown): string {
  const was = look(stored, shown);
  if (!was.cuts.length && !was.links.length) return sent;
  const raw = look(sent, shown).text.split('\n');
  if (raw.join('\n') === was.text) return stored;
  // the lines with words: their numbers are what the cuts and the links name
  const old = was.text.split('\n').filter((l) => !blank(l));
  const at = raw.flatMap((l, i) => (blank(l) ? [] : [i]));
  const now = at.map((i) => raw[i] as string);
  const oldOf = alike(old, now);
  const nowOf = new Map([...oldOf].map(([j, i]) => [i, j]));
  /** The lines that stand where an old line stood: itself, or those written between its nearest neighbours that are left. */
  const region = (i: number): [from: number, to: number] => {
    const same = nowOf.get(i);
    if (same !== undefined) return [same, same];
    let [before, after] = [i - 1, i + 1];
    while (before >= 0 && !nowOf.has(before)) before--;
    while (after < old.length && !nowOf.has(after)) after++;
    const [from, to] = [(nowOf.get(before) ?? -1) + 1, (nowOf.get(after) ?? now.length) - 1];
    // as many lines as there were: each takes the place of one
    return to - from === after - before - 2 ? [from + i - before - 1, from + i - before - 1] : [from, to];
  };

  // links first: they change lines and move none
  const put: { line: number; col: number; text: string }[] = [];
  for (const l of was.links) {
    const [a, z] = [nowOf.get(l.from[0]), nowOf.get(l.to[0])];
    if (a !== undefined && z !== undefined && z - a === l.to[0] - l.from[0]) {
      put.push({ line: at[a] as number, col: l.from[1], text: '[' }, { line: at[z] as number, col: l.to[1], text: l.href });
      continue;
    }
    const [from, to] = [region(l.from[0])[0], region(l.to[0])[1]];
    if (from > to || !l.words) continue;
    const start = at[from] as number;
    const text = raw.slice(start, (at[to] as number) + 1).join('\n');
    const k = text.indexOf(l.words);
    // said twice, it is not known which; and words that are a link by now are left as they were written
    if (k < 0 || text.indexOf(l.words, k + 1) >= 0 || text.startsWith('](', k + l.words.length)) continue;
    const place = (n: number) => {
      const before = text.slice(0, n).split('\n');
      return { line: start + before.length - 1, col: (before[before.length - 1] as string).length };
    };
    put.push({ ...place(k), text: '[' }, { ...place(k + l.words.length), text: l.href });
  }
  const out = [...raw];
  // (from the last, so that no column moves; of two at one place, the later one first)
  const seq = new Map(put.map((p, i) => [p, i]));
  for (const p of put.sort((x, y) => y.line - x.line || y.col - x.col || (seq.get(y) as number) - (seq.get(x) as number))) out[p.line] = (out[p.line] as string).slice(0, p.col) + p.text + (out[p.line] as string).slice(p.col);

  for (const c of [...was.cuts].reverse()) {
    let k = c.after < 0 ? -1 : region(c.after)[1];
    let line = k < 0 ? -1 : (at[k] as number);
    // between the two lines it stood between, it goes back there; anywhere else, after the whole block
    const between = c.after < 0 ? nowOf.get(0) === 0 : nowOf.has(c.after) && nowOf.get(c.after + 1) === k + 1;
    if (!between) while (k >= 0 && line + 1 < raw.length && !blank(raw[line + 1] as string)) (line++, k++);
    const next = out[line + 1];
    out.splice(line + 1, 0, ...(line >= 0 ? [''] : []), ...c.lines, ...(next !== undefined && !blank(next) ? [''] : []));
  }
  return out.join('\n');
}
