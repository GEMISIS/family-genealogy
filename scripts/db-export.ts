/**
 * Runs an export of every table by hand.
 *
 *   npx tsx scripts/db-export.ts                 invokes the deployed export function now: it writes
 *                                                s3://<data bucket>/exports/<date>/<table>.ndjson
 *                                                (the same thing the nightly schedule does)
 *   npx tsx scripts/db-export.ts --to <dir>      reads the tables from here (as `admin`) and writes
 *                                                <dir>/<date>/<table>.ndjson on this machine
 *   npx tsx scripts/db-export.ts --local <dbdir> --to <dir>   the same, from a local PGlite database
 *
 * The export holds the whole record, private as it is: a local export belongs in a private folder,
 * never in the repository.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { exportAll } from '../services/api/src/db/export';
import { connect, parseFlags, run } from './db-lib';
import { aws, need, setup } from './lib/common.ts';

run(async () => {
  const { flags } = parseFlags(process.argv.slice(2));
  // a mistyped flag must never fall through to "invoke the deployed function"
  const unknown = Object.keys(flags).filter((f) => f !== 'to' && f !== 'local');
  if (unknown.length) throw new Error(`unknown option --${unknown[0]}; the options are --to <dir> and --local <dbdir>`);
  if (flags.local !== undefined && typeof flags.to !== 'string') throw new Error('--local <dbdir> needs --to <dir>: a local database is exported to a folder on this machine');
  if (typeof flags.to !== 'string') {
    const { config, outputs } = setup();
    const fn = need(outputs, 'ExportFunctionName');
    console.log(`invoking ${fn}…`);
    const out = aws(config, ['lambda', 'invoke', '--function-name', fn, '--cli-binary-format', 'raw-in-base64-out', '--payload', '{}', '/dev/stdout'], { text: true });
    // the function answers with the prefix it wrote and the row count of each table
    console.log(out.trim());
    return 0;
  }
  const to = resolve(flags.to);
  const { db, where } = connect(flags);
  console.log(`exporting ${where}\n       to ${to}`);
  try {
    const started = new Date();
    const result = await exportAll(
      db,
      async (key, body) => {
        const file = join(to, key);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, body);
      },
      { prefix: '', date: started.toISOString().slice(0, 10), startedAt: started.toISOString() },
    );
    for (const [table, rows] of Object.entries(result.tables)) console.log(`  ${table.padEnd(18)} ${rows}`);
    console.log(`done: ${(result.bytes / 1024).toFixed(0)} kB under ${join(to, result.prefix)}`);
    return 0;
  } finally {
    await db.close();
  }
});
