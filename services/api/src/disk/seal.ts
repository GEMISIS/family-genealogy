/**
 * A file only a passphrase opens: what a backup is, and the nightly export where a passphrase is set.
 *
 *   FHSEAL1\n   the length of the head (4 bytes) and the head, JSON: how the key is made from the passphrase (scrypt, with a salt of this
 *               file's own), and a value that tells a wrong passphrase from a damaged file
 *   pieces      a mark (1: the last), a length (4 bytes), that much of AES-256-GCM, and its tag of 16 bytes
 *
 * Every piece is authenticated with its place, the mark and the head, so none can be changed, left out, doubled, moved or added, and a
 * file that ends early is known to: nothing of a piece is used before it has been checked. It is written and read a piece at a time, however large.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { open } from 'node:fs/promises';

const MAGIC = Buffer.from('FHSEAL1\n', 'latin1');
const PIECE = 256 * 1024;
const TAG = 16;
/** 128 MiB, about half a second: it is done once for a file, and whoever steals one may try as long as they like. */
const COST = { ln: 17, r: 8, p: 1 } as const;
export const LEAST_PASSPHRASE = 12;

export class SealError extends Error {
  constructor(readonly code: 'passphrase' | 'damaged' | 'not_sealed') {
    super(code === 'passphrase' ? 'That is not the passphrase of this file.' : code === 'not_sealed' ? 'This is not an encrypted file of this program.' : 'The file is damaged, or somebody has changed it: nothing of it is used.');
    this.name = 'SealError';
  }
}

/** What seals one file. The passphrase is not in it, and it opens no other file. */
export interface SealKey {
  head: string;
  /** base64. */
  key: string;
}

interface Head {
  kdf: 'scrypt';
  ln: number;
  r: number;
  p: number;
  salt: string;
  check: string;
}

async function derive(passphrase: string, salt: Buffer, c: { ln: number; r: number; p: number }): Promise<{ key: Buffer; check: Buffer }> {
  const both = await new Promise<Buffer>((resolve, reject) => {
    scrypt(Buffer.from(passphrase.normalize('NFC'), 'utf8'), salt, 64, { N: 2 ** c.ln, r: c.r, p: c.p, maxmem: 256 * 2 ** c.ln * c.r }, (e, k) => (e ? reject(e) : resolve(k)));
  });
  return { key: both.subarray(0, 32), check: createHmac('sha256', both.subarray(32)).update('check').digest().subarray(0, 16) };
}

/** A key for one new file. */
export async function newSealKey(passphrase: string, cost: { ln: number; r: number; p: number } = COST): Promise<SealKey> {
  if (passphrase.length < LEAST_PASSPHRASE) throw new Error(`The passphrase has to have at least ${LEAST_PASSPHRASE} characters. Several words are easier to keep than a few signs.`);
  const salt = randomBytes(16);
  const { key, check } = await derive(passphrase, salt, cost);
  return { head: JSON.stringify({ kdf: 'scrypt', ...cost, salt: salt.toString('base64'), check: check.toString('base64') } satisfies Head), key: key.toString('base64') };
}

const nonceOf = (n: number): Buffer => {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(BigInt(n), 4);
  return b;
};
const aadOf = (head: Buffer, last: number): Buffer => Buffer.concat([createHash('sha256').update(MAGIC).update(head).digest(), Buffer.from([last])]);

/** Writes `source` sealed into a new file, on the disk before it returns. */
export async function sealInto(path: string, seal: SealKey, source: AsyncIterable<Uint8Array>): Promise<void> {
  const head = Buffer.from(seal.head, 'utf8'), key = Buffer.from(seal.key, 'base64');
  const h = await open(path, 'wx', 0o600);
  try {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(head.length);
    await h.writeFile(Buffer.concat([MAGIC, size, head]));
    let n = 0;
    const put = async (piece: Buffer, last: 0 | 1): Promise<void> => {
      const c = createCipheriv('aes-256-gcm', key, nonceOf(n++));
      c.setAAD(aadOf(head, last));
      const front = Buffer.alloc(5);
      front[0] = last;
      front.writeUInt32BE(piece.length, 1);
      await h.writeFile(Buffer.concat([front, c.update(piece), c.final(), c.getAuthTag()]));
    };
    let held: Buffer[] = [], bytes = 0;
    for await (const chunk of source) {
      let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      while (bytes + rest.length >= PIECE) {
        const take = PIECE - bytes;
        await put(Buffer.concat([...held, rest.subarray(0, take)]), 0);
        rest = rest.subarray(take);
        held = [];
        bytes = 0;
      }
      if (rest.length) {
        // (a copy: whoever hands pieces over may use their buffer again)
        held.push(Buffer.from(rest));
        bytes += rest.length;
      }
    }
    await put(Buffer.concat(held), 1);
    await h.sync();
  } finally {
    await h.close();
  }
}

export async function isSealed(path: string): Promise<boolean> {
  const h = await open(path, 'r').catch(() => null);
  if (!h) return false;
  try {
    const b = Buffer.alloc(MAGIC.length);
    return (await h.read(b, 0, b.length, 0)).bytesRead === b.length && b.equals(MAGIC);
  } catch {
    return false;
  } finally {
    await h.close();
  }
}

/** Exactly so many bytes, or `damaged`. */
async function exactly(h: FileHandle, n: number): Promise<Buffer> {
  const b = Buffer.alloc(n);
  let at = 0;
  while (at < n) {
    const { bytesRead } = await h.read(b, at, n - at, null);
    if (!bytesRead) throw new SealError('damaged');
    at += bytesRead;
  }
  return b;
}

/** The content of a sealed file, a checked piece at a time. Throws SealError; whoever reads to the end has had all of it. */
export async function* unsealed(path: string, passphrase: string): AsyncGenerator<Buffer> {
  const h = await open(path, 'r');
  try {
    if (!(await exactly(h, MAGIC.length).catch(() => Buffer.alloc(0))).equals(MAGIC)) throw new SealError('not_sealed');
    const size = (await exactly(h, 4)).readUInt32BE();
    if (size > 4096) throw new SealError('damaged');
    const head = await exactly(h, size);
    let said: Head;
    try {
      said = JSON.parse(head.toString('utf8')) as Head;
    } catch {
      throw new SealError('damaged');
    }
    // (what a stranger may have written into the head must not make this machine work for hours, or take all its memory)
    if (said.kdf !== 'scrypt' || ![said.ln, said.r, said.p].every(Number.isInteger) || said.ln < 1 || said.ln > 20 || said.r < 1 || said.r > 8 || said.p < 1 || said.p > 4 || typeof said.salt !== 'string' || typeof said.check !== 'string') throw new SealError('damaged');
    const { key, check } = await derive(passphrase, Buffer.from(said.salt, 'base64'), said);
    const given = Buffer.from(said.check, 'base64');
    if (given.length !== check.length || !timingSafeEqual(given, check)) throw new SealError('passphrase');
    for (let n = 0; ; n++) {
      const front = await exactly(h, 5), length = front.readUInt32BE(1);
      if (front[0] > 1 || length > PIECE) throw new SealError('damaged');
      const body = await exactly(h, length + TAG);
      const d = createDecipheriv('aes-256-gcm', key, nonceOf(n), { authTagLength: TAG });
      d.setAAD(aadOf(head, front[0]));
      d.setAuthTag(body.subarray(length));
      let piece: Buffer;
      try {
        piece = Buffer.concat([d.update(body.subarray(0, length)), d.final()]);
      } catch {
        throw new SealError('damaged');
      }
      yield piece;
      if (front[0] === 1) break;
    }
    if ((await h.read(Buffer.alloc(1), 0, 1, null)).bytesRead) throw new SealError('damaged');
  } finally {
    await h.close();
  }
}

// ---------------------------------------------------------------------------------------------
// several files in one
// ---------------------------------------------------------------------------------------------

/** One file on its way into a backup or out of it. */
export interface Entry {
  path: string;
  bytes: number;
  body: AsyncIterable<Uint8Array>;
}

/** Files one after another: the length of a name, the name with the size of the file, the file. An empty name is the end. */
export async function* pack(entries: AsyncIterable<Entry>): AsyncGenerator<Buffer> {
  const front = (text: string): Buffer => {
    const b = Buffer.from(text, 'utf8'), size = Buffer.alloc(4);
    size.writeUInt32BE(b.length);
    return Buffer.concat([size, b]);
  };
  for await (const e of entries) {
    yield front(JSON.stringify({ path: e.path, bytes: e.bytes }));
    let sent = 0;
    for await (const piece of e.body) {
      sent += piece.length;
      yield Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength);
    }
    if (sent !== e.bytes) throw new Error(`${e.path} changed while it was being copied`);
  }
  yield front('');
}

/** The other way. Each body is to be read to its end before the next entry is asked for; what is left of it is passed over. */
export async function* unpack(source: AsyncIterable<Buffer>): AsyncGenerator<Entry> {
  const from = source[Symbol.asyncIterator]();
  let held: Buffer = Buffer.alloc(0);
  const some = async (most: number): Promise<Buffer> => {
    while (!held.length) {
      const next = await from.next();
      if (next.done) throw new SealError('damaged');
      held = next.value;
    }
    const b = held.subarray(0, most);
    held = held.subarray(b.length);
    return b;
  };
  const all = async (n: number): Promise<Buffer> => {
    const parts: Buffer[] = [];
    for (let left = n; left > 0; ) {
      const b = await some(left);
      parts.push(b);
      left -= b.length;
    }
    return Buffer.concat(parts);
  };
  for (;;) {
    const size = (await all(4)).readUInt32BE();
    if (size === 0) break;
    if (size > 4096) throw new SealError('damaged');
    const { path, bytes } = JSON.parse((await all(size)).toString('utf8')) as { path: string; bytes: number };
    let left = bytes;
    const body = (async function* () {
      while (left > 0) {
        const b = await some(left);
        left -= b.length;
        yield b;
      }
    })();
    yield { path, bytes, body };
    while (left > 0) left -= (await some(left)).length;
  }
  // to the very end, so that the last piece has been checked too
  if (held.length || !(await from.next()).done) throw new SealError('damaged');
}
