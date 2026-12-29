/**
 * What an assistant's change rests on. The owner's rule (28 Dec 2026): whatever a member's assistant sends into the
 * record says where it comes from, piece by piece, whether it waits for a person or applies at once. People who type
 * on the site are not held to any of this: nothing here is asked of a change with `via: 'web'`.
 *
 * It is enforced where every tool ends up, not in the tools: core/profile-changes.ts (`lookAt`, `addAlone`,
 * `submitSet`) for a change to a page, core/suggestions.ts (`create`) for everything else.
 *
 * The kinds of source (`readCited` reads them as the tools take them; anything else is refused, saying what to send):
 *   - `{n}`: a numbered source of the record;
 *   - `{title, url | citation, says, read, quote?}`: one the record does not have, with what it says about this very
 *     fact in the assistant's own words, and how it was read (`READ_AS`);
 *   - `{title, file, says, read, quote?}`: a scan sent with the finding, a file attached on the site, or one the
 *     member handed to the assistant;
 *   - `{told, tradition?}`: what the member behind the assistant knows themselves. The server writes whose word it is
 *     and the day; an assistant can name nobody. It is shown as a family statement, never as a record.
 *
 * What a cited address answers is looked at in core/source-checks.ts. How far a source can carry a statement is here
 * (`ceilingOf`): the one place that says which sites are other people's trees or encyclopaedias.
 */
import { yearIn } from '../db/records';
import { selectIn } from '../db/sync';
import type { Queryable } from '../db/types';
import type { FactView, ProfileOp, SourceRef } from './profile-changes';
import type { SourceCheck } from './source-checks';
import type { Snapshot } from './snapshot';
import type { StoryDiff, StoryMdBlock } from './story-md';
import { parseStoryMd, storyMdRefs, storyMdText } from './story-md';
import { there } from './there';
import { asText, isPlainObject } from './validate';

/** How a source was read: the record itself, a picture of it, somebody's transcription, or no more than an index entry or a list of results. */
export const READ_AS = ['record', 'image', 'transcription', 'index'] as const;
export type ReadAs = (typeof READ_AS)[number];
/** The same as fh.source.read_as writes it (db/schema/006). */
export const READ_AS_STORED: Record<ReadAs, string> = { record: 'record', image: 'image', transcription: 'transcript', index: 'index-entry' };

/** What a source an assistant cites says beside its title and place. None of it is taken from anybody who types on the site. */
export interface SourceHow {
  /** What it says about this fact, in the assistant's own words. */
  says?: string;
  read?: ReadAs;
  /** It is a file: a scan sent with it, one attached on the site, or one the member handed over. */
  file?: true;
  /** A member's own word, told to their assistant on this day (yyyy-mm-dd; the server's to say). */
  told?: string;
  /** Of a member's word: handed down, not seen or lived by whoever tells it. */
  tradition?: true;
  /** What the server saw at its address (core/source-checks.ts). */
  check?: SourceCheck;
}
/** What a change sent through an assistant carries beside its sources: worked out here, never taken from its sender. */
export interface Cited {
  /** Its sources can carry no more than this. */
  ceiling?: Ceiling;
  /** What it replaces that the record has on a source. */
  replaces?: Replaces[];
  /** Of a life story: how the passages begin that it adds without a mark. */
  uncited?: string[];
}
export interface Replaces {
  what: string;
  has: string;
  sources: number[];
  /** The earlier value stays beside the new one, as a rival (what a person's own fields say; an entry stays in the page's history). */
  rival?: true;
}

type Refuse = (code: string, message: string) => never;

// ---------------------------------------------------------------------------------------------
// the kinds, as the tools take them
// ---------------------------------------------------------------------------------------------

export const KINDS_HELP =
  'A source is one of: {"n": 12} (a source of the record, by its number); {"title", "url" or "citation", "says", "read"} (a new one); {"title", "file", "says", "read"} (a scan or a file of the family member\'s); {"told": "…"} (what the family member told you from their own knowledge).';
export const READ_HELP = '"record" (the original itself), "image" (a picture of it), "transcription" (somebody\'s copy of its words) or "index" (only an index entry or a list of search results)';

export const SOURCE_NEEDED = 'Say in `sources` of this very change which source it rests on.';
export const REMOVAL_NEEDS = 'Say in `sources` which source shows that this is wrong, or give the number of the record\'s own source that does not say it, with what it does say: {"n": 12, "says": "…"}.';

const FIELDS: Record<'numbered' | 'new' | 'file' | 'told', readonly string[]> = {
  numbered: ['n', 'says', 'quote'],
  new: ['ref', 'title', 'url', 'citation', 'says', 'read', 'quote'],
  file: ['ref', 'title', 'file', 'says', 'read', 'quote'],
  told: ['told', 'tradition'],
};

const blank = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && !v.trim());

/**
 * The sources of one piece as a tool takes them → as the core does. `shared`: the sources of the whole call by their
 * `ref`, which a piece points at with `{"ref": "…"}` (and may add what it says about this fact). `file`: the words for
 * a file of the call ("scans[0]"), null when there is no such file. What a value may hold is checked by the core.
 */
export function readCited(v: unknown, where: string, refuse: Refuse, opts: { shared?: ReadonlyMap<string, SourceRef>; file?: (named: string) => string | null } = {}): SourceRef[] {
  if (blank(v) || (Array.isArray(v) && !v.length)) return [];
  if (!Array.isArray(v)) return refuse('invalid_source', `${where} must be a list. ${KINDS_HELP}`);
  return v.map((raw, i): SourceRef => {
    const bad = (m: string): never => refuse('invalid_source', `${where}[${i}]: ${m}`);
    if (!isPlainObject(raw)) return bad(`a source is an object. ${KINDS_HELP}`);
    const has = (k: string) => !blank(raw[k]);
    const kind = has('n') ? 'numbered' : has('told') ? 'told' : has('file') ? 'file' : has('url') || has('citation') ? 'new' : null;
    const text = (k: string) => (has(k) ? { [k]: raw[k] as string } : {});
    if (kind === null) {
      if (has('ref') && !has('title')) {
        const ref = String(raw.ref).slice(0, 40);
        const one = opts.shared?.get(String(raw.ref)) ?? bad(opts.shared ? `no source of the call has the ref "${ref}". Those there are: ${[...opts.shared.keys()].join(', ') || '(none)'}.` : `"${ref}" points at nothing here: give the source itself. ${KINDS_HELP}`);
        for (const k of Object.keys(raw)) if (!['ref', 'says', 'quote'].includes(k)) bad(`a source pointed at by its ref takes only "says" and "quote" beside it, not "${k.slice(0, 30)}".`);
        return { ...one, ...text('says'), ...(one.kind === 'link' || one.kind === 'citation' ? text('quote') : {}) };
      }
      return bad(has('title') ? 'say where it is: "url" (its web address), "citation" (the full reference: who holds it, book and page, certificate number) or "file" (a scan or a file).' : KINDS_HELP);
    }
    for (const k of Object.keys(raw)) if (!blank(raw[k]) && !FIELDS[kind].includes(k)) bad(`${kind === 'numbered' ? 'a source of the record' : kind === 'told' ? 'what the family member told you' : 'a source'} has no "${k.slice(0, 30)}". It takes: ${FIELDS[kind].join(', ')}.${kind === 'numbered' && k === 'ref' ? ` In a text it is marked by its number, [^${String(raw.n).slice(0, 12)}].` : ''}`);
    if (kind === 'numbered') return { kind: 'existing', n: raw.n as number, ...text('says'), ...(has('quote') ? { note: String(raw.quote).slice(0, 590) } : {}) };
    if (kind === 'told') return { kind: 'self', note: raw.told as string, ...(raw.tradition === true ? { tradition: true as const } : {}) };
    if (has('url') && has('citation')) return bad('give "url" or "citation", not both (what matters of the wording goes in "quote").');
    const how = { ...text('says'), ...text('quote'), ...text('ref'), ...(has('read') ? { read: raw.read as ReadAs } : {}) };
    if (kind === 'file') {
      const named = String(raw.file).trim();
      const words = opts.file?.(named) ?? (/^scans\[/.test(named) ? bad(`there is no ${named.slice(0, 20)} in what you sent.`) : `A file of the family member's: ${named}`);
      return { kind: 'citation', title: raw.title as string, citation: words, ...how, file: true };
    }
    return has('url') ? { kind: 'link', title: raw.title as string, url: raw.url as string, ...how } : { kind: 'citation', title: raw.title as string, citation: raw.citation as string, ...how };
  });
}

/** The sources of a call that its pieces may point at, by their ref. */
export const byRef = (refs: readonly SourceRef[]): Map<string, SourceRef> => new Map(refs.flatMap((r) => ('ref' in r && r.ref ? [[r.ref, r] as const] : [])));

/**
 * What an assistant's source has to say beside what every source does. `bad` refuses it, naming which one it is.
 * (For the core's own reader of sources: core/profile-changes.ts `sourceRefs`.)
 */
export function sourceHow(raw: Record<string, unknown>, kind: SourceRef['kind'], bad: (m: string) => never): SourceHow {
  const says = blank(raw.says) ? undefined : (asText(raw.says, { min: 3, max: 600, multiline: true, noAngles: true }) ?? bad('"says" is 3 to 600 characters of plain text: what the source says about this fact, in your own words.'));
  if (kind === 'existing') return says ? { says } : {};
  if (kind === 'self') {
    if (blank(raw.note)) bad('"told" is what the family member told you, in a sentence. Never fill it in yourself: ask them.');
    return raw.tradition === true ? { tradition: true } : {};
  }
  if (!says) bad('add "says": what it says about this fact, in your own words.');
  if (!(READ_AS as readonly unknown[]).includes(raw.read)) bad(`add "read", how you read it: ${READ_HELP}.`);
  return { says, read: raw.read as ReadAs, ...(raw.file === true ? { file: true } : {}) };
}

/** What two mentions of one source have in common. */
export const sourceKey = (r: SourceRef): string => (r.kind === 'existing' ? `n:${r.n}` : r.kind === 'link' ? `u:${r.url.trim().replace(/^https?:\/\//i, '').replace(/#.*$/s, '').replace(/\/+$/, '')}` : r.kind === 'citation' ? `c:${r.title}|${r.citation}`.toLowerCase().replace(/\s+/g, ' ') : 'told');

// ---------------------------------------------------------------------------------------------
// what needs a source
// ---------------------------------------------------------------------------------------------

/** Fields that are no fact about the family: the person's own words about themselves, and the branch a page is filed under. */
const NO_FACT: ReadonlySet<string> = new Set(['about', 'group']);

/**
 * Whether a change states something about a person, a relationship, an event, a place or a date, or says that such a
 * statement is wrong. Every kind of change has its answer here: a new one does not compile without. A new picture is
 * its own evidence (it names the page it is from and whose it is); taking one off the site, and which one is the
 * profile picture, say nothing of the family.
 */
const STATES: Record<ProfileOp['op'], boolean | ((op: ProfileOp) => boolean)> = {
  fields: (op) => op.op === 'fields' && Object.keys(op.fields).some((k) => !NO_FACT.has(k)),
  'person-add': true, 'name-add': true, 'name-remove': true, 'life-add': true, 'life-edit': true, 'life-remove': true,
  'paragraph-add': true, 'paragraph-edit': true, 'paragraph-remove': true,
  'connection-add': true, 'connection-edit': true, 'connection-remove': true,
  'journey-edit': true, 'journey-leave': true, 'journey-remove': true,
  'service-edit': true, 'service-remove': true, 'battle-edit': true, 'battle-remove': true,
  'picture-edit': true, 'picture-untag': true,
  'picture-add': false, 'picture-remove': false, portrait: false,
};
export const statesSomething = (op: ProfileOp): boolean => {
  const states = STATES[op.op];
  return typeof states === 'function' ? states(op) : states;
};
export const neededWords = (op: ProfileOp): string => (/-(?:remove|leave|untag)$/.test(op.op) ? REMOVAL_NEEDS : SOURCE_NEEDED);

// ---------------------------------------------------------------------------------------------
// a member's own word
// ---------------------------------------------------------------------------------------------

/** Nobody is taken to have lived longer than this, where no death is on record. */
const LONGEST_LIFE = 110;

/**
 * The name of somebody among `people` who died before the member was born, as far as the record knows: a member can
 * hand down what is told of them, and cannot know it. Null when there is none, or the years are not on record.
 */
export function beforeTheirTime(snap: Snapshot, memberId: string | null, people: Iterable<string>, more: readonly { name: string; born?: string | null; died?: string | null }[] = []): string | null {
  const person = (id: string) => snap.index.people[snap.index.pos.get(id) ?? -1];
  const born = memberId ? yearIn(person(memberId)?.born?.d) : null;
  if (born === null) return null;
  const gone = (p: { born?: string | null; died?: string | null }): boolean => {
    const died = yearIn(p.died ?? undefined);
    const from = yearIn(p.born ?? undefined);
    return died !== null ? died < born : from !== null && from + LONGEST_LIFE < born;
  };
  for (const id of people) {
    const p = person(id);
    if (p && id !== memberId && gone({ born: p.born?.d, died: p.died?.d })) return p.name;
  }
  return more.find(gone)?.name ?? null;
}
export const beforeWords = (name: string): string => `${name} died before the family member was born, so this cannot be their own knowledge. If it was handed down in the family, say so: {"told": "…", "tradition": true}. Otherwise find a record that says it.`;

const LONG_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** "Told by Bea Alder, 28 December 2026": whose word it is, and the day, are the server's to say. */
export const toldTitle = (name: string, how: Pick<SourceHow, 'told' | 'tradition'>): string => `${how.tradition ? 'Family tradition, told by' : 'Told by'} ${name || 'a member of the family'}${how.told ? `, ${LONG_DATE.format(new Date(how.told))}` : ''}`;

// ---------------------------------------------------------------------------------------------
// how much a source can carry
// ---------------------------------------------------------------------------------------------

/** `lead`: it says where to look. `probable`: it was read second-hand. */
export type Ceiling = 'probable' | 'lead';

/**
 * Sites whose pages are not evidence by themselves, by host and, where a site has records as well, by path. A page
 * here can be cited; it never makes a statement `confirmed`.
 *  - `lead`: trees that anybody edits. What they say is somebody's conclusion, often copied from another such tree.
 *    Only the tree pages of sites that hold records too (FamilySearch, Ancestry, MyHeritage) are listed.
 *  - `probable`: encyclopaedias, which tell what others have written.
 */
export const WEAK_SITES: readonly { host: RegExp; path?: RegExp; ceiling: Ceiling; what: string }[] = [
  { host: /(^|\.)(geni|wikitree|werelate|gedbas\.genealogy|gw\.geneanet|wc\.rootsweb|familytreenow)\.(com|org|net)$/, ceiling: 'lead', what: 'an online family tree' },
  { host: /^ancestors\.familysearch\.org$/, ceiling: 'lead', what: 'an online family tree' },
  { host: /(^|\.)familysearch\.org$/, path: /^\/([a-z]{2}\/)?tree\//, ceiling: 'lead', what: 'an online family tree' },
  { host: /(^|\.)ancestry\.[a-z.]{2,6}$/, path: /^\/(family-tree|genealogy\/records)\//, ceiling: 'lead', what: 'an online family tree' },
  { host: /(^|\.)myheritage\.[a-z.]{2,6}$/, path: /^\/(names|site-family-tree|person-)/, ceiling: 'lead', what: 'an online family tree' },
  { host: /(^|\.)(wikipedia|wikidata)\.org$/, ceiling: 'probable', what: 'an encyclopaedia' },
  { host: /(^|\.)(britannica|encyclopedia)\.com$/, ceiling: 'probable', what: 'an encyclopaedia' },
];
/** Kinds of the record's own sources that are the same (fh.source.kind). */
const WEAK_KINDS: Record<string, Ceiling> = { 'compiled-tree': 'lead', 'archive-index': 'probable' };

/** Why a source is no record by itself, in words: what it is. */
export interface Weakness { ceiling: Ceiling; what: string }
const weakSite = (address: string | null | undefined): Weakness | null => {
  if (!address || !URL.canParse(address)) return null;
  const { hostname, pathname } = new URL(address);
  const site = WEAK_SITES.find((s) => s.host.test(hostname.toLowerCase()) && (!s.path || s.path.test(pathname.toLowerCase())));
  return site ? { ceiling: site.ceiling, what: site.what } : null;
};
const AN_INDEX: Weakness = { ceiling: 'probable', what: 'an index entry, not the record itself' };

/** Of the record's own sources, those that are weak, by number: the one place that says so of a stored source. */
export async function weakSources(q: Queryable, numbers: readonly number[]): Promise<Map<number, Weakness>> {
  const rows = numbers.length ? await selectIn<{ number: number; url: string | null; kind: string | null; read_as: string | null }>(q, 'SELECT number, url, kind, read_as FROM fh.source', 'number', [...new Set(numbers)]) : [];
  return new Map(rows.flatMap((s): [number, Weakness][] => {
    const kind = WEAK_KINDS[s.kind ?? ''];
    const weak = kind ? { ceiling: kind, what: kind === 'lead' ? 'an online family tree' : AN_INDEX.what } : (weakSite(s.url) ?? (s.kind === 'family-statement' ? { ceiling: 'probable' as const, what: 'a family member\'s word' } : s.read_as === READ_AS_STORED.index ? AN_INDEX : null));
    return weak ? [[Number(s.number), weak]] : [];
  }));
}

/** The most that a piece resting on these sources can be graded: what the best of them carries. Null: `confirmed` is open to it. */
export async function ceilingOf(q: Queryable, refs: readonly SourceRef[]): Promise<Ceiling | null> {
  const known = await weakSources(q, refs.flatMap((r) => (r.kind === 'existing' ? [r.n] : [])));
  const each = refs.map((r): Ceiling | null => {
    if (r.kind === 'self') return r.tradition ? 'lead' : 'probable';
    if (r.kind !== 'existing') return weakSite(r.kind === 'link' ? r.url : null)?.ceiling ?? (r.read === 'index' ? 'probable' : null);
    return known.get(r.n)?.ceiling ?? null;
  });
  return !each.length || each.includes(null) ? null : each.includes('probable') ? 'probable' : 'lead';
}

/** A grade held to what the sources carry. Undefined stays undefined: nothing was claimed. */
export function heldTo(grade: unknown, ceiling: Ceiling | null | undefined): unknown {
  return ceiling && (grade === 'confirmed' || (grade === 'probable' && ceiling === 'lead')) ? ceiling : grade;
}

/** A change of a page whose grade its sources do not carry, with one they do (`status`, and the grade of a journey, a service or a battle: an administrator's assistant may set them). */
export function gradeHeld(op: ProfileOp, ceiling: Ceiling | null): ProfileOp {
  if (op.op === 'fields' && 'status' in op.fields) return { ...op, fields: { ...op.fields, status: heldTo(op.fields.status, ceiling) as typeof op.fields.status } };
  if (op.op === 'journey-edit' && 'grade' in op.journey) return { ...op, journey: { ...op.journey, grade: heldTo(op.journey.grade, ceiling) } } as ProfileOp;
  if (op.op === 'service-edit' && 'grade' in op.service) return { ...op, service: { ...op.service, grade: heldTo(op.service.grade, ceiling) } } as ProfileOp;
  if (op.op === 'battle-edit' && 'grade' in op.battle) return { ...op, battle: { ...op.battle, grade: heldTo(op.battle.grade, ceiling) } } as ProfileOp;
  return op;
}

// ---------------------------------------------------------------------------------------------
// what it replaces
// ---------------------------------------------------------------------------------------------

const said = (v: unknown): string => {
  const x = isPlainObject(v) && typeof v.name === 'string' ? v.name : v;
  return typeof x === 'string' ? x.trim() : typeof x === 'number' || typeof x === 'boolean' ? String(x) : x === null || x === undefined ? '' : JSON.stringify(x);
};
const plain = (s: string): string => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Whether the new words only say more than the old ("about 1850" → "3 May 1850", "Leeds" → "Leeds, England"): nothing the record has is contradicted. */
export function refines(was: string, now: string): boolean {
  const kept = plain(was).replace(/^(?:(?:about|abt|circa|ca?|probably|perhaps|possibly|say) )+/, '').split(' ');
  const words = plain(now).split(' ');
  return kept.every((w) => words.includes(w));
}

/** Texts are compared passage by passage for whoever reviews them: they are no single statement. */
const TEXTS: ReadonlySet<string> = new Set(['narrative', 'summary', 'evidence', 'wall', 'changes', 'about', 'group', 'status']);
/** What the record keeps rival values of (`planProfileChange`). */
const RIVALS: ReadonlySet<string> = new Set(['name', 'born', 'died']);
const WORDS: Record<string, string> = { d: 'date', p: 'place', u: 'page' };

/** What a change puts something else in the place of, where the record has it on a source. `facts`: the page as its sender reads it. */
export function replacesOf(op: ProfileOp, keys: readonly string[], facts: readonly FactView[]): Replaces[] {
  const out: Replaces[] = [];
  const compare = (what: string, was: unknown, now: unknown, sources: number[], rival = false): void => {
    if (now === undefined || !there(was)) return;
    const [a, b] = [said(was), said(now)];
    if (plain(a) !== plain(b) && !(b && refines(a, b))) out.push({ what, has: a.slice(0, 200), sources, ...(rival ? { rival: true as const } : {}) });
  };
  const factOf = (key: string) => facts.find((f) => f.key === key && f.sources.length);
  if (op.op === 'fields') {
    for (const [k, v] of Object.entries(op.fields)) {
      const fact = TEXTS.has(k) ? undefined : factOf(`field:${k}`);
      if (!fact) continue;
      if (isPlainObject(v)) for (const part of ['d', 'p', 'u']) compare(`${fact.label} (${WORDS[part]})`, isPlainObject(fact.value) ? fact.value[part] : undefined, v[part], fact.sources, RIVALS.has(k) && part !== 'u');
      else compare(fact.label, fact.value, v ?? '', fact.sources, RIVALS.has(k));
    }
    return out;
  }
  const fact = keys.map(factOf).find((f) => f !== undefined);
  if (!fact) return out;
  const now: unknown = op.op === 'life-edit' ? op.item : op.op === 'journey-edit' ? op.journey : op.op === 'service-edit' ? op.service : op.op === 'battle-edit' ? op.battle : op.op === 'picture-edit' ? op.picture : op.op === 'connection-edit' ? op : null;
  const was = 'was' in op && isPlainObject(op.was) ? op.was : null;
  if (isPlainObject(now) && was) {
    for (const [k, v] of Object.entries(was)) {
      const sent = (now as Record<string, unknown>)[k];
      if (isPlainObject(v) && isPlainObject(sent)) for (const part of Object.keys(v)) compare(`${fact.label} (${k}: ${WORDS[part] ?? part})`, v[part], sent[part], fact.sources);
      else if (k !== 'text' && k !== 'summary' && !Array.isArray(v)) compare(`${fact.label} (${k})`, v, sent, fact.sources);
    }
  } else if (/-(?:remove|leave)$/.test(op.op)) out.push({ what: fact.label, has: '', sources: fact.sources });
  return out;
}

const sourceNames = (snap: Snapshot, numbers: readonly number[]): string => numbers.slice(0, 4).map((n) => `${n} (${(snap.sourceByN.get(n)?.title ?? 'a source of the record').slice(0, 80)})`).join(', ');
/** "Born (date): the record has "3 May 1950", on source 2 (Census return)". */
export const replacedWords = (snap: Snapshot, r: Replaces): string => `${r.what}: the record has ${r.has ? `“${r.has}”` : 'it'}, on source ${sourceNames(snap, r.sources)}`;
export const WHY_BETTER = 'Say in `note` of this change why your source is the better one (nearer to the event, the original and not a copy, first-hand). The reviewer reads it.';

// ---------------------------------------------------------------------------------------------
// texts
// ---------------------------------------------------------------------------------------------

/**
 * The passages a new version of a text adds or changes that state something (a paragraph, a list, a quote), and how
 * those begin that mark no source. What is moved or only reworded with its marks is no addition. Whether a passage
 * states a fact cannot be told by a machine: one mark in all that is added is demanded, and the rest are named.
 */
export function uncitedIn(blocks: StoryDiff['blocks']): { added: number; bare: string[] } {
  const states = (b: StoryMdBlock | undefined): boolean => !!b && b.kind !== 'heading' && b.kind !== 'picture' && b.kind !== 'card';
  const marks = (md: string): number => { const r = storyMdRefs(md); return r.sources.length + r.keys.length; };
  const gone = new Set(blocks.filter((b) => b.op === 'removed').map((b) => b.before));
  let added = 0;
  const bare: string[] = [];
  for (const b of blocks) {
    const now = b.after;
    if ((b.op !== 'added' && b.op !== 'changed') || typeof now !== 'string' || !states(parseStoryMd(now)[0]) || (b.op === 'added' && gone.has(now))) continue;
    const n = marks(now);
    // (reworded, with as many marks as it had)
    if (b.op === 'changed' && typeof b.before === 'string' && n > 0 && n === marks(b.before)) continue;
    added++;
    if (!n) bare.push(storyMdText(now).slice(0, 80));
  }
  return { added, bare };
}
export const MARK_NEEDED = 'Nothing you added says what it rests on. Put a mark after each sentence that states a fact: `[^12]` for source 12 of the record, or `[^ref]` for one in `sources` with that `ref`.';

// ---------------------------------------------------------------------------------------------
// what the sender is told of it
// ---------------------------------------------------------------------------------------------

export interface Warning {
  code: 'quote_not_found' | 'address_not_checked' | 'weak_source' | 'replaces_sourced' | 'uncited_passage' | 'declined_before';
  message: string;
}

const WHY_NOT: Record<NonNullable<SourceCheck['why']>, string> = {
  refused: 'the site refuses to be read by a program', 'not-found': 'the site says there is no such page: look at the address again', unreachable: 'the site did not answer in time', limit: 'today\'s allowance of addresses to check is used up; it starts again at 00:00 UTC',
  'names-living': 'the address names somebody living, and the site asks nobody about them', 'not-text': 'it is a picture or a PDF, whose words cannot be searched', off: 'addresses are not checked on this site',
};

/** Everything an assistant should know of a piece that was taken: it can correct itself before a person has to. */
export function warningsOf(snap: Snapshot, sources: readonly (SourceHow & { title?: string })[], cited: Cited | undefined): Warning[] {
  const out: Warning[] = [];
  for (const s of sources) {
    const name = `“${(s.title ?? '').slice(0, 100)}”`;
    if (s.check?.quote === 'not-found') out.push({ code: 'quote_not_found', message: `The quotation is not on the page at the address of ${name}. Compare it word for word and send the change again with what the page says, or give the address of the page you read it on. The reviewer is told as well.` });
    else if (s.check?.why) out.push({ code: 'address_not_checked', message: `The address of ${name} was ${s.check.address === 'opened' ? 'opened, but the quotation was not looked for' : 'not checked'}: ${WHY_NOT[s.check.why]}. The source is taken as you gave it.` });
  }
  if (cited?.ceiling) out.push({ code: 'weak_source', message: `All it rests on is ${cited.ceiling === 'lead' ? 'somebody\'s online tree or family tradition' : 'an index entry, an encyclopaedia or a family member\'s word'}, which cannot make a statement “confirmed”: it is taken as “${cited.ceiling}” at the most. Cite the record itself if you can open it.` });
  for (const r of cited?.replaces ?? []) out.push({ code: 'replaces_sourced', message: `${replacedWords(snap, r)}. ${r.rival ? 'The earlier value is kept beside the new one as a rival.' : 'The earlier entry is kept in the page\'s history.'}` });
  if (cited?.uncited?.length) out.push({ code: 'uncited_passage', message: `${cited.uncited.length === 1 ? 'One passage you added marks' : `${cited.uncited.length} passages you added mark`} no source: ${cited.uncited.slice(0, 5).map((b) => `“${b}…”`).join('; ')}. Mark each that states a fact.` });
  return out;
}

/** The part of a source that only an assistant's has, for whoever is shown it. */
export const shownHow = (r: SourceHow): SourceHow => ({ ...(r.says ? { says: r.says } : {}), ...(r.read ? { read: r.read } : {}), ...(r.file ? { file: true } : {}), ...(r.told ? { told: r.told } : {}), ...(r.tradition ? { tradition: true } : {}), ...(r.check ? { check: r.check } : {}) });
