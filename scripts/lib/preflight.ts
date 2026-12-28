// What scripts/deploy.ts looks at before it builds and deploys: is the domain ready, is CDK bootstrapped, may the pool
// send through SES. Each of these otherwise shows only in the middle of a deploy, as an unclear error or as a deploy that
// waits for hours: the certificate is proved by a DNS record, and while the domain's public name servers are not those of
// the hosted zone nobody can see that record, so CloudFormation sits on it until ACM gives up (after 72 hours).
//
// Everything that asks something is handed in ("run the AWS CLI", "ask DNS"), so scripts/lib/preflight.test.ts drives it
// with canned answers. Only reads are made.
import type { DeployConfig, RunAws } from './common.ts';

export interface PublicDns {
  /** The name servers the public DNS names for a zone; [] when it names none. Throws when DNS cannot be asked. */
  ns(name: string): Promise<string[]>;
  /** The `issue` values of the CAA records at a name; [] when there are none. */
  caa(name: string): Promise<string[]>;
}

export interface Findings {
  /** Reasons not to deploy, each with what to do about it. */
  problems: string[];
  /** Worth knowing; the deploy goes on. */
  notes: string[];
}

/** The settings the checks need beyond the shared ones (infra/lib/config.ts reads them for the stack). */
export interface Settings extends Pick<DeployConfig, 'domainName' | 'region' | 'awsProfile'> {
  hostedZoneName: string;
  emailViaSes: boolean;
  emailDomain: string;
}

/** The certificate authorities of AWS, one of which a CAA record has to allow. */
const AMAZON_CAS = ['amazon.com', 'amazontrust.com', 'awstrust.com', 'amazonaws.com'];

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const bare = (name: string): string => name.trim().toLowerCase().replace(/\.$/, '');
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The settings as the stack will read them (the defaults of infra/lib/config.ts). */
export function settingsOf(raw: unknown, config: DeployConfig): Settings {
  const c = record(raw);
  const domainName = bare(config.domainName);
  const from = typeof c.emailFrom === 'string' && c.emailFrom.trim() ? c.emailFrom.trim() : `no-reply@${domainName}`;
  return {
    domainName,
    region: config.region,
    awsProfile: config.awsProfile,
    hostedZoneName: typeof c.hostedZoneName === 'string' && c.hostedZoneName.trim() ? bare(c.hostedZoneName) : domainName,
    emailViaSes: c.emailViaSes === true,
    emailDomain: bare(from.split('@')[1] ?? domainName),
  };
}

/**
 * The hosted zone and whether the world asks it. In order: exactly one public zone of that name in this account; the
 * zone's name servers are the ones the public DNS names; no CAA record keeps Amazon from issuing the certificate; and the
 * zone id CDK remembers from an earlier run (`cached`, from infra/cdk.context.json) is this zone's.
 */
export async function checkDomain(s: Settings, runAws: RunAws, dns: PublicDns, cached: readonly string[] = []): Promise<Findings> {
  const problems: string[] = [], notes: string[] = [];
  const zone = s.hostedZoneName;
  let zones: { id: string; name: string }[];
  try {
    const res = record(JSON.parse(runAws(['route53', 'list-hosted-zones-by-name', '--dns-name', zone])));
    zones = list(res.HostedZones).map(record)
      .filter((z) => bare(String(z.Name ?? '')) === zone && record(z.Config).PrivateZone !== true)
      .map((z) => ({ id: String(z.Id ?? '').replace(/^\/hostedzone\//, ''), name: zone }));
  } catch (e) {
    notes.push(`the hosted zones of this account could not be read, so the domain was not checked: ${message(e)}`);
    return { problems, notes };
  }
  if (!zones.length) {
    problems.push(
      `there is no public hosted zone "${zone}" in Route 53 of this account ("hostedZoneName" in infra/config.json).\n` +
        '    Register the domain in Route 53, which makes one, or create one and point your registrar at it: docs/first-run.md, "A domain".',
    );
    return { problems, notes };
  }
  if (zones.length > 1) {
    problems.push(`there are ${zones.length} public hosted zones "${zone}" in this account, and the stack cannot tell which is meant.\n    Delete the ones your registrar does not point at (Route 53 → Hosted zones). Ids: ${zones.map((z) => z.id).join(', ')}.`);
    return { problems, notes };
  }
  const id = zones[0]!.id;
  if (cached.length && !cached.includes(id)) {
    problems.push(`infra/cdk.context.json remembers another hosted zone for "${zone}" (${cached.join(', ')}) than there is now (${id}): it was made again since.\n    Delete infra/cdk.context.json and run this again.`);
  }

  let own: string[];
  try {
    own = list(record(record(JSON.parse(runAws(['route53', 'get-hosted-zone', '--id', id]))).DelegationSet).NameServers).map((n) => bare(String(n))).sort();
  } catch (e) {
    notes.push(`the name servers of the hosted zone could not be read, so the domain was not checked further: ${message(e)}`);
    return { problems, notes };
  }
  const theirs = `\n    The hosted zone's name servers, which have to be set where the domain is registered (all four, and no others):\n${own.map((n) => `      ${n}`).join('\n')}\n    Then wait until this shows them (minutes, at worst two days):  dig +short NS ${zone}\n    How: docs/first-run.md, "A domain". Deploying before that would leave CloudFormation waiting for a certificate nobody can prove.`;
  let seen: string[];
  try {
    seen = (await dns.ns(zone)).map(bare).sort();
  } catch (e) {
    notes.push(`the public DNS could not be asked about ${zone}, so it was not checked that it points at the hosted zone: ${message(e)}`);
    return { problems, notes };
  }
  if (!seen.length) problems.push(`the domain "${zone}" does not point at its hosted zone: the public DNS names no name servers for it.${theirs}`);
  else if (!seen.some((n) => own.includes(n))) problems.push(`the domain "${zone}" points somewhere else than at its hosted zone: the public DNS names ${seen.join(', ')}.${theirs}`);
  else if (seen.some((n) => !own.includes(n))) notes.push(`the public DNS also names name servers for "${zone}" that are not the hosted zone's (${seen.filter((n) => !own.includes(n)).join(', ')}): some visitors, and sometimes the certificate, will not find the site. Leave only the zone's own.`);

  // the CAA records that count are the nearest ones: at the name itself, else at the first parent that has any
  try {
    const labels = s.domainName.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
      const at = labels.slice(i).join('.'), issue = await dns.caa(at);
      if (!issue.length) continue;
      if (!issue.some((v) => AMAZON_CAS.includes(bare(v.split(';')[0] ?? '')))) problems.push(`a CAA record at "${at}" lets only ${issue.join(', ')} issue certificates, and the site's comes from Amazon.\n    Add one that allows it: ${at}  CAA  0 issue "amazon.com"`);
      break;
    }
  } catch (e) {
    notes.push(`the CAA records of ${s.domainName} could not be read: ${message(e)}`);
  }
  return { problems, notes };
}

/** CDK keeps what it needs for a deploy in a small stack of its own, made once per account and region. */
export function checkBootstrap(s: Settings, runAws: RunAws): Findings {
  try {
    runAws(['cloudformation', 'describe-stacks', '--stack-name', 'CDKToolkit']);
    return { problems: [], notes: [] };
  } catch (e) {
    if (!/does not exist/i.test(message(e))) return { problems: [], notes: [`it could not be checked that CDK is bootstrapped: ${message(e)}`] };
    return { problems: [`CDK has not been bootstrapped in this account and region (once, before the first deploy):\n      cd infra && npx cdk bootstrap "aws://$(aws sts get-caller-identity --profile ${s.awsProfile} --query Account --output text)/${s.region}" --profile ${s.awsProfile}; cd ..`], notes: [] };
  }
}

/** `emailViaSes`: the user pool may only be pointed at SES once the domain is verified, and reaches the family only out of the sandbox. */
export function checkEmail(s: Settings, runAws: RunAws): Findings {
  const problems: string[] = [], notes: string[] = [];
  if (!s.emailViaSes) return { problems, notes };
  const doc = 'docs/first-run.md, "Email"';
  try {
    const id = record(JSON.parse(runAws(['sesv2', 'get-email-identity', '--email-identity', s.emailDomain])));
    if (id.VerifiedForSendingStatus !== true) problems.push(`"emailViaSes" is true, and Amazon SES has not verified ${s.emailDomain} yet: the deploy would fail. Set it to false, deploy, and switch it on once SES shows the domain as verified (${doc}).`);
  } catch (e) {
    if (/NotFoundException|does not exist/i.test(message(e))) problems.push(`"emailViaSes" is true, and Amazon SES does not know ${s.emailDomain}: the first deploy makes that identity. Set it to false for this deploy (${doc}).`);
    else notes.push(`the SES identity of ${s.emailDomain} could not be read: ${message(e)}`);
  }
  try {
    if (record(JSON.parse(runAws(['sesv2', 'get-account']))).ProductionAccessEnabled !== true) notes.push(`"emailViaSes" is true, and Amazon SES is still in its sandbox: it delivers only to addresses you have verified one by one, and codes to anyone else are lost without a word (${doc}).`);
  } catch (e) {
    notes.push(`it could not be read whether SES has production access: ${message(e)}`);
  }
  return { problems, notes };
}

/** The ids of the hosted zone `name` in infra/cdk.context.json, CDK's memory of what it looked up. */
export function cachedZones(context: unknown, name: string): string[] {
  return Object.entries(record(context)).filter(([k]) => k.startsWith('hosted-zone:') && k.toLowerCase().includes(`domainname=${name.toLowerCase()}:`)).map(([, v]) => String(record(v).Id ?? '').replace(/^\/hostedzone\//, '')).filter(Boolean);
}
