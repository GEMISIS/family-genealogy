// Deploy the family-history stack: build services/api and the browser app, show the diff, confirm, deploy.
//
//   npx tsx scripts/deploy.ts            # from the repo root (or anywhere); also `npm run deploy`
//
// Guards (scripts/lib/common.ts, the same for every script): the AWS profile is the one named in
// infra/config.json and nothing else, ambient credentials are refused, the profile's account must be the
// account of infra/config.json, and an offline (CI) config is never deployed. Then this script shows the
// account (its alias and the last four digits of its id) and the stack diff, and asks you to type
// "deploy". The first administrator is made afterwards (docs/deploy.md: scripts/create-account.ts or
// scripts/db-bootstrap-admin.ts); nothing in the config names one.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { accountAlias, awsEnv, confirmDeploy, die, guard, lastFour, REPO_ROOT, runAwsCli, runTs, STACK_NAME } from './lib/common.ts';
import type { ReadLine } from './lib/common.ts';

const INFRA = join(REPO_ROOT, 'infra');

/** Run a command with the terminal attached; stop when it fails. */
function run(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): void {
  const res = spawnSync(command, [...args], { cwd, env, stdio: 'inherit' });
  if (res.error) die(`could not run ${command}: ${res.error.message}`);
  if (res.status !== 0) die(`${command} ${args.slice(0, 2).join(' ')} failed${res.status === null ? '' : ` (exit ${res.status})`}`);
}

/** One line from the terminal; nothing typed (end of input) is an empty answer. */
const fromTerminal: ReadLine = (prompt) =>
  new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.question(prompt, (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
    rl.on('close', () => {
      if (!answered) resolve('');
    });
  });

async function main(): Promise<void> {
  // --- guards ------------------------------------------------------------------------------------
  const { config, identity } = guard();
  // only the named profile, never ambient credentials or CI mode (infra/lib/config.ts reads CI=true as offline)
  const env = awsEnv(config);
  delete env.CI;

  const account = `${accountAlias(config, runAwsCli)} (${lastFour(identity.Account)})`;
  console.log(`profile : ${config.awsProfile}`);
  console.log(`account : ${account}`);
  console.log(`region  : ${config.region}`);
  console.log(`domain  : https://${config.domainName}`);
  // The Places globe needs web/geo/*.json in the app shell. The stack writes geo:true|false into the
  // app's config from whether the files are there (infra/lib/site.ts), so say which.
  const geo = (name: string): boolean => existsSync(join(REPO_ROOT, 'web', 'geo', name));
  if (geo('countries-110m.json') && geo('states-10m.json')) {
    console.log('map     : web/geo present, the Places globe ships (geo: true)');
  } else if (geo('countries-110m.json')) {
    console.error('map     : web/geo/states-10m.json is missing: the globe ships without US state borders');
  } else {
    console.error('map     : web/geo/countries-110m.json is missing: Places ships as lists only (geo: false)');
  }
  console.log('');

  // --- build -------------------------------------------------------------------------------------
  if (!existsSync(join(REPO_ROOT, 'services', 'api', 'package.json'))) die('services/api is missing; it must exist before deploying');
  if (existsSync(join(REPO_ROOT, 'package.json'))) run('npm', ['run', 'build', '--workspace', 'services/api'], REPO_ROOT);
  else run('npm', ['run', 'build'], join(REPO_ROOT, 'services', 'api'));
  // the browser app: web/src -> web/dist
  if (!existsSync(join(REPO_ROOT, 'web', 'build.ts'))) die('web/build.ts is missing; the browser app cannot be built');
  runTs(join('web', 'build.ts'));
  // the link-preview image, made from infra/config.json; after the web build, which empties web/dist
  runTs(join('scripts', 'share-card.ts'));

  // --- diff + confirm + deploy ---------------------------------------------------------------------
  run('npx', ['cdk', 'diff', STACK_NAME, '--profile', config.awsProfile, '--no-notices'], INFRA, env);

  console.log('');
  console.log(`About to deploy ${STACK_NAME} to account ${account} (${config.region}) for https://${config.domainName}`);
  if (!(await confirmDeploy(fromTerminal))) die('aborted');

  run('npx', ['cdk', 'deploy', STACK_NAME, '--profile', config.awsProfile, '--no-notices', '--require-approval', 'broadening', '--outputs-file', join(INFRA, 'cdk-outputs.json')], INFRA, env);

  console.log('');
  console.log('Deployed. Outputs saved to infra/cdk-outputs.json.');
  console.log('Next (docs/deploy.md): npx tsx scripts/db-migrate.ts, npx tsx scripts/import-workspace.ts (the record),');
  console.log(`npx tsx scripts/publish-data.ts (the pictures), npx tsx scripts/sync-archive.ts (saved copies of sources), then the first`);
  console.log(`administrator for https://${config.domainName}: npx tsx scripts/create-account.ts or npx tsx scripts/db-bootstrap-admin.ts.`);
}

main().catch((e: unknown) => die(e instanceof Error ? e.message : String(e)));
