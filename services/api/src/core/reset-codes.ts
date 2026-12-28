/**
 * How often a password code is sent to one address. "Forgot your password?" needs no sign-in, so anyone who knows an
 * address can ask for it: without an allowance they could fill a mailbox, replace the code its owner is typing in, and
 * use up what the identity provider allows. The route answers the same whatever is decided here (routes/auth.ts).
 */
import { createHash } from 'node:crypto';
import type { AppDeps } from '../deps';
import type { HttpReq } from '../http';
import { callerAddress } from './caller';
import { allowToday } from './rate';

/** No new reset code for an address within this long of the last one: whoever asks cannot replace the code its owner is typing in. */
const FORGOT_GAP_SEC = 5 * 60;
/** Reset codes one address is sent in a day, and how many of them may be asked for from one place: a stranger who asks leaves some for its owner. */
const FORGOTS_PER_DAY = 10;
const FORGOTS_PER_DAY_FROM_ONE_PLACE = 4;

const hash = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 32);
const keyOf = (email: string) => `forgot-${hash(email)}`;

/** Whether an address may be sent one more password code now, and counts it. The same questions are asked for every address, with an account or not. */
export async function maySendReset(req: HttpReq, deps: AppDeps, email: string): Promise<boolean> {
  const key = keyOf(email);
  const from = callerAddress(req, deps.config.edgeKey);
  const allowed =
    (from === null || (await allowToday(deps.kv, key, `from-${hash(`${deps.config.edgeKey ?? ''}|${from}`)}`, FORGOTS_PER_DAY_FROM_ONE_PLACE, deps.now()))) &&
    // (written only when there is none, in one step: of two requests at once one gets through)
    (await deps.kv.put({ pk: `RATE#${key}`, sk: 'gap', type: 'rate', ttl: Math.floor(deps.now() / 1000) + FORGOT_GAP_SEC }, { ifNotExists: true })) &&
    (await allowToday(deps.kv, key, 'code', FORGOTS_PER_DAY, deps.now()));
  if (!allowed) deps.log('forgot_limit');
  return allowed;
}

/** The next request need not wait: the last one sent nothing, or an administrator has just made it possible to send one (a mailbox that was the second step as well gets none until that is reset). */
export async function sendResetAgain(deps: AppDeps, email: string): Promise<void> {
  await deps.kv.delete(`RATE#${keyOf(email)}`, 'gap');
}
