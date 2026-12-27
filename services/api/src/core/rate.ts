/**
 * A per-person daily allowance, counted in the table: `RATE#<sub>`/`<what>#<yyyy-mm-dd>` with a counter
 * that one conditional write moves (the same `consume` the invite counter uses), and a ttl a day later.
 */
import type { KV } from '../ports';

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
