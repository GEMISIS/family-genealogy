/**
 * For a site whose record was IMPORTED from research files, where the owner is in the tree already. (On a site that starts
 * empty there is nobody to make an invite for: npx tsx scripts/create-account.ts <email> --admin, which works for both.)
 *
 * The first administrator, without anyone's email address in the deployed stack: makes ONE invite
 * for a chosen person in the tree and prints the registration link. The owner opens the link,
 * registers, enters the emailed code, sets up two-factor sign-in, and then runs
 * `npx tsx scripts/make-admin.ts <their email>` to join the `admins` group.
 *
 *   npx tsx scripts/db-bootstrap-admin.ts --person <person id> [--expires-days 3]
 *   npx tsx scripts/db-bootstrap-admin.ts --find "<name>"        look a person id up first
 *
 * The invite is like any other: for one named person, single use, expiring (3 days here unless
 * said otherwise; never more than 30). It is refused while the database already has an
 * administrator: from then on invites are made on the site. Only the hash of the code is stored;
 * the link is printed once.
 *
 * (The other way to make the first admin is in the Cognito console or with
 * scripts/create-account.ts: docs/deploy.md describes both.)
 */
import { INVITE_MAX_DAYS, createInvite } from '../services/api/src/core/invites';
import { connect, parseFlags, run } from './db-lib';

run(async () => {
  const { flags } = parseFlags(process.argv.slice(2));
  const { db, where, config } = connect(flags);
  try {
    if (!(await db.query('SELECT 1 FROM fh.person LIMIT 1')).length) {
      throw new Error("there is nobody in the record yet, so nobody to make an invite for. Make yourself an administrator with\n    npx tsx scripts/create-account.ts you@example.org --admin\nand sign in: the site asks you to add yourself as the first person.");
    }
    if (typeof flags.find === 'string') {
      const rows = await db.query<{ id: string; display_name: string; years_text: string | null }>('SELECT id, display_name, years_text FROM fh.person WHERE lower(display_name) LIKE $1 AND is_living AND NOT is_minor AND hidden_at IS NULL ORDER BY display_name LIMIT 20', [`%${flags.find.toLowerCase()}%`]);
      for (const r of rows) console.log(`${r.id.padEnd(40)} ${r.display_name}${r.years_text ? ` (${r.years_text})` : ''}`);
      if (!rows.length) console.log('nobody living by that name');
      return 0;
    }
    const personId = typeof flags.person === 'string' ? flags.person : '';
    const days = flags['expires-days'] === undefined ? 3 : Number(flags['expires-days']);
    if (!personId || !Number.isInteger(days) || days < 1 || days > INVITE_MAX_DAYS) {
      console.error(`usage: npx tsx scripts/db-bootstrap-admin.ts --person <person id> [--expires-days 1..${INVITE_MAX_DAYS}]   (or --find "<name>")`);
      return 2;
    }
    const person = (await db.query<{ display_name: string; is_living: boolean; is_minor: boolean; death_date: string | null }>('SELECT display_name, is_living, is_minor, death_date FROM fh.person WHERE id = $1 AND hidden_at IS NULL', [personId]))[0];
    if (!person) throw new Error(`nobody with the id "${personId}" is in the database (--find "<name>" looks an id up)`);
    if (person.death_date !== null || person.is_minor) throw new Error('an account belongs to someone living who is not a child');
    if ((await db.query("SELECT 1 FROM fh.account WHERE role = 'admin' AND status = 'active'")).length) throw new Error('there is an administrator already: invites are made on the site (Admin → Invites)');
    if ((await db.query('SELECT 1 FROM fh.account WHERE person_id = $1', [personId])).length) throw new Error('that person already has an account');
    const invite = await createInvite(db, { personId, expiresDays: days, label: 'First administrator' }, 'script:bootstrap', Date.now());
    const origin = config ? `https://${config.domainName}` : 'http://localhost:8787';
    console.log(`invite made in ${where}`);
    console.log(`  for      ${person.display_name}`);
    console.log(`  expires  in ${days} day${days === 1 ? '' : 's'}; works once`);
    console.log(`  link     ${origin}/#register-${invite.code}`);
    console.log('Open the link, register, enter the emailed code, and finish the second step of signing in.');
    console.log('Then make that account an administrator:  npx tsx scripts/make-admin.ts <the email you registered with>');
    return 0;
  } finally {
    await db.close();
  }
});
