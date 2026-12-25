// The detectors scripts/check-public.ts adds to the private-record checks: secret-shaped strings and
// files in another language (scripts/lib/public-checks.ts).
//
//   npx tsx --test scripts/*.test.ts scripts/lib/*.test.ts
//
// Every fake secret below is put together from pieces when the test runs, so this file holds nothing that
// the check itself would report.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSecrets, forbiddenLanguage, isPlaceholder, mask, PATH_EXEMPTIONS, PLACEHOLDER_VALUES, SECRET_KINDS } from './lib/public-checks.ts';

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGIT = '23456789';
/** `n` characters of an alphabet, always the same ones (a fixed sequence, not chance). */
function made(n: number, alphabet: string, seed = 7): string {
  let x = seed, out = '';
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out += alphabet[x % alphabet.length];
  }
  return out;
}
const b64url = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');

/** The detectors that fire on a line of an ordinary source file. */
const kinds = (line: string, file = 'services/api/src/thing.ts'): string[] => findSecrets(file, line).map((h) => h.what);
const none = (line: string, file?: string): void => assert.deepEqual(kinds(line, file), [], line);
/** One hit of this kind, showing the first six characters of `value` and nothing more of it. */
function one(line: string, what: string, value: string, file?: string): void {
  const hits = findSecrets(file ?? 'docs/notes.md', line);
  assert.deepEqual(hits.map((h) => h.what), [what], line);
  assert.equal(hits[0]!.shown, `${value.slice(0, 6)}…`);
  assert.ok(!JSON.stringify(hits).includes(value.slice(0, 7)), 'no more than six characters of the value');
}

test('the detector names are the ones the exemption lists may use', () => {
  assert.ok(SECRET_KINDS.includes('JWT') && SECRET_KINDS.includes('AWS access key id'));
  for (const x of PATH_EXEMPTIONS) assert.ok(SECRET_KINDS.includes(x.what), x.what);
  for (const [value, why] of PLACEHOLDER_VALUES) assert.ok(value.length > 8 && why.length > 20, 'every exempt value has its reason');
});

test('AWS access key ids', () => {
  for (const prefix of ['AK' + 'IA', 'AS' + 'IA']) {
    const key = prefix + made(16, UPPER + DIGIT);
    one(`aws_access_key_id = ${key}`, 'AWS access key id', key);
    one(`const k = '${key}';`, 'AWS access key id', key);
    none(`x${key}`);                       // inside a longer word
    none(`${key}Q`);                       // 21 characters is not a key id
    none(key.slice(0, 19));                // nor is 19
    none(key.toLowerCase());
  }
});

test('AWS secret access keys, beside a name that says so', () => {
  const secret = made(40, UPPER + LOWER + DIGIT + '/+');
  one(`aws_secret_access_key = ${secret}`, 'AWS secret access key', secret);
  one(`  "secretAccessKey": "${secret}",`, 'AWS secret access key', secret);
  one(`SECRET_KEY: '${secret}'`, 'AWS secret access key', secret, 'web/src/thing.ts');
  none(`integrity: "${secret}"`);          // forty characters alone are a hash as often as not
  none(`aws_secret_access_key = ${secret}${made(8, LOWER)}`);
  none('aws_secret_access_key = <your secret access key>');
});

test('private key blocks', () => {
  for (const sort of ['', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED ']) {
    const begin = '-----BEGIN ' + sort + 'PRIVATE' + ' KEY-----';
    one(begin, 'private key block', begin);
    one(`const pem = \`${begin}`, 'private key block', begin);
  }
  one('-----BEGIN PGP PRIVATE' + ' KEY BLOCK-----', 'private key block', '-----BEGIN PGP');
  none('-----BEGIN PUBLIC KEY-----');
  none('-----BEGIN CERTIFICATE-----');
  none('a line that says BEGIN … PRIVATE KEY in words');
});

test('JWTs, signed or not', () => {
  const head = b64url({ alg: 'RS256', kid: 'k1' }), body = b64url({ sub: 'someone', token_use: 'id' });
  const signed = `${head}.${body}.${made(43, UPPER + LOWER + DIGIT + '-_')}`;
  one(`cookie: fh_id=${signed}`, 'JWT', signed);
  one(`const t = '${head}.${body}.';`, 'JWT', head);
  none(`${head}.${made(20, LOWER)}.${made(20, LOWER)}`);   // the second part is not JSON
  none(head);
  // one token in one header is one finding
  assert.deepEqual(kinds(`Authorization: Bearer ${signed}`), ['JWT']);
});

test('the exempt values are exact: the forged token of the api tests, and nothing like it', () => {
  const [forged] = [...PLACEHOLDER_VALUES.keys()];
  assert.ok(forged);
  none(`anon.jar.set('fh_id', { value: '${forged}', path: '/' });`, 'services/api/test/e2e.test.ts');
  none(`value: '${forged}'`, 'README.md');
  // the same header with other claims, or with a signature, is not exempt anywhere
  const other = `${b64url({ alg: 'none' })}.${b64url({ sub: 'someone-else', token_use: 'id' })}.`;
  assert.deepEqual(kinds(`value: '${other}'`, 'services/api/test/e2e.test.ts'), ['JWT']);
  assert.deepEqual(kinds(`value: '${forged}${made(12, LOWER)}'`, 'services/api/test/e2e.test.ts'), ['JWT']);
});

test('bearer tokens and Authorization headers with a literal value', () => {
  const token = made(32, UPPER + LOWER + DIGIT);
  one(`curl -H "Authorization: Bearer ${token}" https://family.example.org/api/me`, 'bearer token', token);
  one(`headers: { authorization: 'Bearer ${token}' }`, 'bearer token', token);
  const basic = Buffer.from(`someone:${made(10, LOWER + DIGIT)}`).toString('base64');
  one(`Authorization: Basic ${basic}`, 'Authorization header', basic);
  one(`authorization: '${token}',`, 'Authorization header', token);
  // code and documentation that name a token without holding one
  none('headers: { authorization: `Bearer ${token}` }');
  none("headers: { authorization: 'Bearer ' + pat.token }");
  none('Authorization: Bearer <token>');
  none('Authorization: Bearer &lt;token&gt;');
  none("{ headers: { authorization: 'Bearer not-ours' } }");
  none("{ headers: { authorization: 'Basic abc' } }");
  none('authorization: req.headers.authorization,');
  none('const authorization = event.headers.authorization ?? event.headers.Authorization;');
  none('WWW-Authenticate: Bearer resource_metadata="https://family.example.org/.well-known/oauth-protected-resource"');
  none('Bearer tokens: personal tokens and OAuth access tokens');
});

test('tokens that carry a prefix', () => {
  const an = (n: number): string => made(n, UPPER + LOWER + DIGIT);
  const cases: [string, string][] = [
    ['GitHub token', 'gh' + 'p_' + an(36)],
    ['GitHub token', 'gh' + 'o_' + an(36)],
    ['GitHub token', 'github' + '_pat_' + an(30)],
    ['Slack token', 'xo' + 'xb-' + made(12, DIGIT) + '-' + an(24)],
    ['Stripe key', 'sk' + '_live_' + an(24)],
    ['Stripe key', 'rk' + '_test_' + an(24)],
    ['Stripe key', 'wh' + 'sec_' + an(32)],
    ['npm token', 'np' + 'm_' + an(36)],
    ['Google API key', 'AI' + 'za' + an(35)],
    ['API key', 'sk' + '-ant-' + an(40)],
    ['site token', 'fh' + 'p_' + an(43)],
    ['site token', 'fh' + 'r_' + an(43)],
  ];
  for (const [what, value] of cases) {
    one(`token: "${value}"`, what, value);
    one(value, what, value);
  }
  one('https://hooks.slack' + `.com/services/T${an(8)}/B${an(8)}/${an(24)}`, 'Slack webhook', `T${an(8)}`);
  none("expect(pat.token).toMatch(/^fhp_/);");
  none("export const PERSONAL_TOKEN_PREFIX = 'fhp_';");
  none('gh' + 'p_' + an(12));              // too short to be one
  none('pk_live_' + an(24));               // a publishable key is public by design
  none('a task_' + an(40));
});

test('NAME=value lines that assign a secret', () => {
  const value = made(24, UPPER + LOWER + DIGIT);
  const env = (name: string, rest: string): string => `${name}=${rest}`;
  one(env('SESSION_SECRET', value), 'secret in an environment assignment', value, '.env.example');
  one(env('export GITLAB_TOKEN', `"${value}"`), 'secret in an environment assignment', value);
  one(env('  SMTP_PASSWORD', `'${made(9, LOWER)}'   # the mail account`), 'secret in an environment assignment', made(9, LOWER));
  one(env('DBPASSWORD', 'tr0ub4dor'), 'secret in an environment assignment', 'tr0ub4dor');
  one(env('SERVICE_API_KEY', value), 'secret in an environment assignment', value);
  // placeholders, references and settings
  for (const rest of ['', '""', 'changeme', '<your token>', '${OTHER_TOKEN}', '$(aws sts get-session-token)', '...', 'xxxxxxxxxxxxxxxx', 'your-token-here', '3600', 'true']) {
    none(env('SERVICE_TOKEN', rest));
  }
  none(env('TOKEN_TTL_SECONDS', value));   // the name does not end in what a secret is called
  none(env('AWS_REGION', 'us-east-1'));
  none(`const SERVICE_TOKEN = '${value}';`);
  none(`  if (SERVICE_TOKEN === '${value}') {`);
  // YAML spells it NAME: value, and only YAML does
  one(`  SERVICE_TOKEN: ${value}`, 'secret in an environment assignment', value, '.github/workflows/ci.yml');
  none('  SERVICE_TOKEN: ${{ secrets.SERVICE_TOKEN }}', '.github/workflows/ci.yml');
  none(`  SERVICE_TOKEN: '${made(12, LOWER)}',`, 'web/src/thing.ts');
});

test('Cognito ids', () => {
  const pool = 'us-east-1' + '_' + made(9, UPPER + LOWER + DIGIT);
  one(`USER_POOL_ID: '${pool}'`, 'Cognito user pool id', pool);
  one(`https://cognito-idp.us-east-1.amazonaws.com/${pool}/.well-known/jwks.json`, 'Cognito user pool id', pool);
  one('eu-west-2' + '_' + made(9, UPPER + LOWER + DIGIT), 'Cognito user pool id', 'eu-west-2_');
  none('us-east-1_XXXXXXXXX');
  none('us-east-1_EXAMPLE12');
  none('the region is us-east-1, the stage us-east-1_dev');
  none(`${pool}x`);                        // ten characters after the region is not a pool id
  const client = made(26, LOWER + DIGIT);
  one(`clientId: '${client}',`, 'Cognito app client id', client);
  one(`USER_POOL_CLIENT_ID=${client}`, 'Cognito app client id', client);
  one(`"aud": "${client}"`, 'Cognito app client id', client);
  none(`const etag = '${client}';`);       // 26 characters without a client-id name are anything
  none("clientId: 'xxxxxxxxxxxxxxxxxxxxxxxxxx'");
  none(`clientId: '${made(26, LOWER)}'`);  // a word, not an id
});

test('ARNs that carry an account id', () => {
  const account = '2109' + '8765' + '4321';
  const arn = (id: string): string => 'arn:aws:iam:' + `:${id}:role/deployer`;
  const hits = findSecrets('docs/deploy.md', `role: ${arn(account)}`);
  assert.deepEqual(hits, [{ what: 'ARN with an account id', shown: '210987…', account }]);
  // in an ARN the digits are an account id even when they look like a date
  assert.equal(findSecrets('docs/deploy.md', 'arn:aws:dynamodb:us-east-1:' + '2026' + '0101' + '1200' + ':table/Family').length, 1);
  none(arn('123456789012'));
  none(arn('111111111111'));
  none('arn:aws:s3:::family-archive/sources/*');
  none('arn:aws:iam::aws:policy/ReadOnlyAccess');
  none(`an order number ${account} in prose`);   // check-public reports that one itself, as an account id
});

test('never more than six characters of what was found', () => {
  assert.equal(mask('abcdefghij'), 'abcdef…');
  assert.equal(mask('abc'), 'abc…');
  const line = ['AK' + 'IA' + made(16, UPPER + DIGIT), 'gh' + 'p_' + made(36, LOWER + DIGIT), 'us-east-1' + '_' + made(9, LOWER + DIGIT)].join(' ');
  const hits = findSecrets('README.md', line);
  assert.equal(hits.length, 3);
  for (const h of hits) assert.match(h.shown, /^.{1,6}…$/u);
});

test('what stands for a value is not one', () => {
  for (const v of ['', '  ', 'changeme', 'CHANGE_ME', '<token>', '${TOKEN}', '$TOKEN', 'abc...', 'abc…', 'xxxxxxxx', '********', 'your-key-here', 'EXAMPLEKEY', 'null']) assert.equal(isPlaceholder(v), true, v);
  for (const v of ['tr0ub4dor', made(20, LOWER + DIGIT), 'correct horse battery staple']) assert.equal(isPlaceholder(v), false, v);
});

test('JavaScript, Python and shell files are not part of this repository', () => {
  for (const f of ['tools/thing.js', 'scripts/thing.mjs', 'infra/jest.config.cjs', 'tools/fetch.py', 'scripts/run.sh', 'web/sw.js', 'a/b/c/Thing.JS', 'x.test.js', 'with space/run me.sh']) {
    assert.match(forbiddenLanguage(f) ?? '', /TypeScript only/, f);
  }
  assert.match(forbiddenLanguage('tools/fetch.py') ?? '', /^Python \(\.py\)/);
  assert.match(forbiddenLanguage('scripts/run.sh') ?? '', /^a shell script \(\.sh\)/);
  for (const f of ['tools/build.ts', 'web/src/app.ts', 'infra/lib/site.d.ts', 'package.json', 'web/geo/states-10m.json', 'README.md', '.github/workflows/ci.yml',
    'web/css/app.css', 'web/index.html', 'docs/js', 'sh', 'notes.js.md', 'tools/python.txt', 'sample/research/rowan-thorne/people.jsonl', '.gitignore', 'constructor']) {
    assert.equal(forbiddenLanguage(f), null, f);
  }
});
