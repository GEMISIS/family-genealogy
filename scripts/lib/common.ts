// Shared helpers for the operator scripts. No dependencies: shells out to the AWS CLI v2.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const REPO_ROOT = join(import.meta.dirname, '..', '..');
export const STACK_NAME = 'FamilyHistoryStack';

export function die(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// --- which account: the one guard every script that touches AWS goes through ---------------------

/** The part of infra/config.json the scripts use (infra/lib/config.ts reads the rest for the stack). */
export interface DeployConfig {
  /** AWS CLI profile, always named here: never taken from the environment, never a default. */
  awsProfile: string;
  account: string;
  region: string;
  domainName: string;
  adminEmails: string[];
}

export interface CallerIdentity {
  Account: string;
  Arn: string;
  UserId: string;
}

export interface Target {
  config: DeployConfig;
  identity: CallerIdentity;
}

/** The environment as the guard sees it (process.env in the scripts, a plain object in the tests). */
export type Environment = Readonly<Record<string, string | undefined>>;

/** Runs the AWS CLI with exactly these arguments and returns what it printed; throws when it fails. */
export type RunAws = (args: readonly string[]) => string;

/**
 * Credentials or a profile choice that come from the shell instead of infra/config.json. Any of them
 * set means the operator's shell is pointed at some account, and it may not be this one.
 */
export const AMBIENT_VARIABLES = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_DEFAULT_PROFILE'] as const;

/** A refusal of the guard: the message is what the operator is told. */
export class GuardError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'GuardError';
  }
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * Decide whether this run may touch AWS, and with which profile. Takes the parsed infra/config.json,
 * the environment and the function that runs the AWS CLI, so the decision can be tested without AWS.
 * In order:
 *   1. the profile is named in the config (`awsProfile`, not empty), with the account, region and domain;
 *   2. the config is not an offline (CI) one;
 *   3. nothing ambient: none of AMBIENT_VARIABLES is set, whatever its value;
 *   4. STS says the profile's account is the `account` of the config.
 * Throws GuardError otherwise. Nothing is read from AWS before step 4, and only the caller identity there.
 */
export function checkTarget(raw: unknown, env: Environment, runAws: RunAws): Target {
  const c = record(raw);
  const str = (k: string): string => {
    const v = c[k];
    if (typeof v !== 'string' || !v.trim()) {
      throw new GuardError(
        k === 'awsProfile'
          ? 'infra/config.json: "awsProfile" is missing. Name the AWS CLI profile of this deployment there: it is never taken from the environment or a default.'
          : `infra/config.json: "${k}" is missing`,
      );
    }
    return v;
  };
  const config: DeployConfig = {
    awsProfile: str('awsProfile'),
    account: str('account'),
    region: str('region'),
    domainName: str('domainName'),
    adminEmails: Array.isArray(c.adminEmails) ? c.adminEmails.filter((e): e is string => typeof e === 'string' && e.trim() !== '') : [],
  };
  if (!/^\d{12}$/.test(config.account)) throw new GuardError('infra/config.json: "account" must be a 12-digit account id');
  if (c.offline === true) throw new GuardError('infra/config.json has "offline": true (CI mode); set it to false to work with the real account');

  // the variable names only: their values are credentials
  const ambient = AMBIENT_VARIABLES.filter((v) => env[v] !== undefined);
  if (ambient.length) {
    throw new GuardError(
      `refusing to run with ${ambient.join(', ')} set in the environment: only the profile named in infra/config.json ("${config.awsProfile}") is used. Run: unset ${ambient.join(' ')}`,
    );
  }

  let out: string;
  try {
    out = runAws(['sts', 'get-caller-identity', '--profile', config.awsProfile, '--region', config.region, '--output', 'json']);
  } catch (e) {
    throw new GuardError(`could not get the caller identity for profile "${config.awsProfile}" (logged in?):\n${message(e)}`);
  }
  let id: Record<string, unknown>;
  try {
    id = record(JSON.parse(out));
  } catch {
    throw new GuardError(`could not read the caller identity of profile "${config.awsProfile}"`);
  }
  if (typeof id.Account !== 'string' || !id.Account) throw new GuardError(`could not read the caller identity of profile "${config.awsProfile}"`);
  if (id.Account !== config.account) {
    // last four digits, as everywhere an account id is shown: this message gets pasted into chats and issues
    throw new GuardError(`profile "${config.awsProfile}" is account ${lastFour(id.Account)}, but infra/config.json says ${lastFour(config.account)}`);
  }
  return { config, identity: { Account: id.Account, Arn: typeof id.Arn === 'string' ? id.Arn : '', UserId: typeof id.UserId === 'string' ? id.UserId : '' } };
}

/** An account id for the screen: only its last four digits. */
export function lastFour(account: string): string {
  const digits = String(account);
  return '*'.repeat(Math.max(0, digits.length - 4)) + digits.slice(-4);
}

/** The account's alias, or "no alias" when it has none or the profile may not ask. */
export function accountAlias(config: DeployConfig, runAws: RunAws): string {
  try {
    const res = record(JSON.parse(runAws(['iam', 'list-account-aliases', '--profile', config.awsProfile, '--region', config.region, '--output', 'json'])));
    const first = Array.isArray(res.AccountAliases) ? res.AccountAliases[0] : undefined;
    return typeof first === 'string' && first ? first : 'no alias';
  } catch {
    return 'no alias';
  }
}

/** Asks for one line (the terminal in scripts/deploy.ts, a canned answer in the tests). */
export type ReadLine = (prompt: string) => Promise<string>;

/** True only when the operator types the word deploy; anything else, or nothing, aborts. */
export async function confirmDeploy(read: ReadLine): Promise<boolean> {
  const answer = await read('Type "deploy" to continue: ');
  return answer.trim() === 'deploy';
}

// --- the AWS CLI -----------------------------------------------------------------------------------

/**
 * Environment for child processes: only the configured profile, never ambient credentials
 * (env credentials would otherwise take precedence over --profile for some tools).
 */
export function awsEnv(config: Pick<DeployConfig, 'awsProfile' | 'region'>, env: Environment = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, AWS_PROFILE: config.awsProfile, AWS_REGION: config.region, AWS_PAGER: '' };
  for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_DEFAULT_PROFILE', 'AWS_DEFAULT_REGION']) delete out[k];
  return out;
}

const stderrOf = (e: unknown): string => {
  const s = record(e).stderr;
  return s ? String(s).trim() : '';
};
const notInstalled = (e: unknown): boolean => record(e).code === 'ENOENT';

/** The real AWS CLI for the guard: the arguments carry the profile, the environment carries nothing. */
export const runAwsCli: RunAws = (args) => {
  const env: NodeJS.ProcessEnv = { ...process.env, AWS_PAGER: '' };
  for (const k of [...AMBIENT_VARIABLES, 'AWS_DEFAULT_REGION']) delete env[k];
  try {
    return execFileSync('aws', [...args], { env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (notInstalled(e)) throw new Error('the AWS CLI v2 is required');
    throw new Error(stderrOf(e) || message(e));
  }
};

/** Run the AWS CLI with the configured profile/region. Returns parsed JSON (or raw text with { text: true }). */
export function aws<T = Record<string, unknown>>(config: DeployConfig, args: readonly string[], opts?: { text?: false; inherit?: false }): T;
export function aws(config: DeployConfig, args: readonly string[], opts: { text: true; inherit?: false }): string;
export function aws(config: DeployConfig, args: readonly string[], opts: { inherit: true; text?: boolean }): undefined;
export function aws(config: DeployConfig, args: readonly string[], { text = false, inherit = false }: { text?: boolean; inherit?: boolean } = {}): unknown {
  const full = [...args, '--profile', config.awsProfile, '--region', config.region];
  if (!text && !inherit) full.push('--output', 'json');
  try {
    const out = execFileSync('aws', full, {
      env: awsEnv(config),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    if (inherit) return undefined;
    if (text) return out;
    return out.trim() ? JSON.parse(out) : {};
  } catch (e) {
    if (notInstalled(e)) die('the AWS CLI v2 is required');
    const stderr = stderrOf(e);
    die(`aws ${args.slice(0, 2).join(' ')} failed${stderr ? `:\n${stderr}` : ''}`);
  }
}

/** Read infra/config.json as it is; checkTarget decides what it is good for. */
export function readConfigFile(): unknown {
  const path = join(REPO_ROOT, 'infra', 'config.json');
  if (!existsSync(path)) die(`${path} not found. Copy infra/config.example.json and fill it in (docs/first-run.md).`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    die(`infra/config.json is not valid JSON: ${message(e)}`);
  }
}

/** The guard for real: infra/config.json, this process's environment, the AWS CLI. Exits when it refuses. */
export function guard(): Target {
  try {
    return checkTarget(readConfigFile(), process.env, runAwsCli);
  } catch (e) {
    if (e instanceof GuardError) die(e.message);
    throw e;
  }
}

export type StackOutputs = Record<string, string>;

/** CloudFormation outputs of the deployed stack as { SiteUrl, DataBucketName, ... }. */
export function stackOutputs(config: DeployConfig): StackOutputs {
  const res = aws<{ Stacks?: { Outputs?: { OutputKey: string; OutputValue: string }[] }[] }>(config, ['cloudformation', 'describe-stacks', '--stack-name', STACK_NAME]);
  const stack = res.Stacks?.[0];
  if (!stack) die(`stack ${STACK_NAME} not found; deploy it first (npx tsx scripts/deploy.ts)`);
  const out = Object.fromEntries((stack.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
  return out;
}

export function need(outputs: StackOutputs, key: string): string {
  const value = outputs[key];
  if (!value) die(`stack output ${key} missing; redeploy with the current infra/`);
  return value;
}

/** Standard preamble: config + guard (profile, environment, account) + outputs. */
export function setup({ quiet = false }: { quiet?: boolean } = {}): { config: DeployConfig; outputs: StackOutputs } {
  const { config, identity } = guard();
  const outputs = stackOutputs(config);
  if (!quiet) console.error(`account ${lastFour(identity.Account)} · profile ${config.awsProfile} · ${config.domainName}`);
  return { config, outputs };
}

/** Run one of the repository's own TypeScript programs (tools/build.ts, web/build.ts) with this node and tsx. */
export function runTs(script: string, args: readonly string[] = []): void {
  execFileSync(process.execPath, ['--import', 'tsx', join(REPO_ROOT, script), ...args], { cwd: REPO_ROOT, stdio: 'inherit' });
}

export type Flags = Record<string, string | true>;

/** Tiny argv parser: --key value, --flag, positional. */
export function parseArgs(argv: readonly string[]): { flags: Flags; positional: string[] } {
  const flags: Flags = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split('=', 2) as [string, string | undefined];
      const next = argv[i + 1];
      if (inline !== undefined) flags[k] = inline;
      else if (next !== undefined && !next.startsWith('--')) {
        flags[k] = next;
        i++;
      } else flags[k] = true;
    } else positional.push(a);
  }
  return { flags, positional };
}

// --- DynamoDB JSON <-> plain values (for the CLI's wire format) -------------------------------

export type AttributeValue =
  | { S: string }
  | { N: string }
  | { BOOL: boolean }
  | { NULL: true }
  | { L: AttributeValue[] }
  | { M: Record<string, AttributeValue> }
  | { SS: string[] }
  | { NS: string[] }
  | { B: string }
  | { BS: string[] };
export type DynamoItem = Record<string, AttributeValue>;

export function marshall(v: unknown): AttributeValue {
  if (v === null || v === undefined) return { NULL: true };
  if (typeof v === 'string') return { S: v };
  if (typeof v === 'number') return { N: String(v) };
  if (typeof v === 'boolean') return { BOOL: v };
  if (Array.isArray(v)) return { L: v.map(marshall) };
  if (typeof v === 'object') return { M: marshallItem(v as Record<string, unknown>) };
  throw new Error(`cannot marshall ${typeof v}`);
}
export function marshallItem(obj: Record<string, unknown>): DynamoItem {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [k, marshall(v)]));
}
export function unmarshall(av: AttributeValue): unknown {
  if ('S' in av) return av.S;
  if ('N' in av) return Number(av.N);
  if ('BOOL' in av) return av.BOOL;
  if ('NULL' in av) return null;
  if ('L' in av) return av.L.map(unmarshall);
  if ('M' in av) return unmarshallItem(av.M);
  if ('SS' in av) return av.SS;
  if ('NS' in av) return av.NS.map(Number);
  if ('B' in av) return av.B;
  if ('BS' in av) return av.BS;
  throw new Error(`unknown attribute value ${JSON.stringify(av)}`);
}
export function unmarshallItem(item: DynamoItem): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, unmarshall(v)]));
}
