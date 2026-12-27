/* npx tsx --test web/src/start-local.test.ts   (the words with whose they are: web/src/start-local.ts)

   That the server's short form gives the very words worked out here, for everyone, is services/api/test/web-words.test.ts.
   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph } from './kinship.ts';
import { labelSaid, localView, shadeOf, wordsSaid } from './start-local.ts';
import type { LightPerson } from './types.ts';

const person = (id: string, sex: 'M' | 'F', parents: string[] = []): LightPerson => ({ id, name: id, sex, parents, spouses: [], q: '', bp: '', nsrc: 0 });

test('nobody is said nothing of, and the reader is "you" only as the reader', () => {
  assert.equal(labelSaid('', 'your', false), '');
  assert.equal(labelSaid('Possible wife of great-uncle', 'your', false), 'possibly wife of your great-uncle');
  assert.equal(labelSaid('Possible wife of great-uncle', 'your', true), 'Possible wife of great-uncle');
  assert.equal(labelSaid('2nd cousin', 'Tess’s', false), 'Tess’s 2nd cousin');
  assert.equal(labelSaid('Aunt or uncle of husband', 'your', false), 'aunt or uncle of your husband');
  const g = buildGraph([person('kit', 'M', ['gus']), person('gus', 'M')]), me = localView(g, 0), w = me.words('kit');
  assert.equal(wordsSaid(me.words('gus'), 'your', true, false), 'your father');
  assert.deepEqual([wordsSaid(w, 'your', true, false), wordsSaid(w, 'your', true, true), wordsSaid(w, 'Tess’s', false, false), wordsSaid(null, 'your', true, false)], ['you', 'You', '', '']);
});

test('a line up and down, and everyone below', () => {
  const g = buildGraph([person('kit', 'M', ['gus']), person('gus', 'M', ['abe']), person('abe', 'M'), person('bea', 'F', ['kit']), person('sam', 'M', ['bea']), person('ivy', 'F', ['abe'])]), me = localView(g, 0);
  assert.deepEqual(['kit', 'gus', 'abe', 'bea', 'sam', 'ivy', 'nobody'].map(me.gen), [0, 1, 2, -1, -2, null, null]);
  assert.deepEqual([me.lineTo('abe', false), me.lineTo('ivy', false)], [['abe', 'gus', 'kit'], []]);
  assert.deepEqual(me.descendants(), [{ id: 'bea', gen: -1 }, { id: 'sam', gen: -2 }]);
  assert.equal(me.side('nobody'), null);
});

test('the server’s sides, as the pages colour them', () => {
  assert.deepEqual(['p', 'm', 'r', 'b', 's', null, undefined].map(shadeOf), ['p', 'm', 'r', 'r', 'n', 'n', 'n']);
});
