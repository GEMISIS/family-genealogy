/**
 * `search_people`: words, one person's tree, and the filters the record can answer exactly (surname now or at
 * birth, a place, years of birth and death, a life story, pictures, military service, journeys).
 */
import { servedNarrative } from '../db/narrative';
import { viewerOf } from '../core/relative';
import type { Snapshot } from '../core/snapshot';
import type { Relation, SearchParams } from '../core/tree';
import { fold, queryWords, search, searchText, squash, textMatches } from '../core/tree';
import type { Person } from '../core/types';
import { brief } from './shared';
import type { ToolContext } from './shared';
import { ToolError } from './shared';

const YEAR = (description: string): Record<string, unknown> => ({ type: 'integer', minimum: 0, maximum: 2100, description });

export const SEARCH_FILTER_SCHEMA: Record<string, unknown> = {
  surname: { type: 'string', maxLength: 80, description: 'Only people with this surname, now or at birth (exact, ignoring case and accents).' },
  place: { type: 'string', maxLength: 80, description: 'Only people whose birth, death, burial or home places hold these words, for example "ohio" or "county cork".' },
  bornFrom: YEAR('Only people born in or after this year.'),
  bornTo: YEAR('Only people born in or before this year.'),
  diedFrom: YEAR('Only people who died in or after this year.'),
  diedTo: YEAR('Only people who died in or before this year.'),
  hasStory: { type: 'boolean', description: 'true: only people with a life story written on their page.' },
  hasPictures: { type: 'boolean', description: 'true: only people with a picture on their page.' },
  war: { type: 'string', maxLength: 40, description: 'Only people with military service on record: a war id from list_service (for example "civil-war"), or "any". Each result says how sure the identification is.' },
  travelled: { type: 'boolean', description: 'true: only people who made a journey on record (see list_journeys).' },
};

export const SEARCH_FILTERS = Object.keys(SEARCH_FILTER_SCHEMA);

/** The year someone died: from the death date, else the second year of their lifespan ("1880 – 1950"), else "d. 1950". */
export function deathYear(p: Person): number {
  const d = /(?<!\d)(\d{4})(?!\d)/.exec(p.died?.d ?? '');
  if (d) return Number(d[1]);
  const y = /(?:[–—-]\s*(?:c\.?|ca\.?|about|abt\.?|before|bef\.?|after|aft\.?)?\s*|^\s*d\.\s*(?:c\.?|about)?\s*)(\d{4})\b/i.exec(p.years ?? '');
  return y ? Number(y[1]) : 0;
}

async function withStory(ctx: ToolContext): Promise<Set<string>> {
  const rows = await ctx.deps.db.query<{ id: string; narrative: unknown; summary: unknown; biography: unknown }>(
    'SELECT id, narrative, summary, biography FROM fh.person WHERE hidden_at IS NULL AND (narrative IS NOT NULL OR summary IS NOT NULL OR biography IS NOT NULL)',
  );
  const hidden = new Map<string, Set<string>>();
  for (const h of await ctx.deps.db.query<{ person_id: string; field: string }>("SELECT person_id, field FROM fh.hidden_field WHERE field IN ('summary', 'bio')")) {
    (hidden.get(h.person_id) ?? hidden.set(h.person_id, new Set()).get(h.person_id))?.add(h.field);
  }
  return new Set(rows.filter((r) => servedNarrative(r.narrative, r.summary, r.biography, hidden.get(r.id)) !== undefined).map((r) => r.id));
}

export interface FindRequest {
  query?: string;
  within?: string;
  relation?: Relation;
  limit: number;
  offset: number;
  surname?: string;
  place?: string;
  bornFrom?: number;
  bornTo?: number;
  diedFrom?: number;
  diedTo?: number;
  hasStory?: boolean;
  hasPictures?: boolean;
  war?: string;
  travelled?: boolean;
}

export async function searchFiltered(ctx: ToolContext, snap: Snapshot, f: FindRequest): Promise<Record<string, unknown>> {
  const idx = snap.index;
  const tests: ((p: Person, i: number) => boolean)[] = [];
  if (f.surname) {
    const want = squash(fold(f.surname));
    tests.push((_p, i) => {
      const l = idx.light[i]!;
      return [l.surname, l.birthSurname, l.surnameAtBirth].some((s) => s !== undefined && squash(fold(s)) === want);
    });
  }
  if (f.place) {
    const words = queryWords(f.place);
    tests.push((p) => textMatches(searchText([p.born?.p, p.died?.p, p.buried?.p, p.lived, ...(snap.homes.get(p.id) ?? []).map((h) => h.place)].filter(Boolean).join(' ')), words));
  }
  if (f.bornFrom !== undefined || f.bornTo !== undefined) {
    tests.push((_p, i) => {
      const y = idx.bornYear[i]!;
      return y > 0 && y >= (f.bornFrom ?? 0) && y <= (f.bornTo ?? 9999);
    });
  }
  if (f.diedFrom !== undefined || f.diedTo !== undefined) {
    tests.push((p) => {
      const y = deathYear(p);
      return y > 0 && y >= (f.diedFrom ?? 0) && y <= (f.diedTo ?? 9999);
    });
  }
  if (f.hasStory) {
    const has = await withStory(ctx);
    tests.push((p) => has.has(p.id));
  }
  if (f.hasPictures) tests.push((p) => Boolean(p.media?.some((m) => snap.mediaById.has(m))));
  const serviceOfPerson = (id: string) => (snap.serviceByPerson.get(id) ?? []).filter((e) => e.person === id && (!f.war || f.war === 'any' || e.war === f.war || (e.also ?? []).includes(f.war)));
  if (f.war) {
    if (!snap.service) throw new ToolError('The service records have not been published to the site yet.');
    if (f.war !== 'any' && !snap.service.wars.some((w) => w.id === f.war)) throw new ToolError(`No war with that id. Send "any" or one of: ${snap.service.wars.map((w) => w.id).join(', ')}.`);
    tests.push((p) => serviceOfPerson(p.id).length > 0);
  }
  if (f.travelled) tests.push((p) => snap.journeysOf.has(p.id));

  const run = (q: string | undefined, extra?: (p: Person, i: number) => boolean) => {
    const all = extra ? [...tests, extra] : tests;
    const params: SearchParams = { q, within: f.within, relation: f.within ? (f.relation ?? 'both') : undefined, limit: f.limit, offset: f.offset, order: 'gen', from: viewerOf(snap, ctx.user.personId) ?? undefined };
    if (all.length) params.keep = (i) => all.every((t) => t(idx.people[i]!, i));
    return search(idx, params);
  };

  let found = run(f.query);
  let retried: string | undefined;
  // "name 1850" or "name-surname-1850": a year is not a word of the search text, so read it as a year of birth or death
  if (!found.total && f.query) {
    const tokens = f.query.replace(/[-_/]+/g, ' ').split(/\s+/).filter(Boolean);
    const years = tokens.filter((t) => /^(1\d|20)\d\d$/.test(t)).map(Number);
    const words = tokens.filter((t) => !/^(1\d|20)\d\d$/.test(t)).join(' ');
    if (words && words !== f.query) {
      const again = run(words, years.length ? (p, i) => years.includes(idx.bornYear[i]!) || years.includes(deathYear(p)) : undefined);
      if (again.total) {
        found = again;
        retried = `Nothing matched "${f.query.slice(0, 80)}" as written, so this is "${words.slice(0, 80)}"${years.length ? ` born or died in ${years.join(' or ')}` : ''}.`;
      }
    }
  }

  const people = found.people.map((l) => {
    const out = brief(ctx, snap, l);
    if (f.war) out.service = serviceOfPerson(l.id).map((e) => ({ war: e.label ?? snap.service?.wars.find((w) => w.id === e.war)?.label ?? e.war, grade: e.grade }));
    if (f.travelled) out.journeys = (snap.journeysOf.get(l.id) ?? []).slice(0, 6).map((j) => ({ id: j.id, kind: j.kind, grade: j.grade }));
    return out;
  });
  const truncated = f.offset + found.people.length < found.total;
  const out: Record<string, unknown> = { total: found.total, returned: found.people.length, offset: f.offset, truncated, people };
  const notes: string[] = [];
  if (retried) notes.push(retried);
  if (truncated) notes.push(`Showing ${found.people.length} of ${found.total}. Ask again with offset ${f.offset + found.people.length} for more, or add words or filters to narrow the search.`);
  if (!found.total) notes.push(f.query ? 'Nothing matched all of it. Every word of `query` must occur: try fewer words (a surname alone), the surname at birth, or drop a filter.' : 'Nobody matches every filter. Drop one, or widen the years.');
  if (notes.length) out.note = notes.join(' ');
  return out;
}
