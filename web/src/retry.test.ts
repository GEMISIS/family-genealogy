/* npx tsx --test web/src/retry.test.ts   (a request the gateway turned away is sent again: web/src/retry.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BLOCKED_HEADER, BLOCKED_WORDS, isBlocked, patiently, pause } from './retry.ts';

const gateway = (headers = {}): Response => new Response('{"message":"Too Many Requests"}', { status: 429, headers });
const ok = (): Response => new Response('{"rev":1}');
/* answers in turn, the last one for good; `waits` is how long each pause was */
function server(...answers: (() => Response)[]) {
  let at = 0;
  const s = { asked: 0, took: 0, waits: [] as number[], go: (reads = false) => patiently(async () => { at += s.took; return answers[Math.min(s.asked++, answers.length - 1)](); }, reads, async (ms) => { s.waits.push(ms); }, () => 0.5, () => at) };
  return s;
}

test('an answer is passed on as it came, whatever it says', async () => {
  for (const status of [200, 304, 401, 404, 500, 503]) {
    const s = server(() => new Response(status === 304 ? null : '{}', { status }));
    assert.equal((await s.go()).status, status);
    assert.equal(s.asked, 1);
  }
});

test('turned away: asked again, twice as long after each time, until it is let through', async () => {
  const s = server(gateway, gateway, gateway, ok), r = await s.go();
  assert.deepEqual(await r.json(), { rev: 1 });
  assert.deepEqual(s.waits, [300, 600, 1200]);
});

test('not for ever: after six tries the refusal is the answer, with its body still to read', async () => {
  const s = server(gateway), r = await s.go();
  assert.equal(r.status, 429);
  assert.equal(s.asked, 6);
  assert.deepEqual(await r.json(), { message: 'Too Many Requests' });
});

test('the API’s own 429 is an answer, not a refusal: it is said at once', async () => {
  const s = server(() => new Response('{"error":"too_many","message":"That is a lot of notes for one day."}', { status: 429 }));
  assert.equal((await s.go()).status, 429);
  assert.equal(s.asked, 1);
  const odd = server(() => new Response('Rate exceeded', { status: 429 }), ok);
  assert.equal((await odd.go()).status, 200);
});

test('the firewall’s refusal lasts minutes: it is not asked again, and it is told apart from the gateway’s', async () => {
  const s = server(() => new Response('Too many requests from your connection.\n', { status: 429, headers: { 'Retry-After': '300', [BLOCKED_HEADER]: '1' } }), ok), r = await s.go();
  assert.deepEqual([r.status, s.asked, s.waits], [429, 1, []]);
  assert.ok(isBlocked(r));
  assert.ok(!isBlocked(gateway()) && !isBlocked(ok()));
  assert.match(BLOCKED_WORDS, /a few minutes/);
});

test('a 503 of the gateway, the function being at its limit, is asked again for a read that was refused at once, and only then', async () => {
  const busy = (): Response => new Response('{"message":"Service Unavailable"}', { status: 503 });
  const read = server(busy, busy, ok);
  assert.equal((await read.go(true)).status, 200);
  assert.deepEqual(read.waits, [300, 600]);
  const write = server(busy, ok);
  assert.deepEqual([(await write.go()).status, write.asked], [503, 1]);
  // no answer within the gateway's half minute: it may be at work on it still
  const slow = Object.assign(server(busy, ok), { took: 29_000 });
  assert.deepEqual([(await slow.go(true)).status, slow.asked], [503, 1]);
  // the API's own 503 says why
  const own = server(() => new Response('{"error":"unavailable"}', { status: 503 }), ok);
  assert.deepEqual([(await own.go(true)).status, own.asked], [503, 1]);
});

test('the pause is spread, keeps to what the answer asks for, and has an end', () => {
  assert.equal(pause(0, null, 0), 150);
  assert.equal(pause(0, null, 1), 450);
  assert.equal(pause(0, '2', 0.5), 2000);
  assert.equal(pause(1, 'Wed, 21 Oct 2026 07:28:00 GMT', 0.5), 600);
  assert.equal(pause(9, '600', 0.5), 5000);
});
