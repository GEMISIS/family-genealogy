/* "Every entry of a life, changeable from the page", the part without the page: the shapes the profile's answer
   adds for it (services/api/src/core/profile-life.ts, profile-duplicates.ts), what a form changed, the words said
   of it, and the likely duplicates. The page side is profile-life-edit.ts. */
import { MONTHS, parseDate } from './date-text.ts';
import type { ChangeRow, FactView, OnChange, ProfileEdit } from './profile-core.ts';

/* ---------- what the profile answer says ---------- */

export interface LifeRemoval { op: string; onChange: OnChange; alsoAdmin?: true; others?: number }
export type LifeFact = FactView & { removes?: LifeRemoval[]; derivedFrom?: string; opens?: { personId: string; key: string }; also?: string[]; why?: string };
export interface Duplicate { keys: string[]; why: string }
export interface PictureRule { canAdd: boolean; onChange: OnChange; asPortrait: boolean }
export type LifeAnswer = ProfileEdit & { duplicates?: Duplicate[]; lists?: { pictures?: PictureRule } };

export const factsOf = (P: ProfileEdit | null): LifeFact[] => ((P && P.facts) || []) as LifeFact[];
export const lifeFact = (P: ProfileEdit | null, key: string): LifeFact | undefined => factsOf(P).find((f) => f.key === key);
export const duplicatesOf = (P: ProfileEdit | null): Duplicate[] => (P && (P as LifeAnswer).duplicates) || [];
export const pictureRule = (P: ProfileEdit | null): PictureRule | undefined => { const l = P ? (P as LifeAnswer).lists : undefined; return l ? l.pictures : undefined; };

/** The entries with a dialog (or a way to one) of their own; homes, events and work are `life:<id>`, profile-edit.ts. */
export const ENTRY_KEY = /^(journey|picture|service|battle|derived):/;

/** The key of the entry a waiting change of this kind is about ('' for any other change, or a picture without an id). */
export function lifeChipKey(op: { op: string; id?: string; mediaId?: string; battleId?: string }): string {
  if (op.op.indexOf('journey-') === 0) return 'journey:' + (op.id || '');
  if (op.op.indexOf('picture-') === 0) return op.mediaId ? 'picture:' + op.mediaId : '';
  if (op.op.indexOf('service-') === 0) return 'service:' + (op.id || '');
  if (op.op.indexOf('battle-') === 0) return 'battle:' + (op.id || '') + '/' + (op.battleId || '');
  return '';
}

/* ---------- words for the kinds ---------- */

/* a journey's kinds as the page's life list words them (life.ts) */
export const JOURNEY_KINDS: readonly (readonly [string, string])[] = [['relocation', 'A move of home'], ['migration', 'Migration'], ['emigration', 'Emigration'], ['voyage', 'Sea voyage'], ['military', 'Movement under orders'], ['return', 'Return'], ['other', 'Something else']];
export const JOURNEY_GRADES: readonly (readonly [string, string])[] = [['confirmed', 'Confirmed'], ['probable', 'Probable'], ['lead', 'A lead, not proven'], ['rejected', 'Rejected'], ['unknown', 'Not graded']];
export const ENDED_AS: readonly (readonly [string, string])[] = [['unknown', 'Not recorded'], ['mustered-out', 'Mustered out'], ['discharged', 'Discharged'], ['deserted', 'Deserted'], ['captured', 'Captured'], ['died', 'Died in service'], ['changed-sides', 'Changed sides']];
export const PRESENCE: readonly (readonly [string, string])[] = [['unknown', 'Not known'], ['present', 'Present'], ['probably-present', 'Probably present'], ['absent', 'Not present']];
export const OUTCOMES: readonly (readonly [string, string])[] = [['none-recorded', 'Nothing recorded'], ['unharmed', 'Unharmed'], ['wounded', 'Wounded'], ['captured', 'Captured'], ['killed', 'Killed'], ['missing', 'Missing'], ['died-of-disease', 'Died of disease']];
export const BATTLE_KINDS: readonly (readonly [string, string])[] = [['battle', 'Battle'], ['siege', 'Siege'], ['raid', 'Raid'], ['march', 'March'], ['prison', 'Prison'], ['garrison', 'Garrison'], ['campaign', 'Campaign'], ['surrender', 'Surrender'], ['other', 'Something else']];

/* ---------- dates ---------- */

/** As profile-edit.ts: the research writes "12 Feb 1915", the date control writes months in full. */
export function dateShown(t: string): string {
  if (parseDate(t).sure !== 'asis') return t;
  const x = t.replace(/\b(jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b\.?/gi, (m) => MONTHS.find((n) => n.slice(0, 3).toLowerCase() === m.slice(0, 3).toLowerCase()) || m);
  return parseDate(x).sure !== 'asis' ? x : t;
}
/** What is sent for a date: one left as it was shown is the date as it was written. */
export const dateKept = (typed: string, original: string): string => (typed === dateShown(original) ? original : typed);

/* ---------- what a form changed ---------- */

/* as the server compares `was`: empty, null and absent are the same */
function plain(v: unknown): unknown {
  if (v === undefined || v === '') return null;
  if (typeof v === 'string') return v.trim() || null;
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]).filter(([, x]) => x !== null).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)));
  return v;
}
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

/** The keys of `now` that say something else than `was`, and `was` for those keys (null: nothing changed). */
export function changedFields(was: Record<string, unknown>, now: Record<string, unknown>): { changes: Record<string, unknown>; was: Record<string, unknown> } | null {
  const changes: Record<string, unknown> = {}, before: Record<string, unknown> = {};
  for (const k of Object.keys(now)) {
    if (sameValue(was[k], now[k])) continue;
    changes[k] = now[k];
    before[k] = was[k] === undefined ? null : was[k];
  }
  return Object.keys(changes).length ? { changes, was: before } : null;
}
/** A list's choice for a value that may be unset: one left at its word for "nothing" keeps what was there. */
export const chosen = (selected: string, original: unknown, none: string): unknown => (selected === (typeof original === 'string' && original ? original : none) ? original ?? null : selected);

/** A move up or down in a list (the same list when it cannot move). */
export function moved<T>(list: readonly T[], i: number, by: -1 | 1): T[] {
  const out = list.slice(), j = i + by;
  if (i < 0 || j < 0 || i >= out.length || j >= out.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/* ---------- what will happen ---------- */

export interface WhatAsk {
  admin: boolean;
  onChange: OnChange;
  alsoAdmin?: boolean;
  /** the page's person */
  first: string;
  removal?: boolean;
  /** others are on the entry too */
  shared?: boolean;
}
export function lifeWhat(o: WhatAsk): string {
  if (o.admin) return 'Shows straight away. It is kept in the change log.';
  if (o.onChange === 'at-once') return 'Shows straight away. It is kept in the change log.';
  if (o.onChange === 'admin') return o.removal ? 'An administrator checks this before anything is taken away.' : 'An administrator checks this change before it shows.';
  const who = o.shared ? 'Everyone else on it who has an account is' : o.onChange === 'parent' ? 'A parent of ' + o.first + ' is' : o.first + ' is';
  return who + ' asked to agree' + (o.alsoAdmin ? ', and then an administrator checks it.' : '.');
}

/** "Bea, Lee and Gus" */
export const andList = (names: readonly string[]): string => (names.length < 2 ? names[0] || '' : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);

/* ---------- a waiting change, in words ---------- */

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const sv = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const placeName = (v: unknown): string => sv(v) || sv(rec(v).name) || sv(rec(v).place);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const word = (table: readonly (readonly [string, string])[], v: unknown): string => (table.find((x) => x[0] === v) || ['', sv(v)])[1];
const ends = (j: Record<string, unknown>): string => [placeName(j.from), placeName(j.to)].filter(Boolean).join(' → ') || sv(j.title) || 'a journey';

/** For "Waiting for …: <this>" (profile-core.ts `changeWords`); '' for any other op. */
export function lifeChangeWords(op: { op: string; label?: string; caption?: string | null }): string {
  const what = op.label ? ' ' + op.label : '';
  switch (op.op) {
    case 'journey-edit': return 'a change to the journey' + what;
    case 'journey-leave': return 'taking this person off the journey' + what;
    case 'journey-remove': return 'taking away the journey' + what;
    case 'picture-add': return 'a new picture' + (op.caption ? ': ' + op.caption : '');
    case 'picture-edit': return 'a change to a picture' + (op.label ? ': ' + op.label : '');
    case 'picture-untag': return 'this person is not in a picture' + (op.label ? ': ' + op.label : '');
    case 'picture-remove': return 'taking a picture off the site' + (op.label ? ': ' + op.label : '');
    case 'service-edit': return 'a change to military service' + (op.label ? ': ' + op.label : '');
    case 'service-remove': return 'taking away military service' + (op.label ? ': ' + op.label : '');
    case 'battle-edit': return 'a change to a battle' + (op.label ? ': ' + op.label : '');
    case 'battle-remove': return 'taking a battle off the service record' + (op.label ? ': ' + op.label : '');
  }
  return '';
}

const FIELD: Record<string, string> = { title: 'Title', kind: 'Kind', from: 'From', to: 'To', depart: 'Left', arrive: 'Arrived', means: 'How', vessel: 'Ship or train', route: 'Way taken', summary: 'What happened', stops: 'Stops', people: 'Who was on it', grade: 'How sure', caption: 'Caption', date: 'Date', place: 'Place', conflict: 'War or service', side: 'Side', unit: 'Unit', organization: 'Organisation', rank: 'Rank', endedAs: 'How it ended', ended: 'In the record’s words', fate: 'What became of them', presence: 'Were they there', outcome: 'What happened to them', note: 'Note', name: 'Battle' };
function said(key: string, v: unknown, other: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (key === 'stops') return list(v).map((s) => [placeName(rec(s).place), sv(rec(s).date)].filter(Boolean).join(', ')).join(' → ');
  if (key === 'people') {
    const ids = list(v).map((p) => sv(rec(p).id)), was = list(other).map((p) => sv(rec(p).id));
    const added = ids.filter((x) => was.indexOf(x) < 0).length;
    return ids.length + (ids.length === 1 ? ' person' : ' people') + (other && added && list(other).length ? ' (' + added + ' new)' : '');
  }
  if (key === 'kind') return word(JOURNEY_KINDS, v) === sv(v) ? word(BATTLE_KINDS, v) : word(JOURNEY_KINDS, v);
  if (key === 'presence') return word(PRESENCE, v);
  if (key === 'outcome') return word(OUTCOMES, v);
  if (key === 'endedAs') return word(ENDED_AS, v);
  if (key === 'grade') return word(JOURNEY_GRADES, v);
  return placeName(v);
}

/** The rows of a waiting change of one of these entries (profile-core.ts `changeRows`), told by the key of the entry; null for any other change. */
export function lifeChangeRows(item: { before: unknown; after: unknown }): ChangeRow[] | null {
  const key = sv((item as { key?: unknown }).key), m = /^(journey|picture|service|battle):/.exec(key);
  if (!m) return null;
  const kind = m[1], b = rec(item.before), a = rec(item.after), one = item.after ? a : b;
  const label = kind === 'journey' ? 'Journey' : kind === 'picture' ? 'Picture' : kind === 'service' ? 'Military service' : 'Battle';
  const name = (x: Record<string, unknown>): string => (kind === 'journey' ? ends(x) : kind === 'picture' ? sv(x.caption) || 'a picture' : kind === 'service' ? sv(x.label) || 'a service record' : sv(x.battle) || sv(x.name) || 'a battle');
  if (!item.after) return [{ label, before: name(b), after: '' }];
  if (!item.before) {
    const also = andList(list(a.people).map((p) => sv(rec(p).name)).filter(Boolean)), page = sv(a.page);
    return [{ label: kind === 'picture' ? 'New picture' : label, before: '', after: [name(one), sv(a.date), placeName(a.place), a.asPortrait ? 'as the profile picture' : ''].filter(Boolean).join(', ') },
      /* one that came from the web: who else is in it, whose it is and where it can be looked at */
      ...(kind === 'picture' && also ? [{ label: 'Also in it', before: '', after: also }] : []),
      ...(kind === 'picture' && sv(a.credit) ? [{ label: 'Credit', before: '', after: sv(a.credit) }] : []),
      ...(kind === 'picture' && page ? [{ label: 'Found on', before: '', after: shortAddress(page), url: page }] : [])];
  }
  if (kind === 'journey' && 'travellers' in a) {
    const names = (x: unknown): string => andList(list(x).map((p) => sv(rec(p).name)).filter(Boolean));
    return [{ label: 'On the journey ' + ends(b), before: names(b.travellers), after: names(a.travellers) }];
  }
  return Object.keys(a).filter((k) => ['mediaId', 'url', 'w', 'h'].indexOf(k) < 0).map((k) => ({ label: FIELD[k] || k, before: said(k, b[k], null), after: said(k, a[k], b[k]) }));
}

/** The picture a waiting change of a picture is about, to be seen before it is decided ('' for any other change). Only the API's own addresses. */
export function lifeChangePicture(item: { before: unknown; after: unknown }): string {
  if (sv((item as { key?: unknown }).key).indexOf('picture:') !== 0) return '';
  const url = sv(rec(item.after).url) || sv(rec(item.before).url);
  return /^\/api\/(media\/file|story\/pictures)\//.test(url) ? url : '';
}

/** How large a picture is drawn that may be `tall` high, so that its place is there before it is (null: its size is not known). */
export function drawnSize(w: unknown, h: unknown, tall: number): { w: number; h: number } | null {
  if (!(Number(w) > 0 && Number(h) > 0)) return null;
  const by = Math.min(1, tall / Number(h));
  return { w: Math.round(Number(w) * by), h: Math.round(Number(h) * by) };
}
export const sizeAttrs = (d: { w: number; h: number } | null): string => (d ? ' width="' + d.w + '" height="' + d.h + '" style="width:' + d.w + 'px"' : '');
/** The size of the picture `lifeChangePicture` gives, as attributes of its <img>. */
export function lifeChangePictureSize(item: { before: unknown; after: unknown }): string {
  const a = rec(item.after), b = rec(item.before);
  return sizeAttrs(drawnSize(a.w || b.w, a.h || b.h, 220));
}

/** An address as it is read: no scheme, and not all of a long one. The host is the one a browser would go to, whole:
    a name before an "@" is not it, a letter of another alphabet shows as what it is (xn--…), and a long host is
    never cut off before its end, which says whose it is. */
export function shortAddress(url: string, max = 70): string {
  let host = '', rest = url.replace(/^https?:\/\/(www\.)?/i, '');
  try {
    const at = new URL(url);
    host = at.host.replace(/^www\./, '');
    rest = at.pathname + at.search + at.hash;
    /* accented letters of a path read as letters, where that brings in nothing unseen */
    try { const plain = decodeURI(rest); if (!/[\s\p{C}]/u.test(plain)) rest = plain; } catch { /* as sent */ }
  } catch { /* not an address a browser can read: as written */ }
  const s = host + rest.replace(/\/$/, ''), room = Math.max(max, host.length + 2);
  return s.length > room ? s.slice(0, room - 1) + '…' : s;
}

/* ---------- likely duplicates ---------- */

export const duplicateId = (d: Duplicate): string => d.keys.join('|');
/** The groups still to look at: those not kept for this visit. */
export const openDuplicates = (all: readonly Duplicate[], kept: ReadonlySet<string>, person: string): Duplicate[] => all.filter((d) => d.keys.length > 1 && !kept.has(person + ' ' + duplicateId(d)));
export const duplicateWords = (n: number): string => (n === 1 ? '1 entry looks like a repeat' : n + ' entries look like repeats');
export const DUPLICATE_REASON = 'Already covered by other entries';
