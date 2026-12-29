/**
 * One change however often it is sent: a client that got no answer sends the same call again, with the `request_id` it
 * chose. What is kept for a day is whose it was, hashes of the id and of the call, and the ids of what came of it:
 * nothing of what was written.
 */
import { createHash } from 'node:crypto';
import { canonical } from '../db/records';
import type { KVItem } from '../ports';
import { ToolError } from './shared';
import type { ToolContext } from './shared';

const KEPT_SECONDS = 86_400;
/** A call has ended, one way or another, long before this. */
const RUNNING_SECONDS = 60;

export const REQUEST_ID = { type: 'string', maxLength: 80, description: 'A name of your choosing for this very call. If no answer comes, send the same call with the same request_id: it is taken once. A corrected call may keep it; another call needs another.' } as const;

interface Once extends KVItem {
  same: string;
  at: number;
  sent?: Record<string, string>;
}
const hash = (s: string): string => createHash('sha256').update(s).digest('hex');

export async function once(ctx: ToolContext, tool: string, args: Record<string, unknown>, run: (args: Record<string, unknown>) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const { request_id: id, ...rest } = args;
  if (typeof id !== 'string' || !id.trim() || rest.dry_run === true) return run(rest);
  const { kv, now } = ctx.deps;
  const at = Math.floor(now() / 1000);
  const [pk, sk, same] = [`ONCE#${ctx.user.sub}`, `${tool}#${hash(id.trim())}`, hash(canonical(rest))];
  const item = { pk, sk, type: 'once', same, at, ttl: at + KEPT_SECONDS };
  if (!(await kv.put(item, { ifNotExists: true }))) {
    const had = await kv.get<Once>(pk, sk);
    const say = (code: string, message: string): never => {
      throw new ToolError(`Refused (${code}): ${message} Nothing was submitted by this call.`, { code, argument: 'request_id' });
    };
    if (!had) return say('in_progress', 'the same call is being worked on. Send it again in a moment.');
    if (had.same !== same) return say('request_id_used', 'another call was sent with this request_id today. Give this one a request_id of its own.');
    if (had.sent) return { alreadySent: true, ...had.sent, message: 'This very call was taken before, and is one change: nothing was sent a second time. list_my_suggestions shows what became of it.' };
    if (at - had.at < RUNNING_SECONDS) return say('in_progress', 'the same call is being worked on. Send it again in a minute.');
    return say('outcome_unknown', 'the first call with this request_id broke off, and it is not known whether it was taken. Look in list_my_suggestions: if it is not there, send it with a new request_id.');
  }
  let out: Record<string, unknown>;
  try {
    out = await run(rest);
  } catch (e) {
    // refused: nothing was sent, and the corrected call may have the same name. (What breaks off otherwise may have been stored.)
    if (e instanceof ToolError) await kv.delete(pk, sk);
    throw e;
  }
  if (out.sent === false) await kv.delete(pk, sk);
  else await kv.put({ ...item, sent: Object.fromEntries(['set', 'id'].flatMap((k) => (typeof out[k] === 'string' ? [[k, out[k] as string]] : []))) });
  return out;
}
