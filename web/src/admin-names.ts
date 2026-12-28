/* Api mode: what the admin pages (and the review of changes) call the people and pictures their own data names,
   without everyone loaded (people-cache.ts). `needNames(ids)` first, then draw.

   - An account that is linked to someone in the tree asks as any member does (`A.need`). An administrator asks
     the administrators' route (`GET /api/admin/names`) as well for whom that leaves out: people hidden from
     members, whom an administrator still sees by name.
   - An administrator linked to nobody has no member route at all, so everything is asked of that route. */
import './ui.ts';
import { A, st } from './core.ts';
import { hasStoryDraft, peopleNamed } from './review-core.ts';
import { api, qs } from './store.ts';
import type { Branch, LightPerson, PersonLine } from './types.ts';

interface AdminName { id: string; name: string; hidden: boolean; years?: string; living?: number | boolean; born?: { d?: string } }
interface AdminCaption { id: string; caption: string; hidden: boolean }
type FamilyLine = Pick<Branch, 'id' | 'label'>;
interface Names { people: AdminName[]; pictures: AdminCaption[]; branches: FamilyLine[] }

/** A person as a line of a list shows them, and whether they are hidden from members. */
export interface Named {
  line: PersonLine & { born?: { d?: string } };
  hidden: boolean;
}

/** How many ids the route takes at once (core/admin-reads.ts). */
const AT_ONCE = 100;
const people = new Map<string, AdminName>(), captions = new Map<string, AdminCaption>();
let lines: FamilyLine[] | null = null;

/** The record is open to this account: it is linked, and its member has answered "Is this you?". */
export const linked = (): boolean => !!st.loaded;
const admin = (): boolean => !!st.user && st.user.isAdmin;
const unique = (list: readonly (string | null | undefined)[]): string[] => [...new Set(list.filter((x): x is string => !!x))];

/* (what was asked for is forgotten first: what was removed meanwhile must not keep its name) */
function ask(ids: readonly string[], pictures: readonly string[]): Promise<void> {
  const calls: Promise<void>[] = [], n = Math.max(1, Math.ceil(ids.length / AT_ONCE), Math.ceil(pictures.length / AT_ONCE));
  for (let k = 0; k < n; k++) {
    const who = ids.slice(k * AT_ONCE, (k + 1) * AT_ONCE), which = pictures.slice(k * AT_ONCE, (k + 1) * AT_ONCE);
    calls.push(api<Names>('GET', '/api/admin/names' + qs({ people: who.join(','), pictures: which.join(',') })).then((r) => {
      who.forEach((id) => { people.delete(id); }); which.forEach((id) => { captions.delete(id); });
      r.people.forEach((p) => { people.set(p.id, p); });
      r.pictures.forEach((m) => { captions.set(m.id, m); });
      lines = r.branches;
    }));
  }
  return Promise.all(calls).then(() => undefined);
}

/** Resolves once `personName` and `named` can answer for these, and `pictureCaption` for those. */
export function needNames(ids: readonly (string | null | undefined)[], pictures: readonly string[] = []): Promise<void> {
  const list = unique(ids), which = unique(pictures);
  const held = linked() && list.length ? A.need(list) : Promise.resolve();
  return held.then(() => {
    const rest = linked() ? list.filter((id) => A.absent(id)) : list;
    return admin() && (rest.length || which.length) ? ask(rest, which) : undefined;
  });
}

/** For links to people whose names the answer already gives: asked for, so that each link leads to the address
    made of the person's name rather than of their id. A failure is no reason to hold the list back: the link by id
    leads to the same page. */
export function needLinks(ids: readonly (string | null | undefined)[]): Promise<void> {
  const list = unique(ids);
  return linked() && list.length ? A.need(list).catch(() => undefined) : Promise.resolve();
}

/** Who an id is, or null when nothing says (removed for good, or not an id). */
export function named(id: string): Named | null {
  const p: LightPerson | undefined = linked() ? st.P[id] : undefined;
  if (p) return { line: p, hidden: false };
  const x = people.get(id);
  return x ? { line: { id, name: x.name, years: x.years, living: x.living, born: x.born }, hidden: x.hidden } : null;
}
/** A person's name: what the caller's own answer calls them, else the record, else the id. */
export function personName(id: string, known?: string | null): string { return known || named(id)?.line.name || id; }
/** A picture's caption ('' when it has none, or is not one). */
export const pictureCaption = (id: string): string => captions.get(id)?.caption || '';

/** For the forms that ask for a family line: what has to be waited for before `familyLines` has them. An
    administrator linked to nobody is told them by the administrators' route; everyone else has them already. */
export function familyLinesReady(): Promise<void> { return linked() || lines ? Promise.resolve() : ask([], []).catch(() => undefined); }
export const familyLines = (): FamilyLine[] => (linked() ? st.meta.branches || [] : lines || []);

/** Who the cards of these suggestions (or pieces of a review) name, before any is drawn. A story as it was drafted is
    drawn by the story pages' code (stories.ts), which looks its people and pictures up among all of the record's: a
    list with one in it reads everyone first. */
export function namesOnCards(list: readonly object[]): Promise<void> {
  const all = linked() && hasStoryDraft(list) ? A.everyone() : Promise.resolve();
  return all.then(() => needNames(peopleNamed(list)));
}
