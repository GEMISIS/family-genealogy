/* npx tsx --test tools/*.test.ts   (the names a picture's file may have: tools/build.ts and
   services/api/src/core/media-name.ts)

   A workspace may bring its pictures ready-made, in photos/p beside a photos/manifest.json written by hand. A name
   the site cannot serve was left behind without a word, and the picture was on no page. The build now takes every
   name the site serves and refuses any other, naming the file. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { toolCommand } from './lib/run.ts';
import { LEDGER_FILE } from './ledger.ts';
import { MEDIA_NAME_RE } from '../services/api/src/core/media-name.ts';

const REPO = path.join(import.meta.dirname, '..');
interface Picture { id: string; file: string; avatar?: string; avatarFor?: string; people: string[] }

/** Builds a copy of the sample, its pictures changed by `change`; the caller removes `dir`. */
function build(change: (dir: string, pictures: Picture[]) => void): { dir: string; status: number | null; printed: string; errors: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-names-'));
  fs.cpSync(path.join(REPO, 'sample'), dir, { recursive: true });
  /* what a build of the sample here left behind is not part of the case */
  for (const left of [LEDGER_FILE, 'site/p', 'site/data']) fs.rmSync(path.join(dir, left), { recursive: true, force: true });
  const manifest = path.join(dir, 'photos/manifest.json');
  const pictures = JSON.parse(fs.readFileSync(manifest, 'utf8')) as Picture[];
  change(dir, pictures);
  fs.writeFileSync(manifest, JSON.stringify(pictures, null, 1));
  const env = { ...process.env };
  for (const k of ['FH_WORKSPACE', 'FH_CONFIG', 'FH_WALLS']) delete env[k];
  const r = spawnSync(...toolCommand(path.join(import.meta.dirname, 'build.ts'), ['--workspace', dir]), { env, encoding: 'utf8' });
  return { dir, status: r.status, printed: r.stdout, errors: r.stderr };
}
const rename = (dir: string, from: string, to: string): void => fs.renameSync(path.join(dir, 'photos/p', from), path.join(dir, 'photos/p', to));
const remove = (dir: string): void => fs.rmSync(dir, { recursive: true, force: true });

test('file names with hyphens and underscores: every picture is copied and stays in the record', () => {
  const names: string[] = [];
  const { dir, status, errors } = build((d, pictures) => {
    pictures.forEach((m, i) => {
      for (const key of ['file', 'avatar'] as const) {
        const was = m[key];
        if (!was) continue;
        const name = `abel-rowan_${key}-${i + 1}.jpg`;
        rename(d, was.slice(2), name);
        m[key] = 'p/' + name;
        names.push(name);
      }
    });
  });
  try {
    assert.equal(status, 0, errors);
    assert.equal(errors, '');
    assert.ok(names.length >= 3 && names.every((n) => MEDIA_NAME_RE.test(n)));
    assert.deepEqual(fs.readdirSync(path.join(dir, 'site/p')).sort(), [...names].sort());
    const built = JSON.parse(fs.readFileSync(path.join(dir, 'site/data/media.json'), 'utf8')) as Picture[];
    assert.deepEqual(built.flatMap((m) => [m.file, m.avatar].filter(Boolean)).sort(), names.map((n) => 'p/' + n).sort());
  } finally { remove(dir); }
});

test('a file in photos/p the site cannot serve: nothing is built, and each is named with what is allowed', () => {
  const { dir, status, errors } = build((d) => {
    for (const bad of ['Mill.JPG', 'mill house.jpg', 'mill.png', 'mill.1915.jpg', '-mill.jpg']) fs.writeFileSync(path.join(d, 'photos/p', bad), 'x');
    /* what an operating system leaves in a folder is passed over */
    fs.writeFileSync(path.join(d, 'photos/p/.DS_Store'), 'x');
    fs.writeFileSync(path.join(d, 'photos/p/Thumbs.db'), 'x');
    fs.symlinkSync(path.join(d, 'photos/manifest.json'), path.join(d, 'photos/p/linked.jpg'));
  });
  try {
    assert.equal(status, 1);
    assert.match(errors, /nothing was built/);
    for (const bad of ['Mill.JPG', 'mill house.jpg', 'mill.png', 'mill.1915.jpg', '-mill.jpg']) assert.ok(errors.includes(`photos/p/${bad}: not a file name the site can use (a name is lower-case letters, digits, "-" and "_"`), bad);
    assert.match(errors, /photos\/p\/linked\.jpg: not a plain file/);
    assert.doesNotMatch(errors, /DS_Store|Thumbs\.db/);
    assert.ok(!fs.existsSync(path.join(dir, 'site/data/media.json')) && !fs.existsSync(path.join(dir, 'site/p')));
  } finally { remove(dir); }
});

test('a picture the manifest names in a way the site cannot use is refused, not left out', () => {
  const { dir, status, errors } = build((_, pictures) => {
    pictures[0].file = 'p/Abel Rowan.jpg';
    pictures[1].avatar = 'jonas.jpg';
    pictures.push({ id: 'nameless', people: [] } as unknown as Picture);
  });
  try {
    assert.equal(status, 1);
    assert.match(errors, /photos\/manifest\.json: the file of picture 1: "p\/Abel Rowan\.jpg" is not a picture file the site can use/);
    assert.match(errors, /photos\/manifest\.json: the portrait of picture 2: "jonas\.jpg" is not/);
    assert.match(errors, new RegExp(`the file of picture ${3}: nothing is not`));
    assert.ok(!fs.existsSync(path.join(dir, 'site/data/media.json')));
  } finally { remove(dir); }
});

test('a picture that is named but not there is said aloud', () => {
  const { dir, status, errors } = build((_, pictures) => { pictures[0].file = 'p/not-there.jpg'; });
  try {
    assert.equal(status, 0);
    assert.match(errors, /photos\/manifest\.json: p\/not-there\.jpg is not in photos\/p: that picture will not show/);
  } finally { remove(dir); }
});
