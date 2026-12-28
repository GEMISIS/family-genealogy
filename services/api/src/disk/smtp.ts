/**
 * Hands one message to a mail server (SMTP submission, RFC 5321 and 6409), on Node's own sockets.
 *
 *  - Encrypted, and the server's certificate checked, before a password or a word of the message is sent. STARTTLS that is
 *    not offered or fails ends it: nothing goes out in the clear instead. Whatever a stranger slipped in before the encryption
 *    began is not read as the server's.
 *  - What goes into a command or a header is checked or encoded here, whoever calls: an address with a line break or an
 *    angle bracket is refused, every other text travels as base64. So nothing typed on the site can add a header, a
 *    recipient or a second message.
 *  - One clock for the whole exchange, and a limit on what is read, for a server that hangs or never stops talking.
 *
 * What the server says is never in an error: it often repeats the address. An error has a name and the number of the answer.
 */
import { randomBytes } from 'node:crypto';
import type { Socket } from 'node:net';
import { connect, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { MailMessage } from '../ports';

export type SmtpFailure = 'address' | 'connect' | 'timeout' | 'closed' | 'answer' | 'no_tls' | 'certificate' | 'no_auth' | 'auth' | 'refused';

export class SmtpError extends Error {
  constructor(readonly code: SmtpFailure, readonly reply?: number) {
    super(reply ? `${code} ${reply}` : code);
    // (the log says names only)
    this.name = `Smtp_${code}${reply ? `_${reply}` : ''}`;
  }
}

export interface SmtpServer {
  host: string;
  port: number;
  tls: 'starttls' | 'implicit' | 'none';
  user?: string;
  password?: string;
  /** For the whole exchange. */
  timeoutMs?: number;
  /** Certificates to trust in place of the system's (tests; a server with a certificate of its own making). */
  ca?: string;
}

export interface Envelope extends MailMessage {
  from: string;
  /** The words before the address of the sender: the site's title. */
  fromName: string;
  /** The site's host name: how this machine introduces itself, and the end of the message's id. */
  site: string;
}

const TIMEOUT_MS = 20_000;
const MOST_READ = 64 * 1024;
const CRLF = '\r\n';

/** An address that can stand in a command: one `@`, and nothing that ends the command, the path or the header. */
// eslint-disable-next-line no-control-regex
const ADDRESS = /^[^\s\u0000-\u001f\u007f<>()[\]\\,;:"@]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
export function safeAddress(address: string): string {
  if (!ADDRESS.test(address)) throw new SmtpError('address');
  return address;
}

/** Any text as a header can carry it (RFC 2047): words of base64, each short enough for a line and none cut inside a letter. */
export function headerText(text: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (/^[A-Za-z0-9 .,'!?&()-]{0,60}$/.test(clean) && !clean.includes('=?')) return clean;
  const words: string[] = [];
  let word = '';
  for (const letter of clean) {
    if (Buffer.byteLength(word + letter, 'utf8') > 42) {
      words.push(word);
      word = '';
    }
    word += letter;
  }
  if (word) words.push(word);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join(`${CRLF} `);
}

const base64Lines = (text: string): string => (Buffer.from(text.replace(/\r?\n/g, CRLF), 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join(CRLF);

/** The whole message, plain text and HTML side by side. */
export function mimeMessage(m: Envelope, now = new Date()): string {
  const boundary = `=_${randomBytes(18).toString('hex')}`;
  const part = (type: string, text: string): string => [`--${boundary}`, `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', base64Lines(text)].join(CRLF);
  const name = headerText(m.fromName);
  return [
    `From: ${name.startsWith('=?') ? name : `"${name}"`}${CRLF} <${safeAddress(m.from)}>`,
    `To: <${safeAddress(m.to)}>`,
    `Subject: ${headerText(m.subject)}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(18).toString('hex')}@${m.site}>`,
    'MIME-Version: 1.0',
    // no "I am away" in answer, please
    'Auto-Submitted: auto-generated',
    `Content-Type: multipart/alternative;${CRLF} boundary="${boundary}"`,
    '',
    part('text/plain', m.text),
    part('text/html', m.html),
    `--${boundary}--`,
    '',
  ].join(CRLF);
}

/** A message as DATA sends it: every line ends in CR LF, and one that begins with a dot gets another, so that no line of it is the end. */
export const stuffed = (message: string): string => `${message.replace(/\r\n|\r|\n/g, CRLF).replace(/^\./gm, '..').replace(/(?:\r\n)*$/, '')}${CRLF}.${CRLF}`;

interface Reply {
  code: number;
  lines: string[];
}

/** The server's answers off a socket, one at a time. */
class Talk {
  private held = '';
  private read = 0;
  private waiting: { resolve: (r: Reply) => void; reject: (e: Error) => void } | null = null;
  private over: SmtpError | null = null;

  constructor(private socket: Socket) {
    this.listen();
  }
  private readonly onData = (chunk: Buffer): void => {
    this.read += chunk.length;
    if (this.read > MOST_READ) return this.end(new SmtpError('answer'));
    this.held += chunk.toString('latin1');
    this.settle();
  };
  private readonly onClose = (): void => this.end(new SmtpError('closed'));
  private readonly onError = (): void => this.end(new SmtpError('closed'));
  private listen(): void {
    this.socket.on('data', this.onData);
    this.socket.on('close', this.onClose);
    this.socket.on('error', this.onError);
  }
  end(e: SmtpError): void {
    this.over ??= e;
    this.waiting?.reject(this.over);
    this.waiting = null;
  }
  private settle(): void {
    if (!this.waiting) return;
    const lines: string[] = [];
    let at = 0;
    for (;;) {
      const nl = this.held.indexOf('\n', at);
      if (nl < 0) return;
      const text = this.held.slice(at, nl).replace(/\r$/, '');
      at = nl + 1;
      const m = /^([2-5]\d\d)([ -]|$)(.*)$/.exec(text);
      if (!m) return this.end(new SmtpError('answer'));
      lines.push(m[3]);
      if (m[2] === '-') continue;
      this.held = this.held.slice(at);
      const { resolve } = this.waiting;
      this.waiting = null;
      return resolve({ code: Number(m[1]), lines });
    }
  }
  private answer(): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (this.over) return reject(this.over);
      this.waiting = { resolve, reject };
      this.settle();
    });
  }
  /** Sends a line (none: waits for the greeting), and wants one of these answers to it. */
  async say(line: string | null, want: readonly number[], otherwise: SmtpFailure = 'refused'): Promise<Reply> {
    if (line !== null) this.socket.write(line + CRLF);
    const r = await this.answer();
    if (!want.includes(r.code)) throw new SmtpError(otherwise, r.code);
    return r;
  }
  raw(text: string): void {
    this.socket.write(text);
  }
  /** The same conversation, encrypted from here on. Something waiting to be read that came before does not count as the server's. */
  async encrypt(how: (plain: Socket) => Promise<Socket>): Promise<void> {
    if (this.held) throw new SmtpError('no_tls');
    this.socket.off('data', this.onData);
    this.socket.off('close', this.onClose);
    this.socket.off('error', this.onError);
    this.socket = await how(this.socket);
    this.listen();
  }
}

const CERTIFICATE = /CERT|SELF_SIGNED|ALTNAME|UNABLE_TO|ISSUER/;

/** Sends one message, or throws SmtpError. */
export async function sendMail(server: SmtpServer, message: Envelope): Promise<void> {
  const { host, port } = server;
  // (everything about the message that can be wrong is found before a connection is made)
  const [from, to] = [safeAddress(message.from), safeAddress(message.to)];
  const data = stuffed(mimeMessage(message));
  const foreign = /[^\u0020-\u007e]/.test(from + to);
  const secure = { host, servername: isIP(host) ? undefined : host, minVersion: 'TLSv1.2' as const, rejectUnauthorized: true, ...(server.ca ? { ca: server.ca } : {}) };
  let socket: Socket | undefined, talk: Talk | undefined, late = false;
  const ready = (s: Socket, event: 'connect' | 'secureConnect', failure: SmtpFailure): Promise<Socket> =>
    new Promise((resolve, reject) => {
      socket = s;
      const failed = (e?: NodeJS.ErrnoException): void => reject(new SmtpError(late ? 'timeout' : e && CERTIFICATE.test(e.code ?? '') ? 'certificate' : failure));
      s.once('error', failed);
      s.once('close', failed);
      s.once(event, () => {
        s.off('error', failed);
        s.off('close', failed);
        resolve(s);
      });
    });
  const clock = setTimeout(() => {
    late = true;
    talk?.end(new SmtpError('timeout'));
    socket?.destroy();
  }, server.timeoutMs ?? TIMEOUT_MS);
  try {
    talk = new Talk(await (server.tls === 'implicit' ? ready(tlsConnect({ ...secure, port }), 'secureConnect', 'connect') : ready(connect({ host, port }), 'connect', 'connect')));
    const say = talk.say.bind(talk);
    const hello = async (): Promise<string[]> => (await say(`EHLO ${message.site}`, [250])).lines.map((l) => l.toUpperCase());
    await say(null, [220]);
    let offers = await hello();
    if (server.tls === 'starttls') {
      if (!offers.includes('STARTTLS')) throw new SmtpError('no_tls');
      await say('STARTTLS', [220], 'no_tls');
      await talk.encrypt((plain) => ready(tlsConnect({ ...secure, socket: plain }), 'secureConnect', 'no_tls'));
      // what was offered in the clear could have been anybody's words
      offers = await hello();
    }
    if (server.user !== undefined && server.password !== undefined) {
      const ways = offers.find((o) => /^AUTH[ =]/.test(o))?.slice(5).split(/\s+/) ?? [];
      const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
      if (ways.includes('PLAIN')) await say(`AUTH PLAIN ${b64(`\0${server.user}\0${server.password}`)}`, [235], 'auth');
      else if (ways.includes('LOGIN')) {
        await say('AUTH LOGIN', [334], 'auth');
        await say(b64(server.user), [334], 'auth');
        await say(b64(server.password), [235], 'auth');
      } else throw new SmtpError('no_auth');
    }
    if (foreign && !offers.includes('SMTPUTF8')) throw new SmtpError('address');
    await say(`MAIL FROM:<${from}>${foreign ? ' SMTPUTF8' : ''}`, [250]);
    await say(`RCPT TO:<${to}>`, [250, 251]);
    await say('DATA', [354]);
    talk.raw(data);
    await say(null, [250]);
    // it has the message: whatever becomes of the goodbye
    talk.raw(`QUIT${CRLF}`);
  } catch (e) {
    throw late ? new SmtpError('timeout') : e;
  } finally {
    clearTimeout(clock);
    socket?.on('error', () => undefined);
    socket?.end();
    setTimeout(() => socket?.destroy(), 1000).unref();
  }
}
