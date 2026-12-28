/**
 * A per-person daily allowance, counted in the table: `RATE#<sub>`/`<what>#<yyyy-mm-dd>` with a counter
 * that one conditional write moves (the same `consume` the invite counter uses), and a ttl a day later.
 */
import type { KV, KVItem } from '../ports';

/**
 * The same allowance over a longer or a shorter time than a day: `RATE#<key>`/`<what>#<seconds>#<n>`, where `n` counts
 * the windows of that length since 1970 (a week's begins on a Thursday, UTC).
 */
export async function allowWithin(kv: KV, key: string, what: string, max: number, seconds: number, nowMs: number): Promise<boolean> {
  const now = Math.floor(nowMs / 1000);
  const n = Math.floor(now / seconds);
  const ends = (n + 1) * seconds;
  const pk = `RATE#${key}`;
  const sk = `${what}#${seconds}#${n}`;
  await kv.put({ pk, sk, type: 'rate', n: 0, max, expires: ends, ttl: ends + 86400 }, { ifNotExists: true });
  return (await kv.consume(pk, sk, { counter: 'n', max: 'max', expires: 'expires', now })) !== null;
}

/** Whether an allowance of `allowWithin` has anything left, without counting: for asking before it is known whether this is a use at all. */
export async function leftWithin(kv: KV, key: string, what: string, seconds: number, nowMs: number): Promise<boolean> {
  const it = await kv.get<KVItem & { n?: number; max?: number }>(`RATE#${key}`, `${what}#${seconds}#${Math.floor(Math.floor(nowMs / 1000) / seconds)}`);
  return !it || Number(it.n ?? 0) < Number(it.max ?? 0);
}

/** Seconds until the window of `allowWithin` that is open now closes. */
export const windowLeft = (seconds: number, nowMs: number): number => seconds - (Math.floor(nowMs / 1000) % seconds);

/** True when this use (or `uses` of them at once) is within today's allowance, and counts it; false when the allowance is spent. */
export async function allowToday(kv: KV, sub: string, what: string, max: number, nowMs: number, uses = 1): Promise<boolean> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const ends = Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) + 86400;
  const pk = `RATE#${sub}`;
  const sk = `${what}#${day}`;
  await kv.put({ pk, sk, type: 'rate', n: 0, max, expires: ends, ttl: ends + 86400 }, { ifNotExists: true });
  for (let i = 0; i < uses; i++) if ((await kv.consume(pk, sk, { counter: 'n', max: 'max', expires: 'expires', now: Math.floor(nowMs / 1000) })) === null) return false;
  return true;
}
