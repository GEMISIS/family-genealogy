/**
 * `npm run serve -- --config <file>`: runs a family's site on this machine, for real (docs/self-hosting.md). Everything it keeps is in
 * its data folder and is there again at the next start. (`npm run dev` is the developers' server: the invented family, in memory.)
 *
 * SIGTERM or Ctrl-C ends it cleanly: what is being served is finished, and the databases are closed.
 */
import { isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ConfigError, readConfig } from './config';
import { lineLog, openSite } from './site';

const REPO = resolve(import.meta.dirname, '../../../..');
const WHERE = 'docs/self-hosting.md';

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { config: { type: 'string' }, web: { type: 'string' } } });
  if (!values.config) throw new Error(`Say which site: npm run serve -- --config <data folder>/site.conf (${WHERE} begins from nothing)`);
  // (npm runs this inside services/api: a relative path is meant from where the command was typed)
  const config = readConfig(resolve(process.env.INIT_CWD ?? process.cwd(), values.config));
  const inside = relative(REPO, config.dataFolder);
  if (!inside.startsWith('..') && !isAbsolute(inside)) throw new Error(`The data folder is inside the program's own (${config.dataFolder}). Its files could be served to anybody, or go into git: put it somewhere else.`);
  for (const w of config.warnings) console.error(`\n!!! ${w}\n`);
  if (process.getuid?.() === 0) console.error('\n!!! This is running as root. Give the site a user of its own: a fault in it would then be a fault in one folder.\n');
  const site = await openSite(config, { web: values.web ? resolve(process.env.INIT_CWD ?? process.cwd(), values.web) : join(REPO, 'web') });
  for (const n of site.notes) console.log(n);
  if (site.migrated.length) console.log(`database: ${site.migrated.length} migration${site.migrated.length === 1 ? '' : 's'} applied`);

  const stop = (signal: string): void => {
    lineLog('stopping', { signal });
    site.close().then(() => {
      lineLog('stopped');
      process.exit(0);
    }, () => process.exit(1));
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  // what nobody caught is a fault of the program: its name is written down, and whatever runs the site starts it again
  for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
    process.on(event, (e: unknown) => {
      lineLog('fatal', { name: e instanceof Error ? e.name : 'unknown' });
      setTimeout(() => process.exit(1), 10_000).unref();
      void site.close().finally(() => process.exit(1));
    });
  }

  await new Promise<void>((go, no) => {
    site.server.once('error', no);
    site.server.listen(config.port, config.host, () => go());
  }).catch(async (e: NodeJS.ErrnoException) => {
    await site.close();
    throw new Error(e.code === 'EADDRINUSE' ? `Port ${config.port} is taken by another program: choose another LISTEN_PORT.` : `Cannot listen on ${config.host}:${config.port} (${e.code ?? 'unknown'}).`);
  });
  console.log(
    [
      '',
      `${config.title}: ${config.origin}`,
      `  listening on  ${config.host}:${config.port}${config.proxy ? `, for the proxy at ${config.proxy.from.join(', ')} only` : ''}`,
      `  data folder   ${config.dataFolder}`,
      `  database      ${config.databaseUrl ? 'the PostgreSQL server in DATABASE_URL' : 'in this process, kept in the data folder'}`,
      `  mail          ${config.smtp ? `through ${config.smtp.host}` : 'none: everybody uses an authenticator app, and you pass invite links on yourself'}`,
      ...(site.nobody ? ['', '  Nobody has an account yet. Make yourself the first administrator, in another terminal:', `    npx tsx scripts/local-admin.ts --config ${config.file} you@example.org`] : []),
      '',
    ].join('\n'),
  );
}

main().catch((e: unknown) => {
  console.error(e instanceof ConfigError ? `${e.message}\n(${WHERE} explains each setting)` : e instanceof Error ? e.message : String(e));
  process.exit(1);
});
