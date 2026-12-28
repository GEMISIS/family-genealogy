/**
 * Loads a built research workspace into the database: `<workspace>/site/data/*.json` and
 * `<workspace>/api-data/copies.json`. Idempotent: a record the workspace has not changed is not
 * touched (so running it twice changes nothing, and what was edited on the site stays), a changed
 * one is updated in place and logged as an import. Rows go in in batches well under Aurora DSQL's
 * limit of 3,000 rows a transaction. The workspace is only read.
 *
 *   npx tsx scripts/import-workspace.ts [--workspace <dir>] [--dry-run] [--checksums]
 *   npx tsx scripts/import-workspace.ts --local <dir>     into a local PGlite database (no AWS)
 *
 * Optional: only for a family that keeps its research in files. A site that starts empty never runs this.
 *
 * The workspace is --workspace, else FH_WORKSPACE, else ./family-history. (The invented family in
 * ./sample is imported only when named: `--workspace sample`.) --checksums also records the size
 * and SHA-256 of each saved source copy found in <workspace>/archive. Pictures and saved copies
 * themselves are files in S3: publish-data and sync-archive upload them.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { importWorkspace, readWorkspace } from '../services/api/src/db/importer';
import { REPO_ROOT, connect, loadPlaceResolver, parseFlags, run } from './db-lib';
import { nothingToLoad } from './lib/next';
import { within } from '../tools/lib/inside';

run(async () => {
  const { flags } = parseFlags(process.argv.slice(2));
  const named = typeof flags.workspace === 'string' ? flags.workspace : process.env.FH_WORKSPACE;
  const workspace = resolve(named ?? join(REPO_ROOT, 'family-history'));
  if (named === undefined && !existsSync(workspace)) {
    for (const line of nothingToLoad('record')) console.log(line);
    return 0;
  }
  if (!existsSync(join(workspace, 'site', 'data', 'people.json'))) {
    console.error(`error: no built data in ${workspace}. Build it first (npx tsx tools/build.ts --workspace ${workspace}), or name another with --workspace.`);
    return 1;
  }
  const ws = readWorkspace(workspace);
  const { db, where } = connect(flags);
  console.log(`importing ${workspace}\n     into ${where}${flags['dry-run'] ? ' (dry run: nothing is written)' : ''}`);
  const archive = join(workspace, 'archive');
  const fileFacts =
    flags.checksums === true
      ? (key: string) => {
          const file = within(archive, key);
          if (file === null || !existsSync(file)) return null;
          return { bytes: statSync(file).size, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') };
        }
      : undefined;
  try {
    const started = Date.now();
    const report = await importWorkspace(db, ws, { nowMs: Date.now(), dryRun: flags['dry-run'] === true, resolve: await loadPlaceResolver(), fileFacts });
    const line = (what: string, t: { created: number; updated: number; unchanged?: number; removed?: number; moved?: number; total: number }) =>
      console.log(`  ${what.padEnd(10)} ${String(t.total).padStart(6)}   new ${t.created}, changed ${t.updated}${t.unchanged !== undefined ? `, unchanged ${t.unchanged}` : ''}${t.removed ? `, removed ${t.removed}` : ''}${t.moved ? `, at a new address ${t.moved}` : ''}`);
    line('people', report.people);
    line('sources', report.sources);
    line('pictures', report.media);
    line('chapters', report.stories);
    line('service', report.service);
    line('to visit', report.visit);
    line('journeys', report.journeys);
    for (const [name, t] of Object.entries(report.structured.sections)) line(name.slice(0, 10), t);
    if (report.structured.battles.links) console.log(`  battles    ${String(report.structured.battles.links).padStart(6)}   links; the family's own: ${report.structured.battles.ownBattles} battle(s), ${report.structured.battles.ownConflicts} conflict(s), ${report.structured.battles.ownSides} side(s)`);
    line('notebooks', report.documents);
    for (const [table, n] of Object.entries(report.tables)) console.log(`    ${table.padEnd(18)} +${n.insert} ~${n.update} -${n.delete}`);
    // counts only: what the workspace says about people is not printed
    if (report.skipped.length) console.log(`  ${report.skipped.length} reference(s) to things the workspace does not have were left out`);
    // (which entries: their places in the structured file, for whoever keeps it)
    for (const [section, list] of Object.entries(report.structured.held)) console.log(`  ${section}: ${list.length} held back, for each may be a record that was removed for good on the site, in other words (${list.length === 1 ? 'entry' : 'entries'} ${list.map((x) => x.entry).join(', ')} of the section). An administrator is told; what belongs in the record is added on the person's page.`);
    if (report.duplicateMedia) console.log(`  warning: ${report.duplicateMedia} picture record(s) share an id with another and were stored as <id>--<n>; the build should make picture ids unique (tools/photos.ts)`);
    if (report.placesTidied) console.log(`  ${report.placesTidied} place name(s) put right (no space before a comma, initials with their full stop)`);
    if (report.namePartsFilled) console.log(`  ${report.namePartsFilled} person(s) had their name parts (given names, surname, suffix, nickname) filled`);
    if (report.narrativesFilled) console.log(`  ${report.narrativesFilled} person(s) had their life story filled in as one document`);
    if (report.storiesFilled) console.log(`  ${report.storiesFilled} story(ies) had their text filled in as one document`);
    const kept = report.siteKept;
    if (kept.chapters) console.log(`  ${kept.chapters} story(ies) kept as changed on the site; what the research now says waits beside each`);
    if (kept.fields || kept.links || kept.partnerships || kept.citations || kept.alternates) {
      console.log(`  kept as changed on the site: ${kept.fields} field(s) of ${kept.people} person(s), ${kept.links} parent link(s), ${kept.partnerships} partnership(s), ${kept.citations} citation(s)`);
      if (kept.alternates) console.log(`  ${kept.alternates} rival value(s) recorded where the research now says something else than the site`);
    }
    if (report.notInWorkspace.length) console.log(`  ${report.notInWorkspace.length} people are in the database and not in this workspace (left alone)`);
    console.log(report.applied ? `done: ${report.applied.rows} rows in ${report.applied.transactions} transactions, ${((Date.now() - started) / 1000).toFixed(1)} s` : flags['dry-run'] ? 'dry run: nothing written' : 'nothing to do: the database already has this workspace');
    return 0;
  } finally {
    await db.close();
  }
});
