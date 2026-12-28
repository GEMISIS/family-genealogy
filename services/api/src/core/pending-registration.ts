/**
 * Which browser began which registration: `PENDINGREG#<sha256(address)>`/`META`, for a day. The browser holds a random
 * value in a cookie (`fh_reg`), the record its hash and the id of the account the registration made. Finishing it, and asking for
 * another code, is for that browser and THAT account: an address is not enough, since the registration may have been
 * removed or replaced by now, and whatever is at the address then is somebody else's (an account an operator made, say).
 * The record goes with the registration all the same.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { KV, KVItem } from '../ports';
import { REGISTRATION_MAX_AGE } from './session';

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const keyOf = (email: string) => `PENDINGREG#${sha256(email)}`;

/** Notes that the registration that made account `sub` was begun here. The answer is for the browser's cookie. */
export async function noteRegistration(kv: KV, email: string, sub: string, nowMs: number): Promise<string> {
  const nonce = randomBytes(32).toString('base64url');
  await kv.put({ pk: keyOf(email), sk: 'META', type: 'pending-registration', nonceHash: sha256(nonce), sub, ttl: Math.floor(nowMs / 1000) + REGISTRATION_MAX_AGE });
  return nonce;
}

/** The account of the registration this browser began at this address; null when it began none. (`unbound`: it did, in the day before this record named the account.) */
export async function begunHere(kv: KV, email: string, nonce: string | undefined): Promise<{ sub: string } | 'unbound' | null> {
  if (!nonce) return null;
  const item = await kv.get<KVItem & { nonceHash?: string; sub?: string }>(keyOf(email), 'META');
  if (typeof item?.nonceHash !== 'string' || !timingSafeEqual(Buffer.from(sha256(nonce)), Buffer.from(item.nonceHash))) return null;
  return typeof item.sub === 'string' ? { sub: item.sub } : 'unbound';
}

/** The registration is finished, was withdrawn, or its account is gone or is another's: no cookie leads to it any more. */
export async function forgetRegistration(kv: KV, email: string): Promise<void> {
  await kv.delete(keyOf(email), 'META');
}
