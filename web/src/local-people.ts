/* The read-only build's own answers to the questions about people (`store.people`, `home`, `ancestors`): the ones the
   API gives (services/api/src/core/viewer.ts, routes/people.ts), worked out from the data files with the code the two
   share (ancestry.ts, kinship.ts), so that a page asks both in the same way. services/api/test/web-words.test.ts
   holds the two together. Pure. */
import { ancestorsOf, ancestryTiers, earliestBirth } from './ancestry.ts';
import type { StartAncestor } from './ancestry.ts';
import { bare, buildGraph } from './kinship.ts';
import type { Graph } from './kinship.ts';
import { cap, localView } from './start-local.ts';
import type { LocalView } from './start-local.ts';
import type { AncestorsAnswer, HomeAnswer, LightPerson, Media, PeopleAnswer, PersonView } from './types.ts';

/** Links of a person that the index says only from the other end. */
export interface KinTables {
  /** Those who name someone only as a possible parent. */
  leadKids(id: string): string[];
  /** The stepchildren someone's page lists: a husband's or wife's children, and those whose own step link names them. */
  stepKids(id: string): string[];
}
export function kinTables(index: readonly LightPerson[], P: Record<string, LightPerson>, KIDS: Record<string, string[]>): KinTables {
  const lead = new Map<string, string[]>(), own = new Map<string, string[]>();
  const add = (m: Map<string, string[]>, id: string, kid: string): void => { const l = m.get(id); if (!l) m.set(id, [kid]); else if (l.indexOf(kid) < 0) l.push(kid); };
  index.forEach((p) => {
    (p.leadParents || []).forEach((x) => { if (P[x] && x !== p.id && p.parents.indexOf(x) < 0) add(lead, x, p.id); });
    (p.steps || []).forEach((s) => { if (s && !s.via && P[s.id]) add(own, s.id, p.id); });
  });
  return {
    leadKids: (id) => lead.get(id) || [],
    stepKids(id) {
      const seen = new Set<string>(KIDS[id] || []), out: string[] = [];
      const one = (k: string, listed: boolean): void => { if (k === id || seen.has(k)) return; seen.add(k); if (listed) out.push(k); };
      /* a wife's child from after this marriage is no stepchild */
      ((P[id] && P[id].spouses) || []).forEach((s) => { (KIDS[s.id] || []).forEach((k) => { one(k, (((P[k] || {}).steps || []).find((y) => y.id === id) || { kind: '' }).kind !== 'earlier'); }); });
      (own.get(id) || []).forEach((k) => { one(k, true); });
      return out;
    },
  };
}

const HOME_UP = 6, HOME_DOWN = 4, HOME_MOST = 1000, LINE_MOST = 5000, PAGE = 400, PAGE_MOST = 1000;

export interface LocalPeople {
  people(words: readonly string[], as?: string | null): PeopleAnswer;
  /** Null when there is no such person. */
  ancestors(id: string, o?: { leads?: boolean; after?: string | null; limit?: number; as?: string | null }): AncestorsAnswer | null;
  home(o: { as?: string | null; media: readonly Media[]; line: (start: string, get: (id: string) => LightPerson | undefined) => { ahn: number }[] }): HomeAnswer;
}
/** `slug`: the word of someone's address (the ids themselves in the read-only build). `root`: whose view it is when nobody is named. */
export function localPeople(index: LightPerson[], P: Record<string, LightPerson>, KIDS: Record<string, string[]>, slug: (id: string) => string, root: string | null): LocalPeople {
  const g: Graph = buildGraph(index), kin = kinTables(index, P, KIDS), of = (id: string): LightPerson | undefined => P[id];
  interface Eye { id: string; to: LocalView; gen: Map<string, number>; ahn: Map<string, number> }
  let eye: Eye | null = null;
  /* the direct line with possible parents counted: down first, so that where bad data makes someone both they are an ancestor */
  const lines = (at: number): Map<string, number> => {
    const wide = g.withLeads || g, out = new Map<string, number>();
    ([[wide.kids, -1], [wide.par, 1]] as const).forEach(([next, sign]) => {
      const seen = new Set([at]);
      let front = [at];
      for (let d = 1; front.length; d++) {
        const on: number[] = [];
        front.forEach((i) => { next[i].forEach((j) => { if (seen.has(j)) return; seen.add(j); out.set(g.ids[j], sign * d); on.push(j); }); });
        front = on;
      }
    });
    return out.set(g.ids[at], 0);
  };
  const eyeOf = (as: string | null | undefined): Eye | null => {
    const id = as && P[as] ? as : root;
    if (!id || !P[id]) return null;
    if (eye && eye.id === id) return eye;
    const at = g.pos.get(id) as number;
    return (eye = { id, to: localView(g, at), gen: lines(at), ahn: new Map(ancestorsOf(id, false, of).map((a) => [a.id, a.ahn])).set(id, 1) });
  };
  const view = (id: string, me: Eye | null): PersonView => {
    const { q: _q, nsrc: _n, rel: _r, gen: _g, side: _s, ...light } = P[id], w = me ? me.to.words(id) : null, shade = me ? me.to.side(id) : null;
    const out: PersonView = { ...light, slug: slug(id), children: KIDS[id] || [], rel: w ? cap(bare(w)) : '', side: w && shade !== 'n' ? shade : null };
    const lead = kin.leadKids(id), step = kin.stepKids(id), gen = me?.gen.get(id), ahn = me?.ahn.get(id);
    if (lead.length) out.leadChildren = lead;
    if (step.length) out.stepChildren = step;
    if (gen !== undefined) out.gen = gen;
    if (ahn !== undefined) out.ahn = ahn;
    if (w && w.possible) out.proven = false;
    return out;
  };
  return {
    people(words, as) {
      const me = eyeOf(as), found: Record<string, string> = {}, missing: string[] = [];
      words.forEach((w) => { if (P[w]) found[w] = w; else missing.push(w); });
      return { rev: 0, as: me && me.id, people: [...new Set(Object.values(found))].map((id) => view(id, me)), found, missing };
    },
    ancestors(id, o = {}) {
      if (!P[id]) return null;
      const me = eyeOf(o.as), list: StartAncestor[] = ancestorsOf(id, !!o.leads, of), { proven, ...counts } = ancestryTiers(id, of);
      const from = o.after ? list.findIndex((a) => a.id === o.after) + 1 : 0, page = list.slice(from, from + Math.min(PAGE_MOST, o.limit || PAGE)), last = page[page.length - 1];
      return { rev: 0, as: me && me.id, person: id, summary: { ...counts, earliest: earliestBirth(proven, of) }, total: list.length, ancestors: page, people: page.map((a) => view(a.id, me)), next: last && from + page.length < list.length ? last.id : null };
    },
    home(o) {
      const me = eyeOf(o.as);
      if (!me) return { rev: 0, as: null, person: null, numbers: null, people: [], truncated: false, line: [] };
      const { proven, ...counts } = ancestryTiers(me.id, of), kinOf = (id: string): boolean => !!me.to.words(id);
      const shown = new Set<string>([me.id]), known = (l: readonly string[]): string[] => l.filter((x) => !!P[x]);
      let front = [me.id];
      for (let d = 0; d < HOME_UP; d++) front = front.flatMap((x) => known(P[x].parents)).filter((x) => !shown.has(x) && !!shown.add(x));
      const partners = (x: string): string[] => known(P[x].spouses.map((s) => s.id)).concat(KIDS[x].flatMap((k) => known(P[k].parents)));
      partners(me.id).forEach((x) => { shown.add(x); });
      const down = new Set<string>([me.id]);
      front = [me.id];
      for (let d = 0; d < HOME_DOWN && shown.size <= HOME_MOST; d++) {
        front = front.flatMap((x) => KIDS[x]).filter((x) => !down.has(x) && !!down.add(x));
        front.forEach((x) => { shown.add(x); });
        front.forEach((x) => { partners(x).forEach((y) => { shown.add(y); }); });
      }
      const list = [...shown].slice(0, HOME_MOST);
      return {
        rev: 0, as: me.id, person: view(me.id, me),
        numbers: { ...counts, earliest: earliestBirth(proven, of), living: index.filter((p) => p.living && p.id !== me.id && kinOf(p.id)).length, pictures: o.media.filter((m) => !m.hidden && (m.people || []).some(kinOf)).length },
        people: list.map((id) => view(id, me)), truncated: shown.size > list.length, line: o.line(me.id, of).slice(0, LINE_MOST).map((a) => a.ahn),
      };
    },
  };
}
