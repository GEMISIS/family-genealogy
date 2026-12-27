/* npx tsx --test web/src/kept-keys.test.ts   (what stays in the browser's storage after a sign-out: web/src/kept-keys.ts) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { goes, wipe } from './kept-keys.ts';

const store = (...keys: string[]) => ({
  keys,
  get length() { return keys.length; },
  key: (i: number) => keys[i] ?? null,
  removeItem: (k: string) => { keys.splice(keys.indexOf(k), 1); },
});

test('content and ids of people go, choices and unfinished sign-ins stay, and nobody else’s keys are touched', () => {
  const session = store('fh-story:sub-1:the-mill-town', 'fh-t3-grown', 'fh-tree:sub-1', 'ple-born', 'fh-invite', 'fh-email', 'fh-next', 'other');
  const local = store('fh-tag-recent', 'fh-tag-recent:sub-1', 'fh-start:sub-1', 'fh-start', 'fh-who', 'fh-leads:sub-1', 'fh-reg');
  wipe([() => session, () => local, () => { throw new Error('switched off'); }]);
  assert.deepEqual(session.keys, ['fh-t3-grown', 'fh-invite', 'fh-email', 'fh-next', 'other']);
  assert.deepEqual(local.keys, ['fh-who', 'fh-leads:sub-1', 'fh-reg']);
});

test('a key nobody has thought about goes', () => { assert.ok(goes('fh-something-new') && goes('fh-who-else') && goes('fh-next:sub-1')); });

test('every key the app writes begins as `goes` expects, so none is overlooked', () => {
  const dir = new URL('./', import.meta.url);
  const src = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
  const literal = Array.from(src.matchAll(/(?:session|local)Storage\.setItem\('([^']+)'/g), (m) => m[1]);
  const named = Array.from(src.matchAll(/(?:session|local)Storage\.setItem\(([A-Z_]+),/g), (m) => new RegExp('\\b' + m[1] + " = '([^']+)'").exec(src)?.[1] ?? '(' + m[1] + ')');
  assert.ok(literal.length >= 5 && named.length >= 4);
  for (const k of [...literal, ...named]) assert.match(k, /^(?:fh|ple)[-.]/, k);
});
