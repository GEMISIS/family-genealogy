/* npx tsx --test tools/*.test.ts

   No tool, script or server source runs text as code. The tools read files other people made (saved web
   pages, research files) with the operator's AWS sign-in within reach, and Node's `vm` is no sandbox: what
   a page's script can reach there is the whole process. An importer reads data with a parser, or not at all. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO = path.join(import.meta.dirname, '..');
const RUNS_TEXT = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:node:)?vm['"]|\bnew Function\s*\(|(?<![.\w])eval\s*\(/;

const sources = (dir: string): string[] =>
  fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((e) => {
    const at = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' || e.name === 'cdk.out' ? [] : sources(at);
    return /\.tsx?$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [at] : [];
  });

test('nothing that reads other people\'s files can run them as code', () => {
  const files = ['tools', 'scripts', 'services/api/src', 'web/src', 'infra/bin', 'infra/lib'].filter((d) => fs.existsSync(path.join(REPO, d))).flatMap(sources);
  assert.ok(files.length > 50, `${files.length} files looked at`);
  assert.deepEqual(files.filter((f) => RUNS_TEXT.test(fs.readFileSync(path.join(REPO, f), 'utf8'))), []);
});
