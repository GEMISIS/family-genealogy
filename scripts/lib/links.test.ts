// scripts/lib/links.ts and what the upload scripts do with it: a link in the workspace is never read, uploaded or
// followed, whatever it is called and wherever it leads. No AWS: the folders are made here and the bucket is a listing.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { folderIn, isPlain, linkLines, linksUnder, withoutLinks } from './links.ts';
import { actionsOf, describePlan, MEDIA_PREFIX, planPublish, readPictures } from './pictures.ts';

const made: string[] = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
/** A workspace, and beside it a private file and a private folder that are not part of it. */
function workspace(): { dir: string; secret: string; secrets: string } {
  const base = mkdtempSync(join(tmpdir(), 'fh-links-'));
  made.push(base);
  const secret = join(base, 'secret.txt'), secrets = join(base, 'secrets'), dir = join(base, 'ws');
  mkdirSync(secrets);
  writeFileSync(secret, 'private');
  writeFileSync(join(secrets, 'key.txt'), 'private');
  for (const d of ['site/p', 'archive/sources', 'research/rowan-thorne/cache']) mkdirSync(join(dir, d), { recursive: true });
  return { dir, secret, secrets };
}

test('a picture that is a link is neither uploaded nor read, and what the bucket has under its name stays', () => {
  const { dir, secret } = workspace();
  const p = join(dir, 'site', 'p');
  writeFileSync(join(p, '1111111.jpg'), 'a picture');
  symlinkSync(secret, join(p, '2222222.jpg'));
  symlinkSync(secret, join(p, '3333333.jpg'));
  symlinkSync(join(p, '1111111.jpg'), join(p, '4444444.jpg'));
  symlinkSync(join(p, 'nowhere'), join(p, 'notes.txt'));
  assert.deepEqual(readPictures(p), { pictures: ['1111111.jpg'], notServable: [], links: ['2222222.jpg', '3333333.jpg', '4444444.jpg', 'notes.txt'] });
  const read: string[] = [];
  const plan = planPublish(p, (prefix) => new Map(prefix === MEDIA_PREFIX ? [['2222222.jpg', 'x'], ['5555555.jpg', 'x']] : []), new Set(), (file) => (read.push(file), 'x'));
  assert.deepEqual([plan.added, plan.changed, plan.stale, read], [['1111111.jpg'], [], ['5555555.jpg'], []]);
  const all = { dryRun: false, deleteStale: true, pruneOldRecord: true };
  assert.deepEqual(actionsOf(plan, all), { upload: ['1111111.jpg'], remove: ['media/5555555.jpg'] });
  assert.ok(describePlan(plan, all).includes('  4 links are not followed or uploaded (a link can lead out of the workspace): put the file itself there'));
});

test('a folder is the workspace\'s own, by its real path, or none', () => {
  const { dir, secrets } = workspace();
  const itself = folderIn(dir, 'archive');
  assert.ok(itself?.endsWith(join('ws', 'archive')));
  symlinkSync(secrets, join(dir, 'research', 'cousins'));
  mkdirSync(join(dir, 'research', 'linden-voss'));
  symlinkSync(secrets, join(dir, 'research', 'linden-voss', 'cache'));
  symlinkSync(join(dir, 'archive'), join(dir, 'again'));
  for (const parts of [['research', 'cousins'], ['research', 'linden-voss', 'cache'], ['again'], ['..'], ['..', 'secrets'], ['nothing-there']]) assert.equal(folderIn(dir, ...parts), null, parts.join('/'));
  assert.ok(folderIn(dir, 'research', 'rowan-thorne', 'cache'));
  // the whole workspace may be reached through a link: which one to publish is the operator's choice
  const by = join(dir, '..', 'by-link');
  symlinkSync(dir, by);
  assert.equal(folderIn(by, 'archive'), itself);
  assert.deepEqual([isPlain(join(dir, 'again'), 'folder'), isPlain(dir, 'folder'), isPlain(join(dir, 'none'), 'file')], [false, true, false]);
});

test('the links of the archive are found wherever they are, not followed, and kept out of the sync by name', () => {
  const { dir, secret, secrets } = workspace();
  const archive = join(dir, 'archive');
  writeFileSync(join(archive, 'sources', '0001-a.txt'), 'a page');
  symlinkSync(secret, join(archive, 'sources', '0002-b.txt'));
  symlinkSync(secrets, join(archive, 'sources', 'more'));
  symlinkSync(archive, join(archive, 'round'));
  symlinkSync(secret, join(archive, 'odd [1]*.txt'));
  const links = linksUnder(archive);
  assert.deepEqual(links, ['odd [1]*.txt', 'round', 'sources/0002-b.txt', 'sources/more']);
  assert.deepEqual(withoutLinks(links), ['--no-follow-symlinks', '--exclude', 'odd [[]1][*].txt', '--exclude', 'odd [[]1][*].txt/*', '--exclude', 'round', '--exclude', 'round/*', '--exclude', 'sources/0002-b.txt', '--exclude', 'sources/0002-b.txt/*', '--exclude', 'sources/more', '--exclude', 'sources/more/*']);
  assert.deepEqual(withoutLinks([]), ['--no-follow-symlinks']);
  assert.deepEqual(linkLines([]), []);
  assert.equal(linkLines(['round'])[0], '1 link is not followed or uploaded (a link can lead out of the workspace): put the file itself there');
});

test('both syncs of the archive leave links alone', async () => {
  const { readFileSync } = await import('node:fs');
  const script = readFileSync(join(import.meta.dirname, '..', 'sync-archive.ts'), 'utf8');
  const syncs = script.split('\n').filter((l) => l.includes("['s3', 'sync'"));
  assert.equal(syncs.length, 2);
  for (const l of syncs) assert.match(l, /\.\.\.withoutLinks\(/);
});
