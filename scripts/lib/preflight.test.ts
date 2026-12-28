// What scripts/deploy.ts checks before it deploys (scripts/lib/preflight.ts), and what the scripts say comes next
// (scripts/lib/next.ts). Nothing here runs the AWS CLI or asks DNS: both are handed in with canned answers.
//
//   npx tsx --test scripts/lib/*.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DeployConfig, RunAws } from './common.ts';
import { afterDeploy, hasWorkspace, nothingToLoad } from './next.ts';
import { cachedZones, checkBootstrap, checkDomain, checkEmail, settingsOf } from './preflight.ts';
import type { PublicDns } from './preflight.ts';

const CONFIG: DeployConfig = { awsProfile: 'family', account: '111111111111', region: 'us-east-1', domainName: 'family.example.org', adminEmails: [] };
const settings = settingsOf({ hostedZoneName: 'family.example.org' }, CONFIG);
const NS = ['ns-1.awsdns-01.org', 'ns-2.awsdns-02.com', 'ns-3.awsdns-03.net', 'ns-4.awsdns-04.co.uk'];

const zoneOf = (id: string, name = 'family.example.org.', more: object = {}) => ({ Id: `/hostedzone/${id}`, Name: name, Config: { PrivateZone: false }, ...more });
const aws = (zones: object[], ns = NS): RunAws => (args) => {
  if (args[1] === 'list-hosted-zones-by-name') return JSON.stringify({ HostedZones: zones });
  if (args[1] === 'get-hosted-zone') return JSON.stringify({ DelegationSet: { NameServers: ns } });
  throw new Error(`unexpected: ${args.join(' ')}`);
};
const dns = (ns: string[], caa: Record<string, string[]> = {}): PublicDns => ({ ns: async () => ns, caa: async (name) => caa[name] ?? [] });

test('a domain that points at its hosted zone is ready', async () => {
  const upper = NS.map((n) => `${n.toUpperCase()}.`);
  assert.deepEqual(await checkDomain(settings, aws([zoneOf('Z1')]), dns(upper), ['Z1']), { problems: [], notes: [] });
});

test('no hosted zone of that name: the first one after it in the alphabet, or a private one, is not it', async () => {
  for (const zones of [[], [zoneOf('Z9', 'harwell.example.org.')], [zoneOf('Z1', undefined, { Config: { PrivateZone: true } })]]) {
    const { problems } = await checkDomain(settings, aws(zones), dns(NS));
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /no public hosted zone "family\.example\.org"/);
    assert.match(problems[0]!, /docs\/first-run\.md/);
  }
});

test('two hosted zones of the same name are named, as the stack cannot choose', async () => {
  const { problems } = await checkDomain(settings, aws([zoneOf('Z1'), zoneOf('Z2')]), dns(NS));
  assert.match(problems[0]!, /2 public hosted zones.*Z1, Z2/s);
});

test('a domain that is not delegated yet, or to somewhere else, says which name servers to set and how to look', async () => {
  const none = await checkDomain(settings, aws([zoneOf('Z1')]), dns([]));
  assert.match(none.problems[0]!, /names no name servers/);
  const other = await checkDomain(settings, aws([zoneOf('Z1')]), dns(['ns1.registrar.example', 'ns2.registrar.example']));
  assert.match(other.problems[0]!, /points somewhere else.*ns1\.registrar\.example/s);
  for (const p of [none.problems[0]!, other.problems[0]!]) {
    for (const n of NS) assert.ok(p.includes(n));
    assert.match(p, /dig \+short NS family\.example\.org/);
  }
  // some of the zone's and some of another: it works by turns
  const mixed = await checkDomain(settings, aws([zoneOf('Z1')]), dns([...NS, 'ns1.registrar.example']));
  assert.deepEqual(mixed.problems, []);
  assert.match(mixed.notes[0]!, /ns1\.registrar\.example/);
});

test('a CAA record that keeps Amazon out is found where it counts: at the nearest name that has any', async () => {
  const check = async (caa: Record<string, string[]>) => (await checkDomain(settings, aws([zoneOf('Z1')]), dns(NS, caa))).problems;
  assert.match((await check({ 'example.org': ['letsencrypt.org'] }))[0]!, /CAA record at "example\.org"/);
  assert.deepEqual(await check({ 'example.org': ['letsencrypt.org'], 'family.example.org': ['amazon.com'] }), []);
  assert.deepEqual(await check({ 'example.org': ['letsencrypt.org', 'amazontrust.com; policy=ev'] }), []);
});

test('what cannot be asked is said and stops nothing', async () => {
  const refused: RunAws = () => { throw new Error('AccessDenied'); };
  const a = await checkDomain(settings, refused, dns(NS));
  assert.deepEqual([a.problems.length, a.notes.length], [0, 1]);
  const offline: PublicDns = { ns: async () => { throw new Error('ETIMEOUT'); }, caa: async () => [] };
  const b = await checkDomain(settings, aws([zoneOf('Z1')]), offline);
  assert.deepEqual([b.problems.length, b.notes.length], [0, 1]);
  assert.deepEqual(checkBootstrap(settings, refused).problems, []);
});

test('a hosted zone that was made again since CDK looked it up', async () => {
  const context = { 'hosted-zone:account=111111111111:domainName=family.example.org:region=us-east-1': { Id: '/hostedzone/ZOLD', Name: 'family.example.org.' }, 'hosted-zone:account=111111111111:domainName=example.org:region=us-east-1': { Id: '/hostedzone/ZUP' } };
  assert.deepEqual(cachedZones(context, 'family.example.org'), ['ZOLD']);
  assert.deepEqual(cachedZones(null, 'family.example.org'), []);
  assert.match((await checkDomain(settings, aws([zoneOf('Z1')]), dns(NS), ['ZOLD'])).problems[0]!, /Delete infra\/cdk\.context\.json/);
});

test('an account without CDK\'s own stack is told the one command', () => {
  assert.deepEqual(checkBootstrap(settings, () => '{}'), { problems: [], notes: [] });
  const { problems } = checkBootstrap(settings, () => { throw new Error('Stack with id CDKToolkit does not exist'); });
  assert.match(problems[0]!, /cdk bootstrap .*us-east-1.* --profile family/);
  assert.ok(!problems[0]!.includes('111111111111'), 'an account id is never printed in full');
});

test('the pool is not pointed at SES before the domain is verified, and the sandbox is said', () => {
  const on = settingsOf({ hostedZoneName: 'family.example.org', emailViaSes: true, emailFrom: 'tree@mail.family.example.org' }, CONFIG);
  assert.equal(on.emailDomain, 'mail.family.example.org');
  const ses = (verified: boolean | null, production: boolean): RunAws => (args) => {
    if (args[1] === 'get-account') return JSON.stringify({ ProductionAccessEnabled: production });
    assert.equal(args[3], 'mail.family.example.org');
    if (verified === null) throw new Error('An error occurred (NotFoundException): Email identity does not exist');
    return JSON.stringify({ VerifiedForSendingStatus: verified });
  };
  assert.deepEqual(checkEmail(on, ses(true, true)), { problems: [], notes: [] });
  assert.match(checkEmail(on, ses(false, true)).problems[0]!, /not verified/);
  assert.match(checkEmail(on, ses(null, true)).problems[0]!, /first deploy makes that identity/);
  assert.match(checkEmail(on, ses(true, false)).notes[0]!, /sandbox/);
  // switched off, nothing is asked
  assert.deepEqual(checkEmail(settings, () => { throw new Error('asked'); }), { problems: [], notes: [] });
});

test('after a deploy: the import is named only to those who have files, the first administrator only on a new site', () => {
  const said = (o: { workspace: boolean; first: boolean }): string => afterDeploy({ site: 'https://family.example.org', ...o }).join('\n');
  const fresh = said({ workspace: false, first: true });
  assert.match(fresh, /db-migrate/);
  assert.match(fresh, /create-account\.ts you@example\.org --admin/);
  assert.match(fresh, /https:\/\/family\.example\.org\/login/);
  assert.doesNotMatch(fresh, /import-workspace|publish-data|sync-archive/);
  assert.match(said({ workspace: true, first: false }), /import-workspace/);
  assert.doesNotMatch(said({ workspace: true, first: false }), /create-account/);
  assert.match(nothingToLoad('record').join('\n'), /starts empty/);
  assert.equal(hasWorkspace('/nowhere', {}), false);
  assert.equal(hasWorkspace('/nowhere', { FH_WORKSPACE: '/elsewhere' }), true);
});
