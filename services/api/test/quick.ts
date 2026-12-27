/**
 * Time bounds that hold on a machine that is busy with something else. What a bound says is how much work a thing may
 * be, so it is measured against a piece of work of a known size, done at the same moment: maps, arrays and strings, as
 * what is timed does. On a quiet machine the bound is what is written; on one three times slower it is three times that.
 */

/** What `work` takes on the machine the bounds were set on. */
const REFERENCE_MS = 15;

function work(): number {
  const at = new Map<string, number>();
  for (let i = 0; i < 20_000; i++) at.set(`p${(i * 7919) % 20_000}`, i);
  const seen = new Uint8Array(20_000);
  let sum = 0;
  for (let round = 0; round < 6; round++) for (let i = 0; i < 20_000; i++) sum += seen[(at.get(`p${i}`) as number) % 20_000]++ + `${i} of the family`.toLowerCase().length;
  return sum;
}

/** How many times slower than that the machine is at this moment; never less than 1. */
export function slowness(): number {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const from = performance.now();
    work();
    times.push(performance.now() - from);
  }
  times.sort((a, b) => a - b);
  return Math.max(1, (times[2] as number) / REFERENCE_MS);
}

/** A bound for what was just timed, on this machine as it is now. */
export const bound = (ms: number): number => ms * slowness();

/**
 * Milliseconds of `run`, the best of a few tries: something else that took the processor for a moment is not the
 * run's. It stops at the first try within the bound.
 */
export async function best(limit: number, run: () => unknown, tries = 3): Promise<number> {
  let least = Infinity;
  for (let i = 0; i < tries && least > limit; i++) {
    const from = performance.now();
    await run();
    least = Math.min(least, performance.now() - from);
  }
  return least;
}
