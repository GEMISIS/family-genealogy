/**
 * An invented family of any size with everything in it that makes relationships hard: possible parents, step
 * links with and without a marriage, marriages ended by divorce or by death, partnerships, cousins who married,
 * half-brothers and half-sisters, one-parent children and namesakes. The same tree for the same seed.
 */
import type { Person } from '../src/core/types';

const GIVEN: [string, 'M' | 'F'][] = [['Alba', 'F'], ['Bruno', 'M'], ['Cleo', 'F'], ['Dario', 'M'], ['Edda', 'F'], ['Felix', 'M'], ['Greta', 'F'], ['Hugo', 'M'], ['Inès', 'F'], ['Jonas', 'M'], ['Karla', 'F'], ['Lino', 'M']];
const FAMILY = ['Ashdown', 'Birchall', 'Corwen', 'Dunmere', 'Elvet', 'Farrow', 'Glaisdale', 'Hartwell'];
const TOWNS = ['Northford', 'Eastmere', 'Westbury', 'Southwick', 'Midvale', 'Älvsta', 'Saint-Rémy'];

/** A small seeded generator (mulberry32): numbers from 0 up to 1. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `total` people in `generations` of equal size, oldest first. The last generation's first two are the roots (`gen` 0). */
export function inventedTree(total: number, generations: number, seed = 7): Person[] {
  const rnd = seeded(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)] as T;
  const width = Math.ceil(total / generations);
  const people: Person[] = [];
  const at = new Map<string, Person>();
  let couples: [Person, Person][] = [];
  let above: Person[] = [];
  for (let g = 0; g < generations; g++) {
    const here: Person[] = [];
    for (let k = 0; k < width && people.length < total; k++) {
      const [given, sex] = pick(GIVEN);
      const year = 1990 - (generations - 1 - g) * 27 + Math.floor(rnd() * 12);
      const p: Person = {
        id: `person-${people.length}`, name: `${given} ${pick(FAMILY)}`, sex: rnd() < 0.03 ? 'U' : sex, side: 'p', group: `branch-${k % 9}`,
        status: rnd() < 0.78 ? 'confirmed' : rnd() < 0.7 ? 'probable' : rnd() < 0.8 ? 'lead' : 'rejected',
        years: String(year), gen: null, parents: [], spouses: [], src: [people.length % 800],
        born: { d: String(year), p: `${pick(TOWNS)}, Somewhere County`, cc: 'GB', rg: 'ENG', then: 'Old Realm', q: 'exact' },
      };
      if (g >= generations - 3) p.living = 1;
      else {
        p.died = { d: String(year + 30 + Math.floor(rnd() * 50)), p: pick(TOWNS) };
        p.years = `${year} – ${p.died.d}`;
      }
      if (rnd() < 0.01) p.possible = 1;
      const from = rnd();
      if (couples.length && from < 0.86) p.parents = pick(couples).map((x) => x.id);
      else if (couples.length && from < 0.92) p.parents = [pick(pick(couples)).id];
      if (above.length && p.parents.length < 2 && rnd() < 0.4) p.leadParents = [...new Set([pick(above).id, pick(above).id])].filter((x) => !p.parents.includes(x)).slice(0, rnd() < 0.5 ? 1 : 2);
      // the record knows most parents' marriages; some were never married
      here.push(p);
      people.push(p);
      at.set(p.id, p);
    }
    couples = [];
    const marry = (a: Person, b: Person) => {
      if (a === b || a.spouses.some((s) => s.id === b.id)) return;
      const partnership = rnd() < 0.15;
      const r = rnd();
      const last = [a, b].filter((x) => x.died).sort((x, y) => Number(x.died?.d) - Number(y.died?.d))[0];
      const end = r < 0.12 ? { reason: 'divorce', d: null, year: null, by: 'link' as const } : last ? { reason: 'death', d: last.died?.d ?? null, year: Number(last.died?.d), by: 'death' as const, who: last.id } : null;
      for (const [x, y] of [[a, b], [b, a]] as const) {
        x.spouses.push({ id: y.id, m: `${Number(x.born?.d) + 23}, ${TOWNS[0]}` });
        (x.unions ??= []).push({ id: y.id, kind: partnership ? 'partnership' : 'marriage', start: null, end });
      }
    };
    const men = here.filter((p) => p.sex !== 'F');
    const women = here.filter((p) => p.sex === 'F');
    for (let k = 0; k < Math.min(men.length, women.length); k++) {
      const a = men[k] as Person;
      const b = women[k] as Person;
      if (rnd() < 0.9) marry(a, b);
      couples.push([a, b]);
      if (rnd() < 0.18) {
        const c = pick(women);
        marry(a, c);
        couples.push([a, c]);
      }
    }
    above = here;
  }
  // what the build derives: a parent's husband or wife who is no parent of the child
  for (const p of people) {
    const steps: NonNullable<Person['steps']> = [];
    for (const via of p.parents) {
      for (const s of at.get(via)?.spouses ?? []) if (!p.parents.includes(s.id) && !steps.some((x) => x.id === s.id)) steps.push({ id: s.id, via, kind: pick(['step', 'step', 'earlier', 'other']) });
    }
    // and now and then a step-parent recorded on the site, with no marriage
    if (rnd() < 0.02 && p.id !== people[0]?.id) {
      const other = people[Math.max(0, Number(p.id.slice(7)) - width)] as Person;
      if (!p.parents.includes(other.id) && other.id !== p.id && !steps.some((x) => x.id === other.id)) steps.push({ id: other.id });
    }
    if (steps.length) p.steps = steps;
  }
  above.slice(0, 2).forEach((p) => {
    p.gen = 0;
  });
  return people;
}
