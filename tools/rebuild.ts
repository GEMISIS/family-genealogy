/* Full rebuild of a workspace: merge research -> photos -> merge again (to attach photos) -> per-branch image
   lists -> assemble the static site.
     usage: npx tsx tools/rebuild.ts [workspace]     (default: FH_WORKSPACE, else ./family-history when it exists, else ./sample)
   Each step is another tool of this folder, started with the same Node and the same way of reading TypeScript
   as this one (tools/lib/run.ts). A step that fails stops the chain, and this exits as that step did. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { toolCommand } from './lib/run.ts';
import { workspaceDir } from './lib/workspace.ts';

const HERE = import.meta.dirname;
const isDir = (f: string): boolean => fs.existsSync(f) && fs.statSync(f).isDirectory();
const isFile = (f: string): boolean => fs.existsSync(f) && fs.statSync(f).isFile();

const WS = process.argv[2] ? path.resolve(process.argv[2]) : workspaceDir([]);
if (!isDir(WS)) { console.error(`rebuild: ${WS}: no such folder`); process.exit(1); }
const env = { ...process.env, FH_WORKSPACE: WS };

/* runs one tool; what it prints is shown unless `quiet` (then it is given back), its errors always are; a failure
   ends the rebuild */
function run(tool: string, quiet = false): string {
  const r = spawnSync(...toolCommand(path.join(HERE, tool)), { env, encoding: 'utf8', stdio: ['inherit', quiet ? 'pipe' : 'inherit', 'inherit'] });
  if (r.error) { console.error(`rebuild: ${tool} could not be started: ${r.error.message}`); process.exit(1); }
  if (r.status !== 0) process.exit(r.status ?? 1);
  return r.stdout ?? '';
}
/* the last n lines of a file, as `tail` prints them */
function tail(file: string, n: number): void {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  process.stdout.write(lines.slice(-n).map(l => l + '\n').join(''));
}

/* what the first build says of source numbers is shown, and kept in the report: the second finds them recorded in
   research/_source-numbers.json and says nothing */
const numbers = run('build.ts', true).split('\n').filter(l => l.startsWith('source numbers:')).map(l => l + '\n').join('');
process.stdout.write(numbers);
/* A workspace with original photographs runs the photo step; one that carries ready-made images (photos/p) skips it. */
if (isDir(path.join(WS, 'photos/original'))) {
  const LOG = path.join(os.tmpdir(), 'fh-photos.log');
  const fd = fs.openSync(LOG, 'w');
  const r = spawnSync(...toolCommand(path.join(HERE, 'photos.ts')), { env, stdio: ['inherit', fd, fd] });
  fs.closeSync(fd);
  if (r.error || r.status !== 0) { tail(LOG, 5); console.log('photos.ts FAILED'); process.exit(1); }
  tail(LOG, 4);
}
run('build.ts');
fs.appendFileSync(path.join(WS, 'research/_merge-report.txt'), numbers);
if (isFile(path.join(WS, 'photos/manifest.json')) && isDir(path.join(WS, 'stories'))) run('medialists.ts');
/* Copy the browser app (web/) into <workspace>/site in static mode, with the title from meta.json. */
run('assemble-site.ts');
