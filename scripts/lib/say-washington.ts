/**
 * The state of Washington is written "Washington" (services/api/src/core/washington.ts). This is how text that was
 * written before that rule is put right, in the database (scripts/say-washington.ts) and in the files of a research
 * workspace (scripts/say-washington-files.ts), so that both end up saying the same. Pure: no database, no files.
 *
 * "Washington State" and "Washington state" become "Washington", unless they begin a proper name: a capitalised word
 * follows ("Washington State Archives"). "State of Washington" stays.
 */
import { placeWritten } from '../../services/api/src/core/washington.ts';

export interface Tally {
  /** How often "Washington State" becomes "Washington"; `quoted`: those of them inside quotation marks or a quoted paragraph, worth a look. */
  replaced: number;
  quoted: number;
  /** How often it stays: it begins a proper name, or is part of an address. */
  kept: number;
}
export const noTally = (): Tally => ({ replaced: 0, quoted: 0, kept: 0 });
export function addTally(to: Tally, more: Tally): void {
  to.replaced += more.replaced;
  to.quoted += more.quoted;
  to.kept += more.kept;
}

/* one space, or the end of a line in the middle of a sentence */
const GAP = String.raw`(?:[ \t\u00a0]+|[ \t\u00a0]*\r?\n[ \t\u00a0]*)`;
const SAID = new RegExp(String.raw`\bWashington(${GAP}[Ss]tate)\b`, 'g');
/* the next word is a capitalised one (emphasis marks do not hide it) */
const NAME_GOES_ON = new RegExp(String.raw`^${GAP}(?:[*_]+|<(?:b|i|em|strong)>)?\p{Lu}`, 'u');

/** The rest of the paragraph on both sides of a stretch of text. */
function paragraph(text: string, from: number, to: number): [before: string, after: string] {
  const start = Math.max(text.lastIndexOf('\n\n', from), text.lastIndexOf('\r\n\r\n', from), -1) + 1;
  const end = /\r?\n\r?\n/.exec(text.slice(to));
  return [text.slice(start, from), text.slice(to, end ? to + end.index : undefined)];
}
function isQuoted(text: string, from: number, to: number): boolean {
  const [before, after] = paragraph(text, from, to);
  if (/^\s*>/.test(before)) return true;
  if (before.lastIndexOf('“') > before.lastIndexOf('”') && after.includes('”')) return true;
  return (before.match(/"/g) ?? []).length % 2 === 1 && after.includes('"');
}
/* inside the address of a markdown link: [words](address) */
function inLinkAddress(text: string, at: number): boolean {
  const open = text.lastIndexOf('](', at);
  return open >= 0 && !/[)\n]/.test(text.slice(open + 2, at));
}

/** The stretches of a text that go, and what was counted: all the rule ever does is take " State" away. */
export function cutsIn(text: string): { cuts: [from: number, to: number][]; tally: Tally } {
  const cuts: [number, number][] = [], tally = noTally();
  for (const m of text.matchAll(SAID)) {
    const to = m.index + m[0].length, rest = text.slice(to);
    const line = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
    // (a heading ends with its line: the next one does not go on with a name)
    const headingEnds = /^\s*#{1,6}\s/.test(line) && /^[ \t\u00a0]*\r?\n/.test(rest);
    if ((!headingEnds && NAME_GOES_ON.test(rest)) || inLinkAddress(text, m.index)) {
      tally.kept++;
      continue;
    }
    tally.replaced++;
    if (isQuoted(text, m.index, to)) tally.quoted++;
    cuts.push([to - m[1]!.length, to]);
  }
  return { cuts, tally };
}

/** Any text with the wording rule applied. Applying it again changes nothing. */
export function sayWashington(text: string): { text: string } & Tally {
  const { cuts, tally } = cutsIn(text);
  let out = '', at = 0;
  for (const [from, to] of cuts) {
    out += text.slice(at, from);
    at = to;
  }
  return { text: out + text.slice(at), ...tally };
}

/** The same for a field that holds a place: the wording rule, then the rule for places, which knows the state in any case and the capital by its codes. */
export function sayPlace(text: string, cc?: string | null, rg?: string | null): { text: string } & Tally {
  const said = sayWashington(text), written = placeWritten(said.text, cc, rg);
  return { ...said, text: written, replaced: said.replaced + (written !== said.text && !said.replaced ? 1 : 0) };
}

/** Fields of the record's JSON that hold somebody else's words, copied: they stay as they were written. */
export const VERBATIM_KEYS: ReadonlySet<string> = new Set(['quote', 'transcription', 'name_as_written']);
/** A web address, or the path of a file: naming it otherwise would break it. */
export const isAddress = (s: string): boolean => /^\s*(?:https?:|mailto:|www\.)/i.test(s) || (!/[\r\n]/.test(s) && /\.(?:jpe?g|png|gif|webp|tiff?|pdf|html?|txt|json|md|csv)$/i.test(s.trim()));

/** The rule for every text inside a JSON value, the names of its fields included (a table by place is one). */
export function sayInJson(value: unknown, tally: Tally = noTally(), key = ''): unknown {
  if (typeof value === 'string') {
    if (VERBATIM_KEYS.has(key) || isAddress(value)) {
      tally.kept += cutsIn(value).cuts.length;
      return value;
    }
    const said = sayWashington(value);
    addTally(tally, said);
    return said.text;
  }
  if (Array.isArray(value)) return value.map((v) => sayInJson(v, tally, key));
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const said = isAddress(k) ? { text: k, ...noTally() } : sayWashington(k);
    // (two fields must not become one)
    const taken = said.text !== k && (said.text in value || said.text in out);
    if (taken) tally.kept++;
    else addTally(tally, said);
    out[taken ? k : said.text] = sayInJson(v, tally, k);
  }
  return out;
}

/**
 * The same rule on the text of a JSON file, with nothing else of it moved: spacing, the order of the fields and the
 * way each letter is written stay. Throws when the text is not JSON.
 */
export function sayInJsonText(raw: string): { text: string } & Tally {
  const wanted = noTally(), parsed: unknown = JSON.parse(raw), said = JSON.stringify(sayInJson(parsed, wanted));
  if (!wanted.replaced) return { text: raw, ...wanted };
  type Level = { object: boolean; key: string; inherited: string; names: Set<string>; naming: boolean };
  const levels: Level[] = [];
  /* the names of each object, in the order the objects open: two fields must not become one */
  const names: Set<string>[] = [];
  const gather = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(gather);
    else if (v !== null && typeof v === 'object') { names.push(new Set(Object.keys(v))); Object.values(v).forEach(gather); }
  };
  gather(parsed);
  let out = '', at = 0, object = 0;
  for (const m of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]/gs)) {
    const t = m[0], level = levels[levels.length - 1];
    if (t === '{' || t === '[') levels.push({ object: t === '{', key: '', inherited: level ? (level.object ? level.key : level.inherited) : '', names: t === '{' ? names[object++] ?? new Set() : new Set(), naming: t === '{' });
    else if (t === '}' || t === ']') levels.pop();
    else if (t === ',') { if (level) level.naming = level.object; }
    else if (t === ':') { if (level) level.naming = false; }
    else {
      const text = JSON.parse(t) as string, naming = level?.naming === true, key = level ? (level.object ? level.key : level.inherited) : '';
      if (naming && level) level.key = text;
      const { cuts } = cutsIn(text);
      if (!cuts.length || isAddress(text) || (!naming && VERBATIM_KEYS.has(key))) continue;
      if (naming && level) {
        const next = sayWashington(text).text;
        if (level.names.has(next)) continue;
        level.names.add(next);
      }
      /* the letters of the text as the file writes them: one piece for each */
      const pieces: string[] = [...(t.slice(1, -1).match(/\\u[0-9a-fA-F]{4}|\\.|[^\\]/gs) ?? [])];
      for (const [from, to] of cuts) pieces.fill('', from, to);
      out += raw.slice(at, m.index) + '"' + pieces.join('') + '"';
      at = m.index + t.length;
    }
  }
  const text = out + raw.slice(at);
  // held against the rule on the parsed value: a file is only written when both agree
  if (JSON.stringify(JSON.parse(text)) !== said) throw new Error('the text and the parsed value do not agree');
  return { text, ...wanted };
}

/** Why the command line is refused, or null. `--dry-run` is what happens without a flag; only `--apply` writes. */
export function sayRefusal(argv: readonly string[], takes: 'database' | 'folder'): string | null {
  let dry = false, apply = false, folders = 0;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--dry-run') dry = true;
    else if (a === '--apply') apply = true;
    else if (a.startsWith('--dry-run=') || a.startsWith('--apply=')) return `${a.slice(0, a.indexOf('='))} takes no value`;
    else if (takes === 'database' && a === '--local') {
      const dir = argv[++i];
      if (dir === undefined || dir === '' || dir.startsWith('--')) return '--local needs a folder';
    } else if (takes === 'database' && a.startsWith('--local=')) {
      if (a.length === '--local='.length) return '--local needs a folder';
    } else if (takes === 'folder' && !a.startsWith('-') && a !== '') folders++;
    else return `not understood: ${a.length > 40 ? a.slice(0, 40) + '…' : a}`;
  }
  if (dry && apply) return '--dry-run and --apply do not go together';
  if (takes === 'folder' && folders !== 1) return 'name one folder';
  return null;
}
