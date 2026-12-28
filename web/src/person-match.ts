/* Telling people apart by name, without the page: what the "who is it?" dialog (personfield.ts) shows while
   a name is typed for someone who is not in the tree yet, and the words for someone proposed.

   Nothing here decides who anybody is. It lists entries of the people index that have the same first name and
   the same surname as the name typed (case, accents and spacing do not count), so the person typing can say
   "that is them" themselves; and the server's namesake check (`409 namesake_exists`) compares whole names the
   same way. No face, picture or likeness is ever compared. */

import type { PersonView } from './types.ts';

/** The relations the API accepts for someone new (`newPerson.relative.relation`): what THEY are to the relative. */
export type NewPersonRelation = 'parent' | 'child' | 'spouse' | 'sibling' | 'other';

/** Someone not in the tree yet, as the API takes it (`newPerson` of a tag request, `person` of a decision). */
export interface NewPersonProposal {
  /** 2 to 120 characters of plain text */
  name: string;
  /* the name in parts, as the short form collects it ("Names in parts") */
  given?: string;
  middle?: string;
  surname?: string;
  suffix?: string;
  nickname?: string;
  birthSurname?: string;
  birthMiddle?: string;
  /** date text as the forms write it: "about 1920", "1924", "14 March 1924" */
  born?: string;
  died?: string;
  sex?: 'M' | 'F' | 'U';
  /** only when the person says they are alive (never with `died`) */
  living?: true;
  relative?: { relativeId: string; relation: NewPersonRelation };
  /** how the person knows, at most 300 characters */
  note?: string;
}

/** What they are to the relative, as the form's list and the review card say it ("<new> is … <relative>"). */
export const RELATION_WORDS: readonly (readonly [NewPersonRelation, string])[] = [
  ['parent', 'a parent of'],
  ['child', 'a child of'],
  ['spouse', 'the husband, wife or partner of'],
  ['sibling', 'a brother or sister of'],
  ['other', 'related in another way to'],
];
export function relationWords(r: NewPersonRelation): string { const hit = RELATION_WORDS.find((x) => x[0] === r); return hit ? hit[1] : 'related to'; }

const SPECIAL: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i' };
/** Lower case, accents and special letters folded, a nickname in quotes or brackets dropped, one space between words. */
export function foldName(s: string): string {
  return String(s || '')
    .replace(/[“"(][^”")]*[”")]/g, ' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ßæœøđðþłı]/g, (c) => SPECIAL[c] || c)
    .replace(/[^a-z0-9' -]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
/** The words of a name, folded (titles such as "Dr." and "Rev." left out). */
export function nameWords(s: string): string[] {
  return foldName(s).split(' ').filter((w) => w && !/^(dr|rev|capt|judge|gov|mr|mrs|miss|ms|sir|jr|sr)$/.test(w.replace(/\.$/, '')));
}

/** The least a person needs to be matched and shown. */
export interface MatchPerson {
  id: string;
  name: string;
  aka?: readonly string[];
}
/** The name someone was born with, where the record says it was another: whole where it is known whole ("Mary Ann Sedge"),
    else the first name and the surname then. It is held in the parts of the name, and may be in no list of other names. */
export function birthName(p: { given?: string; birthSurname?: string; nameAtBirth?: string }): string | undefined {
  return p.nameAtBirth || (p.given && p.birthSurname ? p.given + ' ' + p.birthSurname : undefined);
}
export interface NameMatch<P extends MatchPerson> {
  person: P;
  /** the whole name is the same (what the server's namesake check counts) */
  whole: boolean;
  /** the other name of theirs that matched, when their own does not match as well: "also known as …" */
  also?: string;
}
/**
 * Entries whose first name and surname are those of `typed`, by their own name or another they go by (`aka`: a
 * married name, a spelling). Whole names first, and of those and of the rest the ones by their own name first,
 * then in the index's order; at most `limit`. A name of one word matches nobody: a first name alone says too little.
 */
export function sameName<P extends MatchPerson>(typed: string, people: readonly P[], limit = 5): NameMatch<P>[] {
  const t = nameWords(typed);
  if (t.length < 2) return [];
  const whole = t.join(' '), first = t[0], last = t[t.length - 1], out: { m: NameMatch<P>; rank: number }[] = [];
  for (const p of people) {
    let rank = 0, also: string | undefined;
    [p.name].concat(p.aka || []).forEach((name, i) => {
      const w = nameWords(name);
      if (w.length < 2) return;
      const r = w.join(' ') === whole ? (i ? 3 : 4) : w[0] === first && w[w.length - 1] === last ? (i ? 1 : 2) : 0;
      if (r > rank) { rank = r; also = i ? name : undefined; }
    });
    if (rank) out.push({ m: { person: p, whole: rank > 2, ...(also ? { also } : {}) }, rank });
  }
  return out.sort((a, b) => b.rank - a.rank).slice(0, limit).map((x) => x.m);
}

/** What `GET /api/namesakes` answers, and the store in the read-only build. */
export interface NamesakesAnswer {
  rev: number;
  as: string | null;
  /** in the order of `sameName` */
  people: PersonView[];
  /** those of them whose whole name, or a whole other name, is the one typed */
  whole: string[];
  /** by id, the other name that matched, for those whose own does not match as well */
  also: Record<string, string>;
  /** their parents who are not among them */
  cast: PersonView[];
}

/** "child of Abel Rowan and Ada Rowan", "child of Abel Rowan", '' with no parents on record. */
export function childOf(parentNames: readonly string[]): string {
  const n = parentNames.filter(Boolean);
  return n.length ? 'child of ' + (n.length === 1 ? n[0] : n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1]) : '';
}

/** A year out of date text ("about 1920" → "1920"), '' when there is none. */
function yearIn(s: string | undefined): string { const m = /\b(\d{3,4})\b/.exec(String(s || '')); return m ? m[1] : ''; }
/** The lifespan of someone proposed, for a line under their name: "about 1920 – 1988", "born 1961, living", "1890 – ?". */
export function proposedYears(p: Pick<NewPersonProposal, 'born' | 'died' | 'living'>): string {
  const b = String(p.born || '').trim(), d = String(p.died || '').trim();
  if (p.living) return b ? 'born ' + b + ', living' : 'living';
  if (b && d) return b + ' – ' + d;
  if (b) return 'born ' + b;
  if (d) return 'died ' + d;
  return '';
}
/** The year a proposal gives for a birth, '' when none: the namesake list says which entries share it. */
export function proposedBirthYear(p: Pick<NewPersonProposal, 'born'>): string { return yearIn(p.born); }

/** Why a proposal cannot be sent as it stands ('' when it can): the API's own bounds, said in plain words. */
export function proposalProblem(p: NewPersonProposal): { field: 'name' | 'note' | 'died' | 'relative' | 'birthMiddle' | 'birthSurname'; msg: string } | null {
  const name = String(p.name || '').trim();
  if (name.length < 2) return { field: 'name', msg: 'Write their name: at least two letters.' };
  if (name.length > 120) return { field: 'name', msg: 'The name can be at most 120 characters.' };
  if (/[<>]/.test(name)) return { field: 'name', msg: 'The name cannot contain < or >.' };
  const atBirth = (['birthMiddle', 'birthSurname'] as const).find((k) => /[<>]/.test(p[k] || ''));
  if (atBirth) return { field: atBirth, msg: 'The name at birth cannot contain < or >.' };
  if (p.living && p.died) return { field: 'died', msg: 'Someone still living has no date of death.' };
  if (p.note && p.note.length > 300) return { field: 'note', msg: 'Say how you know in at most 300 characters (it has ' + p.note.length + ').' };
  if (p.note && /[<>]/.test(p.note)) return { field: 'note', msg: 'The note cannot contain < or >.' };
  return null;
}

/** The ids in the `candidates` of a `409 namesake_exists` body (rows of `{personId, …}`), in order, once each; null when the body has none. */
export function candidateIds(body: unknown, max = 8): string[] | null {
  const c = body && typeof body === 'object' ? (body as Record<string, unknown>).candidates : null;
  if (!Array.isArray(c) || !c.length) return null;
  const ids: string[] = [];
  for (const row of c) {
    const id = row && typeof row === 'object' ? (row as Record<string, unknown>).personId : null;
    if (typeof id === 'string' && id && ids.indexOf(id) < 0) ids.push(id);
  }
  return ids.length ? ids.slice(0, max) : null;
}
/** By id, the other name by which the server matched each of those candidates who are not of that name themselves (`also`). */
export function candidateAlso(body: unknown): Record<string, string> {
  const c = body && typeof body === 'object' ? (body as Record<string, unknown>).candidates : null, out: Record<string, string> = {};
  (Array.isArray(c) ? c as unknown[] : []).forEach((row) => {
    const { personId, also } = (row || {}) as Record<string, unknown>;
    if (typeof personId === 'string' && typeof also === 'string' && also) out[personId] = also;
  });
  return out;
}
