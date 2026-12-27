/* npx tsx --test web/src/parts.test.ts   (long lists read in parts: web/src/parts.ts)

   Every person here is invented. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readPages, readParts } from './parts.ts';
import type { PartRead, ReadPart } from './parts.ts';

type Body = { people: string[] };

/* A stand-in for the server: the list as it is at each version, two to a part. `write` puts in a new one, and
   `log` keeps every request and how many were in flight together. */
function server(first: string[]) {
  const s = {
    rev: 1, list: first, size: 2, most: 0, flying: 0,
    log: [] as { n: number; rev: number; tag: string }[],
    /* run just before an answer is made: a write that lands between two requests */
    before: (_n: number): void => {},
    write(list: string[]) { s.rev++; s.list = list; },
    read: (async (n, rev, tag): Promise<PartRead<Body> | null> => {
      s.log.push({ n, rev, tag });
      s.most = Math.max(s.most, ++s.flying);
      /* the answers come back out of order */
      await new Promise((done) => setTimeout(done, (7 - (n % 7)) % 5));
      s.flying--;
      s.before(n);
      const parts = Math.max(1, Math.ceil(s.list.length / s.size));
      if (n >= parts) throw Object.assign(new Error('no such part'), { status: 404 });
      const now = 'k1-v' + s.rev + '-' + n;
      if (tag === now) return null;
      return { tag: now, body: { etag: 'v' + s.rev, rev: s.rev, parts, people: s.list.slice(n * s.size, (n + 1) * s.size) } };
    }) as ReadPart<Body>,
  };
  return s;
}
const joined = (r: { parts: PartRead<Body>[] }): string[] => r.parts.flatMap((p) => p.body.people);
const names = ['abe', 'bea', 'gus', 'hal', 'ivy', 'kit', 'mia', 'ned', 'sam', 'tom', 'val', 'ada', 'ben', 'cy'];

test('part 0 first, then the rest at most four at a time, joined in order', async () => {
  const s = server(names);
  const r = await readParts(s.read);
  assert.deepEqual(joined(r), names);
  assert.equal(r.unchanged, false);
  assert.deepEqual(s.log.map((x) => x.n), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(s.most, 4);
  assert.deepEqual(s.log[0], { n: 0, rev: 0, tag: '' });
  assert.ok(s.log.slice(1).every((x) => x.rev === 1), 'later requests say the record part 0 came from');
});

test('a list of one part is one request', async () => {
  const s = server(['kit']);
  assert.deepEqual(joined(await readParts(s.read)), ['kit']);
  assert.equal(s.log.length, 1);
});

test('held parts are asked for with their ETags: all 304 is unchanged', async () => {
  const s = server(names);
  const first = await readParts(s.read);
  s.log.length = 0;
  const again = await readParts(s.read, first.parts);
  assert.equal(again.unchanged, true);
  assert.deepEqual(joined(again), names);
  assert.deepEqual(s.log.map((x) => x.tag), [0, 1, 2, 3, 4, 5, 6].map((n) => 'k1-v1-' + n));

  s.write(names.slice(0, 3));
  const after = await readParts(s.read, again.parts);
  assert.equal(after.unchanged, false);
  assert.deepEqual(joined(after), names.slice(0, 3));
});

test('a write between two parts starts the reading again', async () => {
  const s = server(names);
  let done = false;
  s.before = (n) => { if (n === 3 && !done) { done = true; s.write([...names, 'dee']); } };
  const r = await readParts(s.read);
  assert.deepEqual(joined(r), [...names, 'dee']);
  assert.equal(s.log.filter((x) => x.n === 0).length, 2);
  assert.equal(s.log.filter((x) => x.n === 0)[1].rev, 2, 'the second reading says the newer record was seen');
});

test('a list that grew shorter in between (a part that is gone) starts again too', async () => {
  const s = server(names);
  let done = false;
  s.before = (n) => { if (n === 5 && !done) { done = true; s.write(names.slice(0, 4)); } };
  assert.deepEqual(joined(await readParts(s.read)), names.slice(0, 4));
});

test('it gives up after starting again three times', async () => {
  const s = server(names);
  s.before = (n) => { if (n === 1) s.write(names); };
  await assert.rejects(readParts(s.read), (e: { code?: string; message: string }) => e.code === 'changing' && /kept changing/.test(e.message));
  assert.equal(s.log.filter((x) => x.n === 0).length, 4);
});

test('any other failure is the reading’s failure', async () => {
  const s = server(names);
  const read: ReadPart<Body> = (n, rev, tag) => (n === 2 ? Promise.reject(Object.assign(new Error('down'), { status: 500 })) : s.read(n, rev, tag));
  await assert.rejects(readParts(read), /down/);
  assert.equal(s.log.filter((x) => x.n === 0).length, 1);
});

test('pages by offset are read until the total is reached', async () => {
  const asked: number[] = [];
  const page = (offset: number) => { asked.push(offset); return Promise.resolve({ total: names.length, rows: names.slice(offset, offset + 5) }); };
  assert.deepEqual(await readPages(page, 20), { total: 14, rows: names });
  assert.deepEqual(asked, [0, 5, 10]);
  /* no more than so many pages: the total says how many were left out */
  assert.deepEqual(await readPages(page, 2), { total: 14, rows: names.slice(0, 10) });
});
