/* Drawing a page once what it waits for is here. The reader may have opened another page meanwhile: then neither the
   page nor its failure is shown, whichever wait ends first. No DOM here: page-turn.test.ts. */

/** `coming`: what the page waits for, or null when it can be drawn now (and it is, before this returns).
    `current`: whether it is still the page being opened. */
export function drawWhen<E>(coming: Promise<unknown> | null, current: () => boolean, draw: (waited: boolean) => void, fail: (e: E) => void): Promise<void> | null {
  if (!coming) { draw(false); return null; }
  return coming.then(() => { if (current()) draw(true); }, (e: E) => { if (current()) fail(e); });
}
