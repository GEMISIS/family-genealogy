import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invitationEmail, signInCodeEmail, verificationEmail } from './email-templates';

const site = { siteTitle: 'Family history', siteUrl: 'https://family.example.org' };
const nasty = { siteTitle: 'Acme <b> & "Sons"', siteUrl: 'https://family.example.org/' };

const cases = [
  ['invitation', invitationEmail, true],
  ['verification', verificationEmail, false],
  ['sign-in code', signInCodeEmail, false],
] as const;

for (const [name, make, needsUsername] of cases) {
  test(`${name} email meets Cognito's rules and stays plain`, () => {
    const { subject, body } = make(site);
    assert.equal(body.split('{####}').length - 1, 1, '{####} exactly once');
    assert.equal(body.includes('{username}'), needsUsername);
    assert.ok(body.length >= 6 && body.length < 12000, `length ${body.length}`);
    assert.ok(subject.length > 0 && subject.length <= 140);
    assert.ok(subject.includes('Family history'));
    assert.ok(!/<script/i.test(body));
    assert.ok(!body.includes('http://'));
    assert.ok(!/\ssrc=/i.test(body));
    assert.ok(body.includes('https://family.example.org/login') || body.includes('https://family.example.org/forgot-password'));
    assert.ok(!body.includes('/#'), 'clean addresses, not the old hash ones');
  });
  test(`${name} email escapes the title`, () => {
    const { subject, body } = make(nasty);
    assert.ok(!body.includes('<b>'));
    assert.ok(body.includes('Acme &lt;b&gt; &amp; &quot;Sons&quot;'));
    assert.ok(subject.includes('Acme <b> & "Sons"'), 'subject is plain text');
    assert.ok(!body.includes('.org//'));
  });
}

test('the email of a new account says what its second step is', () => {
  assert.match(invitationEmail(site).body, /authenticator app on your phone/);
  const codes = invitationEmail({ ...site, emailCodes: true }).body;
  assert.doesNotMatch(codes, /authenticator/);
  assert.match(codes, /sign-in code we then email you/);
});
