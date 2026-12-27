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
function world(answers: Record<string, any> = {}, secret: string | null = SECRET) {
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
        const good = name === 'RevokeToken' ? input.ClientSecret === secret : (p ? p.SECRET_HASH : input.SecretHash) === hashOver(username);
        if (!good) throw refused(`Unable to verify secret hash for client ${CLIENT}`);
      }
      const answer = typeof answers[name] === 'function' ? answers[name](input) : answers[name];
      if (answer instanceof Error) throw answer;
      return answer ?? {};
    },
  };
  return { sent, auth: new CognitoAuthProvider(POOL, CLIENT, client as never, { emailCodes: true }), of: (name: string) => sent.filter((s) => s.name === name).map((s) => s.input) };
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
    expect(await w.auth.finishTotp(pending, '123456', { emailBackup: false })).toMatchObject({ refreshToken: `${SUB}.cognito.refresh.token` });
    expect(w.of('AdminRespondToAuthChallenge').map((i) => [i.ChallengeName, i.Session, i.ChallengeResponses.SECRET_HASH])).toEqual([['NEW_PASSWORD_REQUIRED', 's1', hashOver(SUB)], ['MFA_SETUP', 's4', hashOver(SUB)]]);
  });

  it('a pool that hands out one-time tokens to enrol with: the refresh token among them is revoked, with the secret', async () => {
    const w = world({ AdminInitiateAuth: { AuthenticationResult: RESULT }, AdminGetUser: USER });
    expect(await w.auth.login(EMAIL, PASSWORD)).toMatchObject({ step: 'setup', via: 'token' });
    expect(w.of('RevokeToken')).toEqual([{ ClientId: CLIENT, ClientSecret: SECRET, Token: 'cognito.refresh.token' }]);
  });
});
