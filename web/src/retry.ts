/* A request the gateway in front of the API turned away. It lets through so many requests a second for the whole site,
   and answers the rest 429 before the API sees them; a page that reads a long list in parts, or several people opening
   the site at once, can meet it. Such a request was never acted on, so it is sent again (a write as well), a little
   later each time, and given up after a few tries. The API's own 429 ("that is a lot of notes for one day") carries an
   `error` word and is an answer: it is passed on at once. So is the firewall's (infra/lib/firewall.ts), which counts
   one address over five minutes: asking again within seconds cannot help and is counted too. No DOM here: retry.test.ts. */
const TRIES = 6;
const FIRST = 300;
const LONGEST = 5000;

/** On an answer of the firewall, and on no other. */
export const BLOCKED_HEADER = 'X-FH-Blocked';
export const BLOCKED_WORDS = 'Too many requests have come from your connection in the last few minutes. Wait a few minutes, then try again.';
export function isBlocked(r: Response): boolean { return r.status === 429 && r.headers.has(BLOCKED_HEADER); }

const sleep = (ms: number): Promise<void> => new Promise((go) => { setTimeout(go, ms); });

async function turnedAway(r: Response): Promise<boolean> {
  if (r.status !== 429 || isBlocked(r)) return false;
  try { const j: unknown = await r.clone().json(); return !(typeof j === 'object' && j !== null && 'error' in j); } catch { return true; }
}
/** How long to wait after the `n`th refusal (0: the first): twice as long each time, and never quite the same for two
    browsers; what the answer itself asks for (`Retry-After`, in seconds) when that is longer. */
export function pause(n: number, after: string | null, random: number): number {
  const asked = Number(after) * 1000;
  return Math.min(LONGEST, Math.max(FIRST * 2 ** n * (0.5 + random), asked > 0 ? asked : 0));
}
/** The answer of `ask`, asked again while the gateway turns it away. */
export async function patiently(ask: () => Promise<Response>, wait = sleep, random = Math.random): Promise<Response> {
  for (let n = 0; ; n++) {
    const r = await ask();
    if (n >= TRIES - 1 || !(await turnedAway(r))) return r;
    await wait(pause(n, r.headers.get('retry-after'), random()));
  }
}
