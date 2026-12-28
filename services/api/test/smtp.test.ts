/** The mail of a self-hosted site (disk/smtp.ts, disk/mail.ts), against a small mail server in this process that can also behave badly. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo, Server, Socket } from 'node:net';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { TLSSocket, createSecureContext, createServer as createTlsServer } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/disk/config';
import { MailLimitError, siteMail } from '../src/disk/mail';
import { openSite } from '../src/disk/site';
import type { SmtpServer } from '../src/disk/smtp';
import { headerText, mimeMessage, sendMail, stuffed } from '../src/disk/smtp';
import { testFolder, testStores } from './stores';

interface Seen {
  commands: string[];
  data: string[];
  /** Commands that came before the connection was encrypted. */
  clear: string[];
}
interface Behaviour {
  implicit?: boolean;
  greeting?: string | null;
  offers?: string[];
  auth?: 'PLAIN' | 'LOGIN' | null;
  /** Says this right behind "go ahead" of STARTTLS, in the clear. */
  slipped?: string;
  answers?: Record<string, string>;
  /** After DATA: never says anything again. */
  deaf?: boolean;
}

/** A certificate for `localhost` made for this run, by the openssl every CI machine and Mac has. */
let made: { key: string; cert: string } | undefined;
function certificate(): { key: string; cert: string } {
  if (made) return made;
  const dir = testFolder();
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  return (made = { key: readFileSync(join(dir, 'key.pem'), 'utf8'), cert: readFileSync(join(dir, 'cert.pem'), 'utf8') });
}

const running: { server: Server; sockets: Set<Socket> }[] = [];
afterEach(() => {
  for (const { server, sockets } of running.splice(0)) {
    for (const s of sockets) s.destroy();
    server.close();
  }
});

async function mailServer(how: Behaviour = {}): Promise<{ to: SmtpServer; seen: Seen }> {
  const seen: Seen = { commands: [], data: [], clear: [] };
  const talk = (socket: Socket, encrypted: boolean): void => {
    let held = '', inData = false, login: string[] | null = null;
    const say = (s: string) => socket.write(s);
    const hello = () => {
      const offers = [...(how.offers ?? []), ...(how.auth === null ? [] : [`AUTH ${how.auth ?? 'PLAIN'}`]), ...(encrypted || how.implicit ? [] : ['STARTTLS'])];
      say(['mail.example.org', ...offers].map((o, i, all) => `250${i === all.length - 1 ? ' ' : '-'}${o}\r\n`).join(''));
    };
    const onData = (chunk: Buffer): void => {
      held += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = held.indexOf('\r\n.\r\n');
          if (end < 0) return;
          seen.data.push(held.slice(0, end + 2));
          held = held.slice(end + 5);
          inData = false;
          if (!how.deaf) say(how.answers?.['.'] ?? '250 taken\r\n');
          continue;
        }
        const nl = held.indexOf('\r\n');
        if (nl < 0) return;
        const line = held.slice(0, nl);
        held = held.slice(nl + 2);
        seen.commands.push(line);
        if (!encrypted) seen.clear.push(line);
        const verb = line.split(' ')[0].toUpperCase();
        if (login) {
          login.push(line);
          if (login.length === 2) { say(how.answers?.AUTH ?? '235 in\r\n'); login = null; } else say('334 UGFzc3dvcmQ6\r\n');
        } else if (how.answers?.[verb]) say(how.answers[verb]);
        else if (verb === 'EHLO') hello();
        else if (verb === 'STARTTLS') {
          say(`220 go ahead\r\n${how.slipped ?? ''}`);
          if (how.slipped) return;
          socket.off('data', onData);
          const { key, cert } = certificate();
          const safe = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext({ key, cert }) });
          safe.on('error', () => undefined);
          talk(safe, true);
          return;
        } else if (line === 'AUTH LOGIN') { login = []; say('334 VXNlcm5hbWU6\r\n'); }
        else if (verb === 'AUTH') say('235 in\r\n');
        else if (verb === 'DATA') { inData = true; say('354 go on\r\n'); }
        else if (verb === 'QUIT') { say('221 bye\r\n'); socket.end(); }
        else say('250 ok\r\n');
      }
    };
    socket.on('data', onData);
    socket.on('error', () => undefined);
  };
  const begin = (s: Socket): void => {
    entry.sockets.add(s);
    s.on('error', () => undefined);
    if (how.greeting !== null) s.write(how.greeting ?? '220 mail.example.org ready\r\n');
    talk(s, how.implicit === true);
  };
  const server = how.implicit ? createTlsServer(certificate(), begin) : createServer(begin);
  server.on('tlsClientError', () => undefined);
  const entry = { server, sockets: new Set<Socket>() };
  running.push(entry);
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  return { to: { host: 'localhost', port: (server.address() as AddressInfo).port, tls: how.implicit ? 'implicit' : 'starttls', user: 'family', password: 'Post-Office-1', ca: certificate().cert, timeoutMs: 3000 }, seen };
}

const letter = { from: 'family@example.org', fromName: 'Rowan family history', site: 'family.example.org', to: 'bea@example.org', subject: 'Your code', text: 'The code: 123456\n.\nA line with a dot before it\n', html: '<p>The code: <b>123456</b></p>' };
/** The two parts of a message as a mail program reads them, and its headers. */
function opened(data: string): { headers: Record<string, string>; text: string; html: string } {
  const [head, ...rest] = data.split('\r\n\r\n');
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) headers[line.slice(0, line.indexOf(':')).toLowerCase()] = line.slice(line.indexOf(':') + 2);
  const parts = rest.join('\r\n\r\n').split('\r\n\r\n').filter((p) => /^[A-Za-z0-9+/=\r\n]+(?:\r\n--|$)/.test(p)).map((p) => Buffer.from(p.split('\r\n--')[0].replace(/\r\n/g, ''), 'base64').toString('utf8'));
  return { headers, text: parts[0], html: parts[1] };
}

describe('handing a message to a mail server', () => {
  for (const implicit of [false, true]) it(`${implicit ? 'encrypted from the first byte' : 'STARTTLS'}: nothing of it travels in the clear, and it arrives as it was written`, async () => {
    const { to, seen } = await mailServer({ implicit });
    await sendMail(to, letter);
    expect(seen.clear).toEqual(implicit ? [] : ['EHLO family.example.org', 'STARTTLS']);
    expect(seen.commands.slice(implicit ? 0 : 2)).toEqual(['EHLO family.example.org', `AUTH PLAIN ${Buffer.from('\0family\0Post-Office-1').toString('base64')}`, 'MAIL FROM:<family@example.org>', 'RCPT TO:<bea@example.org>', 'DATA', ...(seen.commands.at(-1) === 'QUIT' ? ['QUIT'] : [])]);
    const m = opened(seen.data[0]);
    expect(m.headers).toMatchObject({ from: '"Rowan family history" <family@example.org>', to: '<bea@example.org>', subject: 'Your code', 'mime-version': '1.0', 'auto-submitted': 'auto-generated' });
    expect(m.headers['message-id']).toMatch(/^<[0-9a-f]{36}@family\.example\.org>$/);
    expect(m.headers.date).toMatch(/^\w{3}, \d\d \w{3} \d{4} \d\d:\d\d:\d\d \+0000$/);
    expect([m.text, m.html]).toEqual([letter.text.replace(/\n/g, '\r\n'), letter.html]);
    expect(seen.data[0].split('\r\n').every((l) => l.length <= 78 && !/[\r\n]/.test(l))).toBe(true);
  });

  it('AUTH LOGIN where that is what the server knows, and no sign-in where none is set', async () => {
    const a = await mailServer({ auth: 'LOGIN' });
    await sendMail(a.to, letter);
    expect(a.seen.commands).toContain('AUTH LOGIN');
    expect(a.seen.commands).toContain(Buffer.from('Post-Office-1').toString('base64'));
    const b = await mailServer({ auth: null });
    await sendMail({ ...b.to, user: undefined, password: undefined }, letter);
    expect(b.seen.data).toHaveLength(1);
    await expect(sendMail(b.to, letter)).rejects.toMatchObject({ code: 'no_auth' });
  });

  it('goes no further than the greeting with a server that cannot encrypt, one whose certificate is not trusted, and one that something was slipped in before', async () => {
    const none = await mailServer({ answers: { EHLO: '250 mail.example.org\r\n' } });
    await expect(sendMail(none.to, letter)).rejects.toMatchObject({ code: 'no_tls' });
    const refuses = await mailServer({ answers: { STARTTLS: '454 not now\r\n' } });
    await expect(sendMail(refuses.to, letter)).rejects.toMatchObject({ code: 'no_tls', reply: 454 });
    const unknown = await mailServer();
    await expect(sendMail({ ...unknown.to, ca: undefined }, letter)).rejects.toMatchObject({ code: 'certificate' });
    const alsoUnknown = await mailServer({ implicit: true });
    await expect(sendMail({ ...alsoUnknown.to, ca: undefined }, letter)).rejects.toMatchObject({ code: 'certificate' });
    // the certificate is for `localhost`, and this is asked for by another name
    await expect(sendMail({ ...alsoUnknown.to, host: '127.0.0.1' }, letter)).rejects.toMatchObject({ code: 'certificate' });
    const slipped = await mailServer({ slipped: '250 anything you like\r\n' });
    await expect(sendMail(slipped.to, letter)).rejects.toMatchObject({ code: 'no_tls' });
    for (const s of [none, refuses, unknown, alsoUnknown, slipped]) {
      expect(s.seen.commands.join('\n')).not.toMatch(/AUTH|MAIL|RCPT|DATA/);
      expect(s.seen.data).toEqual([]);
    }
  });

  it('gives up on a server that hangs, that never greets, that hangs up, that talks without end and that talks nonsense', async () => {
    const before = Date.now();
    const deaf = await mailServer({ deaf: true });
    await expect(sendMail({ ...deaf.to, timeoutMs: 400 }, letter)).rejects.toMatchObject({ code: 'timeout' });
    const silent = await mailServer({ greeting: null });
    await expect(sendMail({ ...silent.to, timeoutMs: 400 }, letter)).rejects.toMatchObject({ code: 'timeout' });
    expect(Date.now() - before).toBeLessThan(3000);
    const endless = await mailServer({ greeting: `220-${'x'.repeat(70_000)}\r\n` });
    await expect(sendMail(endless.to, letter)).rejects.toMatchObject({ code: 'answer' });
    const nonsense = await mailServer({ greeting: 'HTTP/1.1 400 Bad Request\r\n' });
    await expect(sendMail(nonsense.to, letter)).rejects.toMatchObject({ code: 'answer' });
    const gone = createServer((s) => s.destroy());
    await new Promise<void>((go) => gone.listen(0, '127.0.0.1', go));
    const { port } = gone.address() as AddressInfo;
    await expect(sendMail({ ...deaf.to, port }, letter)).rejects.toMatchObject({ code: 'closed' });
    await new Promise((go) => gone.close(go));
    await expect(sendMail({ ...deaf.to, port }, letter)).rejects.toMatchObject({ code: 'connect' });
  });

  it('says what was refused by name and number, never in the server\u2019s words', async () => {
    const s = await mailServer({ answers: { RCPT: '550 no such person as bea@example.org here\r\n' } });
    const e = await sendMail(s.to, letter).catch((x: Error) => x) as Error;
    expect([e.name, e.message]).toEqual(['Smtp_refused_550', 'refused 550']);
    const p = await mailServer({ answers: { AUTH: '535 5.7.8 family: wrong password Post-Office-1\r\n' } });
    expect(JSON.stringify(await sendMail(p.to, letter).catch((x: Error) => [x.name, x.message, x.stack]))).not.toMatch(/Post-Office|wrong password/);
  });
});

describe('what is typed on the site cannot become a command or a header', () => {
  it('an address with anything in it but an address is refused before a connection is made', async () => {
    const { to, seen } = await mailServer();
    for (const bad of ['bea@example.org>\r\nRCPT TO:<mal@example.net', 'bea@example.org\r\nBcc: mal@example.net', 'bea@example.org, mal@example.net', '<bea@example.org>', 'bea @example.org', 'bea@example.org\n', 'bea@@example.org', '"a b"@example.org', '', 'bea', 'bea@-', 'bea\u0000@example.org']) {
      await expect(sendMail(to, { ...letter, to: bad }), JSON.stringify(bad)).rejects.toMatchObject({ code: 'address' });
      await expect(sendMail(to, { ...letter, from: bad }), JSON.stringify(bad)).rejects.toMatchObject({ code: 'address' });
    }
    expect(seen.commands).toEqual([]);
  });

  it('a name or a subject with line breaks, quotes, encoded words or foreign letters stays one header', async () => {
    const { to, seen } = await mailServer();
    const nasty = ['Hello\r\nBcc: mal@example.net', 'Hello\n\n<h1>x</h1>', 'a"b\\c <mal@example.net>', '=?UTF-8?B?QmNjOiBtYWw=?=', 'Sørine’s 家族 ' + 'é'.repeat(80), '.', ''];
    for (const text of nasty) await sendMail(to, { ...letter, subject: text, fromName: text });
    const decoded = (v: string) => v.replace(/\?= =\?/g, '?==?').replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_m, b: string) => Buffer.from(b, 'base64').toString('utf8'));
    seen.data.forEach((d, i) => {
      const { headers } = opened(d);
      expect(Object.keys(headers).sort()).toEqual(['auto-submitted', 'content-type', 'date', 'from', 'message-id', 'mime-version', 'subject', 'to']);
      expect(decoded(headers.subject)).toBe(nasty[i].replace(/[\r\n]+/g, ' ').trim());
      expect(headers.from.endsWith(' <family@example.org>')).toBe(true);
      expect(d.split('\r\n').every((l) => Buffer.byteLength(l) <= 78)).toBe(true);
      // eslint-disable-next-line no-control-regex
      expect(d).not.toMatch(/[^\u0000-\u007f]/);
    });
    expect(seen.commands.filter((c) => c.startsWith('RCPT'))).toEqual(nasty.map(() => 'RCPT TO:<bea@example.org>'));
  });

  it('no line of a message is its end', () => {
    expect(stuffed('one\n.\n..two\r\n.three')).toBe('one\r\n..\r\n...two\r\n..three\r\n.\r\n');
    expect(stuffed(mimeMessage({ ...letter, text: '\r\n.\r\nQUIT\r\n' })).match(/\r\n\.\r\n/g)).toHaveLength(1);
    expect(headerText('Your code for Rowan')).toBe('Your code for Rowan');
  });
});

describe('the mail of a site', () => {
  it('has the words of the emails Cognito sends, with the code in both parts, and so many a day', async () => {
    const { to, seen } = await mailServer();
    let clock = Date.parse('2026-06-01T12:00:00Z');
    const mail = siteMail({ ...to, from: 'family@example.org', perDay: 3, tls: 'starttls' }, { title: 'Rowan $& family', origin: 'https://family.example.org' }, testStores(() => clock).kv, () => clock);
    await mail.sendCode('signin', 'bea@example.org', '123456');
    await mail.sendCode('confirm', 'bea@example.org', 'Ab3dEf7hJk2m');
    await mail.sendCode('reset', 'bea@example.org', '12345678');
    const [signin, confirm, reset] = seen.data.map(opened);
    for (const [m, code] of [[signin, '123456'], [confirm, 'Ab3dEf7hJk2m'], [reset, '12345678']] as const) {
      expect(m.text).toContain(code);
      expect(m.html).toContain(`>${code}</div>`);
      expect(m.html).not.toMatch(/\{####\}|\{username\}/);
    }
    expect(confirm.html).toContain('bea@example.org');
    expect(signin.headers.subject).toMatch(/^=\?UTF-8/);
    await expect(mail.send({ to: 'bea@example.org', subject: 'x', text: 'x', html: 'x' })).rejects.toBeInstanceOf(MailLimitError);
    clock += 86400_000;
    await mail.send({ to: 'bea@example.org', subject: 'x', text: 'x', html: 'x' });
    expect(seen.data).toHaveLength(4);
  });

  it('a first sign-in on a site with a mail server: the code comes by mail, and with the server gone nobody gets past the password', async () => {
    const { to, seen } = await mailServer();
    const web = testFolder(), folder = testFolder();
    mkdirSync(join(web, 'dist'));
    writeFileSync(join(web, 'index.html'), '<title>x</title>');
    writeFileSync(join(web, 'dist', 'main.js'), '');
    const text = `SITE_ADDRESS=http://localhost:8080\nSMTP_HOST=localhost\nSMTP_PORT=${to.port}\nSMTP_USER=family\nSMTP_PASSWORD=Post-Office-1\nMAIL_FROM=family@example.org\n`;
    writeFileSync(join(folder, 'site.conf'), text);
    const log: string[] = [];
    const site = await openSite(parseConfig(text, join(folder, 'site.conf')), { web, quiet: true, log: (e, f) => log.push(`${e} ${JSON.stringify(f)}`), smtpCa: certificate().cert });
    try {
      site.auth.makeUser({ email: 'gus@example.org', password: 'Correct-Horse-9', temporary: true, admin: true });
      const jar: Record<string, string> = {};
      const post = async (path: string, body: unknown) => {
        const r = await site.app.handle({ method: 'POST', path, query: {}, headers: { 'x-fh': '1', origin: 'http://localhost:8080' }, cookies: jar, body: JSON.stringify(body) });
        for (const c of r.cookies ?? []) jar[c.slice(0, c.indexOf('='))] = c.slice(c.indexOf('=') + 1, c.indexOf(';'));
        return { status: r.status, body: JSON.parse(r.body ?? '{}') as Record<string, unknown> };
      };
      expect((await post('/api/auth/login', { email: 'gus@example.org', password: 'Correct-Horse-9' })).body).toEqual({ next: 'password' });
      expect(seen.data).toEqual([]);
      expect((await post('/api/auth/new-password', { password: 'Chosen-Lantern-11' })).body).toMatchObject({ next: 'code', factor: 'email', sentTo: 'g***@e***' });
      const code = /^\d{6}$/m.exec(opened(seen.data[0]).text)![0];
      expect((await post('/api/auth/mfa/code', { code })).body).toMatchObject({ user: { email: 'gus@example.org', isAdmin: true, choose: true, emailCodes: true } });
      const { server, sockets } = running.pop()!;
      for (const s of sockets) s.destroy();
      await new Promise((go) => server.close(go));
      expect((await post('/api/auth/login', { email: 'gus@example.org', password: 'Chosen-Lantern-11' })).body.error).toBe('no_code');
      expect(log.join('\n')).toContain('"name":"Smtp_connect"');
      expect(log.join('\n')).not.toMatch(/gus@|Lantern|Post-Office/);
    } finally {
      await site.close();
    }
  });
});
