/* What a picture is and which ones a list holds, in what order: the Photos page, a person's pictures, and the
   two searches for a picture (the story's picture sheet, story-pictures.ts, and the admin pages, admin-record.ts).
   photos.ts uses it for the pages and the API for `GET /api/pictures` (services/api/src/core/pictures.ts), so the
   two cannot disagree. Pure: no page. */
import { searchedAs } from '../../services/api/src/core/washington.ts';

/** What is read of a picture here: a line of the gallery has all of it. */
export interface Pictured {
  id: string;
  people?: string[];
  kind?: string;
  caption?: string;
  year?: number | string;
  place?: string;
  /** left out of the gallery: still on the pages of the people in it */
  hidden?: number;
  avatarFor?: string;
}

/* headstones, documents, newspaper pages, objects: what is marked on them is a name, not a face */
export function isPaper(m: Pick<Pictured, 'kind'>): boolean { const k = m.kind || ''; return k === 'headstone' || k === 'document' || k === 'newspaper' || k === 'object'; }
export type Bucket = 'portrait' | 'group' | 'paper' | 'other';
export function bucket(m: Pick<Pictured, 'kind' | 'people'>): Bucket {
  if (isPaper(m)) return 'paper';
  if (m.kind === 'group' || (m.kind === 'portrait' && (m.people || []).length > 1)) return 'group';
  return m.kind === 'portrait' ? 'portrait' : 'other';
}
/** The year in what is written for a picture; 0 when there is none. */
export function yearNum(m: Pick<Pictured, 'year'>): number { const y = /\b(1[0-9]\d\d|20\d\d)\b/.exec(String(m.year == null ? '' : m.year)); return y ? +y[1] : 0; }
/** A picture of theirs: they are in it, or their portrait was cut from it. */
export function isOf(m: Pick<Pictured, 'people' | 'avatarFor'>, personId: string): boolean { return (m.people || []).indexOf(personId) >= 0 || m.avatarFor === personId; }

export interface PictureAsk {
  /** one person's pictures, those left out of the gallery too */
  who?: string | null;
  /** else the gallery's, narrowed to those naming one of these */
  anc?: ReadonlySet<string> | null;
  /** '' for every kind */
  kind?: string;
  /** a picture left out of the gallery that is listed all the same: the one an address names */
  keep?: string;
  /** every picture left out of the gallery too */
  all?: boolean;
}
/** The pictures of the Photos page, in the record's order. */
export function shownPictures<M extends Pictured>(all: readonly M[], ask: PictureAsk): M[] {
  const who = ask.who, anc = ask.anc;
  return all.filter((m) => {
    if (who) return isOf(m, who);
    if (m.hidden && !ask.all && m.id !== ask.keep) return false;
    if (anc && !(m.people || []).some((id) => anc.has(id))) return false;
    return true;
  }).filter((m) => !ask.kind || bucket(m) === ask.kind);
}
/** A person's pictures as their profile shows them: their profile picture first, then by year (undated ones last, in the order given). */
export function profileOrder<M extends Pictured>(list: readonly M[], personId: string): M[] {
  return list.slice().sort((a, b) => Number(b.avatarFor === personId) - Number(a.avatarFor === personId) || (yearNum(a) || 9999) - (yearNum(b) || 9999));
}

/* ---------- searching ---------- */

/** A person's name, when the record has them. */
export type NameOf = (id: string) => string | undefined;

/** Words as the story's picture search compares them: lower case, accents aside. */
export const foldWords = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** What the story's search reads of a picture: its caption, the people in it, its place and its year. */
export function storyText(m: Pictured, nameOf: NameOf): string { return foldWords([m.caption || '', ...(m.people || []).map((id) => nameOf(id) || ''), m.place || '', String(m.year || '')].join(' ')); }
/** What the admin pages' search reads: the id, the caption and the people (by id where the record has no name). */
export function adminText(m: Pictured, nameOf: NameOf): string { return (m.id + ' ' + (m.caption || '') + ' ' + (m.people || []).map((x) => nameOf(x) ?? x).join(' ')).toLowerCase(); }
/** True when every word typed is somewhere in the text (both folded alike by the caller). */
export function holdsWords(text: string, typed: string): boolean { return searchedAs(typed).split(/\s+/).filter(Boolean).every((w) => text.indexOf(w) >= 0); }
/** Those that name more of `first` come first, the rest as given. */
export function nearFirst<M extends Pictured>(list: readonly M[], first: ReadonlySet<string>): M[] {
  const near = (m: M): number => (m.people || []).filter((id) => first.has(id)).length;
  return list.map((m) => ({ m, n: near(m) })).sort((a, b) => b.n - a.n).map((x) => x.m);
}
