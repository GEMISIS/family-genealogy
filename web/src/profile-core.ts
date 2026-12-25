/* "Edit profile", the part without the page: the shapes the API reads and answers with (services/api/src/core/
   profile-changes.ts, docs/spec.md "Edit profile"), what a form changed against what the page showed (`was`), a
   change said in words, which section of the page a change belongs to, and the checks of "How do you know?".

   Nothing here may touch `window` or `document`: profile-core.test.ts reads it under node. profile-api.ts makes
   the calls; profile-edit.ts and sourcefield.ts draw the page. */

/* ---------- the shapes ---------- */

/** A person as a page names them. */
export interface PersonBrief {
  id: string;
  name: string;
  years?: string;
  sex?: string;
  living?: boolean;
  photo?: string;
}

/** How the sender knows. Phase 2 adds scans and pictures. */
export type SourceRef =
  | { kind: 'link'; url: string; title: string; quote?: string }
  | { kind: 'citation'; title: string; citation: string; quote?: string; sourceKind?: string }
  | { kind: 'existing'; n: number; note?: string }
  | { kind: 'self'; note?: string };
export type SourceChoice = SourceRef['kind'];

export interface DatePlace {
  d?: string | null;
  p?: string | null;
  cc?: string;
  rg?: string;
}

export const NAME_KINDS = ['married', 'nickname', 'spelling', 'birth', 'alias'] as const;
export type NameKind = (typeof NAME_KINDS)[number];
/** The kinds of name a member adds, in the words of the page (the server's `PROFILE_NAME_KINDS`). */
export const NAME_KIND_WORDS: Record<string, string> = { married: 'Married name', nickname: 'Nickname', spelling: 'Another spelling', birth: 'Name at birth', alias: 'Also known as', title: 'Title' };

/** The kinds of life event a page offers (the server's `LIFE_EVENT_KINDS`), in its words. */
export const EVENT_KINDS: readonly (readonly [string, string])[] = [
  ['education', 'School, college or training'], ['work', 'Work'], ['military', 'Military service'], ['religious', 'Religious: a baptism, a confirmation…'],
  ['migration', 'A move to another country'], ['legal', 'Legal: a change of name, citizenship…'], ['property', 'A house or land'], ['membership', 'A club, society or union'],
  ['office', 'A post or office held'], ['election', 'An election'], ['honour', 'An honour or award'], ['other', 'Something else'],
];
const EVENT_WORD: Record<string, string> = { education: 'School or training', work: 'Work', military: 'Military service', religious: 'Religious', migration: 'Move to another country', legal: 'Legal', property: 'House or land', membership: 'Club or society', office: 'Post held', election: 'Election', honour: 'Honour', other: 'Event', birth: 'Birth', baptism: 'Baptism', marriage: 'Marriage', residence: 'Home', census: 'Census' };
export function eventWord(kind: string): string { return EVENT_WORD[kind] || (kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : 'Event'); }
export function isEventKind(kind: string): boolean { return EVENT_KINDS.some((k) => k[0] === kind); }

export interface LifeItemIn {
  type: 'home' | 'event' | 'work';
  kind?: string;
  title?: string;
  date?: string;
  end?: string;
  fromYear?: number;
  toYear?: number;
  place?: string | { name: string; cc?: string; rg?: string };
  text?: string;
  organization?: string;
}

export type ProfileOp =
  | { op: 'fields'; fields: FieldsIn; was: Record<string, unknown> }
  | { op: 'name-add'; name: { kind: NameKind; full: string; fromYear?: number } }
  | { op: 'name-remove'; id: string; reason: string }
  | { op: 'life-add'; item: LifeItemIn }
  | { op: 'life-edit'; id: string; item: LifeItemIn; was?: Record<string, unknown> }
  | { op: 'life-remove'; id: string; reason: string }
  | { op: 'portrait'; mediaId: string };

export interface FieldsIn {
  name?: string;
  sex?: Sex;
  birthSurname?: string | null;
  about?: string | null;
  born?: DatePlace;
}
export type Sex = 'M' | 'F' | 'U';

export interface ProfileChange {
  op: ProfileOp;
  sources?: SourceRef[];
  note?: string;
}

export interface Field<T> {
  value: T;
  sources: number[];
  hidden?: true;
  setOnSite?: string;
  editable: boolean;
  /** What happens to a change of this field: it shows at once, or it waits for an administrator (absent on older answers). */
  onChange?: OnChange;
}
export type OnChange = 'at-once' | 'admin';

export interface NameRow {
  id: string;
  kind: string;
  full: string;
  fromYear: number | null;
  sources: number[];
  origin: string;
  editable: boolean;
  onChange?: OnChange;
}

export interface PictureRow {
  mediaId: string;
  caption: string;
  /** "p/<file>.jpg", as the record names files (pictureUrl turns it into an address) */
  photo: string | null;
  chosen: boolean;
  canBePortrait: boolean;
}

export interface LifeItem {
  id: string;
  type: 'home' | 'event' | 'work';
  kind: string;
  title: string;
  date: string;
  end: string;
  fromYear: number | null;
  toYear: number | null;
  place: string;
  text: string;
  organization: string;
  sources: number[];
  origin: 'research' | 'self' | 'site';
  editable: boolean;
  pending?: true;
  onChange?: OnChange;
}

export interface ChangeView {
  id: string;
  summary: string;
  op: ProfileOp;
  sources: SourceRef[];
  created: string;
  by: { name: string; mine: boolean };
  state: 'waiting' | 'applied' | 'declined' | 'withdrawn';
  waitingOn: PersonBrief[];
  note?: string;
  decidedRole?: string;
  decidedAt?: string;
  canWithdraw: boolean;
}

export interface SourceBrief {
  n: number;
  title: string;
  kind?: string;
  url?: string;
  checked?: string;
}

export interface ProfileEdit {
  person: PersonBrief;
  mine: boolean;
  can: { edit: boolean; why?: 'not_own_page' | 'link_unconfirmed'; outcome: 'at-once' | 'admin' };
  header: {
    name: Field<string>;
    birthSurname: Field<string | null>;
    sex: Field<Sex>;
    names: NameRow[];
    portrait: string | null;
    pictures: PictureRow[];
  };
  about: Field<string | null> & { by: PersonBrief | null; own: boolean };
  born: Field<DatePlace> & { parts?: { d: OnChange; p: OnChange } };
  died: Field<{ d?: string; p?: string }>;
  buried: Field<{ p?: string; u?: string }>;
  life: LifeItem[];
  sources: Record<string, SourceBrief>;
  pending: ChangeView[];
}

/** What `POST …/profile/changes` answers: applied at once (with the page as it is now), or waiting. */
export interface ChangeAnswer {
  applied: boolean;
  change: ChangeView;
  profile?: ProfileEdit;
  /** Parts of the change that wait for an administrator while the rest applied (the server may answer so). */
  waiting?: ChangeView[];
}

/** What `GET /api/people/{id}` adds for this feature. */
export interface OwnWords {
  text: string;
  by: PersonBrief | null;
  own: boolean;
}
export interface PersonOwn {
  about: OwnWords | null;
  /** the source numbers cited for one field of the person: born, name, sex */
  fieldSources: Record<string, number[]>;
}

/* ---------- reading answers ---------- */

function isRecord(x: unknown): x is Record<string, unknown> { return typeof x === 'object' && x !== null && !Array.isArray(x); }
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0) : []);

/** About and the field sources of a person's answer; an older answer (or the static build) has neither. */
export function ownOf(answer: unknown): PersonOwn {
  const out: PersonOwn = { about: null, fieldSources: {} };
  if (!isRecord(answer)) return out;
  const a = answer.about;
  if (isRecord(a) && str(a.text)) {
    const by = isRecord(a.by) && str(a.by.id) && str(a.by.name) ? { id: str(a.by.id), name: str(a.by.name) } : null;
    out.about = { text: str(a.text), by, own: a.own === true };
  }
  if (isRecord(answer.fieldSources)) Object.keys(answer.fieldSources).forEach((k) => { const l = nums((answer.fieldSources as Record<string, unknown>)[k]); if (l.length) out.fieldSources[k] = l; });
  return out;
}

/** The heading over a person's own words: "In Kit’s own words" (they wrote it), "In your own words" (it is the
    reader's own page), else "Written by Lee Alder", or "In the family’s words" when the writer is not known. */
export function aboutHeading(about: { by: PersonBrief | null; own: boolean }, firstName: string, readerIsSubject: boolean): string {
  if (about.own) return readerIsSubject ? 'In your own words' : 'In ' + firstName + '’s own words';
  return about.by ? 'Written by ' + about.by.name : 'In the family’s words';
}

/** A picture's file as the record names it ("p/<file>.jpg") → the address the API serves it at. */
export function pictureUrl(photo: string | null | undefined): string {
  const p = String(photo || '');
  if (!p) return '';
  if (/^\/api\//.test(p) || /^https?:\/\//.test(p)) return p;
  const m = /^p\/([^/]+)$/.exec(p);
  return m ? '/api/media/file/' + m[1] : '';
}

/* ---------- what changed ---------- */

/** The header and Born as the form holds them. */
export interface HeaderValues {
  name: string;
  birthSurname: string;
  sex: Sex;
}
const same = (a: unknown, b: unknown): boolean => norm(a) === norm(b);
function norm(v: unknown): string { return v === undefined || v === null ? '' : String(v).trim(); }

/** The `fields` op for the header, or null when nothing changed. `was` holds, for each key sent, the value shown. */
export function headerChange(shown: { name: string; birthSurname: string | null; sex: Sex }, now: HeaderValues): Extract<ProfileOp, { op: 'fields' }> | null {
  const fields: FieldsIn = {}, was: Record<string, unknown> = {};
  if (!same(shown.name, now.name)) { fields.name = now.name.trim(); was.name = shown.name; }
  if (!same(shown.birthSurname, now.birthSurname)) { fields.birthSurname = now.birthSurname.trim() || null; was.birthSurname = shown.birthSurname; }
  if (shown.sex !== now.sex) { fields.sex = now.sex; was.sex = shown.sex; }
  return Object.keys(fields).length ? { op: 'fields', fields, was } : null;
}

/** The `fields` op for About (an emptied text is null), or null when it is as it was. */
export function aboutChange(shown: string | null, now: string): Extract<ProfileOp, { op: 'fields' }> | null {
  const t = now.replace(/\r\n/g, '\n').trim();
  if (same(shown, t)) return null;
  return { op: 'fields', fields: { about: t || null }, was: { about: shown } };
}

/** The `fields` op for Born: the date and the place, compared as the server compares them (on `d` and `p`); the
    place control's country and region go with a place that changed. Null when neither changed. */
export function bornChange(shown: DatePlace, d: string, place: { text: string; cc: string; rg: string }): Extract<ProfileOp, { op: 'fields' }> | null {
  const born: DatePlace = {};
  if (!same(shown.d, d)) born.d = d.trim() || null;
  if (!same(shown.p, place.text)) {
    born.p = place.text.trim() || null;
    if (born.p && place.cc) { born.cc = place.cc; if (place.rg) born.rg = place.rg; }
  }
  if (!('d' in born) && !('p' in born)) return null;
  return { op: 'fields', fields: { born }, was: { born: { d: shown.d ?? null, p: shown.p ?? null } } };
}

/** A line as `was` sends it: what the editor showed. */
export function lineWas(i: LifeItem): Record<string, unknown> {
  return { type: i.type, kind: i.kind, title: i.title, date: i.date, end: i.end, fromYear: i.fromYear, toYear: i.toYear, place: i.place, text: i.text, organization: i.organization };
}

/** Whether the line as typed says anything other than the line as shown. */
export function lineChanged(i: LifeItem, item: LifeItemIn): boolean {
  const place = item.place === undefined ? '' : typeof item.place === 'string' ? item.place : item.place.name;
  if (!same(i.place, place)) return true;
  if (item.type === 'home') return !same(i.fromYear, item.fromYear) || !same(i.toYear, item.toYear) || !same(i.text, item.text);
  return !same(i.title, item.title) || !same(i.date, item.date) || !same(i.end, item.end) || !same(i.text, item.text) || !same(i.organization, item.organization) || (item.type === 'event' && !!item.kind && item.kind !== i.kind && isEventKind(i.kind));
}

/** Store lines (added from "My story") keep one text: the server writes `text` from the title when no text is sent. */
export function isStoryLine(i: LifeItem): boolean { return i.type === 'event' && i.origin === 'self'; }

/* ---------- the parts of the page ---------- */

export type SectionKey = 'header' | 'names' | 'about' | 'born' | 'homes' | 'events' | 'work';
const TYPE_SECTION: Record<LifeItem['type'], SectionKey> = { home: 'homes', event: 'events', work: 'work' };
export function sectionOfType(t: LifeItem['type']): SectionKey { return TYPE_SECTION[t]; }

/** The section of the page a change is about (a removal of a line: the section the line is in). */
export function sectionOf(op: ProfileOp, life: readonly LifeItem[]): SectionKey {
  switch (op.op) {
    case 'fields': {
      const f = op.fields || {};
      if ('born' in f) return 'born';
      if ('about' in f) return 'about';
      return 'header';
    }
    case 'portrait': return 'header';
    case 'name-add': case 'name-remove': return 'names';
    case 'life-add': case 'life-edit': return op.item ? sectionOfType(op.item.type) : 'events';
    case 'life-remove': { const l = life.find((x) => x.id === op.id); return l ? sectionOfType(l.type) : 'events'; }
  }
  return 'header';
}

/** The line or name a waiting change is about, when it is about one (to show the chip under it). */
export function targetOf(op: ProfileOp): string | null {
  return op.op === 'life-edit' || op.op === 'life-remove' || op.op === 'name-remove' ? op.id : null;
}

/* ---------- in words ---------- */

const SEX_WORD: Record<string, string> = { F: 'female', M: 'male', U: 'not recorded' };
export function sexWord(s: string): string { return SEX_WORD[s] || 'not recorded'; }
const cut = (s: string, n = 90): string => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const placeOf = (p: LifeItemIn['place']): string => (p === undefined ? '' : typeof p === 'string' ? p : p.name);
function yearsOf(from?: number | null, to?: number | null): string {
  if (from && to) return from === to ? String(from) : from + ' to ' + to;
  if (from) return 'from ' + from;
  if (to) return 'until ' + to;
  return '';
}

/** What a change does, in a few plain words, starting with a small letter ("born 3 May 1950, Millbrook"). */
export function changeWords(op: ProfileOp, life: readonly LifeItem[] = []): string {
  switch (op.op) {
    case 'fields': {
      const f = op.fields || {}, parts: string[] = [];
      if (f.name !== undefined) parts.push('name ' + f.name);
      if (f.birthSurname !== undefined) parts.push(f.birthSurname ? 'surname at birth ' + f.birthSurname : 'no surname at birth');
      if (f.sex !== undefined) parts.push('sex ' + sexWord(f.sex));
      if (f.born) {
        const b = f.born, d = 'd' in b ? b.d : undefined, p = 'p' in b ? b.p : undefined;
        const said = [d, p].filter(Boolean).join(', ');
        parts.push(said ? 'born ' + said : 'date and place of birth taken away');
      }
      if (f.about !== undefined) parts.push(f.about ? 'your own words: “' + cut(f.about, 60) + '”' : 'your own words taken away');
      return parts.join('; ') || 'a change to the page';
    }
    case 'portrait': return 'a new profile picture';
    case 'name-add': return (NAME_KIND_WORDS[op.name.kind] || 'another name').toLowerCase() + ' ' + op.name.full;
    case 'name-remove': return 'taking away a name';
    case 'life-add': case 'life-edit': {
      const i = op.item, verb = op.op === 'life-add' ? '' : 'changed: ';
      if (i.type === 'home') return verb + 'home in ' + placeOf(i.place) + (yearsOf(i.fromYear, i.toYear) ? ', ' + yearsOf(i.fromYear, i.toYear) : '');
      const when = [i.date, i.end].filter(Boolean).join(' to ');
      return verb + (i.type === 'work' ? 'work: ' : '') + cut(i.title || '') + (when ? ', ' + when : '');
    }
    case 'life-remove': {
      const l = life.find((x) => x.id === op.id);
      return 'taking away ' + (l ? (l.type === 'home' ? 'the home in ' + l.place : '“' + cut(l.title || l.text, 50) + '”') : 'a line');
    }
  }
  return 'a change to the page';
}

/** When a change was sent, for the chip: "today", "yesterday", "on 3 May 2026". */
export function sentWhen(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (!isFinite(t)) return '';
  const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  if (day(t) === day(nowMs)) return 'today';
  if (day(t) === day(nowMs - 86400000)) return 'yesterday';
  return 'on ' + new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The quiet line under a value that waits: "Waiting for an administrator: born 1950 (you sent this today)." */
export function waitingWords(c: ChangeView, life: readonly LifeItem[], nowMs: number): string {
  const when = sentWhen(c.created, nowMs);
  return 'Waiting for an administrator: ' + changeWords(c.op, life) + (c.by.mine ? ' (you sent this' + (when ? ' ' + when : '') + ')' : when ? ' (sent ' + when + ')' : '') + '.';
}

/** What the top of edit mode says will happen to a change. */
export function outcomeWords(can: ProfileEdit['can']): string {
  if (!can.edit) return 'This page can be changed by the person themselves and by administrators.';
  if (can.outcome === 'at-once') return 'New things you add show straight away. Changes to what is already on your page are checked by an administrator first.';
  return 'An administrator looks at each change before it shows, because the link between your account and this page has not been confirmed yet.';
}

/** Whether changing this value waits for an administrator: the API's own flag when it sends one, else the page's
    outcome. A value that is empty today never waits (filling it in is new information). */
export function changeWaits(x: { onChange?: OnChange } | null | undefined, hasValue: boolean, can: ProfileEdit['can']): boolean {
  if (!hasValue) return false;
  if (x && x.onChange) return x.onChange === 'admin';
  return can.outcome === 'admin';
}

/** One line for a save made of several changes: "Saved your home. Your date of birth was sent to an administrator." */
export function resultWords(saved: readonly string[], sent: readonly string[]): string {
  const list = (l: readonly string[]): string => (l.length < 2 ? l[0] || '' : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1]);
  const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
  const out: string[] = [];
  if (saved.length) out.push('Saved ' + list(saved) + '.');
  if (sent.length) out.push(saved.length ? cap(list(sent)) + (sent.length === 1 ? ' was' : ' were') + ' sent to an administrator.' : 'Sent. An administrator will check ' + (sent.length === 1 ? 'it' : 'them') + '.');
  return out.join(' ') || 'Nothing had changed.';
}

/** What one change is called in that line ("your date of birth", "the home in Millbrook"). */
export function opNoun(op: ProfileOp): string {
  switch (op.op) {
    case 'fields': {
      const f = op.fields || {}, k = Object.keys(f);
      const one: Record<string, string> = { name: 'your name', birthSurname: 'your surname at birth', sex: 'your sex', about: 'your own words' };
      if (f.born) { const b = f.born; return 'd' in b && 'p' in b ? 'your date and place of birth' : 'd' in b ? 'your date of birth' : 'your place of birth'; }
      return k.length === 1 ? one[k[0]] || 'the change' : 'your details';
    }
    case 'portrait': return 'your profile picture';
    case 'name-add': return 'the name ' + op.name.full;
    case 'name-remove': return 'taking away the name';
    case 'life-add': case 'life-edit': return op.item.type === 'home' ? 'your home' : op.item.type === 'work' ? 'your work' : 'the event';
    case 'life-remove': return 'taking away the line';
  }
  return 'the change';
}

/** The header's `fields` change, one field to a request (so a field that waits never holds up one that does not). */
export function splitFields(op: Extract<ProfileOp, { op: 'fields' }>): Extract<ProfileOp, { op: 'fields' }>[] {
  return (Object.keys(op.fields) as (keyof FieldsIn)[]).map((k) => ({ op: 'fields', fields: { [k]: op.fields[k] } as FieldsIn, was: { [k]: op.was[k] } }));
}

/** The count under the About box: "312 of 1,200 characters" (and how many too many). */
export function countWords(n: number, max: number): string {
  const f = (x: number): string => x.toLocaleString('en-US');
  return n > max ? f(n - max) + ' characters too many (' + f(n) + ' of ' + f(max) + ')' : f(n) + ' of ' + f(max) + ' characters';
}

/** A fact known only by family statements (no other kind of source is cited for it). */
export function statementOnly(numbers: readonly number[], sources: Record<string, { kind?: string; checked?: string } | undefined>): boolean {
  const known = numbers.map((n) => sources[String(n)]).filter((s): s is { kind?: string; checked?: string } => !!s);
  return known.length > 0 && known.every((s) => s.kind === 'family-statement' || s.checked === 'statement');
}

/* ---------- "How do you know?" ---------- */

/** What the picker holds, before it is checked. */
export interface SourceDraft {
  choice: SourceChoice;
  url: string;
  linkTitle: string;
  title: string;
  citation: string;
  quote: string;
  sourceKind: string;
  n: number | null;
  note: string;
}
/** A part of the picker a problem is about, and what to say there. */
export interface SourceProblem {
  part: 'url' | 'linkTitle' | 'title' | 'citation' | 'quote' | 'n' | 'note';
  msg: string;
}
const angle = /[<>]/;

/** The source the picker sends, and the problems that stop it. */
export function sourceOf(d: SourceDraft): { ref: SourceRef | null; problems: SourceProblem[] } {
  const problems: SourceProblem[] = [];
  const text = (part: SourceProblem['part'], v: string, what: string, max: number, need: boolean): string => {
    const t = v.trim();
    if (need && !t) problems.push({ part, msg: what + ' is needed.' });
    else if (t.length > max) problems.push({ part, msg: what + ' can be at most ' + max.toLocaleString('en-US') + ' characters (it has ' + t.length.toLocaleString('en-US') + ').' });
    else if (angle.test(t) && part !== 'quote') problems.push({ part, msg: what + ' must be plain text: leave out < and >.' });
    return t;
  };
  if (d.choice === 'self') {
    const note = text('note', d.note, 'How you know', 600, false);
    return { ref: problems.length ? null : { kind: 'self', ...(note ? { note } : {}) }, problems };
  }
  if (d.choice === 'link') {
    const url = d.url.trim();
    if (!url) problems.push({ part: 'url', msg: 'Paste the address of the page, starting with https://.' });
    else if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(url) || url.length > 2000) problems.push({ part: 'url', msg: 'That does not look like a web address. It should start with https://.' });
    const title = text('linkTitle', d.linkTitle, 'A title for the page', 300, true);
    const quote = text('quote', d.quote, 'The quote', 3000, false);
    return { ref: problems.length ? null : { kind: 'link', url, title, ...(quote ? { quote } : {}) }, problems };
  }
  if (d.choice === 'citation') {
    const title = text('title', d.title, 'What it is', 300, true);
    const citation = text('citation', d.citation, 'Where it can be found', 2000, true);
    const quote = text('quote', d.quote, 'The quote', 3000, false);
    const kind = /^[a-z0-9][a-z0-9-]{0,39}$/.test(d.sourceKind) && d.sourceKind !== 'family-statement' ? d.sourceKind : '';
    return { ref: problems.length ? null : { kind: 'citation', title, citation, ...(quote ? { quote } : {}), ...(kind ? { sourceKind: kind } : {}) }, problems };
  }
  if (!d.n || !Number.isInteger(d.n) || d.n < 1) problems.push({ part: 'n', msg: 'Search for the source by its title, then choose it.' });
  const note = text('note', d.note, 'The note', 600, false);
  return { ref: problems.length ? null : { kind: 'existing', n: d.n as number, ...(note ? { note } : {}) }, problems };
}

/** The picker's own one line: what is chosen now ("I know this myself", "A web page: …"). */
export function sourceSaid(r: SourceRef | null, titles: Record<number, string> = {}): string {
  if (!r) return 'Not said yet';
  if (r.kind === 'self') return 'I know this myself' + (r.note ? ': ' + cut(r.note, 60) : '');
  if (r.kind === 'link') return 'A web page: ' + cut(r.title, 60);
  if (r.kind === 'citation') return cut(r.title, 70);
  return 'Source ' + r.n + (titles[r.n] ? ': ' + cut(titles[r.n], 60) : '');
}

/** The kinds a written reference may say it is (the record's own kinds of source). */
export const CITATION_KINDS: readonly (readonly [string, string])[] = [
  ['', 'Not sure'], ['vital', 'A birth, marriage or death certificate'], ['church', 'A church register'], ['census', 'A census'],
  ['book', 'A book or journal'], ['newspaper', 'A newspaper'], ['military', 'A military record'], ['immigration', 'Passenger list or citizenship papers'],
  ['probate', 'A will'], ['other', 'Something else'],
];
