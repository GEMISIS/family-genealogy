/* npx tsx --test tools/*.test.ts   ("was" in a chapter file: docs/spec.md, "A chapter that moved")

   The build is run for real on a copy of the invented family in sample/. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { toolCommand } from './lib/run.ts';
import type { Story } from './lib/types.ts';

test('the build carries where a chapter used to be, leaves out what cannot be, and follows it in a journey', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-was-'));
  try {
    fs.cpSync(path.join(import.meta.dirname, '../sample'), dir, { recursive: true });
    const write = (file: string, value: unknown): void => fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
    const chapter = (slug: string, order: number, was?: unknown): object => ({ slug, order, branch: 'rowan-thorne', title: slug, ...(was === undefined ? {} : { was }), body: [{ t: 'p', html: 'Words.' }] });
    write('stories/02-new-mill.json', chapter('new-mill', 2, ['old-mill', 'old-mill', 'older-mill', 'new-mill', 'the-mill-town', 'Not a slug']));
    write('stories/03-other.json', chapter('other', 3, ['old-mill']));
    write('stories/04-text.json', chapter('text', 4, 'older-mill'));
    write('research/_supplements/journeys.json', { journeys: [{ id: 'to-the-mill', title: 'To the mill', from: 'Carrow, Ohio', to: 'Pellham, Ohio', people: [{ id: 'abel-rowan' }], stories: ['old-mill', 'new-mill', 'gone'] }] });
    const env = { ...process.env };
    for (const k of ['FH_WORKSPACE', 'FH_CONFIG', 'FH_WALLS', 'FH_SKIP', 'FH_SKIP_PASS']) delete env[k];
    execFileSync(...toolCommand(path.join(import.meta.dirname, 'build.ts'), ['--workspace', dir]), { env, stdio: 'ignore' });
    const read = (file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

    const built = JSON.parse(read('site/data/stories.json')) as Story[];
    assert.deepEqual(built.map((s) => [s.slug, s.was]), [['the-mill-town', undefined], ['new-mill', ['old-mill', 'older-mill']], ['other', undefined], ['text', undefined]]);
    assert.deepEqual(read('research/_merge-report.txt').split('\n').filter((l) => l.startsWith('stories/')), [
      'stories/02-new-mill.json: "was" "new-mill" left out: it is the slug the chapter has',
      'stories/02-new-mill.json: "was" "the-mill-town" left out: another chapter has this slug',
      'stories/02-new-mill.json: "was" "Not a slug" left out: it is not a slug',
      'stories/03-other.json: "was" "old-mill" left out: the chapter new-mill names it too',
      'stories/04-text.json: "was" left out: it must be a list of slugs, as in "was": ["old-slug"]',
    ]);
    const { journeys } = JSON.parse(read('site/data/journeys.json')) as { journeys: { stories: string[] }[] };
    assert.deepEqual(journeys[0]?.stories, ['new-mill']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
