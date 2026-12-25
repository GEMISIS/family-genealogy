/* npx tsx --test web/src/life-icons.test.ts   (the pictures beside a life over time: web/src/life-icons.ts)

   Every kind the server can put on an entry of a life (the list in services/api/src/core/life.ts, and the
   event kinds the database accepts) must have its own picture in the table, not the fallback dot. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ICON_NAMES, KIND_ICON, iconFor, iconForEntry, lifeIcon } from './life-icons.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
/* the kinds as the server's LifeEntry lists them in its comment: "birth | baptism | … | membership" */
function serverKinds(): string[] {
  const src = readFileSync(root + 'services/api/src/core/life.ts', 'utf8');
  const m = /\/\*\*\s*(birth \|[^*]+?)\*\/\s*\n\s*kind: string;/.exec(src);
  assert.ok(m, 'the kind list of LifeEntry was found in core/life.ts');
  return m[1].split('|').map((s) => s.trim()).filter(Boolean);
}
/* the event kinds the newest schema accepts */
function schemaKinds(): string[] {
  const sql = readFileSync(root + 'db/schema/006_life_records.sql', 'utf8');
  const m = /ADD CONSTRAINT event_kind CHECK \(kind IN \(([^)]*)\)/.exec(sql);
  assert.ok(m, 'the event_kind constraint was found');
  return Array.from(m[1].matchAll(/'([a-z-]+)'/g), (x) => x[1]);
}

test('every kind the server can send has an entry in the table', () => {
  const kinds = [...new Set([...serverKinds(), ...schemaKinds(), 'child', 'battle', 'voyage'])];
  assert.ok(kinds.length >= 23, 'the lists were read: ' + kinds.join(', '));
  const missing = kinds.filter((k) => !Object.prototype.hasOwnProperty.call(KIND_ICON, k));
  assert.deepEqual(missing, []);
  /* and only `other` is the plain dot */
  assert.deepEqual(kinds.filter((k) => iconFor(k) === 'other'), ['other']);
});

test('every name in the table is drawn, and an unknown kind falls back to the dot', () => {
  Object.values(KIND_ICON).forEach((n) => { assert.ok(ICON_NAMES.includes(n), n); });
  assert.equal(iconFor('something-new'), 'other');
  assert.equal(iconFor('toString'), 'other');
  for (const n of ICON_NAMES) {
    const svg = lifeIcon(n, 24);
    assert.match(svg, /^<svg [^>]*aria-hidden="true"/);
    assert.match(svg, /stroke="currentColor"/);
    assert.match(svg, /<(path|circle|rect)\b/);
  }
});

test('an entry that says more than its kind gets the nearer picture', () => {
  assert.equal(iconForEntry({ kind: 'journey', means: 'ship' }), 'voyage');
  assert.equal(iconForEntry({ kind: 'journey', means: 'rail' }), 'journey');
  assert.equal(iconForEntry({ kind: 'other', text: 'Divorced from Walter Fenn' }), 'divorce');
  assert.equal(iconForEntry({ kind: 'legal', text: 'Naturalised at Millbrook' }), 'immigration');
  assert.equal(iconForEntry({ kind: 'legal', text: 'Witness in a land case' }), 'legal');
  assert.equal(iconForEntry({ kind: 'other', text: 'Enlisted' }), 'military');
  assert.equal(iconForEntry({ kind: 'other', text: 'Moved to the farm' }), 'other');
  assert.equal(iconForEntry({ kind: 'census' }), 'census');
});
