/**
 * The settings of a self-hosted site: one file, `site.conf` in the data folder (the example is self-host.example.conf at the root of
 * the repository). Lines of `NAME=value`, `#` for a comment. Everything in it is checked when the site starts, and what is wrong
 * is said in words: every fault at once, and a name nobody knows is a fault too, since it is most often a mistyped one.
 *
 * A configuration that would put people's sign-ins on the open network does not start (`unsafe`): see the rules at the end.
 */
import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { GENERAL_LIMIT, RATE_WINDOW_SEC } from '../core/limits';
import { UPLOADS_PER_DAY } from '../core/uploads';
import { asEmail } from '../core/validate';

export interface SmtpConfig {
  host: string;
  port: number;
  /** `starttls`: begins in the clear and is refused unless it can be encrypted. `implicit`: encrypted from the first byte. `none`: only to this machine itself. */
  tls: 'starttls' | 'implicit' | 'none';
  user?: string;
  password?: string;
  from: string;
  /** Most messages in a day, of all kinds together. */
  perDay: number;
}

export interface SiteConfig {
  file: string;
  dataFolder: string;
  origin: string;
  https: boolean;
  title: string;
  shortName?: string;
  tagline?: string;
  credit?: string;
  host: string;
  port: number;
  /** The reverse proxy in front: whose word on the visitor's address is believed, and in which header it is. */
  proxy?: { from: string[]; header: string };
  smtp?: SmtpConfig;
  databaseUrl?: string;
  memberChanges: 'at-once' | 'approve-first';
  /** Pages cited as sources are fetched and kept. */
  copyPages: boolean;
  uploadsPerDay: number;
  /** Megabytes of the disk that files leave free, for the record, sign-ins and the machine itself. */
  keepFreeMb: number;
  /** Where the passphrase of the backups is: one line in a file. With it the nightly export is encrypted as well. */
  passphraseFile?: string;
  /** Requests to the API that are taken in a second, from everybody together. */
  requestsPerSecond: number;
  logRequests: boolean;
  /** Said loudly at every start. */
  warnings: string[];
}

export class ConfigError extends Error {
  constructor(readonly faults: readonly string[], file: string) {
    super(`${file} cannot be used:\n${faults.map((f) => `  - ${f}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

const NAMES = ['SITE_ADDRESS', 'SITE_TITLE', 'SITE_SHORT_NAME', 'SITE_TAGLINE', 'SITE_CREDIT', 'DATA_FOLDER', 'LISTEN_HOST', 'LISTEN_PORT', 'PROXY_ADDRESSES', 'PROXY_HEADER', 'ALLOW_PUBLIC_PROXY_RANGES', 'ALLOW_PLAIN_HTTP', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM', 'MAIL_PER_DAY', 'DATABASE_URL', 'MEMBER_CHANGES', 'SELF_CONTRIBUTIONS', 'COPY_CITED_PAGES', 'UPLOADS_PER_DAY', 'KEEP_FREE_MB', 'BACKUP_PASSPHRASE_FILE', 'REQUESTS_PER_SECOND', 'LOG_REQUESTS'] as const;
type Name = (typeof NAMES)[number];

/** An address of this machine that nothing outside it can reach. */
export const isLoopback = (host: string): boolean => host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));

/** Networks that are nobody's on the internet: private ones, this machine, and those a carrier or a private overlay hands out behind its own. */
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10', 'fc00::/7', 'fe80::/10'];
/** The entries of a proxy list that are more than one address and reach outside those. `everybody`: one of them is no limit at all. */
function publicRanges(list: readonly string[]): { wide: string[]; everybody: boolean } {
  const inside = PRIVATE.map((p) => ({ bits: Number(p.split('/')[1]), net: addressList([p])!, kind: isIP(p.split('/')[0]) }));
  const wide = list.filter((entry) => {
    const [address, bits] = entry.split('/');
    const kind = isIP(address);
    if (bits === undefined || Number(bits) === (kind === 6 ? 128 : 32)) return false;
    return !inside.some((p) => p.kind === kind && Number(bits) >= p.bits && p.net.check(address, kind === 6 ? 'ipv6' : 'ipv4'));
  });
  return { wide, everybody: list.some((e) => /\/[0-7]$/.test(e) && wide.includes(e)) || list.some((e) => ['0.0.0.0', '::'].includes(e)) };
}

/** What may stand behind the `?` of a database address. Others change where the driver connects, or how it checks who answers. */
const DATABASE_OPTIONS = ['sslmode', 'sslrootcert', 'application_name'];

/** The least REQUESTS_PER_SECOND may be: three dozen addresses, each at the limit of its own (core/limits.ts), stay under it. */
const LEAST_PER_SECOND = Math.ceil((36 * GENERAL_LIMIT) / RATE_WINDOW_SEC);

/** The addresses and networks (`10.0.0.0/8`) of a list; null when one of them is not one. */
export function addressList(list: readonly string[]): BlockList | null {
  const out = new BlockList();
  for (const entry of list) {
    const [address, bits, more] = entry.split('/');
    const kind = isIP(address);
    const type = kind === 6 ? 'ipv6' : 'ipv4';
    const most = kind === 6 ? 128 : 32;
    if (!kind || more !== undefined || (bits !== undefined && (!/^\d{1,3}$/.test(bits) || Number(bits) > most))) return null;
    if (bits === undefined) out.addAddress(address, type);
    else out.addSubnet(address, Number(bits), type);
  }
  return out;
}

export function readConfig(file: string): SiteConfig {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new ConfigError(['the file is not there, or cannot be read. Copy self-host.example.conf to it and fill it in.'], file);
  }
  return parseConfig(text, resolve(file));
}

export function parseConfig(text: string, file: string): SiteConfig {
  const raw = parseEnv(text) as Record<string, string>;
  const faults: string[] = [], warnings: string[] = [];
  for (const k of Object.keys(raw)) if (!(NAMES as readonly string[]).includes(k)) faults.push(`${k} is not a setting. The settings are listed in self-host.example.conf.`);
  const get = (name: Name): string | undefined => raw[name]?.trim() || undefined;
  const line = (name: Name, max: number): string | undefined => {
    const v = get(name);
    // eslint-disable-next-line no-control-regex
    if (v !== undefined && (v.length > max || /[\u0000-\u001f\u007f]/.test(v))) faults.push(`${name} has to be one line of at most ${max} characters.`);
    return v;
  };
  const whole = (name: Name, def: number, min: number, max: number): number => {
    const v = get(name);
    if (v === undefined) return def;
    if (/^\d{1,9}$/.test(v) && Number(v) >= min && Number(v) <= max) return Number(v);
    faults.push(`${name} has to be a whole number from ${min} to ${max}.`);
    return def;
  };
  const yes = (name: Name, def: boolean): boolean => {
    const v = get(name)?.toLowerCase();
    if (v !== undefined && v !== 'yes' && v !== 'no') faults.push(`${name} is yes or no.`);
    return v === undefined ? def : v === 'yes';
  };
  const oneOf = <T extends string>(name: Name, list: readonly T[], def: T): T => {
    const v = get(name)?.toLowerCase();
    if (v !== undefined && !(list as readonly string[]).includes(v)) faults.push(`${name} is one of: ${list.join(', ')}.`);
    return list.find((x) => x === v) ?? def;
  };

  // --- where it is
  let origin = '';
  const address = get('SITE_ADDRESS');
  if (!address) faults.push('SITE_ADDRESS is missing: the address people open, such as https://family.example.org.');
  else {
    const u = URL.canParse(address) ? new URL(address) : null;
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || u.pathname !== '/' || u.search || u.hash) faults.push('SITE_ADDRESS has to be the whole address and nothing after the name, such as https://family.example.org.');
    else origin = u.origin;
  }
  const https = origin.startsWith('https:');
  const siteHost = origin ? new URL(origin).hostname.replace(/^\[|\]$/g, '') : '';
  const host = get('LISTEN_HOST') ?? '127.0.0.1';
  if (host !== 'localhost' && !isIP(host)) faults.push('LISTEN_HOST has to be an address of this machine, such as 127.0.0.1 (this machine only) or 0.0.0.0 (every network it is on).');
  const port = whole('LISTEN_PORT', 8080, 1, 65535);

  // --- the proxy in front
  const from = get('PROXY_ADDRESSES')?.split(',').map((s) => s.trim()).filter(Boolean);
  const header = (get('PROXY_HEADER') ?? 'X-Forwarded-For').toLowerCase();
  const publicProxies = yes('ALLOW_PUBLIC_PROXY_RANGES', false);
  if (from && (!from.length || !addressList(from))) faults.push('PROXY_ADDRESSES has to be a list of addresses or networks with commas between, such as 127.0.0.1, ::1.');
  else if (from) {
    // whoever is in this list says who the visitor is, and is served without https
    const { wide, everybody } = publicRanges(from);
    if (everybody) faults.push('PROXY_ADDRESSES would take everybody for the proxy: anybody could then say who they are, and come in without https. Name the address of the proxy itself.');
    else if (wide.length && !publicProxies) faults.push(`PROXY_ADDRESSES names a public network (${wide.join(', ')}): everybody in it would be taken for the proxy. Name the address of the proxy itself. If these are the published addresses of a service in front of the site, say so with ALLOW_PUBLIC_PROXY_RANGES=yes.`);
    else if (wide.length) warnings.push(`Everybody in ${wide.join(', ')} is taken for the proxy: they may say who a visitor is, and come in without https (ALLOW_PUBLIC_PROXY_RANGES=yes). Keep the list to what the service in front publishes, and let the firewall of this machine pass nobody else.`);
  }
  if (!/^[a-z0-9-]{1,60}$/.test(header)) faults.push('PROXY_HEADER has to be the name of a header, such as X-Forwarded-For.');
  if (!from && get('PROXY_HEADER')) faults.push('PROXY_HEADER says nothing without PROXY_ADDRESSES: a header is believed only when it comes from the proxy.');

  // --- mail
  let smtp: SmtpConfig | undefined;
  const smtpHost = get('SMTP_HOST');
  if (smtpHost) {
    const tls = oneOf('SMTP_TLS', ['starttls', 'implicit', 'none'] as const, 'starttls');
    const user = get('SMTP_USER'), password = raw.SMTP_PASSWORD || undefined;
    const mailFrom = asEmail(get('MAIL_FROM'));
    if (!/^[A-Za-z0-9.:-]{1,253}$/.test(smtpHost)) faults.push('SMTP_HOST has to be the name of the mail server, such as smtp.example.org.');
    if (!mailFrom) faults.push('MAIL_FROM has to be the address the mail comes from, such as family@example.org.');
    if ((user === undefined) !== (password === undefined)) faults.push('SMTP_USER and SMTP_PASSWORD go together: both, or neither.');
    if (tls === 'none' && !isLoopback(smtpHost)) faults.push('SMTP_TLS=none is only for a mail server on this very machine: anywhere else the password and the codes would travel in the clear. Use starttls or implicit.');
    smtp = { host: smtpHost, port: whole('SMTP_PORT', tls === 'implicit' ? 465 : 587, 1, 65535), tls, ...(user && password ? { user, password } : {}), from: mailFrom ?? '', perDay: whole('MAIL_PER_DAY', 300, 1, 100_000) };
  } else {
    for (const n of ['SMTP_PORT', 'SMTP_TLS', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM', 'MAIL_PER_DAY'] as const) if (get(n)) faults.push(`${n} says nothing without SMTP_HOST.`);
  }

  // --- the database
  const databaseUrl = get('DATABASE_URL');
  if (databaseUrl) {
    const u = URL.canParse(databaseUrl) ? new URL(databaseUrl) : null;
    const asked = u ? [...u.searchParams.keys()] : [];
    if (!u || !/^postgres(ql)?:$/.test(u.protocol) || !u.hostname) faults.push('DATABASE_URL has to be the address of a PostgreSQL database, such as postgresql://family:password@localhost:5432/family.');
    // (the driver takes `host`, `ssl` and others from there as well, over what stands before them, and the last of two)
    else if (asked.some((k) => !DATABASE_OPTIONS.includes(k)) || new Set(asked).size !== asked.length) faults.push(`DATABASE_URL may have only these after its ?, each once: ${DATABASE_OPTIONS.join(', ')}. The server is named before it, and nowhere else.`);
    else if (!isLoopback(u.hostname.replace(/^\[|\]$/g, '')) && u.searchParams.get('sslmode') !== 'verify-full') faults.push('DATABASE_URL names another machine: add ?sslmode=verify-full, so that the family record does not travel in the clear.');
  }

  // --- what is not safe
  const allowed = yes('ALLOW_PLAIN_HTTP', false);
  const inside = isLoopback(host);
  if (origin && https && !from) faults.push('SITE_ADDRESS is https, and this program speaks plain http: a reverse proxy has to stand in front of it (docs/self-hosting.md, "HTTPS"). Say where its requests come from: PROXY_ADDRESSES=127.0.0.1, ::1 for one on this machine.');
  if (!from && !inside) {
    if (!allowed) faults.push(`LISTEN_HOST=${host} would let other machines in over plain http, with nothing in front: passwords and the family record could be read on the way. Put a reverse proxy with https in front and set PROXY_ADDRESSES, or listen on 127.0.0.1. If this is a home network you trust, and never the internet, say so with ALLOW_PLAIN_HTTP=yes.`);
    else warnings.push(`This site speaks PLAIN HTTP to every network this machine is on (LISTEN_HOST=${host}). Anybody on the way can read passwords and the family record. Never let it be reached from the internet.`);
  }
  if (origin && !https && !isLoopback(siteHost) && !allowed) faults.push('SITE_ADDRESS is plain http, so passwords and the family record could be read on the way. Use https (docs/self-hosting.md, "HTTPS"). If this is a home network you trust, and never the internet, say so with ALLOW_PLAIN_HTTP=yes.');
  if (from && !https && origin && allowed) warnings.push('SITE_ADDRESS is plain http although a proxy is in front: sign-ins are not encrypted on the way to it.');
  if (allowed && https) faults.push('ALLOW_PLAIN_HTTP=yes does not go with an https SITE_ADDRESS: remove it.');

  const config: SiteConfig = {
    file,
    dataFolder: resolve(dirname(file), get('DATA_FOLDER') ?? '.'),
    origin,
    https,
    title: line('SITE_TITLE', 120) ?? 'Family history',
    shortName: line('SITE_SHORT_NAME', 40),
    tagline: line('SITE_TAGLINE', 200),
    credit: line('SITE_CREDIT', 200),
    host,
    port,
    ...(from ? { proxy: { from, header } } : {}),
    ...(smtp ? { smtp } : {}),
    ...(databaseUrl ? { databaseUrl } : {}),
    // (SELF_CONTRIBUTIONS, which it took the place of, may still be in the file, and says nothing any more)
    memberChanges: oneOf('MEMBER_CHANGES', ['at-once', 'approve-first'] as const, 'at-once'),
    copyPages: yes('COPY_CITED_PAGES', true),
    keepFreeMb: whole('KEEP_FREE_MB', 500, 100, 1_000_000),
    ...(get('BACKUP_PASSPHRASE_FILE') ? { passphraseFile: resolve(dirname(file), get('BACKUP_PASSPHRASE_FILE') as string) } : {}),
    uploadsPerDay: whole('UPLOADS_PER_DAY', UPLOADS_PER_DAY, 1, 1000),
    requestsPerSecond: whole('REQUESTS_PER_SECOND', 500, LEAST_PER_SECOND, 10_000),
    logRequests: yes('LOG_REQUESTS', false),
    warnings,
  };
  if (faults.length) throw new ConfigError(faults, file);
  return config;
}
