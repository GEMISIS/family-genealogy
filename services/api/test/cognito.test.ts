/**
 * The Cognito adapter against a stand-in that behaves as Cognito does for an app client with a secret: every
 * call on the client has to prove it, over the username that call is about, or is refused. No network.
 */
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CognitoAuthProvider, secretHash } from '../src/aws/cognito';

/* eslint-disable @typescript-eslint/no-explicit-any */
const POOL = 'us-east-1_example';
const CLIENT = 'exampleclient';
const SECRET = 'example-secret-of-the-app-client';
const EMAIL = 'bea@family.test';
const SUB = '0f1e2d3c-4b5a-4968-8776-655443322110';
const PASSWORD = 'Correct-Horse-9';
const hashOver = (username: string) => createHmac('sha256', SECRET).update(username + CLIENT).digest('base64');
const jwt = (claims: object) => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
const RESULT = { IdToken: jwt({ sub: SUB, email: EMAIL }), RefreshToken: 'cognito.refresh.token', AccessToken: 'access', ExpiresIn: 3600 };
const refused = (message: string) => Object.assign(new Error(message), { name: 'NotAuthorizedException' });

/** `answers`: what each command is answered with, by its name; an Error is thrown. `secret` null: a client without one. */
function world(answers: Record<string, any> = {}, first: string | null = SECRET, emailCodes = false) {
  let secret = first, clock = 0;
  const log: { event: string; fields?: Record<string, unknown> }[] = [];
  const sent: { name: string; input: any }[] = [];
  const client = {
    send: async (command: any) => {
      const name = command.constructor.name.replace(/Command$/, '') as string;
      const input = command.input;
      sent.push({ name, input });
      if (name === 'DescribeUserPoolClient') {
        const answer = answers[name];
        if (answer instanceof Error) throw answer;
        return { UserPoolClient: secret === null ? {} : { ClientSecret: secret } };
      }
      if (input.ClientId !== undefined && secret !== null) {
        const p = input.AuthParameters ?? input.ChallengeResponses;
        const username = p ? (p.USERNAME ?? SUB) : input.Username;
        const good = name === 'RevokeToken' ? input.ClientSecret === secret : (p ? p.SECRET_HASH : input.SecretHash) === secretHash(username, CLIENT, secret);
        if (!good) throw refused(`Unable to verify secret hash for client ${CLIENT}`);
      }
      const answer = typeof answers[name] === 'function' ? answers[name](input) : answers[name];
      if (answer instanceof Error) throw answer;
      return answer ?? {};
    },
  };
  return { sent, auth: new CognitoAuthProvider(POOL, CLIENT, client as never, { emailCodes, now: () => clock, log: (event, fields) => log.push({ event, fields }) }), log, change: (to: string) => { secret = to; }, advance: (ms: number) => { clock += ms; }, of: (name: string) => sent.filter((s) => s.name === name).map((s) => s.input) };
}
const USER = { Username: SUB, UserStatus: 'CONFIRMED', Enabled: true, UserAttributes: [{ Name: 'sub', Value: SUB }, { Name: 'email', Value: EMAIL }] };

describe('the secret of the app client', () => {
  it('makes the hash Cognito documents', () => {
    // the value openssl gives: printf '%s' 'testuser1example23456789' | openssl dgst -sha256 -hmac 'abc123' -binary | base64
    expect(secretHash('testuser', '1example23456789', 'abc123')).toBe('aVhWhVJHUXH1wzrjvelpjWUoMuERXKejgDOMKZhDI8s=');
  });

  it('is read from Cognito once, for many calls at a time, and again only after a failure', async () => {
    const w = world();
    await Promise.all([w.auth.forgot(EMAIL), w.auth.revoke(`${SUB}.a`), w.auth.reset(EMAIL, '123456', PASSWORD)]);
    await w.auth.revoke(`${SUB}.b`);
    expect(w.of('DescribeUserPoolClient')).toEqual([{ UserPoolId: POOL, ClientId: CLIENT }]);

    const answers: Record<string, any> = { DescribeUserPoolClient: refused('no') };
    const bad = world(answers);
    // not a wrong password: the site is at fault, and says so with an error that holds no detail of the client
    await expect(bad.auth.login(EMAIL, PASSWORD)).rejects.toThrow(/^the app client could not be read \(NotAuthorizedException\)$/);
    delete answers.DescribeUserPoolClient;
    answers.AdminInitiateAuth = { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' };
    await expect(bad.auth.login(EMAIL, PASSWORD)).resolves.toMatchObject({ step: 'totp' });
  });

  it('a hash Cognito does not accept is an error, never "wrong password"; a wrong password still is one', async () => {
    const w = world({ AdminInitiateAuth: refused(`Unable to verify secret hash for client ${CLIENT}`) });
    await expect(w.auth.login(EMAIL, PASSWORD)).rejects.toMatchObject({ name: 'NotAuthorizedException' });
    await expect(world({ AdminInitiateAuth: refused('Incorrect username or password.') }).auth.login(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('a client without a secret is sent none', async () => {
    const w = world({ AdminInitiateAuth: { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' } }, null);
    await w.auth.login(EMAIL, PASSWORD);
    await w.auth.revoke(`${SUB}.token`);
    expect(w.of('AdminInitiateAuth')[0].AuthParameters).toEqual({ USERNAME: EMAIL, PASSWORD });
    expect(w.of('RevokeToken')).toEqual([{ ClientId: CLIENT, Token: 'token' }]);
  });
});

describe('a secret that was changed while a function was warm', () => {
  const LATER = 'example-secret-after-the-change';
  const challenge = { AdminInitiateAuth: (i: any) => (i.AuthFlow === 'REFRESH_TOKEN_AUTH' ? { AuthenticationResult: RESULT } : { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' }) };
  const calls: [string, (w: ReturnType<typeof world>) => Promise<unknown>, string][] = [
    ['signing in', (w) => w.auth.login(EMAIL, PASSWORD), 'AdminInitiateAuth'],
    ['renewing', (w) => w.auth.refresh(`${SUB}.token`), 'AdminInitiateAuth'],
    ['a reset', (w) => w.auth.reset(EMAIL, '123456', PASSWORD), 'ConfirmForgotPassword'],
    ['asking for a reset', (w) => w.auth.forgot(EMAIL), 'ForgotPassword'],
    ['signing out', (w) => w.auth.revoke(`${SUB}.token`), 'RevokeToken'],
  ];
  for (const [what, run, command] of calls) {
    it(`${what}: is read again, and the call goes through`, async () => {
      const w = world(challenge);
      await w.auth.revoke(`${SUB}.first`);
      w.change(LATER);
      w.advance(3600_000);
      const before = w.of(command).length;
      await run(w);
      expect(w.of('DescribeUserPoolClient')).toHaveLength(2);
      expect(w.of(command).length - before).toBe(2);
      expect(w.log).toEqual([]);
      await run(w);
      expect(w.of('DescribeUserPoolClient')).toHaveLength(2);
    });
  }

  it('cookies that name somebody else do not have it read again and again', async () => {
    const w = world(challenge);
    w.advance(3600_000);
    const other = `${SUB.replace(/^0/, '1')}.token`;
    const wrong = world({ AdminInitiateAuth: refused('Unable to verify secret hash for client x') });
    for (let i = 0; i < 20; i++) await expect(wrong.auth.refresh(other)).rejects.toMatchObject({ code: 'invalid' });
    wrong.advance(61_000);
    for (let i = 0; i < 20; i++) await expect(wrong.auth.refresh(other)).rejects.toMatchObject({ code: 'invalid' });
    expect(wrong.of('DescribeUserPoolClient')).toHaveLength(2);
    // the secret was the same: nothing is sent a second time
    expect(wrong.of('AdminInitiateAuth')).toHaveLength(40);
  });

  it('a revoke that could not be sent is logged, by the name of the error only, and stops nobody', async () => {
    const w = world({ RevokeToken: Object.assign(new Error(`cannot reach it for ${EMAIL}`), { name: 'TimeoutError' }) });
    await w.auth.revoke(`${SUB}.token`);
    expect(w.log).toEqual([{ event: 'revoke_failed', fields: { name: 'TimeoutError' } }]);
  });
});

describe('asking for a reset does the same whether the address has an account or not', () => {
  const none = Object.assign(new Error('x'), { name: 'UserNotFoundException' });
  const known = (i: any) => (i.Username === EMAIL ? { ...USER, UserMFASettingList: ['SOFTWARE_TOKEN_MFA'] } : none);
  it('the same calls', async () => {
    const [a, b] = [world({ AdminGetUser: known }), world({ AdminGetUser: known })];
    await a.auth.forgot(EMAIL);
    await b.auth.forgot('nobody@family.test');
    expect(a.sent.map((s) => s.name)).toEqual(['DescribeUserPoolClient', 'AdminGetUser', 'ForgotPassword']);
    expect(b.sent.map((s) => s.name)).toEqual(a.sent.map((s) => s.name));
  });
  it('the same answer when something is wrong', async () => {
    const down = Object.assign(new Error('down'), { name: 'ServiceUnavailable' });
    for (const answers of [{ DescribeUserPoolClient: down }, { ForgotPassword: down }]) {
      const got = [];
      for (const email of [EMAIL, 'nobody@family.test']) got.push(await world({ AdminGetUser: known, ...answers }).auth.forgot(email).then(() => 'ok', (e: Error) => `${e.name}: ${e.message}`));
      expect(got[1]).toBe(got[0]);
    }
  });
});

describe('every call on the app client proves the secret', () => {
  it('sign-in: the password over the address typed, the second step over the username Cognito names', async () => {
    const w = world({ AdminInitiateAuth: { ChallengeName: 'SELECT_MFA_TYPE', Session: 's1', ChallengeParameters: { USER_ID_FOR_SRP: SUB, MFAS_CAN_SELECT: '["SOFTWARE_TOKEN_MFA","EMAIL_OTP"]' } }, AdminRespondToAuthChallenge: (i: any) => (i.ChallengeName === 'SELECT_MFA_TYPE' ? { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's2', ChallengeParameters: { USER_ID_FOR_SRP: SUB } } : { AuthenticationResult: RESULT }) });
    const first = await w.auth.login(EMAIL, PASSWORD);
    expect(w.of('AdminInitiateAuth')).toEqual([{ UserPoolId: POOL, ClientId: CLIENT, AuthFlow: 'ADMIN_USER_PASSWORD_AUTH', AuthParameters: { USERNAME: EMAIL, PASSWORD, SECRET_HASH: hashOver(EMAIL) } }]);
    const tokens = await w.auth.answerCode(await w.auth.chooseFactor(first, 'totp'), '123456');
    expect(w.of('AdminRespondToAuthChallenge').map((i) => [i.ChallengeName, i.ChallengeResponses])).toEqual([
      ['SELECT_MFA_TYPE', { USERNAME: SUB, ANSWER: 'SOFTWARE_TOKEN_MFA', SECRET_HASH: hashOver(SUB) }],
      ['SOFTWARE_TOKEN_MFA', { USERNAME: SUB, SOFTWARE_TOKEN_MFA_CODE: '123456', SECRET_HASH: hashOver(SUB) }],
    ]);
    // what the browser keeps names the user, for the refresh
    expect(tokens).toEqual({ idToken: RESULT.IdToken, refreshToken: `${SUB}.cognito.refresh.token`, expiresIn: 3600 });
  });

  it('refresh: over the sub, never the address; a cookie that was changed, or is from before, is just signed out', async () => {
    const w = world({ AdminInitiateAuth: { AuthenticationResult: { IdToken: RESULT.IdToken, ExpiresIn: 3600 } } });
    await expect(w.auth.refresh(`${SUB}.cognito.refresh.token`)).resolves.toEqual({ idToken: RESULT.IdToken, expiresIn: 3600 });
    expect(w.of('AdminInitiateAuth')).toEqual([{ UserPoolId: POOL, ClientId: CLIENT, AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: 'cognito.refresh.token', SECRET_HASH: hashOver(SUB) } }]);
    // somebody else's sub in front of the token
    await expect(w.auth.refresh(`${SUB.replace('0', '1')}.cognito.refresh.token`)).rejects.toMatchObject({ code: 'invalid' });
    // the cookie of a session from before the client had a secret: Cognito is not even asked
    const calls = w.sent.length;
    for (const old of ['eyJjdHkiOiJKV1QifQ.a.b.c.d', '', `${EMAIL}.token`]) await expect(w.auth.refresh(old)).rejects.toMatchObject({ code: 'invalid' });
    await w.auth.revoke('eyJjdHkiOiJKV1QifQ.a.b.c.d');
    expect(w.sent).toHaveLength(calls);
    // a pool that rotates them: the new one is handed out the same way
    const rotating = world({ AdminInitiateAuth: { AuthenticationResult: RESULT } });
    expect((await rotating.auth.refresh(`${SUB}.old`)).refreshToken).toBe(`${SUB}.cognito.refresh.token`);
  });

  it('sign-out: with the secret itself, and the token as Cognito knows it', async () => {
    const w = world();
    await w.auth.revoke(`${SUB}.cognito.refresh.token`);
    expect(w.of('RevokeToken')).toEqual([{ ClientId: CLIENT, ClientSecret: SECRET, Token: 'cognito.refresh.token' }]);
  });

  it('no reset code for someone with no second step yet where codes go by email: the mailbox alone would be enough', async () => {
    const codes = world({ AdminGetUser: USER }, SECRET, true);
    await codes.auth.forgot(EMAIL);
    expect(codes.of('ForgotPassword')).toEqual([]);
    // with an authenticator app the mailbox is not the second step, and where codes do not go by email the first sign-in sets an app up
    const app = world({ AdminGetUser: { ...USER, UserMFASettingList: ['SOFTWARE_TOKEN_MFA'] } }, SECRET, true);
    await app.auth.forgot(EMAIL);
    expect(app.of('ForgotPassword')).toHaveLength(1);
    const off = world({ AdminGetUser: USER }, SECRET, false);
    await off.auth.forgot(EMAIL);
    expect(off.of('ForgotPassword')).toHaveLength(1);
  });

  it('password reset: both calls, over the address they name', async () => {
    const w = world({ AdminGetUser: USER });
    await w.auth.forgot(EMAIL);
    await w.auth.reset(EMAIL, '123456', PASSWORD);
    expect(w.of('ForgotPassword')).toEqual([{ ClientId: CLIENT, SecretHash: hashOver(EMAIL), Username: EMAIL }]);
    expect(w.of('ConfirmForgotPassword')).toEqual([{ ClientId: CLIENT, SecretHash: hashOver(EMAIL), Username: EMAIL, ConfirmationCode: '123456', Password: PASSWORD }]);
  });

  it('registration: the emailed code, a new password for a temporary one, and setting up an authenticator', async () => {
    const w = world({
      AdminGetUser: USER,
      AdminInitiateAuth: { ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 's1', ChallengeParameters: { USER_ID_FOR_SRP: SUB } },
      AdminRespondToAuthChallenge: (i: any) => (i.ChallengeName === 'NEW_PASSWORD_REQUIRED' ? { ChallengeName: 'MFA_SETUP', Session: 's2', ChallengeParameters: { USER_ID_FOR_SRP: SUB, MFAS_CAN_SETUP: '["SOFTWARE_TOKEN_MFA"]' } } : { AuthenticationResult: RESULT }),
      AssociateSoftwareToken: { SecretCode: 'KEY', Session: 's3' },
      VerifySoftwareToken: { Status: 'SUCCESS', Session: 's4' },
    });
    await w.auth.confirm(EMAIL, 'Temp-Code-123', PASSWORD);
    expect(w.of('AdminInitiateAuth')[0].AuthParameters).toEqual({ USERNAME: EMAIL, PASSWORD: 'Temp-Code-123', SECRET_HASH: hashOver(EMAIL) });
    const setup = await w.auth.newPassword(await w.auth.login(EMAIL, 'Temp-Code-123'), PASSWORD);
    const { pending } = await w.auth.beginTotp(setup);
    expect(await w.auth.finishTotp(pending, '123456')).toMatchObject({ refreshToken: `${SUB}.cognito.refresh.token` });
    expect(w.of('AdminRespondToAuthChallenge').map((i) => [i.ChallengeName, i.Session, i.ChallengeResponses.SECRET_HASH])).toEqual([['NEW_PASSWORD_REQUIRED', 's1', hashOver(SUB)], ['MFA_SETUP', 's4', hashOver(SUB)]]);
  });

  it('a pool that hands out one-time tokens to enrol with: the refresh token among them is revoked, with the secret', async () => {
    const w = world({ AdminInitiateAuth: { AuthenticationResult: RESULT }, AdminGetUser: USER });
    expect(await w.auth.login(EMAIL, PASSWORD)).toMatchObject({ step: 'setup', via: 'token' });
    expect(w.of('RevokeToken')).toEqual([{ ClientId: CLIENT, ClientSecret: SECRET, Token: 'cognito.refresh.token' }]);
  });
});

describe('a pool that sends sign-in codes by email', () => {
  const MAIL = { SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false }, EmailMfaSettings: { Enabled: true, PreferredMfa: true } };
  const named = (w: ReturnType<typeof world>) => w.sent.map((s) => s.name).filter((n) => n !== 'DescribeUserPoolClient');
  const code = { ChallengeName: 'EMAIL_OTP', Session: 's9', ChallengeParameters: { USER_ID_FOR_SRP: SUB, CODE_DELIVERY_DESTINATION: 'b***@e***' } };
  const setup = { ChallengeName: 'MFA_SETUP', Session: 's2', ChallengeParameters: { USER_ID_FOR_SRP: SUB, MFAS_CAN_SETUP: '["SOFTWARE_TOKEN_MFA"]' } };

  it('a registration that is finished has them chosen before its first sign-in: what Cognito does without a preference is not left to chance', async () => {
    const w = world({ AdminInitiateAuth: { ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 's1', ChallengeParameters: { USER_ID_FOR_SRP: SUB } } }, SECRET, true);
    await w.auth.confirm(EMAIL, 'Temp-Code-123', PASSWORD);
    expect(named(w)).toEqual(['AdminInitiateAuth', 'AdminSetUserPassword', 'AdminUpdateUserAttributes', 'AdminSetUserMFAPreference']);
    expect(w.of('AdminSetUserMFAPreference')[0]).toEqual({ UserPoolId: POOL, Username: EMAIL, ...MAIL });
  });

  it('an invited person: made without an email from Cognito, with their password, the address verified, and codes by email; or not at all', async () => {
    const missing = Object.assign(new Error('no'), { name: 'UserNotFoundException' });
    const made = { AdminGetUser: missing, AdminCreateUser: { User: { Username: SUB, Attributes: [{ Name: 'sub', Value: SUB }] } } };
    const input = { email: EMAIL, givenName: 'Bea', familyName: 'Alder' };
    const w = world(made, SECRET, true);
    expect(await w.auth.createInvited(input, PASSWORD)).toEqual({ outcome: 'created', sub: SUB });
    expect(named(w)).toEqual(['AdminGetUser', 'AdminCreateUser', 'AdminSetUserPassword', 'AdminSetUserMFAPreference']);
    expect(w.of('AdminCreateUser')[0]).toMatchObject({ MessageAction: 'SUPPRESS', UserAttributes: expect.arrayContaining([{ Name: 'email_verified', Value: 'true' }]) });
    expect(w.of('AdminCreateUser')[0].TemporaryPassword).not.toBe(PASSWORD);
    expect(w.of('AdminSetUserPassword')[0]).toMatchObject({ Username: SUB, Password: PASSWORD, Permanent: true });

    const weak = world({ ...made, AdminSetUserPassword: Object.assign(new Error('no'), { name: 'InvalidPasswordException' }) }, SECRET, true);
    await expect(weak.auth.createInvited(input, PASSWORD)).rejects.toMatchObject({ code: 'password' });
    expect(named(weak).at(-1)).toBe('AdminDeleteUser');

    const there = world({ AdminGetUser: USER }, SECRET, true);
    expect(await there.auth.createInvited(input, PASSWORD)).toEqual({ outcome: 'exists' });
    expect(named(there)).toEqual(['AdminGetUser']);
  });

  it('a sign-in that Cognito sends to set something up gets them there and then; one with an authenticator is left alone', async () => {
    let asked = 0;
    const w = world({ AdminInitiateAuth: () => (asked++ ? code : setup) }, SECRET, true);
    expect(await w.auth.login(EMAIL, PASSWORD)).toMatchObject({ step: 'email', sentTo: 'b***@e***' });
    expect(named(w)).toEqual(['AdminInitiateAuth', 'AdminSetUserMFAPreference', 'AdminInitiateAuth']);

    const app = world({ AdminInitiateAuth: { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's2', ChallengeParameters: { USER_ID_FOR_SRP: SUB } } }, SECRET, true);
    expect((await app.auth.login(EMAIL, PASSWORD)).step).toBe('totp');
    expect(named(app)).toEqual(['AdminInitiateAuth']);

  });

  it('a code by email is not offered to somebody with an authenticator only because they have an address', async () => {
    const select = { ChallengeName: 'SELECT_MFA_TYPE', Session: 's2', ChallengeParameters: { USER_ID_FOR_SRP: SUB, MFAS_CAN_SELECT: '["SOFTWARE_TOKEN_MFA","EMAIL_OTP"]' } };
    for (const [list, factors] of [[undefined, ['totp']], [['SOFTWARE_TOKEN_MFA'], ['totp']], [['SOFTWARE_TOKEN_MFA', 'EMAIL_OTP'], ['totp', 'email']]] as const) {
      const w = world({ AdminInitiateAuth: select, AdminGetUser: { ...USER, UserMFASettingList: list } }, SECRET, true);
      expect((await w.auth.login(EMAIL, PASSWORD)).factors).toEqual(factors);
      expect(w.of('AdminSetUserMFAPreference')).toEqual([]);
    }
  });

  it('a new password for a temporary one: only when Cognito itself says that nothing is set up, never over an authenticator the site has no record of', async () => {
    let asked = 0;
    const temporary = { ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 's1', ChallengeParameters: { USER_ID_FOR_SRP: SUB } };
    const w = world({ AdminInitiateAuth: () => (asked++ ? code : temporary), AdminRespondToAuthChallenge: setup }, SECRET, true);
    expect((await w.auth.newPassword(await w.auth.login(EMAIL, 'Temp-Code-123'), PASSWORD)).step).toBe('email');
    expect(named(w)).toEqual(['AdminInitiateAuth', 'AdminRespondToAuthChallenge', 'AdminSetUserMFAPreference', 'AdminInitiateAuth']);
    const app = world({ AdminInitiateAuth: temporary, AdminRespondToAuthChallenge: { ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's2', ChallengeParameters: { USER_ID_FOR_SRP: SUB } } }, SECRET, true);
    expect((await app.auth.newPassword(await app.auth.login(EMAIL, 'Temp-Code-123'), PASSWORD)).step).toBe('totp');
    expect(app.of('AdminSetUserMFAPreference')).toEqual([]);
  });

  it('a preference Cognito refuses ends the sign-in, and helping somebody in changes nothing', async () => {
    const no = { AdminSetUserMFAPreference: Object.assign(new Error('no'), { name: 'InvalidParameterException' }) };
    const w = world({ AdminInitiateAuth: setup, ...no }, SECRET, true);
    await expect(w.auth.login(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'no_factor' });
    expect(w.log).toEqual([{ event: 'email_codes_not_set', fields: { name: 'InvalidParameterException' } }]);
    await expect(w.auth.resetMfa(SUB)).rejects.toMatchObject({ code: 'no_factor' });
    expect(named(w)).not.toContain('AdminDeleteSoftwareToken');
    expect(named(w)).not.toContain('AdminUserGlobalSignOut');
    // set, and Cognito still asks for a setup: the same
    await expect(world({ AdminInitiateAuth: setup }, SECRET, true).auth.login(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'no_factor' });
    // one-time tokens to enrol with are no way round it either
    await expect(world({ AdminInitiateAuth: { AuthenticationResult: RESULT }, AdminGetUser: USER, ...no }, SECRET, true).auth.login(EMAIL, PASSWORD)).rejects.toMatchObject({ code: 'no_factor' });
  });

  it('a refresh cookie acts on the account it is said to be for, and on nothing when the token is another\'s', async () => {
    const other = '1f1e2d3c-4b5a-4968-8776-655443322110';
    const answers = { AdminInitiateAuth: { AuthenticationResult: { ...RESULT, AccessToken: 'access-1' } }, AssociateSoftwareToken: { SecretCode: 'KEY' }, VerifySoftwareToken: { Status: 'SUCCESS' } };
    const held = `${SUB}.cognito.refresh.token`;
    const w = world(answers, SECRET, true);
    for (const run of [() => w.auth.beginApp(other, held), () => w.auth.finishApp(other, held, '123456', { emailBackup: false }), () => w.auth.changePassword(other, held, PASSWORD, PASSWORD), () => w.auth.checkPassword(other, held, PASSWORD)]) await expect(run()).rejects.toMatchObject({ code: 'invalid' });
    for (const name of ['AssociateSoftwareToken', 'VerifySoftwareToken', 'ChangePassword', 'AdminSetUserMFAPreference']) expect(w.of(name), name).toEqual([]);
    // and should Cognito take a cookie whose name was changed, whose token it is counts
    const lax = world(answers, null, true);
    await expect(lax.auth.refresh(`${other}.cognito.refresh.token`)).rejects.toMatchObject({ code: 'invalid' });
    expect(await lax.auth.checkPassword(SUB, held, PASSWORD)).toBe(true);
    expect(lax.of('ChangePassword')).toEqual([{ AccessToken: 'access-1', PreviousPassword: PASSWORD, ProposedPassword: PASSWORD }]);
  });

  it('an app added to an account that is signed in: with the session\'s own access token, and the preference said in so many words', async () => {
    const w = world({ AdminInitiateAuth: { AuthenticationResult: { ...RESULT, AccessToken: 'access-1' } }, AssociateSoftwareToken: { SecretCode: 'KEY' }, VerifySoftwareToken: { Status: 'SUCCESS' } }, SECRET, true);
    const held = `${SUB}.cognito.refresh.token`;
    expect(await w.auth.beginApp(SUB, held)).toEqual({ secret: 'KEY' });
    await w.auth.finishApp(SUB, held, '123456', { emailBackup: false });
    expect(w.of('AssociateSoftwareToken')).toEqual([{ AccessToken: 'access-1' }]);
    expect(w.of('VerifySoftwareToken')[0]).toMatchObject({ AccessToken: 'access-1', UserCode: '123456' });
    expect(w.of('AdminSetUserMFAPreference')).toEqual([{ UserPoolId: POOL, Username: SUB, SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true }, EmailMfaSettings: { Enabled: false, PreferredMfa: false } }]);
    await expect(w.auth.beginApp(SUB, 'nonsense')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('helping somebody in again: the authenticator goes and codes by email are what is left', async () => {
    const w = world({}, SECRET, true);
    await w.auth.resetMfa(SUB);
    expect(w.of('AdminSetUserMFAPreference')).toEqual([{ UserPoolId: POOL, Username: SUB, ...MAIL }]);
    expect(named(w)).toEqual(['AdminSetUserMFAPreference', 'AdminDeleteSoftwareToken', 'AdminUserGlobalSignOut']);
  });
});
