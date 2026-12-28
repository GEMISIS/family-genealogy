import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pictureList, wholeList } from './picture-list.ts';
import type { AskPictures } from './picture-list.ts';

type P = { id: string };
const many = (n: number): P[] => Array.from({ length: n }, (_, i) => ({ id: 'm' + i }));
/** A server over `list` (which a test may replace), that notes what it was asked and sends at most `most` a page. */
function server(list: P[], most = 200): { list: P[]; asked: string[]; ask: AskPictures<P> } {
  const s = {
    list, asked: [] as string[],
    ask: ((o) => {
      s.asked.push((o.offset ?? '@' + o.around) + '+' + o.limit);
      const at = o.around ? s.list.findIndex((m) => m.id === o.around) : -1;
      if (o.offset === undefined && o.around && at < 0) return Promise.reject(Object.assign(new Error('no'), { status: 404 }));
      const offset = o.offset ?? (at < 0 ? 0 : at - (at % o.limit));
      return Promise.resolve({ rev: 1, total: s.list.length, offset, inRecord: 99, pictures: s.list.slice(offset, offset + Math.min(o.limit, most)) });
    }) as AskPictures<P>,
  };
  return s;
}
const ids = (l: { at(i: number): P | undefined }, a: number, b: number): (string | undefined)[] => Array.from({ length: b - a }, (_, i) => l.at(a + i)?.id);

test('the first page says how long the list is; the next is asked for with one picture that is held', async () => {
  const s = server(many(130)), l = pictureList(s.ask);
  assert.equal(l.total(), 0);
  assert.equal(await l.load(0, 60), true);
  assert.deepEqual([l.total(), l.inRecord(), l.rev(), l.at(59)?.id, l.at(60)], [130, 99, 1, 'm59', undefined]);
  assert.equal(await l.load(0, 120), true);
  assert.equal(await l.load(100, 400), true);
  assert.deepEqual(s.asked, ['0+60', '59+61', '119+11']);
  assert.equal(await l.load(0, 400), true);
  assert.equal(s.asked.length, 3);
  assert.deepEqual([l.indexOf('m129'), l.indexOf('x')], [129, -1]);
});

test('from a picture in the middle it goes both ways, and over the ends', async () => {
  const s = server(many(300)), l = pictureList(s.ask);
  assert.equal(await l.find('m150', 60), 150);
  assert.deepEqual([l.at(119), l.at(120)?.id, l.at(179)?.id, l.at(180)], [undefined, 'm120', 'm179', undefined]);
  await l.load(60, 120);
  await l.load(180, 240);
  await l.load(240, 300);
  assert.deepEqual(s.asked, ['@m150+60', '60+61', '179+61', '239+61']);
  assert.deepEqual(ids(l, 60, 300), many(300).slice(60).map((m) => m.id));
  assert.equal(await l.find('gone', 60), -1);
});

test('a page cut short by its size is followed by another, and a long stretch by as many as it takes', async () => {
  const s = server(many(50), 7), l = pictureList(s.ask);
  await l.load(0, 30);
  assert.deepEqual(ids(l, 0, 30), many(30).map((m) => m.id));
  const one = server(many(4), 1), o = pictureList(one.ask);
  await o.load(0, 4);
  assert.deepEqual(ids(o, 0, 4), ['m0', 'm1', 'm2', 'm3']);
  const big = server(many(500)), b = pictureList(big.ask);
  await b.load(0, 480);
  assert.deepEqual(big.asked, ['0+200', '199+200', '398+82']);
});

test('two readers at once ask once', async () => {
  const s = server(many(100)), l = pictureList(s.ask);
  await Promise.all([l.load(0, 60), l.load(0, 60), l.find('m3', 60)]);
  assert.deepEqual(s.asked, ['0+60']);
});

test('a list that changed between two pages is read again, and whoever asked is told', async () => {
  const s = server(many(130)), l = pictureList(s.ask);
  await l.load(0, 60);
  s.list = many(130).slice(1);
  assert.equal(await l.load(0, 120), false);
  assert.deepEqual(ids(l, 0, 120), s.list.slice(0, 120).map((m) => m.id));
  assert.equal(l.total(), 129);
  /* as long as before, with another order */
  s.list = [...s.list.slice(60), ...s.list.slice(0, 60)];
  assert.equal(await l.load(0, 129), false);
  assert.deepEqual(ids(l, 0, 129), s.list.map((m) => m.id));
  assert.equal(new Set(ids(l, 0, 129)).size, 129);
});

test('a list that never stops changing is given up, and one that became empty is empty', async () => {
  let n = 100;
  const l = pictureList<P>((o) => { n++; return Promise.resolve({ rev: n, total: n, offset: o.offset ?? 0, inRecord: n, pictures: many(n).slice(o.offset ?? 0, (o.offset ?? 0) + 5) }); });
  await assert.rejects(l.load(0, 90), { code: 'changing' });
  const s = server(many(80)), e = pictureList(s.ask);
  await e.load(0, 60);
  s.list = [];
  assert.equal(await e.load(0, 80), false);
  assert.deepEqual([e.total(), e.at(0)], [0, undefined]);
});

test('a failed page leaves what is held, and can be asked for again', async () => {
  const s = server(many(100)); let down = false;
  const l = pictureList<P>((o) => (down ? Promise.reject(new Error('down')) : s.ask(o)));
  await l.load(0, 60);
  down = true;
  await assert.rejects(l.load(0, 100), /down/);
  assert.equal(l.at(59)?.id, 'm59');
  down = false;
  assert.equal(await l.load(0, 100), true);
  assert.equal(l.at(99)?.id, 'm99');
});

test('a list that is whole asks nobody', async () => {
  const l = wholeList(many(3));
  assert.deepEqual([l.total(), l.at(2)?.id, l.indexOf('m1'), await l.load(0, 9), await l.find('m2', 1), await l.find('x', 1)], [3, 'm2', 1, true, 2, -1]);
});
