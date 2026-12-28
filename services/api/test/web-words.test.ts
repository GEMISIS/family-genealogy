/**
 * The pages have two ways to say what someone is: worked out in the browser while it holds everyone, and put
 * together from what the server said of the person. This holds the two together, and the read-only build's own
 * answers about people to the API's. The people are the sample family and invented ones.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { it } from 'vitest';
import { above } from '../../../web/src/ancestry.ts';
import { anchor, bare, buildGraph, relate } from '../../../web/src/kinship.ts';
import { localPeople } from '../../../web/src/local-people.ts';
import { bareLabel, labelSaid, localView, relBetween, shadeOf, wordsSaid } from '../../../web/src/start-local.ts';
import { confirmedAncestors } from '../../../web/src/tree3d-shape.ts';
import type { AncestorsAnswer, LightPerson, Media, PersonView } from '../../../web/src/types.ts';
import { viewerOf } from '../src/core/relative';
import { buildSnapshot } from '../src/core/snapshot';
import type { Person, RawData } from '../src/core/types';
import { ancestorsPage, findPeople, homeView, personView, tieBetween } from '../src/core/viewer';
import type { AncestorsPage } from '../src/core/viewer';
import { readWorkspace } from '../src/db/importer';
import { inventedTree } from './invented';

const sample = readWorkspace(join(import.meta.dirname, '..', '..', '..', 'sample')).people;
const recordOf = (people: Person[], media: unknown[] = []) => buildSnapshot({ meta: { built: '2026-01-01' }, people, sources: [], media, stories: [] } as unknown as RawData, [], 'e'); // (the read-only build is always of an imported record)
type Snap = ReturnType<typeof recordOf>;
const lightOf = (snap: Snap): LightPerson[] => snap.index.light as unknown as LightPerson[];
const every = (n: number, step = 1): number[] => Array.from({ length: Math.ceil(n / step) }, (_, i) => i * step);

/* everyone of `whom` as each of `eyes` sees them, said both ways: every word, side, generation and tie the same */
function same(snap: Snap, eyes: number[], whom: number[]): Set<string> {
  const g = buildGraph(lightOf(snap)), kinds = new Set<string>();
  for (const b of eyes) {
    const me = viewerOf(snap, g.ids[b]), here = localView(g, b);
    for (const a of whom) {
      const p = personView(snap, a, me), id = g.ids[a], w = here.words(id), at = id + ' as ' + g.ids[b];
      if (a !== b) {
        for (const [whose, own] of [['your', true], ['Tess’s', false]] as const) for (const short of [true, false]) assert.equal(labelSaid(p.rel, whose, short), wordsSaid(w, whose, own, short), at);
        assert.equal(bareLabel(p.rel), bare(w), at);
        const said = labelSaid(p.rel, 'your', false); if (said) kinds.add(said.replace(/\d+(st|nd|rd|th)/, 'Nth'));
      }
      assert.equal(shadeOf(p.side), here.side(id), at);
      /* the line as it is drawn here is by proven parents */
      if (!(p.proven === false)) { const line = here.gen(id); if (line !== null) assert.equal(p.gen, line, at); }
      if (eyes.length < 40) assert.deepEqual(tieBetween(snap.index, a, b)?.tie ?? null, here.tie(id), at);
    }
  }
  return kinds;
}

it('the same words for every pair of the sample family', () => {
  const snap = recordOf(sample), all = every(sample.length);
  const said = same(snap, all, all);
  assert.ok(said.has('your father') && [...said].some((x) => / of your /.test(x)), [...said].join('; '));
});

it('and for an invented one, with everything in it that is hard to word', () => {
  const small = recordOf(inventedTree(110, 7, 11)), said = same(small, every(110), every(110));
  const large = recordOf(inventedTree(3000, 12, 5));
  for (const x of same(large, every(3000, 101), every(3000, 13))) said.add(x);
  const words = [...said];
  for (const kind of [/^your late /, /^your former /, /^(husband|wife|spouse) of your /, /^earlier (husband|wife|spouse) of your /, /^possibly your /, /^possibly .+ of your /, /^aunt or uncle of your |^your aunt or uncle/, /^your step-/, /^your half-/, /cousin once removed$/, /-in-law$/, /^.+ of your (husband|wife|spouse)$/]) {
    assert.ok(words.some((w) => kind.test(w)), String(kind) + ' in ' + words.slice(0, 60).join('; '));
  }
});

it('between any two, the words are the ones the first is known to the second by', () => {
  const g = buildGraph(lightOf(recordOf(inventedTree(60, 5, 4))));
  for (const a of every(60)) for (const b of every(60)) assert.equal(relBetween(g, g.ids[a], g.ids[b]), bare(relate(g, a, anchor(g, b), () => (g.withLeads ? anchor(g.withLeads, b) : null))));
  assert.equal(relBetween(g, 'nobody', g.ids[0]), '');
});

it('who somebody comes down from is told by the number and the generation the server gives', () => {
  for (const [snap, eyes] of [[recordOf(sample), every(sample.length)], [recordOf(inventedTree(600, 9, 8)), every(600, 17)]] as const) {
    const light = lightOf(snap), of = (id: string) => light[snap.index.pos.get(id) ?? -1], seen = { proven: 0, lead: 0 };
    for (const b of eyes) {
      const id = light[b].id, me = viewerOf(snap, id), proven = above(id, false, of), any = above(id, true, of);
      for (const a of every(light.length)) {
        if (a === b) continue;
        /* start.ts `A.descentFrom`, said by the server and worked out here */
        const p = personView(snap, a, me), told = (p.gen ?? 0) <= 0 ? '' : p.ahn === undefined ? 'lead' : 'proven', here = proven.has(p.id) ? 'proven' : any.has(p.id) ? 'lead' : '';
        assert.equal(told, here, p.id + ' as ' + id);
        if (here) seen[here]++;
      }
    }
    assert.ok(seen.proven && seen.lead);
  }
});

/* ---------- the read-only build's own answers (local-people.ts) ---------- */
/* what the read-only build does not have or says in fewer words: the addresses are ids, both sides are one colour */
const plain = (p: PersonView): unknown => ({ ...JSON.parse(JSON.stringify(p)) as object, slug: '', side: shadeOf(p.side) });

for (const [name, people] of [['the sample family', sample], ['an invented family', inventedTree(400, 9, 3)]] as const) {
  it('the read-only build answers as the API does, for ' + name, () => {
    const pictures = people.filter((_, i) => i % 7 === 0).map((p, i) => ({ id: 'pic-' + i, file: 'p/' + i + '.jpg', people: [p.id], ...(i % 5 ? {} : { hidden: 1 }) }));
    const snap = recordOf(people, pictures), light = lightOf(snap), P: Record<string, LightPerson> = {}, KIDS: Record<string, string[]> = {};
    light.forEach((p) => { P[p.id] = p; KIDS[p.id] = []; });
    light.forEach((p) => { p.parents.forEach((x) => { if (KIDS[x]) KIDS[x].push(p.id); }); });
    const root = light[light.length - 1].id, own = localPeople(light, P, KIDS, (id) => id, root), ids = light.map((p) => p.id);
    for (const as of [root, ids[Math.floor(ids.length / 2)], ids[3]]) {
      const me = viewerOf(snap, as)!, theirs = findPeople(snap, [...ids, 'nobody'], me), ours = own.people([...ids, 'nobody'], as);
      assert.deepEqual([ours.as, ours.found, ours.missing], [as, theirs.found, theirs.missing]);
      ours.people.forEach((p, i) => { assert.deepEqual(plain(p), plain(theirs.people[i] as unknown as PersonView), p.id + ' as ' + as); });
      const home = homeView(snap, me), here = own.home({ as, media: pictures as Media[], line: confirmedAncestors });
      assert.deepEqual([here.numbers, here.line, here.truncated, here.people.map((p) => p.id), here.person?.id], [home.numbers, home.line, home.truncated, home.people.map((p) => p.id), as]);
      for (const leads of [false, true]) {
        const seen: string[] = [];
        let after: string | null = '';
        while (after !== null) {
          const page: AncestorsPage = ancestorsPage(snap, as, { leads, after, limit: 7 }, me)!, mine: AncestorsAnswer = own.ancestors(as, { leads, after, limit: 7, as })!;
          assert.deepEqual([mine.summary, mine.total, mine.ancestors, mine.next, mine.people.map(plain)], [page.summary, page.total, page.ancestors, page.next, page.people.map((p) => plain(p as unknown as PersonView))]);
          seen.push(...mine.ancestors.map((a) => a.id)); after = mine.next;
        }
        assert.equal(new Set(seen).size, own.ancestors(as, { leads })!.total);
      }
    }
    assert.equal(own.people([ids[0]]).as, root, 'whose view it is when nobody is named');
    assert.equal(own.ancestors('nobody'), null);
  });
}
