/* One person's direct ancestors, by Ahnentafel number, and the counts of them that Home and the Tree both say.
   start.ts works them out here for the pages, and the API for `GET /api/people/:id/ancestors` and `GET /api/home`
   (services/api/src/core/viewer.ts), so the two cannot disagree. Pure: the people come through `of`, which answers
   undefined for an id that is not in the record. */
import { yearIn } from './year.ts';

/** What is read of a person here: a line of the people index has all of it. */
export interface AncestryPerson {
  sex?: string;
  parents: string[];
  leadParents?: string[];
  possible?: number;
  status?: string;
  born?: { d?: string };
  years?: string;
}
export type PersonOf = (id: string) => AncestryPerson | undefined;

/** One direct ancestor of the starting person. */
export interface StartAncestor {
  id: string;
  /** generations above the starting person (1 = a parent) */
  gen: number;
  /** Ahnentafel number (the father of n is 2n, the mother 2n + 1; the smallest when someone is an ancestor twice) */
  ahn: number;
  /** reached only through a possible, unproven parent (drawn only while leads are switched on) */
  lead?: true;
}
/** The ancestors counted in two tiers: the headline, and what unproven leads would add. */
export interface AncestryTiers {
  /** On the evidence: the ancestors reached by confirmed and probable links only, and how many generations
      above the starting person they go (1 = parents only). These are the headline figures: leads never add to them. */
  ancestors: number;
  generations: number;
  proven: StartAncestor[];
  /** How many more are reached only through an unproven lead (counted whether or not the tree is showing them). */
  leads: number;
}

/** Everyone above one person, by Ahnentafel number. The same walk as the pedigree's (`u.par`): the parents to draw,
    two at most with `leads`, when a possible parent stands where a proven one is missing, and whoever is reached
    only through one is marked `lead`. */
export function ancestorsOf(start: string, leads: boolean, of: PersonOf): StartAncestor[] {
  const ahn = new Map<string, number>(), lead = new Set<string>();
  let fr: string[] = [start];
  ahn.set(start, 1);
  while (fr.length) {
    const nx: string[] = [];
    for (const id of fr) {
      const p = of(id), at = ahn.get(id) || 1, viaLead = lead.has(id);
      if (!p) continue;
      (leads && p.leadParents ? p.parents.concat(p.leadParents).slice(0, 2) : p.parents || []).filter((pid) => of(pid)).forEach((pid, i) => {
        const q = of(pid);
        if (!q || pid === start) return;
        const n = at * 2 + (q.sex === 'F' ? 1 : q.sex === 'M' ? 0 : i), had = ahn.get(pid);
        if (had !== undefined && had <= n) return;
        ahn.set(pid, n);
        if (viaLead || p.parents.indexOf(pid) < 0) lead.add(pid); else lead.delete(pid);
        nx.push(pid);
      });
    }
    fr = nx;
  }
  const list: StartAncestor[] = [];
  ahn.forEach((n, id) => { if (id === start) return; const e: StartAncestor = { id, gen: Math.floor(Math.log2(n)), ahn: n }; if (lead.has(id)) e.lead = true; list.push(e); });
  list.sort((x, y) => x.ahn - y.ahn);
  return list;
}

/** Everyone one person comes down from, themselves included: by proven links, or through any possible parent as well. */
export function above(start: string, leads: boolean, of: PersonOf): Set<string> {
  const seen = new Set<string>([start]), queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const p = of(queue[i]);
    if (!p) continue;
    (p.parents || []).concat(leads ? p.leadParents || [] : []).forEach((x) => { if (!seen.has(x)) { seen.add(x); queue.push(x); } });
  }
  return seen;
}

/** The two tiers. Proven: reached by confirmed and probable links alone, and not themselves graded a lead or rejected. */
export function ancestryTiers(start: string, of: PersonOf): AncestryTiers {
  const unproven = (id: string): boolean => { const p = of(id); return !!p && (!!p.possible || p.status === 'lead' || p.status === 'rejected'); };
  const proven = ancestorsOf(start, false, of).filter((a) => !unproven(a.id)), sure = new Set(proven.map((a) => a.id));
  return { ancestors: proven.length, generations: proven.reduce((g, a) => Math.max(g, a.gen), 0), proven, leads: ancestorsOf(start, true, of).filter((a) => !sure.has(a.id)).length };
}

/** The earliest year of birth among some ancestors, medieval years included, as Home says it; 0 when none has one. */
export function earliestBirth(list: readonly { id: string }[], of: PersonOf): number {
  let first = 0;
  for (const a of list) {
    const p = of(a.id), y = p ? (yearIn(p.born && p.born.d) ?? yearIn(p.years) ?? 0) : 0;
    if (y && (!first || y < first)) first = y;
  }
  return first;
}
