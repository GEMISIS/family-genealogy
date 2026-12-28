// scripts/publish-data.ts: what would be uploaded, skipped and deleted for a given folder of pictures
// and a given listing of the bucket (scripts/lib/pictures.ts). No AWS: the bucket is a canned listing
// handed in where the script hands in `aws s3api list-objects-v2`.
//
//   npx tsx --test scripts/*.test.ts scripts/lib/*.test.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MEDIA_NAME_RULE } from '../services/api/src/core/media-name.ts';
import {
  actionsOf, BUILT_NAME, chooseWorkspace, describePlan, MEDIA_PREFIX, nextStep, OLD_RECORD_PREFIX, planPublish, PublishRefusal, readPictures, remoteListing, SERVED_NAME,
} from './lib/pictures.ts';
import type { ListRemote, PublishChoices } from './lib/pictures.ts';

const made: string[] = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
/** A folder of files with the given contents (a name ending in `/` is a sub-folder). */
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'fh-pictures-'));
  made.push(dir);
  for (const [name, content] of Object.entries(files)) {
    if (name.endsWith('/')) mkdirSync(join(dir, name));
    else writeFileSync(join(dir, name), content);
  }
  return dir;
}
const md5 = (s: string): string => createHash('md5').update(s).digest('hex');
/** A bucket as two listings, and a record of which prefixes were asked for. */
function bucket(media: Record<string, string>, data: Record<string, string> = {}): { list: ListRemote; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    list: (prefix) => {
      asked.push(prefix);
      return new Map(Object.entries(prefix === MEDIA_PREFIX ? media : prefix === OLD_RECORD_PREFIX ? data : {}));
    },
  };
}

// names as the site gives the pictures members add: 24 hex characters, and the same with an "a" for the portrait
const MEMBER = 'ab12'.repeat(6);
const choices = (c: Partial<PublishChoices> = {}): PublishChoices => ({ dryRun: false, deleteStale: false, pruneOldRecord: false, ...c });

/** A workspace with four pictures against a bucket that has seen an earlier build, members and the old record. */
function scene(): { dir: string; list: ListRemote; asked: string[] } {
  const dir = folder({
    '1111111.jpg': 'same',
    '2222222.jpg': 'new content',
    '3333333.jpg': 'new picture',
    'a3333333.jpg': 'its portrait',
    'Scan.PNG': 'not served',
    'notes.txt': 'not a picture',
    '.DS_Store': 'ignored',
    'thumbs/': '',
  });
  const b = bucket(
    {
      '1111111.jpg': md5('same'),
      '2222222.jpg': md5('old content'),
      '4444444.jpg': md5('gone from the workspace'),
      'a4444444.jpg': md5('its portrait'),
      [`${MEMBER}.jpg`]: md5('a member added this on the site'),
      [`${MEMBER}a.jpg`]: md5('and its portrait'),
      'sub/5555555.jpg': md5('somebody put this here by hand'),
    },
    { 'people.json': 'x', 'meta.json': 'x', 'copies.json': 'x', 'readme.txt': 'x', 'old/people.json': 'x' },
  );
  return { dir, ...b };
}

test('the plan: new and changed pictures go up, unchanged ones do not, the rest is sorted into what may and may not be deleted', () => {
  const { dir, list, asked } = scene();
  const plan = planPublish(dir, list);
  assert.deepEqual(plan, {
    added: ['3333333.jpg', 'a3333333.jpg'],
    changed: ['2222222.jpg'],
    unchanged: ['1111111.jpg'],
    notServable: ['Scan.PNG', 'notes.txt'],
    links: [],
    removed: [],
    stale: ['4444444.jpg', 'a4444444.jpg'],
    siteOwn: [`${MEMBER}.jpg`, `${MEMBER}a.jpg`, 'sub/5555555.jpg'],
    oldRecord: ['copies.json', 'meta.json', 'people.json'],
    oldOther: ['old/people.json', 'readme.txt'],
  });
  assert.deepEqual(asked, ['media/', 'data/'], 'two listings and nothing else is asked of the bucket');
});

test('a plain run uploads what is new or changed and deletes nothing', () => {
  const { dir, list } = scene();
  assert.deepEqual(actionsOf(planPublish(dir, list), choices()), { upload: ['3333333.jpg', 'a3333333.jpg', '2222222.jpg'], remove: [] });
});

test('--delete removes the pictures of an earlier build and never a picture a member added', () => {
  const { dir, list } = scene();
  const { upload, remove } = actionsOf(planPublish(dir, list), choices({ deleteStale: true }));
  assert.deepEqual(upload, ['3333333.jpg', 'a3333333.jpg', '2222222.jpg']);
  assert.deepEqual(remove, ['media/4444444.jpg', 'media/a4444444.jpg']);
  assert.ok(!remove.some((k) => k.includes(MEMBER) || k.startsWith('data/') || k.includes('/sub/')));
});

test('--prune-old-record removes data/<name>.json and nothing else; without the flag the old record stays', () => {
  const { dir, list } = scene();
  const plan = planPublish(dir, list);
  assert.deepEqual(actionsOf(plan, choices({ pruneOldRecord: true })).remove, ['data/copies.json', 'data/meta.json', 'data/people.json']);
  assert.deepEqual(actionsOf(plan, choices({ deleteStale: true })).remove.filter((k) => k.startsWith('data/')), [], '--delete is about pictures only');
  assert.deepEqual(actionsOf(plan, choices({ deleteStale: true, pruneOldRecord: true })).remove, ['media/4444444.jpg', 'media/a4444444.jpg', 'data/copies.json', 'data/meta.json', 'data/people.json']);
});

test('a dry run changes nothing, whatever else was asked', () => {
  const { dir, list } = scene();
  assert.deepEqual(actionsOf(planPublish(dir, list), choices({ dryRun: true, deleteStale: true, pruneOldRecord: true })), { upload: [], remove: [] });
});

test('what the operator is shown', () => {
  const { dir, list } = scene();
  const plan = planPublish(dir, list);
  assert.deepEqual(describePlan(plan, choices()), [
    'pictures: 2 new, 1 changed, 1 unchanged',
    '  + media/3333333.jpg',
    '  + media/a3333333.jpg',
    '  ~ media/2222222.jpg',
    '  2 pictures of an earlier build are only in the bucket (kept; removed only with --delete)',
    '  ? media/4444444.jpg',
    '  ? media/a4444444.jpg',
    '  3 other objects under media/ did not come from a build (pictures members added on the site): never touched',
    `  2 files in the folder are not a picture the site serves (${MEDIA_NAME_RULE}): skipped`,
    '  ! Scan.PNG',
    '  ! notes.txt',
    'old record: 3 files under data/ from earlier deploys; nothing reads them any more (kept; list them with --prune-old-record --dry-run, delete them with --prune-old-record)',
    '  2 other objects under data/ are not a record file (<name>.json): never touched',
  ]);
  const dry = describePlan(plan, choices({ dryRun: true, deleteStale: true, pruneOldRecord: true }));
  assert.ok(dry.includes('  2 pictures of an earlier build are only in the bucket (would be deleted)'));
  assert.ok(dry.includes('  - media/4444444.jpg'));
  assert.ok(dry.includes('old record: 3 files under data/ from earlier deploys; nothing reads them any more (would be deleted)'));
  for (const name of ['copies.json', 'meta.json', 'people.json']) assert.ok(dry.includes(`  - data/${name}`), 'a dry run with --prune-old-record lists each file');
  const real = describePlan(plan, choices({ deleteStale: true, pruneOldRecord: true }));
  assert.ok(real.some((l) => l.endsWith('only in the bucket (deleting)')) && real.some((l) => l.startsWith('old record:') && l.endsWith('(deleting)')));
  // the members' pictures are counted, never named
  for (const lines of [dry, real]) assert.ok(!lines.join('\n').includes(MEMBER));
});

test('a bucket that matches the workspace: nothing to do, nothing said about the old record', () => {
  const dir = folder({ '1111111.jpg': 'same' });
  const plan = planPublish(dir, bucket({ '1111111.jpg': md5('same') }).list);
  assert.deepEqual(actionsOf(plan, choices({ deleteStale: true, pruneOldRecord: true })), { upload: [], remove: [] });
  assert.deepEqual(describePlan(plan, choices()), ['pictures: 0 new, 0 changed, 1 unchanged']);
  assert.deepEqual(describePlan(plan, choices({ pruneOldRecord: true })), ['pictures: 0 new, 0 changed, 1 unchanged', 'old record: nothing under data/ to delete']);
});

test('an empty bucket: everything is new, and no file is read to compare it', () => {
  const { dir } = scene();
  const plan = planPublish(dir, bucket({}).list, new Set(), () => assert.fail('nothing to compare with'));
  assert.deepEqual(plan.added, ['1111111.jpg', '2222222.jpg', '3333333.jpg', 'a3333333.jpg']);
  assert.deepEqual([plan.changed, plan.unchanged, plan.stale, plan.siteOwn, plan.oldRecord], [[], [], [], [], []]);
});

test('a folder that is not there has no pictures, and every built picture in the bucket then counts as stale', () => {
  const missing = join(folder({}), 'site', 'p');
  assert.deepEqual(readPictures(missing), { pictures: [], notServable: [], links: [] });
  const plan = planPublish(missing, bucket({ '1111111.jpg': 'x', [`${MEMBER}.jpg`]: 'y' }).list);
  // which is why the script refuses --delete outright when the folder has no pictures
  assert.deepEqual(plan.stale, ['1111111.jpg']);
  assert.deepEqual(plan.siteOwn, [`${MEMBER}.jpg`]);
});

test('the two kinds of picture name cannot be mistaken for each other', () => {
  for (const built of ['68f143f.jpg', 'a68f143f.jpg', '0000000.jpg']) assert.ok(BUILT_NAME.test(built) && SERVED_NAME.test(built), built);
  for (const other of [`${MEMBER}.jpg`, `${MEMBER}a.jpg`, '68f143f.png', '68F143F.jpg', 'b68f143f.jpg', '68f143f0.jpg', 'sub/68f143f.jpg', '']) assert.ok(!BUILT_NAME.test(other), other);
  assert.ok(SERVED_NAME.test(`${MEMBER}.jpg`) && SERVED_NAME.test(`${MEMBER}a.jpg`));
  for (const never of ['Scan.jpg', 'a b.jpg', 'x.jpeg', '../x.jpg', 'x.jpg/', '.jpg']) assert.ok(!SERVED_NAME.test(never), never);
});

test('the listing the AWS CLI prints becomes names and ETags', () => {
  const answer = { Contents: [{ Key: 'media/', ETag: '"d41d8"' }, { Key: 'media/1111111.jpg', ETag: '"abc"', Size: 3 }, { Key: 'media/sub/x.jpg', ETag: '"def-2"' }, { Key: 'elsewhere/y.jpg', ETag: '"zzz"' }, { Key: 'media/noetag.jpg' }, null, 7] };
  assert.deepEqual([...remoteListing(answer, 'media/')], [['1111111.jpg', 'abc'], ['sub/x.jpg', 'def-2'], ['noetag.jpg', '']]);
  // a prefix with nothing under it: the CLI prints nothing, or an object without Contents
  for (const empty of [{}, { RequestCharged: null }, null, undefined, 'text', { Contents: 'no' }]) assert.equal(remoteListing(empty, 'media/').size, 0);
});

test('the sample family is published only when it is named', () => {
  assert.throws(() => chooseWorkspace(undefined, '/repo/sample', '/repo/sample'), (e: unknown) => e instanceof PublishRefusal && /not published by accident/.test(e.message));
  assert.equal(chooseWorkspace(undefined, '/repo/family-history', '/repo/sample'), '/repo/family-history');
  assert.equal(chooseWorkspace('/repo/sample', '/repo/family-history', '/repo/sample'), '/repo/sample', 'named: on purpose');
  assert.equal(chooseWorkspace('/somewhere/else', '/repo/sample', '/repo/sample'), '/somewhere/else');
});

test('the next step names the import, with the arguments it takes', () => {
  assert.deepEqual(nextStep('/repo/family-history', '/repo/family-history').slice(1), [
    '  npx tsx scripts/import-workspace.ts --dry-run     # what would change',
    '  npx tsx scripts/import-workspace.ts               # write it',
  ]);
  const other = nextStep('/repo/sample', '/repo/family-history');
  assert.match(other[0]!, /goes into the database, not into S3/);
  assert.equal(other[2], '  npx tsx scripts/import-workspace.ts --workspace /repo/sample               # write it');
  assert.match(nextStep("/Users/someone/My Family's tree", '/repo/family-history')[1]!, /--workspace '\/Users\/someone\/My Family'\\''s tree' --dry-run/);
});
