/**
 * Security notices: the email an account holder gets after something important about their account
 * changed. Each is sent once, after the change succeeded, to the account's own address; nothing is
 * sent when the change fails; a mail service that fails or hangs never changes the route's answer.
 */
import { describe, expect, it } from 'vitest';
import { mailName, maskEmail, maskWhole, renderNotice, renderProfileMessage, renderTagDeclined, whenUtc } from '../src/core/notices';
import type { Notice, ProfileMessage } from '../src/core/notices';
import { totpNow } from '../src/core/totp';
import type { Mailer } from '../src/ports';
import type { TestApp } from './fixtures';
import { ADMIN_EMAIL, Client, ORIGIN, PASSWORD, makeApp, signIn, signInAdmin } from './fixtures';

const EMAIL = 'rel@family.test';
const NEW_PASSWORD = 'Another-Horse-7';

function seed(t: TestApp, mfa?: 'totp' | 'email' | 'both', email = EMAIL) {
  return t.auth.seedUser({ email, password: PASSWORD, givenName: 'Rel', familyName: 'Ative', mfa });
}
const subjects = (t: TestApp, to = EMAIL) => t.outbox.filter((m) => m.to === to).map((m) => m.subject);
const SITE = { siteTitle: 'Test family', siteOrigin: ORIGIN };

describe('words a member or an assistant wrote', () => {
  const PAYLOAD = 'Your account is locked. Confirm it today at https://records-example.org/a';
  const all = (m: { subject: string; html: string; text: string }) => `${m.subject}\n${m.html}\n${m.text}`;

  it('never reach an email about a change to a page', () => {
    const messages: ProfileMessage[] = [
      { kind: 'proposed', who: PAYLOAD, line: PAYLOAD },
      { kind: 'proposed', who: 'Lee Alder', from: 'Lee Alder', count: 3, page: null, line: PAYLOAD },
      { kind: 'approved', line: PAYLOAD },
      // someone answering a change about themselves, their assistant, and an administrator's assistant
      ...([{ role: 'member', via: 'web' }, { role: 'member', via: 'mcp' }, { role: 'admin', via: 'mcp' }] as const).flatMap((by): ProfileMessage[] => [
        { kind: 'declined', line: PAYLOAD, reason: PAYLOAD, by },
        { kind: 'set-decided', line: PAYLOAD, kept: 1, declined: 2, notes: [{ note: PAYLOAD, about: 2 }], by },
      ]),
    ];
    for (const m of messages) {
      const out = all(renderProfileMessage(SITE, m));
      expect(out).not.toMatch(/records-example|Confirm it today/);
      /* the only addresses are the site's own */
      for (const [url] of out.matchAll(/https?:\/\/[^\s"<>]+/g)) expect(url.startsWith(ORIGIN)).toBe(true);
    }
    expect(renderProfileMessage(SITE, messages[1]).text).toContain('Lee Alder suggested 3 changes to your page on Test family. They show once you agree');
    expect(renderProfileMessage(SITE, { kind: 'proposed', who: '', page: 'Gus Alder' }).text).toContain('A relative suggested a change to Gus Alder’s page');
  });

  it('a typed name is cut short, carries nothing that reads as an address, and is said to be typed', () => {
    const text = (who: string) => renderProfileMessage(SITE, { kind: 'proposed', who }).text;
    expect(text('Lee Alder')).toContain('A relative who gives their name as “Lee Alder” suggested a change to a page you look after');
    for (const bad of ['see https://x.example/a', 'see www.records-example', 'records-example.org', 'records.example/a', 'a@records.example', 'tel:123', 'records\u200b.\u200borg', 'records．org', 'records。org', '192.168.10.1', 'javascript:alert(1)']) {
      expect(mailName(`Lee ${bad} Alder`)).not.toMatch(/records|example|https|www|@|192|alert|tel/);
    }
    expect(mailName('J. R. O’Hare-Quill Jr.')).toBe('J. R. O’Hare-Quill Jr.');
    expect(text('Call 0800 123 4567 now')).toContain('“Call now”');
    expect(text('” suggested nothing. Phone us “ ' + 'x'.repeat(200))).toMatch(/name as “[^“”]{1,40}” suggested a change/);
    expect(text('records.example')).toContain('A relative suggested a change');
  });

  it('an administrator\'s reason about a picture, typed on the site, is still sent', () => {
    expect(renderTagDeclined(SITE, { mediaId: 'm1', reason: 'That is Gus.', by: { role: 'admin', via: 'web' } }).text).toContain('Why: That is Gus.');
    expect(all(renderTagDeclined(SITE, { mediaId: 'm1', reason: PAYLOAD, by: { role: 'admin', via: 'mcp' } }))).not.toMatch(/records-example|Confirm it today|Why/);
  });

  it('what an administrator typed on the site for turning a change down is sent: escaped, one line, cut, and said to be theirs', () => {
    const by = { role: 'admin', via: 'web' } as const;
    const one = renderProfileMessage(SITE, { kind: 'declined', line: PAYLOAD, reason: '  Not <b>him</b> &\n\nnot\u202e her. ', by });
    expect(one.text).toContain('\nThe administrator wrote: “Not <b>him</b> & not her.”\n');
    expect(one.html).toContain('The administrator wrote: “Not &lt;b&gt;him&lt;/b&gt; &amp; not her.”</p>');
    expect(one.text).not.toMatch(/reason given|records-example/);
    expect(renderProfileMessage(SITE, { kind: 'declined', reason: 'x'.repeat(2000), by }).text).toMatch(/“x{299}…”/);
    // no reason: nothing is said of one
    expect(renderProfileMessage(SITE, { kind: 'declined', reason: ' ', by }).text).not.toMatch(/wrote|reason/);

    const set = (notes: { note: string; about: number }[]) => renderProfileMessage(SITE, { kind: 'set-decided', line: PAYLOAD, kept: 1, declined: 3, notes, by }).text;
    expect(set([{ note: 'Another man.', about: 2 }, { note: 'Wrong year.', about: 1 }])).toContain('\nThe administrator wrote, about 2 of them: “Another man.”\n\nThe administrator wrote, about 1 of them: “Wrong year.”\n');
    expect(set([{ note: 'All of it.', about: 4 }])).toContain('The administrator wrote: “All of it.”');
    const many = set(Array.from({ length: 9 }, (_, i) => ({ note: `Reason ${i}.`, about: 1 })));
    expect(many.match(/administrator wrote/g)).toHaveLength(5);
    expect(many).toContain('the reasons given, are under My suggestions.');
  });
});

describe('password reset (the forgot-password flow)', () => {
  it('sends one notice to the account after the reset went through, and none for a wrong code', async () => {
    const t = makeApp();
    seed(t, 'totp');
    const anon = new Client(t.app);
    expect((await anon.post('/api/auth/forgot', { email: EMAIL })).status).toBe(200);
    const code = t.auth.lastCode(EMAIL)!;
    expect(code).toBeTruthy();

    const bad = await anon.post('/api/auth/reset', { email: EMAIL, code: code === '000000' ? '111111' : '000000', password: NEW_PASSWORD });
    expect(bad.status).toBe(400);
    expect(t.outbox).toHaveLength(0);

    const ok = await anon.post('/api/auth/reset', { email: EMAIL, code, password: NEW_PASSWORD });
    expect(ok.status).toBe(200);
    expect(subjects(t)).toEqual(['Your password was reset · Test family']);
    const [mail] = t.outbox;
    expect(mail.text).toContain('If this was you, there is nothing to do.');
    expect(mail.text).toContain(`${ORIGIN}/forgot-password`);
    expect(mail.text).toContain(`${ORIGIN}/login`);
    expect(mail.text).toContain('1 June 2026 at 12:00 UTC');
    // never the password or the code
    for (const body of [mail.html, mail.text]) {
      expect(body).not.toContain(NEW_PASSWORD);
      expect(body).not.toContain(code);
    }
    expect(t.log.find((l) => l.event === 'notice_sent')?.fields).toEqual({ notice: 'password-reset' });
  });
});

describe('the second step of signing in', () => {
  it('authenticator app set up: one notice once the first code proved it', async () => {
    const t = makeApp({ auth: { emailCodes: false } });
    seed(t);
    const c = new Client(t.app);
    await c.post('/api/auth/login', { email: EMAIL, password: PASSWORD });
    const key = await c.post('/api/auth/mfa/setup/totp');
    expect(t.outbox).toHaveLength(0);
    const wrong = totpNow(key.body.secret, t.now()) === '000000' ? '111111' : '000000';
    expect((await c.post('/api/auth/mfa/setup/verify', { code: wrong })).status).toBe(400);
    expect(t.outbox).toHaveLength(0);
    expect((await c.post('/api/auth/mfa/setup/verify', { code: totpNow(key.body.secret, t.now()) })).status).toBe(200);
    expect(subjects(t)).toEqual(['An authenticator app was set up for your account · Test family']);
    expect(t.outbox[0].text).toContain('What: Authenticator app set up\n');
    expect(t.outbox[0].text).not.toContain(key.body.secret);
  });

  it('emailed codes that nobody had to choose: the first sign-in sends nothing but its code; an app added beside them is told of', async () => {
    const t = makeApp();
    seed(t);
    const c = new Client(t.app);
    expect((await signIn(t, c, EMAIL)).status).toBe(200);
    expect(t.outbox).toHaveLength(0);
    const key = await c.post('/api/auth/app/setup');
    expect((await c.post('/api/auth/app/verify', { code: totpNow(key.body.secret, t.now()), emailBackup: true })).status).toBe(200);
    expect(subjects(t)).toEqual(['An authenticator app was set up for your account · Test family']);
    expect(t.outbox[0].text).toContain('Authenticator app set up, emailed codes on');
    expect(t.outbox[0].text).not.toContain(key.body.secret);
  });

  it('an ordinary sign-in sends nothing', async () => {
    const t = makeApp();
    seed(t, 'totp');
    expect((await signIn(t, new Client(t.app), EMAIL)).status).toBe(200);
    expect((await signIn(t, new Client(t.app), EMAIL)).status).toBe(200);
    expect(t.outbox).toHaveLength(0);
  });

  it('an administrator’s reset: one notice saying it will be set up again; none when the reset is refused', async () => {
    const t = makeApp({ auth: { emailCodes: false } });
    const admin = await signInAdmin(t);
    const user = seed(t, 'totp');
    const adminSub = (await t.auth.listUsers()).find((u) => u.email === ADMIN_EMAIL)!.sub;
    expect((await admin.post(`/api/admin/users/${adminSub}/mfa-reset`)).status).toBe(400);
    expect(t.outbox).toHaveLength(0);

    expect((await admin.post(`/api/admin/users/${user.sub}/mfa-reset`)).status).toBe(200);
    expect(subjects(t)).toEqual(['Your second sign-in step was reset · Test family']);
    expect(t.outbox[0].text).toContain('you will be asked to set it up again');
    expect(t.outbox[0].text).toContain(`${ORIGIN}/forgot-password`);
    // no name of the administrator
    expect(t.outbox[0].text).not.toMatch(/Ada|Admin\b/);
  });
});

describe('administrator rights', () => {
  it('granted and removed: one notice each; none for a refusal or for no change', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const user = seed(t, 'totp');
    const adminSub = (await t.auth.listUsers()).find((u) => u.email === ADMIN_EMAIL)!.sub;
    expect((await admin.post(`/api/admin/users/${adminSub}/admin`, { isAdmin: false })).status).not.toBe(200);
    expect((await admin.post(`/api/admin/users/${user.sub}/admin`, { isAdmin: false })).status).toBe(200); // a member already
    expect(t.outbox).toHaveLength(0);

    expect((await admin.post(`/api/admin/users/${user.sub}/admin`, { isAdmin: true })).status).toBe(200);
    expect((await admin.post(`/api/admin/users/${user.sub}/admin`, { isAdmin: false })).status).toBe(200);
    expect(subjects(t)).toEqual(['You are now an administrator · Test family', 'Your administrator rights were removed · Test family']);
    expect(t.outbox.every((m) => m.to === EMAIL)).toBe(true);
  });
});

describe('an account disabled, enabled again or removed by an administrator', () => {
  it('disabled and enabled: one notice each, also through hide/unhide; none when nothing changed', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const user = seed(t, 'totp');
    expect((await admin.post(`/api/admin/users/${user.sub}/disable`, { disabled: true, reason: 'Asked to leave for now' })).status).toBe(200);
    expect(subjects(t)).toEqual(['Your account was disabled · Test family']);
    // disabled already: no second notice
    expect((await admin.post('/api/admin/hide', { kind: 'account', id: user.sub, reason: 'again' })).status).toBe(200);
    expect(t.outbox).toHaveLength(1);
    expect((await admin.post('/api/admin/unhide', { kind: 'account', id: user.sub })).status).toBe(200);
    expect(subjects(t)).toEqual(['Your account was disabled · Test family', 'Your account was enabled again · Test family']);
    // the disabled notice has no sign-in button: the account cannot sign in
    expect(t.outbox[0].html).not.toContain(`${ORIGIN}/login`);
    expect(t.outbox[1].html).toContain(`href="${ORIGIN}/login"`);
  });

  it('removed: one notice to the address it had; none when the removal is refused', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const user = seed(t, 'totp');
    expect((await admin.post(`/api/admin/users/${user.sub}/remove`, {})).status).toBe(400); // a reason is required
    expect(t.outbox).toHaveLength(0);
    expect((await admin.post(`/api/admin/users/${user.sub}/remove`, { reason: 'Asked to be removed' })).status).toBe(200);
    expect(subjects(t)).toEqual(['Your account was removed · Test family']);
    expect(await t.auth.getUser(user.sub)).toBeNull();
  });
});

describe('a mail service that fails', () => {
  it('a mailer that throws leaves every answer as it was, and logs no address', async () => {
    const failing: Mailer = {
      async send() {
        throw Object.assign(new Error(`Email address is not verified. The following identities failed the check: ${EMAIL}`), { name: 'MessageRejected' });
      },
    };
    const t = makeApp({ mailer: failing, auth: { emailCodes: false } });
    const admin = await signInAdmin(t);
    const user = seed(t, 'totp');
    const reset = await admin.post(`/api/admin/users/${user.sub}/mfa-reset`);
    expect(reset.status).toBe(200);
    // (the one answer that says so: the administrator can press the button again)
    expect(reset.body).toEqual({ ok: true, sent: false });
    expect((await admin.post(`/api/admin/users/${user.sub}/admin`, { isAdmin: true })).body).toEqual({ ok: true });

    const anon = new Client(t.app);
    await anon.post('/api/auth/forgot', { email: EMAIL });
    expect((await anon.post('/api/auth/reset', { email: EMAIL, code: t.auth.lastCode(EMAIL), password: NEW_PASSWORD })).body).toEqual({ ok: true });

    const failed = t.log.filter((l) => l.event === 'notice_failed');
    expect(failed.map((l) => l.fields)).toEqual([
      { notice: 'second-step-reset', reason: 'MessageRejected' },
      { notice: 'admin-granted', reason: 'MessageRejected' },
      { notice: 'password-reset', reason: 'MessageRejected' },
    ]);
    expect(JSON.stringify(t.log)).not.toContain(EMAIL);
  });

  it('a mailer that hangs holds the request no longer than the notice timeout', async () => {
    const hanging: Mailer = { send: () => new Promise<void>(() => undefined) };
    const t = makeApp({ mailer: hanging, noticeTimeoutMs: 50, auth: { emailCodes: false } });
    const admin = await signInAdmin(t);
    const user = seed(t, 'totp');
    const started = Date.now();
    expect((await admin.post(`/api/admin/users/${user.sub}/mfa-reset`)).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(t.log.find((l) => l.event === 'notice_failed')?.fields).toEqual({ notice: 'second-step-reset', reason: 'timeout' });
  });
});

describe('what a notice looks like', () => {
  const ALL: Notice[] = [
    { kind: 'password-changed' },
    { kind: 'password-reset' },
    { kind: 'authenticator-set-up' },
    { kind: 'authenticator-set-up', emailBackup: true },
    { kind: 'email-codes-on' },
    { kind: 'email-codes-off' },
    { kind: 'second-step-reset' },
    { kind: 'email-changed-new' },
    { kind: 'admin-granted' },
    { kind: 'admin-removed' },
    { kind: 'assistant-admin-connection' },
    { kind: 'assistant-admin-connection', app: 'Claude', to: { host: 'claude.ai', kind: 'known', assistant: 'Claude', recorded: true } },
    { kind: 'assistant-connected', app: 'Helper', to: { host: 'connect.example', kind: 'other', assistant: null, recorded: true } },
    { kind: 'assistant-connected', app: null, to: { host: 'localhost', kind: 'device', assistant: null, recorded: true } },
    { kind: 'assistant-invite' },
    { kind: 'token-created' },
    { kind: 'signed-out-by-admin', assistants: true },
    { kind: 'signed-out-by-admin', assistants: false },
    { kind: 'account-disabled' },
    { kind: 'account-enabled' },
    { kind: 'account-removed' },
  ];
  const hostile = { siteTitle: 'The <script>alert(1)</script> & "Co" family', siteOrigin: ORIGIN };

  it('no scripts, no plain-http links, the site title escaped, one https button at most', () => {
    for (const n of ALL) {
      const { subject, html, text } = renderNotice(hostile, n, Date.parse('2026-12-25T14:05:00Z'));
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toContain('http://');
      expect(text).not.toContain('http://');
      expect(html).toContain('The &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Co&quot; family');
      expect(html).toContain('25 December 2026 at 14:05 UTC');
      expect(text).toContain('25 December 2026 at 14:05 UTC');
      expect(html).toMatch(/nothing to do/);
      expect(subject).not.toMatch(/[\r\n]/);
      for (const href of html.match(/href="[^"]*"/g) ?? []) expect(href).toMatch(/^href="https:\/\/family\.test\/(login|forgot-password)"$/);
      expect((html.match(/Go to the sign-in page/g) ?? []).length).toBeLessThanOrEqual(1);
    }
  });

  it('the old address hears of a new one only masked', () => {
    const newAddress = 'gardener.new@example.org';
    const { subject, html, text } = renderNotice(SITE, { kind: 'email-changed-old', newAddress, link: 'a.b', days: 7 }, 0);
    expect(maskEmail(newAddress)).toBe('g•••@example.org');
    // (the host as well: whoever typed the address chose it, and it must say nothing to whoever reads this)
    expect(html).toContain('g•••@e•••.org');
    expect(html).not.toContain('@example.org');
    expect(maskWhole('x@your-account-is-locked.example.org')).toBe('x•••@y•••.org');
    for (const s of [subject, html, text]) {
      expect(s).not.toContain(newAddress);
      expect(s).not.toContain('gardener');
    }
  });

  it('says the time plainly in UTC', () => {
    expect(whenUtc(Date.parse('2026-01-05T03:07:00Z'))).toBe('5 January 2026 at 03:07 UTC');
  });
});
