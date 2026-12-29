/**
 * What is weakest on one person's page: each statement on it that no source is named for, that rests on a weak source
 * only, whose quotation was not on the page it was said to be from, or that another value on record contradicts (docs/spec.md, "What
 * is weakest on a page"). Read-only. It has no judgement of its own: the statements and what is hidden of them are the page's own form
 * (`profileEdits.get`), which source is weak is core/cited.ts (`weakSources`), what a family link rests on is core/life.ts
 * (`linkEvidence`), the rival values are core/facts.ts, and what was searched is core/searches.ts.
 */
import { alternateField } from '../db/hidden';
import { selectIn } from '../db/sync';
import type { Db, Row } from '../db/types';
import { weakSources } from './cited';
import { alternatesOf } from './facts';
import { linkEvidence } from './life';
import type { FactView, LifeItem, ProfileChange, ProfileEdit, ProfileEditService } from './profile-changes';
import type { Question, SearchService } from './searches';
import type { TreeService } from './snapshot';
import type { SessionUser } from './types';
import { isPlainObject } from './validate';

export type Statement = Question | 'other';
export const WEAK_CODES = ['records-disagree', 'quote-not-found', 'no-source', 'weak-source', 'not-named'] as const;
export type WeakCode = (typeof WEAK_CODES)[number];

/** What kind of record would settle each kind of statement: said in general, and never that one exists. */
export const WOULD_SETTLE: Record<Statement, string> = {
  name: 'A birth or baptism record for the name at birth; a marriage record, a census or a signature for the name in use.',
  parents: 'A birth or baptism record that names the parents; a census that lists them as a child of the household; a will, an obituary, a marriage or a death record that names parents.',
  birth: 'A birth or baptism record; failing that, a census near the date, or a marriage, military or death record that gives an age or a birthplace.',
  marriage: 'A marriage record, a licence or banns; a newspaper notice. A census shows only that they lived as a couple.',
  death: 'A death or burial record; an obituary; a probate file.',
  burial: 'A register of the cemetery or parish; a photograph of the stone.',
  children: 'A birth or baptism record of the child that names the parents; a census of the household; a will or an obituary that names the child.',
  home: 'A census, a directory, a tax list or a deed of that place and year.',
  event: 'The record made of it at the time (a register, a court, church or school book), or a newspaper of the day.',
  work: 'A census or a directory that gives the trade; a record of the employer, the guild or the licence.',
  service: 'A service, muster or pension record; a unit roll that names them.',
  journey: 'A passenger list or a border record; a naturalisation paper; records in both places, before and after.',
  other: 'The record nearest to the event, made by somebody who was there.',
};
/** What matters most, first: who they are and whose child, then the dates, then the life. */
const ORDER: readonly Statement[] = ['name', 'parents', 'birth', 'marriage', 'death', 'burial', 'children', 'home', 'event', 'work', 'service', 'journey', 'other'];

export interface WeakPoint {
  statement: Statement;
  /** The fact of the page it is (its key in the page's form); none for a rival of something that is no piece of it. */
  key?: string;
  says: string;
  why: { code: WeakCode; say: string }[];
  /** The sources named for it. */
  src: number[];
  /** Sources cited on the page, or by the people a link joins, that may say it: nobody has named them for it. */
  maybe?: number[];
  rivals?: { says: string; src: number[] }[];
  /** Where it was looked for already. */
  searched?: { searches: number; last: string; where: string[] };
  /** The change of `update_person` that puts a source on it as it stands; its `sources` are the sender's to fill in. */
  fix?: Record<string, unknown>;
  /** Who else it is about: a change of it is about them too. */
  other?: { id: string; name: string };
  /** A change of it waits. */
  waiting?: true;
}
export interface WeakPoints {
  /** Whether the caller may change the page at all (research scope is the caller's to ask). */
  canEdit: boolean;
  points: WeakPoint[];
  searches: { searches: number; last: string } | null;
}

const some = (v: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined && x !== '' && !(isPlainObject(x) && !Object.keys(x).length)));
const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const words = (...parts: unknown[]): string => [...new Set(parts.map(text).filter(Boolean))].join(', ');
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** A line of the life as a change of it sends it back unchanged. */
const itemOf = (l: LifeItem): Record<string, unknown> =>
  l.type === 'home' ? some({ type: 'home', place: l.place, fromYear: l.fromYear, toYear: l.toYear, date: l.date, text: l.text })
    : l.type === 'work' ? some({ type: 'work', title: l.title, date: l.date, end: l.end, place: l.place, text: l.text, organization: l.organization, sector: l.sector })
      : some({ type: 'event', kind: l.kind, title: l.title, date: l.date, end: l.end, place: l.place, text: l.text === l.title ? '' : l.text, organization: l.organization, outcome: l.outcome, detail: l.detail });

interface Piece { statement: Statement; key: string; says: string; src: number[]; fix: Record<string, unknown>; fact: FactView | undefined; changeId?: string; other?: WeakPoint['other']; basis?: { none: boolean; maybe: number[] } }

/** The statements of the page, each with the change that sends it back as it is. */
function piecesOf(edit: ProfileEdit, links: Awaited<ReturnType<typeof linkEvidence>>): Piece[] {
  const out: Piece[] = [];
  const factOf = (key: string) => edit.facts.find((f) => f.key === key);
  const add = (statement: Statement, key: string, says: string, src: number[], fix: Record<string, unknown>, basis?: Piece['basis'], other?: WeakPoint['other']) => {
    const fact = factOf(key);
    if (says) out.push({ statement, key, says, src, fix, fact, ...(fact?.attribution ? { changeId: fact.attribution.changeId } : {}), ...(basis ? { basis } : {}), ...(other ? { other } : {}) });
  };
  const { header: h } = edit;
  add('name', 'field:name', words(h.name.value, h.birthSurname.value && h.birthSurname.value !== h.surname.value ? `surname at birth ${h.birthSurname.value}` : ''), h.name.sources, { op: 'fields', fields: { name: h.name.value } });
  for (const n of h.names) if (n.kind !== 'title') add('name', n.key, `Also known as ${n.full} (${n.kind})`, n.sources, { op: 'name-add', name: { kind: n.kind, full: n.full } });
  for (const [statement, key, word, f] of [['birth', 'born', 'Born', edit.born], ['death', 'died', 'Died', edit.died]] as const) if (!f.hidden && words(f.value?.d, f.value?.p)) add(statement, `field:${key}`, `${word} ${words(f.value.d, f.value.p)}`, f.sources, { op: 'fields', fields: { [key]: some({ d: f.value.d, p: f.value.p }) } });
  if (!edit.buried.hidden && edit.buried.value?.p) add('burial', 'field:buried', `Buried ${edit.buried.value.p}`, edit.buried.sources, { op: 'fields', fields: { buried: { p: edit.buried.value.p } } });
  for (const c of edit.connections) {
    if (!c.person) continue;
    const link = (c.relation === 'parent' ? links.parents : c.relation === 'child' ? links.children : links.partners).find((l) => l.id === c.person?.id);
    const says = `${cap(c.role)}: ${words(c.person.name, words(c.start?.d, c.start?.p))}`;
    // (a source of a link itself is in `sources`; else what both cite, or the child, may say it)
    add(c.relation === 'parent' ? 'parents' : c.relation === 'child' ? 'children' : 'marriage', c.key, says, c.sources, { op: 'connection-edit', relation: c.relation, otherId: c.person.id, kind: c.kind }, link ? { none: link.basis === 'none', maybe: link.basis === 'link' ? [] : link.sources } : undefined, { id: c.person.id, name: c.person.name });
  }
  for (const l of edit.life) {
    if (l.pending) continue;
    const when = l.date || (l.type === 'home' ? [l.fromYear, l.toYear].filter((y) => y !== null).join(' to ') : text(l.fromYear));
    add(l.type, `life:${l.id}`, l.type === 'home' ? `Lived in ${words(l.place, when)}` : words(l.title || l.text, l.organization, when, l.place), l.sources, { op: 'life-edit', id: l.id, item: itemOf(l) });
  }
  const idOf = (key: string) => key.slice(key.indexOf(':') + 1);
  for (const f of edit.facts) {
    const v = isPlainObject(f.value) ? f.value : {};
    if (f.key.startsWith('service:')) add('service', f.key, words(v.label, v.unit, v.rank, [v.from, v.to].map(text).filter(Boolean).join(' to ')) || 'Military service', f.sources, { op: 'service-edit', id: idOf(f.key), service: v.conflict ? { conflict: v.conflict } : some({ unit: v.unit, rank: v.rank }) });
    else if (f.key.startsWith('journey:')) add('journey', f.key, words([v.from, v.to].map(text).filter(Boolean).join(' to ') || v.title, v.depart ?? v.arrive), f.sources, { op: 'journey-edit', id: idOf(f.key), journey: some({ title: v.title }) });
  }
  return out;
}

const RIVAL_OF: Record<string, [Statement, string?]> = { name: ['name', 'field:name'], born: ['birth', 'field:born'], died: ['death', 'field:died'], buried: ['burial', 'field:buried'], spouses: ['marriage'], parents: ['parents'], leadParents: ['parents'], maiden_name: ['name', 'field:name'] };
const FIELD_SAYS: Record<string, string> = { birth_date: 'the date of birth', birth_place: 'the birthplace', death_date: 'the date of death', death_place: 'the place of death', burial_place: 'the burial place', marriage_date: 'the date of the marriage', marriage_place: 'the place of the marriage', name: 'the name', parents: 'the parents', maiden_name: 'the surname at birth', age: 'the age' };

/** Null: no such person for this caller. */
export async function weakPoints(deps: { db: Db; tree: TreeService; profileEdits: Pick<ProfileEditService, 'get'>; searches: SearchService }, user: SessionUser, personId: string): Promise<WeakPoints | null> {
  const { db } = deps;
  const snap = await deps.tree.get();
  const at = snap.index.pos.get(personId);
  const edit = at === undefined ? null : await deps.profileEdits.get(user, personId);
  if (at === undefined || !edit) return null;
  const [links, alternates, trail] = await Promise.all([linkEvidence(db, snap, personId), alternatesOf(db, snap, personId), deps.searches.of(user, personId)]);
  const pieces = piecesOf(edit, links);
  const shown = (list: readonly number[]) => list.filter((n) => snap.sourceByN.has(n));
  const weak = await weakSources(db, pieces.flatMap((p) => p.src));
  const page = shown(snap.index.people[at]?.src ?? []);

  // what was seen at the addresses its sources gave is kept with the change that brought them
  const changes = [...new Set(pieces.flatMap((p) => p.changeId ?? []))];
  const quoted = new Map<string, string[]>();
  for (const r of changes.length ? await selectIn<Row>(db, 'SELECT id, proposed FROM fh.suggestion', 'id', changes) : []) {
    const change = isPlainObject(r.proposed) && isPlainObject(r.proposed.change) ? (r.proposed.change as unknown as ProfileChange) : null;
    const missing = (change?.sources ?? []).flatMap((s) => (s.check?.quote === 'not-found' && 'title' in s ? [s.title] : []));
    if (missing.length) quoted.set(String(r.id), missing);
  }

  const rivals = new Map<string, { statement: Statement; list: { says: string; src: number[]; about: string }[]; kept: string }>();
  for (const a of alternates.filter((x) => x.grade !== 'rejected' && x.value.trim())) {
    const [statement, key] = RIVAL_OF[alternateField(a.field)] ?? ['other'];
    const about = FIELD_SAYS[a.field] ?? a.field.replace(/[._-]+/g, ' ');
    const at2 = key ?? `rival:${a.field}`;
    const one = rivals.get(at2) ?? rivals.set(at2, { statement, list: [], kept: a.preferred }).get(at2)!;
    one.list.push({ says: a.value, src: a.src, about });
  }

  const points: WeakPoint[] = [];
  const tried = (statement: Statement): WeakPoint['searched'] | undefined => {
    const mine = (trail?.searches ?? []).filter((s) => s.questions?.includes(statement));
    return mine.length ? { searches: mine.length, last: mine[0]?.date ?? '', where: [...new Set(mine.map((s) => s.where))].slice(0, 4) } : undefined;
  };
  const rivalWhy = (list: { says: string; about: string }[]) => ({ code: 'records-disagree' as const, say: `Another record gives ${[...new Set(list.map((r) => r.about))].join(' and ')} differently, and nobody has settled it.` });
  for (const p of pieces) {
    const src = shown(p.src), why: WeakPoint['why'] = [];
    const against = rivals.get(p.key);
    rivals.delete(p.key);
    if (against) why.push(rivalWhy(against.list));
    const missing = p.changeId ? quoted.get(p.changeId) : undefined;
    if (missing) why.push({ code: 'quote-not-found', say: `The words quoted from ${missing.map((t) => `“${t.slice(0, 80)}”`).join(', ')} were not on its page.` });
    let maybe: number[] = [];
    if (!src.length) {
      maybe = shown(p.basis ? p.basis.maybe : page);
      const none = p.basis ? p.basis.none : !maybe.length;
      why.push(none ? { code: 'no-source', say: 'No source.' } : { code: 'not-named', say: p.basis ? 'No source is named for the link itself (their entries cite some).' : 'No source is named for it (the page as a whole cites some).' });
    } else if (src.every((n) => weak.has(n))) {
      why.push({ code: 'weak-source', say: `Rests only on ${[...new Set(src.map((n) => weak.get(n)?.what as string))].join(' and ')}.` });
    }
    if (!why.length) continue;
    const open = p.fact?.editable !== false;
    points.push({
      statement: p.statement, key: p.key, says: p.says, why, src, ...(maybe.length ? { maybe } : {}), ...(against ? { rivals: against.list.map(({ says, src: s }) => ({ says, src: s })) } : {}),
      ...(tried(p.statement) ? { searched: tried(p.statement) as NonNullable<WeakPoint['searched']> } : {}),
      ...(p.other ? { other: p.other } : {}),
      ...(p.fact?.waiting.length ? { waiting: true as const } : open && edit.can.edit ? { fix: p.fix } : {}),
    });
  }
  // a rival of something that is no piece of the page by itself
  for (const { statement, list, kept } of rivals.values()) {
    points.push({ statement, says: kept || cap(list[0]?.about ?? ''), why: [rivalWhy(list)], src: [], rivals: list.map(({ says, src }) => ({ says, src })), ...(tried(statement) ? { searched: tried(statement) as NonNullable<WeakPoint['searched']> } : {}) });
  }

  // what nothing is said for, or against, comes before what a source of the page may say; then what matters most
  const later = (p: WeakPoint): number => Number(p.why.every((w) => w.code === 'not-named'));
  const worst = (p: WeakPoint): number => Math.min(...p.why.map((w) => WEAK_CODES.indexOf(w.code)));
  const sorted = points.map((p, i) => ({ p, i })).sort((a, b) => later(a.p) - later(b.p) || ORDER.indexOf(a.p.statement) - ORDER.indexOf(b.p.statement) || worst(a.p) - worst(b.p) || a.i - b.i).map((x) => x.p);
  const all = trail?.searches ?? [];
  return { canEdit: edit.can.edit, points: sorted, searches: all.length ? { searches: all.length, last: all[0]?.date ?? '' } : null };
}
