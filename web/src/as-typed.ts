/* A question asked while somebody types (who else is called that, which towns the record knows). Pure: no page, no
   store (as-typed.test.ts).

   - It is asked once the typing pauses, never for each key.
   - Only the answer to what is typed now counts: a slow answer to "Jo" that arrives after "John" was typed is
     dropped, whichever of the two arrives first.
   - `settled` is for whoever is about to act on it (a save): the answer to exactly this, which may have to be waited
     for. A question that failed was not answered, and is asked again. */
import { realClock } from './loading-core.ts';
import type { Clock } from './loading-core.ts';

export interface AsTyped<Q, R> {
  /** The typing has got this far: asked in a moment, unless it is answered or on its way already. */
  typed(q: Q): void;
  /** The answer to this very question, if it is here. */
  answer(q: Q): R | undefined;
  /** …and when it is not, once it comes: asked now if nobody has. Rejects when it cannot be had. */
  settled(q: Q): Promise<R>;
  /** Forgets everything: what is on its way is not wanted any more. */
  drop(): void;
}
export function asTyped<Q, R>(o: {
  ask(q: Q): Promise<R>;
  /** two questions with the same key are the same question */
  key(q: Q): string;
  /** the answer to what is typed now, to be shown */
  show(r: R, q: Q): void;
  /** how long the typing has to pause, in milliseconds */
  pause: number;
  clock?: Clock;
}): AsTyped<Q, R> {
  const clock = o.clock || realClock;
  let now: string | null = null, timer: unknown = null;
  let had: { k: string; r: R } | null = null, flying: { k: string; p: Promise<R> } | null = null;
  const still = (): void => { if (timer !== null) { clock.cancel(timer); timer = null; } };
  function send(q: Q, k: string): Promise<R> {
    still();
    if (flying && flying.k === k) return flying.p;
    const p = o.ask(q), mine = flying = { k, p };
    p.then((r) => {
      if (flying === mine) flying = null;
      if (now !== k) return;
      had = { k, r };
      o.show(r, q);
    }, () => { if (flying === mine) flying = null; });
    return p;
  }
  return {
    typed(q) {
      const k = o.key(q), same = k === now;
      now = k;
      still();
      /* shown already: a list drawn again as the field is left would take away the button being pressed */
      if (had && had.k === k) { if (!same) o.show(had.r, q); return; }
      if (flying && flying.k === k) return;
      timer = clock.later(() => { timer = null; send(q, k).catch(() => { /* whoever acts on it asks again */ }); }, o.pause);
    },
    answer(q) { return had && had.k === o.key(q) ? had.r : undefined; },
    settled(q) {
      const k = now = o.key(q);
      if (had && had.k === k) { still(); return Promise.resolve(had.r); }
      return send(q, k);
    },
    drop() { still(); now = null; had = null; flying = null; },
  };
}
