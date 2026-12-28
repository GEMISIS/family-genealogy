import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Deployment settings. Lives in infra/config.json (git-ignored); see infra/config.example.json. */
export interface DeployConfig {
  /** AWS CLI profile the scripts use. The deploy script checks that its account is the one named here. */
  awsProfile: string;
  account: string;
  region: string;
  /** The site's domain: the apex of the hosted zone (family.example.org) or a name inside it. */
  domainName: string;
  /** Existing Route 53 public hosted zone, e.g. family.example.org */
  hostedZoneName: string;
  siteTitle: string;
  /** A shorter name for the page header (optional; the title is used when it is empty). */
  siteShortName: string;
  /** One line about the site for its link-preview card and description (optional; a general line is used when it is empty). */
  siteTagline: string;
  /** One line for the foot of the signed-in pages, such as who made the site (optional; nothing is shown when it is empty). */
  siteCredit: string;
  /** The address the sign-in emails come from. Its domain is inside the hosted zone. Default `no-reply@<domainName>`. */
  emailFrom: string;
  /**
   * false: the SES identity and its DKIM records exist, the user pool still sends with Cognito's
   * built-in sender, and the second step is an authenticator app. true: the pool sends through SES,
   * emailed sign-in codes are the second step unless somebody chooses an app, and invitations can be emailed. Turn it on once SES shows the domain verified and
   * production access is granted (docs/deploy.md).
   */
  emailViaSes: boolean;
  /**
   * Monthly cost budget in US dollars for the whole AWS account (AWS Budgets cannot see one stack
   * without cost-allocation tags being switched on by hand). Default 10.
   */
  budgetUsd: number;
  /**
   * Where budget and error alerts are emailed. Optional: without it the budget and the alarms
   * exist but tell nobody. The address is only ever in infra/config.json, never in the repository.
   */
  alertEmail?: string;
  /**
   * A web firewall (AWS WAF) in front of CloudFront that limits the requests each address may make
   * (lib/firewall.ts). Default true. It has a fixed monthly cost (docs/deploy.md, "The firewall").
   * false: no such cost, and one client can then hold the whole site at "too many requests".
   */
  webFirewall: boolean;
  /**
   * The most requests the api function works on at the same time (its reserved concurrency), which caps what it can cost.
   * Not set by default: a reservation has to leave 100 of the account's own limit unreserved, and a new AWS account may have a
   * limit as low as 10, so that the deploy would fail (docs/deploy.md, "The firewall").
   */
  apiMaxConcurrency?: number;
  /**
   * Days of point-in-time recovery kept by the Aurora DSQL cluster, 0 to 35. Default 7. Continuous
   * backup storage is billed and is not part of the free tier; 0 switches it off.
   */
  dbRecoveryDays: number;
  /**
   * What members add about themselves (their own homes, events and pictures). `approve-first`
   * (default): the member and administrators see it at once, the rest of the family once an
   * administrator has approved it. `publish-then-review`: everyone sees it at once and an
   * administrator looks at it afterwards. A picture waits for an administrator's approval in either.
   */
  selfContributions: 'approve-first' | 'publish-then-review';
  /** Skip every AWS lookup (CI, or synth without credentials). */
  offline: boolean;
}

export const INFRA_DIR = join(import.meta.dirname, '..');
export const REPO_ROOT = join(INFRA_DIR, '..');

/** `apiMaxConcurrency` as written; null or nothing: not set. Under 10 one page of the app would wait for itself. */
export function maxConcurrency(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 10 || v > 1000) throw new Error('infra/config.json: "apiMaxConcurrency" must be a whole number from 10 to 1000, or left out');
  return v;
}

export function loadConfig(): DeployConfig {
  const path = join(INFRA_DIR, 'config.json');
  if (!existsSync(path)) {
    throw new Error(
      `Missing ${path}.\n` +
        'Copy infra/config.example.json to infra/config.json and fill it in (see docs/deploy.md).\n' +
        'In CI the workflow copies the example file and synthesizes offline.',
    );
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`infra/config.json is not valid JSON: ${(e as Error).message}`);
  }

  const str = (key: string): string => {
    const v = raw[key];
    if (typeof v !== 'string' || v.trim() === '') throw new Error(`infra/config.json: "${key}" must be a non-empty string`);
    return v.trim();
  };

  const awsProfile = str('awsProfile');
  const account = str('account');
  if (!/^\d{12}$/.test(account)) throw new Error('infra/config.json: "account" must be a 12-digit AWS account id');
  const region = str('region');
  if (region !== 'us-east-1') {
    // CloudFront certificates must live in us-east-1 and the stack keeps everything in one region.
    throw new Error(`infra/config.json: "region" must be us-east-1 (got ${region})`);
  }
  const domainName = str('domainName').toLowerCase();
  const hostedZoneName = str('hostedZoneName').toLowerCase().replace(/\.$/, '');
  if (domainName !== hostedZoneName && !domainName.endsWith(`.${hostedZoneName}`)) {
    throw new Error(`infra/config.json: domainName ${domainName} is not inside hosted zone ${hostedZoneName}`);
  }
  // "adminEmails" (earlier versions) is no longer read: the first administrator is made with
  // scripts/db-bootstrap-admin.ts and scripts/make-admin.ts. A config that still has the key is fine.
  const siteTitle = typeof raw.siteTitle === 'string' && raw.siteTitle.trim() ? raw.siteTitle.trim() : 'Family history';
  const siteShortName = typeof raw.siteShortName === 'string' ? raw.siteShortName.trim() : '';
  if (siteShortName.length > 40 || /[<>]/.test(siteShortName)) throw new Error('infra/config.json: "siteShortName" is at most 40 characters of plain text');
  const siteTagline = typeof raw.siteTagline === 'string' ? raw.siteTagline.trim().replace(/\.$/, '') : '';
  if (siteTagline.length > 100 || /[<>]/.test(siteTagline)) throw new Error('infra/config.json: "siteTagline" is at most 100 characters of plain text');
  const siteCredit = typeof raw.siteCredit === 'string' ? raw.siteCredit.trim() : '';
  if (siteCredit.length > 80 || /[<>]/.test(siteCredit)) throw new Error('infra/config.json: "siteCredit" is at most 80 characters of plain text');
  const emailFrom = typeof raw.emailFrom === 'string' && raw.emailFrom.trim() ? raw.emailFrom.trim().toLowerCase() : `no-reply@${domainName}`;
  if (!/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(emailFrom)) throw new Error(`infra/config.json: "emailFrom" (${emailFrom}) is not an email address`);
  const emailDomain = emailFrom.split('@')[1];
  if (emailDomain !== hostedZoneName && !emailDomain.endsWith(`.${hostedZoneName}`)) {
    // the DKIM records that verify the domain are written to this zone
    throw new Error(`infra/config.json: the domain of "emailFrom" (${emailDomain}) is not inside hosted zone ${hostedZoneName}`);
  }
  if (raw.emailViaSes !== undefined && typeof raw.emailViaSes !== 'boolean') throw new Error('infra/config.json: "emailViaSes" must be true or false');
  const emailViaSes = raw.emailViaSes === true;

  let budgetUsd = 10;
  if (raw.budgetUsd !== undefined) {
    if (typeof raw.budgetUsd !== 'number' || !Number.isFinite(raw.budgetUsd) || raw.budgetUsd <= 0) {
      throw new Error('infra/config.json: "budgetUsd" must be a number greater than 0');
    }
    budgetUsd = raw.budgetUsd;
  }
  let alertEmail: string | undefined;
  if (raw.alertEmail !== undefined && raw.alertEmail !== null) {
    if (typeof raw.alertEmail !== 'string') throw new Error('infra/config.json: "alertEmail" must be a string (empty for none)');
    const v = raw.alertEmail.trim();
    if (v !== '') {
      if (!/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(v)) throw new Error('infra/config.json: "alertEmail" is not an email address');
      alertEmail = v;
    }
  }
  if (raw.webFirewall !== undefined && typeof raw.webFirewall !== 'boolean') throw new Error('infra/config.json: "webFirewall" must be true or false');
  const webFirewall = raw.webFirewall !== false;
  const apiMaxConcurrency = maxConcurrency(raw.apiMaxConcurrency);
  let dbRecoveryDays = 7;
  if (raw.dbRecoveryDays !== undefined) {
    if (typeof raw.dbRecoveryDays !== 'number' || !Number.isInteger(raw.dbRecoveryDays) || raw.dbRecoveryDays < 0 || raw.dbRecoveryDays > 35) {
      throw new Error('infra/config.json: "dbRecoveryDays" must be a whole number from 0 to 35');
    }
    dbRecoveryDays = raw.dbRecoveryDays;
  }
  let selfContributions: DeployConfig['selfContributions'] = 'approve-first';
  if (raw.selfContributions !== undefined) {
    if (raw.selfContributions !== 'approve-first' && raw.selfContributions !== 'publish-then-review') {
      throw new Error('infra/config.json: "selfContributions" must be "approve-first" or "publish-then-review"');
    }
    selfContributions = raw.selfContributions;
  }
  const offline = raw.offline === true || process.env.CI === 'true';

  return { awsProfile, account, region, domainName, hostedZoneName, siteTitle, siteShortName, siteTagline, siteCredit, emailFrom, emailViaSes, budgetUsd, alertEmail, webFirewall, ...(apiMaxConcurrency === undefined ? {} : { apiMaxConcurrency }), dbRecoveryDays, selfContributions, offline };
}
