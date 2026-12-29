/**
 * Puts right, once, what the files of a research workspace say of the state of Washington: "Washington State" becomes
 * "Washington" in the texts of its *.json and *.md files, except where it begins a proper name ("Washington State
 * Archives"). The rule is the one of scripts/say-washington.ts for the database, so that both say the same afterwards.
 *
 *   npx tsx scripts/say-washington-files.ts <folder>             counts what would change, changes nothing
 *   npx tsx scripts/say-washington-files.ts <folder> --apply     changes it
 *
 * Only the words that go are taken out: the spacing of a JSON file and the order of its fields stay. Left alone are
 * texts copied from a source (`quote`, `transcription`), web addresses and file names, and the folders and files that
 * `npm run rebuild` makes anew (site/, api-data/, research/_raw-photos.json, research/<branch>/lead-targets.json), saved
 * pages (archive/), .git and node_modules. The ledger of source numbers (research/_source-numbers.json) is put
 * right with the rest: it knows a source by its title, and with another title the source would get a new number.
 *
 * It prints counts and never a name or a text. Afterwards: `npm run rebuild -- <folder>`.
 */
import { readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { run } from './lib/run.ts';
import type { Tally } from './lib/say-washington.ts';
import { addTally, noTally, sayInJsonText, sayRefusal, sayWashington } from './lib/say-washington.ts';

const USAGE = `usage:
  npx tsx scripts/say-washington-files.ts <folder> [--dry-run]   count, and change nothing
  npx tsx scripts/say-washington-files.ts <folder> --apply       change the files`;

/** Folders that are never looked into, wherever they are; and those that are the workspace's own output or its saved pages. */
const NEVER = new Set(['.git', 'node_modules']);
const MADE = new Set(['site', 'api-data', 'archive']);
const MADE_FILE = /^research\/(?:_raw-photos\.json|[^/]+\/lead-targets\.json)$/;

function* filesUnder(root: string, dir = root): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(dir, e.name), inside = relative(root, path).split(sep).join('/');
    // (a link is not followed: what it points at may be outside the folder)
    if (e.isDirectory()) { if (!NEVER.has(e.name) && !MADE.has(inside)) yield* filesUnder(root, path); }
    else if (e.isFile() && /\.(json|md)$/i.test(e.name) && !MADE_FILE.test(inside)) yield path;
  }
}

interface Kind extends Tally { files: number; changed: number; unread: number }

run(async () => {
  const argv = process.argv.slice(2);
  const folder = argv.find((a) => !a.startsWith('-')), no = sayRefusal(argv, 'folder');
  if (no || folder === undefined) {
    console.error(`${no ?? 'name one folder'}\nNothing was done.\n${USAGE}`);
    return 2;
  }
  const root = resolve(folder), apply = argv.includes('--apply');
  if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    console.error('no such folder\nNothing was done.');
    return 2;
  }
  const kinds: Record<'json' | 'md', Kind> = { json: { files: 0, changed: 0, unread: 0, ...noTally() }, md: { files: 0, changed: 0, unread: 0, ...noTally() } };
  for (const path of filesUnder(root)) {
    const json = /\.json$/i.test(path), kind = kinds[json ? 'json' : 'md'], bytes = readFileSync(path), was = bytes.toString('utf8');
    kind.files++;
    let said: { text: string } & Tally;
    try {
      // (a file that is not UTF-8 would not come back as it was)
      if (!Buffer.from(was, 'utf8').equals(bytes)) throw new Error('not UTF-8');
      // (a mark some editors put at the start of a file is no part of the JSON)
      const mark = json && was.startsWith('\ufeff') ? '\ufeff' : '';
      said = json ? sayInJsonText(was.slice(mark.length)) : sayWashington(was);
      said.text = mark + said.text;
    } catch {
      if (/Washington\s+[Ss]tate/.test(was)) kind.unread++;
      continue;
    }
    addTally(kind, said);
    if (said.text === was) continue;
    kind.changed++;
    if (!apply) continue;
    // whole or not at all: a run cut short leaves no half file
    const next = `${path}.washington-${process.pid}`;
    writeFileSync(next, said.text, { mode: statSync(path).mode });
    renameSync(next, path);
  }
  console.log(`${apply ? 'changed' : 'would change'}:`);
  for (const [name, k] of Object.entries(kinds)) {
    console.log(`  *.${name.padEnd(5)} ${k.changed} of ${k.files} files: "Washington State" becomes "Washington" ${k.replaced} times (${k.quoted} of them in quotation marks); it stays ${k.kept} times, as a proper name, a copied text or an address`);
    if (k.unread) console.log(`          ${k.unread} files say it and could not be read safely (not valid ${name === 'json' ? 'JSON' : 'text'}, or a field written twice): left as they are`);
  }
  if (!kinds.json.changed && !kinds.md.changed) console.log('nothing to do');
  else console.log(apply ? 'done. Build the workspace again: npm run rebuild -- <folder>' : 'nothing was changed. Run it again with --apply to change it.');
  return kinds.json.unread + kinds.md.unread ? 1 : 0;
});
