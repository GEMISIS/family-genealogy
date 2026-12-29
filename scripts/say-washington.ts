/**
 * Puts right, once, what the database says of the state of Washington from before the site wrote it "Washington"
 * (docs/spec.md, "Washington"): "Washington State" becomes "Washington" in every place and every text, except where it
 * begins a proper name ("Washington State Archives"), and the shared places get the id of the name they have now.
 *
 *   npx tsx scripts/say-washington.ts                        the deployed cluster: counts what would change, changes nothing
 *   npx tsx scripts/say-washington.ts --apply                the deployed cluster: changes it
 *   npx tsx scripts/say-washington.ts --local <dir> [--apply]   a local PGlite database in <dir> (no AWS)
 *
 * It prints counts for each column and never a text of the record. The history (change log, suggestions) stays as it was
 * written. It can be run again at any time: a run that was cut short is finished by the next one, and a run with
 * nothing left to do says so. The site shows the new text at once, without a deploy.
 *
 * A research workspace says the same after scripts/say-washington-files.ts and a rebuild. Run this one before the
 * workspace is imported again: the import knows some sources by their titles.
 */
import { connect, parseFlags, run } from './db-lib';
import { sayRefusal } from './lib/say-washington.ts';
import { LEFT_COLUMNS, LEFT_TABLES, columnLines, sayWashingtonInDb } from './lib/say-washington-db';

const USAGE = `usage:
  npx tsx scripts/say-washington.ts [--dry-run]            the deployed cluster: count, and change nothing
  npx tsx scripts/say-washington.ts --apply                the deployed cluster: change it
  npx tsx scripts/say-washington.ts --local <dir> [--apply]   a local PGlite database in <dir> (no AWS)`;

run(async () => {
  const argv = process.argv.slice(2), no = sayRefusal(argv, 'database');
  if (no) {
    console.error(`${no}\nNothing was done.\n${USAGE}`);
    return 2;
  }
  const apply = argv.includes('--apply');
  const { db, where } = connect(parseFlags(argv.filter((a) => a !== '--apply' && a !== '--dry-run')).flags);
  console.log(`${apply ? 'changing' : 'looking at'} ${where}`);
  try {
    if (!apply) {
      console.log('\ncolumns this script changes, where they say "Washington State":');
      for (const line of columnLines()) console.log(`  ${line}`);
      console.log('tables it leaves alone:');
      for (const [table, why] of Object.entries(LEFT_TABLES)) console.log(`  ${table}: ${why}`);
      console.log('columns of the other tables that it leaves alone (besides ids, dates and marks):');
      for (const [column, why] of Object.entries(LEFT_COLUMNS)) if (!/^(a|an) (mark|code|date|country)$|numbers/.test(why)) console.log(`  ${column}: ${why}`);
    }
    const r = await sayWashingtonInDb(db, { apply, nowMs: Date.now() });
    const would = apply ? '' : ' would be';
    console.log(`\n${apply ? 'changed' : 'would change'} (rows; times "Washington State" becomes "Washington"; of those in quotation marks; times it stays, as a proper name or an address):`);
    if (!r.columns.length) console.log('  no text');
    for (const c of r.columns) console.log(`  ${c.column.padEnd(34)} ${String(c.rows).padStart(5)} ${String(c.replaced).padStart(5)} ${String(c.quoted).padStart(5)} ${String(c.kept).padStart(5)}`);
    const p = r.places;
    console.log(`shared places: ${p.moved}${would} moved to the id of their new name, ${p.merged} of them onto a row that is there already; ${p.renamed}${would} renamed under the id they have; ${p.pointers} rows point at the moved ones${apply ? ' and were moved with them' : ''}`);
    if (p.disagree) console.log(`  ${p.disagree} of the merged ones say something else than the row that stays (coordinates or kind): what the row that stays says is kept`);
    if (r.capitals) console.log(`  ${r.capitals} of them ${r.capitals === 1 ? 'is' : 'are'} the capital, recorded as "Washington" alone: written "Washington, D.C."`);
    if (p.held) console.log(`  ${p.held} left as they are: a place in another state or country has the name already. Correct that one on the site, then run this again.`);
    if (r.nothing) console.log('nothing to do: the database says "Washington" everywhere it should');
    else if (apply) console.log(`done, in ${r.transactions} transaction(s)`);
    else console.log('nothing was changed. Run it again with --apply to change it.');
    return 0;
  } finally {
    await db.close();
  }
});
