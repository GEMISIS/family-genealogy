// Deploy the family-history stack: build services/api and the browser app, show the diff, confirm, deploy.
//
//   npx tsx scripts/deploy.ts            # from the repo root (or anywhere); also `npm run deploy`
//
// Guards (scripts/lib/common.ts, the same for every script): the AWS profile is the one named in
// infra/config.json and nothing else, ambient credentials are refused, the profile's account must be the
// account of infra/config.json, and an offline (CI) config is never deployed. Then this script shows the
// account (its alias and the last four digits of its id) and the stack diff, and asks you to type
// "deploy". Before building it checks what would otherwise fail in the middle, or hang for hours: that the hosted zone
// exists and the domain points at it, that CDK is bootstrapped, and that SES is ready when the pool is to use it
// (scripts/lib/preflight.ts; reads only). `--skip-checks` deploys all the same. The first administrator is made afterwards (docs/first-run.md: scripts/create-account.ts or
// scripts/db-bootstrap-admin.ts); nothing in the config names one.
import { spawnSync } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { accountAlias, awsEnv, confirmDeploy, die, guard, lastFour, readConfigFile, REPO_ROOT, runAwsCli, runTs, STACK_NAME } from './lib/common.ts';
import type { ReadLine, RunAws } from './lib/common.ts';
import { afterDeploy, hasWorkspace } from './lib/next.ts';
import { cachedZones, checkBootstrap, checkDomain, checkEmail, settingsOf } from './lib/preflight.ts';
import type { PublicDns } from './lib/preflight.ts';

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

/** The public DNS, asked of public resolvers: the one of this network may remember an answer from before, or have its own. */
function publicDns(): PublicDns {
  const resolver = new Resolver({ timeout: 4000, tries: 2 });
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  // a name that is not there, or has no such record, is an answer; a server that does not answer is not
  const none = <T>(e: unknown): T[] => {
    const code = (e as { code?: string }).code;
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'ESERVFAIL') return [];
    throw e;
  };
  return {
    ns: (name) => resolver.resolveNs(name).catch((e: unknown) => none<string>(e)),
    caa: (name) => resolver.resolveCaa(name).then((r) => r.flatMap((x) => (typeof x.issue === 'string' ? [x.issue] : [])), (e: unknown) => none<string>(e)),
  };
}

/** Whether the stack has never been deployed: there is none, or only what a first deploy that failed left behind. */
function isFirst(aws: RunAws): boolean {
  try {
    const { Stacks } = JSON.parse(aws(['cloudformation', 'describe-stacks', '--stack-name', STACK_NAME])) as { Stacks?: { StackStatus?: string }[] };
    return /^(CREATE_IN_PROGRESS|CREATE_FAILED|ROLLBACK|REVIEW|DELETE)/.test(Stacks?.[0]?.StackStatus ?? 'REVIEW');
  } catch {
    return true;
  }
}

const cdkContext = (): unknown => {
  try {
    return JSON.parse(readFileSync(join(INFRA, 'cdk.context.json'), 'utf8'));
  } catch {
    return {};
  }
};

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
  // --- what would fail or hang half way through ------------------------------------------------------
  const aws: RunAws = (args) => runAwsCli([...args, '--profile', config.awsProfile, '--region', config.region, '--output', 'json']);
  const settings = settingsOf(readConfigFile(), config);
  // a site that is not there yet has its certificate still to prove, and needs its first administrator afterwards
  const first = isFirst(aws);
  const site = [await checkDomain(settings, aws, publicDns(), cachedZones(cdkContext(), settings.hostedZoneName)), checkBootstrap(settings, aws)];
  const email = checkEmail(settings, aws);
  const doubts = site.flatMap((f) => f.problems);
  for (const n of [...site.flatMap((f) => f.notes), ...email.notes, ...(first ? [] : doubts)]) console.error(`note    : ${n}`);
  // (a site that runs has its certificate: what is odd about its domain is said, and does not stop an update)
  const problems = [...(first ? doubts : []), ...email.problems];
  for (const p of problems) console.error(`problem : ${p}`);
  if (problems.length && !process.argv.includes('--skip-checks')) die(`not ready to deploy: ${problems.length === 1 ? 'put that right' : `put those ${problems.length} things right`} and run this again (or add --skip-checks to deploy all the same)`);
  if (!problems.length) console.log('checks  : ok');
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
  for (const line of afterDeploy({ site: `https://${config.domainName}`, workspace: hasWorkspace(REPO_ROOT), first })) console.log(line);
}

main().catch((e: unknown) => die(e instanceof Error ? e.message : String(e)));
