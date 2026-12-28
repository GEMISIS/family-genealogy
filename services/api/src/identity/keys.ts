/**
 * The keys the site signs with where it is its own identity provider. ID tokens carry the name of the key they were made
 * with (`kid`), so a new one can take over while tokens of the one before are still good: they last an hour. Everything
 * is symmetric (HMAC-SHA256): whoever checks a token here is whoever made it.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

export interface TokenKey {
  kid: string;
  /** base64url, 32 bytes. */
  key: string;
  /** Milliseconds since the epoch. */
  made: number;
}

export interface Keys {
  v: 1;
  /** Which site the tokens are for (their audience): made once, and it goes with the data when the site moves. */
  site: string;
  /** Newest first. */
  tokens: TokenKey[];
  /** For the emailed codes, which are too short to be kept as a plain hash. */
  codes: string;
  /** For the links to files (disk/links.ts). */
  links: string;
  /** What the authenticator keys are encrypted with where they are stored, which has to give them back to check a code. */
  second: string;
}

/** A key signs for this long, and its tokens are believed for this long after another took over (they last an hour). */
export const KEY_DAYS = 90;
const OVERLAP_MS = 2 * 3600_000;

const secret = (): string => randomBytes(32).toString('base64url');
const tokenKey = (now: number): TokenKey => ({ kid: randomBytes(6).toString('base64url'), key: secret(), made: now });

export const newKeys = (now: number): Keys => ({ v: 1, site: randomBytes(12).toString('base64url'), tokens: [tokenKey(now)], codes: secret(), links: secret(), second: secret() });

export function isKeys(v: unknown): v is Keys {
  const k = v as Partial<Keys> | null;
  const long = (s: unknown): boolean => typeof s === 'string' && Buffer.from(s, 'base64url').length >= 32;
  return k !== null && typeof k === 'object' && k.v === 1 && typeof k.site === 'string' && k.site.length > 0 && long(k.codes) && long(k.links) && long(k.second) && Array.isArray(k.tokens) && k.tokens.length > 0 && k.tokens.every((t) => typeof t?.kid === 'string' && typeof t.made === 'number' && long(t.key));
}

/**
 * Encrypts what has to be read again (AES-256-GCM, a nonce for each), for one owner: a value moved to another account does not open there.
 * It keeps a copy of the accounts without the keys from being a way to make codes.
 */
export class Hider {
  private readonly key: Buffer;

  constructor(second: string) {
    this.key = Buffer.from(second, 'base64url');
  }

  hide(text: string, whose: string): string {
    const nonce = randomBytes(12), c = createCipheriv('aes-256-gcm', this.key, nonce);
    c.setAAD(Buffer.from(whose, 'utf8'));
    return `h1.${Buffer.concat([nonce, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64url')}`;
  }

  /** Throws for anything `hide` did not make with this key, for this owner. */
  show(hidden: string, whose: string): string {
    const b = Buffer.from(hidden.slice(3), 'base64url');
    if (!hidden.startsWith('h1.') || b.length < 28) throw new Error('not a hidden value');
    const d = createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(whose, 'utf8'));
    d.setAuthTag(b.subarray(-16));
    return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8');
  }

  /** What tells this key from another, and nothing else about it. */
  get name(): string {
    return createHash('sha256').update('second\0').update(this.key).digest('base64url').slice(0, 16);
  }
}

export class KeyRing {
  private keys: Keys;

  /** `save`: called with the ring whenever a key was added or dropped. */
  constructor(keys: Keys, private readonly now: () => number = Date.now, private readonly save: (keys: Keys) => void = () => undefined) {
    this.keys = keys;
  }

  get site(): string {
    return this.keys.site;
  }

  /** The key to sign with: a new one when the newest is old. */
  current(): TokenKey {
    const newest = this.keys.tokens[0];
    if (this.now() - newest.made < KEY_DAYS * 86400_000) return newest;
    // one that has been replaced for longer than its tokens last is of no more use to anybody
    const tokens = [tokenKey(this.now()), newest];
    this.keys = { ...this.keys, tokens };
    this.save(this.keys);
    return tokens[0];
  }

  /** The key of that name, while its tokens may still be good. */
  find(kid: unknown): TokenKey | undefined {
    const i = this.keys.tokens.findIndex((t) => t.kid === kid);
    return i <= 0 || this.now() - this.keys.tokens[i - 1].made < OVERLAP_MS ? this.keys.tokens[i] : undefined;
  }

  get hider(): Hider {
    return new Hider(this.keys.second);
  }

  /** What an emailed code is kept as, and found by: nothing that can be tried out without the key. */
  codeHash(code: string, forWhom: string): string {
    return createHmac('sha256', Buffer.from(this.keys.codes, 'base64url')).update(`${forWhom}\0${code}`, 'utf8').digest('base64url');
  }
}
