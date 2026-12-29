import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { TABLE_WORD, logRefs } from './log-refs.ts';
import type { LogEntry } from './log-refs.ts';

const change = (table: string, rowId: string, after: unknown = null, before: unknown = null): LogEntry => ({ table, rowId, before, after });
const people = (...c: LogEntry[]): string[] => logRefs(c).people;

test('a row that is a person, or part of one, or a link between two', () => {
  assert.deepEqual(people(change('person', 'gus'), change('person-names', 'kit'), change('field', 'hal/born'), change('parent_link', 'abe|ned'), change('partnership', 'ivy~sam')), ['gus', 'kit', 'hal', 'abe', 'ned', 'ivy', 'sam']);
  assert.deepEqual(people(change('partnership', 'p-9', { person_a_id: 'val', person_b_id: 'tom' })), ['val', 'tom']);
});

test('a citation names whom it is cited for; another row names whose it is', () => {
  assert.deepEqual(people(change('citation', '12', { child_id: 'bea', parent_id: 'mia' }), change('citation', '13', null, { partnershipId: 'gus~ivy' }), change('event', 'e1', { person_id: 'abe' }), change('account', 'acc', { person_id: 'hal' }), change('source', 's2', { title: 'x' })), ['bea', 'mia', 'gus', 'ivy', 'abe']);
});

test('an invitation the site emailed names whom it is for', () => {
  assert.deepEqual(people({ ...change('invite', '0123456789abcdef'), invited: { personId: 'bea' } }), ['bea']);
});

test('who is in a picture, and pictures themselves', () => {
  assert.deepEqual(logRefs([change('media_person', 'm1~gus'), change('media', 'm2'), change('media_person', 't9', { media_id: 'm3', person_id: 'kit' })]), { people: ['gus', 'kit'], pictures: ['m1', 'm2', 'm3'] });
});

/* What the server writes as `table` of an entry, as its source says it: a change that is logged (by name, by one of the
   log's own helpers, or the table of a structured record), and an audit entry (audit.ts). */
test('every table that is logged has a word', () => {
  const api = new URL('../../services/api/src/', import.meta.url);
  const files = readdirSync(api, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
  const source = new Map(files.map((f) => [f, readFileSync(new URL(f, api), 'utf8')]));
  const logged = new Set<string>();
  const found = (text: string, pattern: RegExp): void => { for (const m of text.matchAll(pattern)) logged.add(m[1]!); };
  for (const [file, text] of source) {
    found(text, /\.log\(\{\s*table: '([^']+)'/g);
    /* a table that is not written out is one of these: a new way of naming one has to be read here too */
    for (const m of text.matchAll(/\.log\(\{\s*table(?!: ')(?:: ([\w.]+))?/g)) assert.ok([undefined, 'spec.table', 'FACTS.name.table'].includes(m[1]), file + ': a table logged as ' + m[1]);
    if (/const log = \(table: string/.test(text)) found(text, /\blog\('([a-z_-]+)',/g);
    found(text, /writeAudit\([^;]*?\bkind: '([^']+)'/g);
  }
  found(source.get('db/facts.ts')!, /^ {4}table: '([a-z_]+)',/gm);
  const audit = source.get('core/audit.ts')!;
  found(audit.slice(audit.indexOf('function kindOf'), audit.indexOf('Newest first')), /'([a-z_-]+)'(?=;| :|$)/gm);
  found(audit, /'account', '([a-z-]+)', \$/g);
  found(source.get('core/admin.ts')!.match(/const MODERATED = \[([^\]]*)\]/)![1]!, /'([a-z-]+)'/g);
  /* (the reading itself: some of each way) */
  for (const table of ['person', 'person-profile', 'partnership', 'battle', 'person_name', 'web-file', 'invite', 'share', 'record', 'field', 'source-file']) assert.ok(logged.has(table), 'not read from the source: ' + table);
  assert.deepEqual([...logged].filter((t) => !TABLE_WORD[t]).sort(), []);
});
