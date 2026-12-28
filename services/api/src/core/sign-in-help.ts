/**
 * "Help them sign in again": what an administrator does for a member who cannot get in, in one step, where sign-in codes
 * are emailed.
 *
 * A member whose second step is a code by email gets no code for a forgotten password: whoever has the mailbox would hold
 * both keys. That rule stands. An administrator who knows it is them may help: every second step they had goes and emailed
 * codes take its place (a lost phone is dealt with too), they are signed out everywhere, and one email tells them what to
 * do. In it is a link that lets them choose a new password, once, for three days; or, if they remember the old one after all,
 * they sign in with it and never use the link. Either way the code of that sign-in goes to the same address.
 *
 * The link is made by an administrator's action only: asking for a password reset never leads to one (routes/auth.ts
 * `forgot`). Its secret is after the `#`, only its hash is kept, a new one ends the one before, and signing in ends it.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AppDeps } from '../deps';
import type { KVItem } from '../ports';
import { isSub } from './validate';

export const HELP_DAYS = 3;

const keyOf = (sub: string) => `SIGNINHELP#${sub}`;
const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** The secret of a new link: `<account>.<32 random bytes>`. */
export async function makeHelpLink(deps: AppDeps, sub: string): Promise<string> {
  const secret = randomBytes(32).toString('base64url');
  await deps.kv.put({ pk: keyOf(sub), sk: 'META', type: 'signin-help', hash: digest(secret), ttl: Math.floor(deps.now() / 1000) + HELP_DAYS * 86400 });
  return `${sub}.${secret}`;
}

/** The account a link is for, while it works; null for anything else. */
export async function helpedAccount(deps: AppDeps, link: unknown): Promise<string | null> {
  const [sub, secret, more] = typeof link === 'string' && link.length <= 200 ? link.split('.') : [];
  if (!sub || !secret || more !== undefined || !isSub(sub)) return null;
  const item = await deps.kv.get<KVItem & { hash?: string }>(keyOf(sub), 'META');
  return typeof item?.hash === 'string' && timingSafeEqual(Buffer.from(digest(secret)), Buffer.from(item.hash)) ? sub : null;
}

/** The link is used up, or not needed any more. True for the one caller who ended it. */
export async function endHelp(deps: AppDeps, sub: string): Promise<boolean> {
  return (await deps.kv.take(keyOf(sub), 'META')) !== null;
}
