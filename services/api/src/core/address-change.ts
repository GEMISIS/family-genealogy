/**
 * Changing the address one signs in with (routes/own-sign-in.ts; the owner's rule of 27 December 2026).
 *
 *  1. Asked for by whoever is signed in and gives the password, with the new address. A code goes to the NEW address and a notice to
 *     the old one. Nothing has changed.
 *  2. The code is typed in, in the account it was asked from: half an hour, five tries, and only the newest. That proves the mailbox,
 *     and only now does the address change: codes by email go to the new one, the second step is otherwise as it was, every
 *     other session ends, and assistants stay connected.
 *  3. The old address is told, with a link that undoes it for a week.
 *
 * An address somebody else has (an account, a user in the pool, an invitation that waits) is never said to be taken: the
 * answer is the usual one and takes as long, no email goes there, and no code will do.
 *
 * The undoing (`putBack`) is for somebody whose password and open browser were used by another. It puts the old address
 * back, makes codes to it the one second step (an app may be the other's), signs every session out and disconnects assistants. It does
 * NOT touch the password: a mailbox somebody has left behind, and another now reads, must not open the account
 * for a week. Whoever finds the password changed as well asks an administrator (core/sign-in-help.ts).
 *
 * Links and codes are kept as hashes, and nothing the asker typed is in any email but the masked address in the notices to the
 * old mailbox, and nothing at all in the one to the new.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { AppDeps } from '../deps';
import type { KVItem } from '../ports';
import { AuthError } from '../ports';
import { writeAudit } from './audit';
import { addressInvited } from './invites';
import { endIdTokens, keepOnly } from './session';
import { isSub } from './validate';

export const ADDRESS_ASKS_PER_DAY = 5;
const CODE_SEC = 30 * 60;
const CODE_TRIES = 5;
export const PUT_BACK_DAYS = 7;

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const askedKey = (sub: string) => `NEWADDRESS#${sub}`;
const backKey = (sub: string) => `ADDRESSBACK#${sub}`;

interface Asked extends KVItem { to: string; old: string; hash: string }
interface Back extends KVItem { old: string; at: number }

/** Whether anybody but `sub` has the address, or is about to. */
async function inUse(deps: AppDeps, sub: string, email: string): Promise<boolean> {
  return (await deps.db.query('SELECT 1 FROM fh.account WHERE email = $1 AND id <> $2', [email, sub])).length > 0 || (await addressInvited(deps.db, email, deps.now())) || (await deps.auth.hasUser(email));
}

/** Step 1. `maySend`: the numbers every address has for codes of this kind; asked only for one a code would go to. */
export async function askAddress(deps: AppDeps, sub: string, old: string, to: string, maySend: () => Promise<boolean>): Promise<void> {
  const send = !(await inUse(deps, sub, to)) && (await maySend());
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const now = Math.floor(deps.now() / 1000);
  // (where nothing is sent the page goes on alike, and there is no code to guess)
  const item: Asked = { pk: askedKey(sub), sk: 'META', type: 'new-address', to, old, hash: send ? digest(`${sub}:${code}`) : digest(randomBytes(32).toString('hex')), tries: 0, max: CODE_TRIES, expires: now + CODE_SEC, ttl: now + CODE_SEC };
  await deps.kv.put(item);
  await Promise.all([deps.notices.send(old, { kind: 'address-asked', newAddress: to }), send ? deps.notices.addressCode(to, code) : undefined]);
  deps.log('address_asked', { sub, sent: send });
}

/** Step 2. The new address, or null when the code will not do. `held`: the refresh token of the browser that goes on. */
export async function confirmAddress(deps: AppDeps, sub: string, held: string, code: string): Promise<string | null> {
  const now = Math.floor(deps.now() / 1000);
  // counted first: of many at once no more than the tries there are get to look
  const asked = await deps.kv.consume<Asked>(askedKey(sub), 'META', { counter: 'tries', max: 'max', expires: 'expires', now });
  if (!asked || !same(digest(`${sub}:${code}`), asked.hash)) return null;
  const { to, old } = asked;
  if ((await deps.auth.getUser(sub))?.email !== old || (await inUse(deps, sub, to))) return null;
  try {
    await move(deps, sub, to, 'address-changed');
  } catch (e) {
    if (e instanceof AuthError && e.code === 'taken') return null;
    throw e;
  }
  await deps.kv.delete(askedKey(sub), 'META');
  const secret = randomBytes(32).toString('base64url');
  const back: Back = { pk: backKey(sub), sk: digest(secret), type: 'address-back', old, at: deps.now(), ttl: now + PUT_BACK_DAYS * 86400 };
  await deps.kv.put(back);
  await keepOnly(deps.kv, sub, held, deps.now());
  await endIdTokens(deps.kv, sub, deps.now());
  deps.forgetUser(sub);
  deps.log('address_changed', { sub });
  await Promise.all([deps.notices.send(old, { kind: 'email-changed-old', newAddress: to, link: `${sub}.${secret}`, days: PUT_BACK_DAYS }), deps.notices.send(to, { kind: 'email-changed-new' })]);
  return to;
}

/** The row and the user in the pool together: the user last, inside the transaction, so that either failing leaves both as they were. */
async function move(deps: AppDeps, sub: string, to: string, action: 'address-changed' | 'address-put-back'): Promise<void> {
  await deps.db.tx(async (q) => {
    await q.execute('UPDATE fh.account SET email = $2, updated_at = $3 WHERE id = $1', [sub, to, new Date(deps.now()).toISOString()]);
    await writeAudit(q, deps.now(), { sub }, { action, kind: 'account', target: sub, reason: '' });
    await deps.auth.setEmail(sub, to);
  });
}

/** The old address again, by the link sent to it. False when the link will not do (or somebody has that address by now). */
export async function putBack(deps: AppDeps, link: unknown): Promise<boolean> {
  const [sub, secret, more] = typeof link === 'string' && link.length <= 200 ? link.split('.') : [];
  if (!sub || !secret || more !== undefined || !isSub(sub)) return false;
  const back = await deps.kv.get<Back>(backKey(sub), digest(secret));
  const user = back ? await deps.auth.getUser(sub) : null;
  if (!back || !user) return false;
  const { old } = back, replaced = user.email;
  if (replaced !== old && (await inUse(deps, sub, old))) return false;
  // whatever app is on the account goes first: should the provider not have it, nothing has changed and the link still works
  await deps.auth.useEmailCodes(sub);
  if (replaced !== old) await move(deps, sub, old, 'address-put-back');
  await deps.auth.signOutEverywhere(sub);
  await endIdTokens(deps.kv, sub, deps.now());
  await deps.tokens.revokeAllForUser(sub);
  await deps.profiles.patch(sub, { mfa: 'email', mfaSetAt: new Date(deps.now()).toISOString() });
  deps.forgetUser(sub);
  // this link and those of later changes end; one from before still leads to where the account began
  for (const x of await deps.kv.query<Back>(backKey(sub))) if (x.at >= back.at) await deps.kv.delete(x.pk, x.sk);
  await deps.kv.delete(askedKey(sub), 'META');
  deps.log('address_put_back', { sub });
  await Promise.all([deps.notices.send(old, { kind: 'address-put-back' }), replaced !== old ? deps.notices.send(replaced, { kind: 'address-no-longer' }) : undefined]);
  return true;
}
