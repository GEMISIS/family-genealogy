/* The one loading indicator of the site: a small swaying acorn beside a few plain words ("Finding the people…"),
   drawn in the box that is waiting for data, with quiet placeholder rows, cards or tiles in the shape of what is
   coming when the box is a list.

   Timing (the same everywhere):
   - nothing is drawn for an answer that comes within `delay` (150 ms): a cached answer never shows it;
   - once drawn it stays at least `least` (300 ms), so it never blinks;
   - after `long` (8 s) the words change to an honest one: the first visit after a quiet spell is slow;
   - when the request fails the indicator is taken away before the page's own error message is drawn.

   The timing (`track`) does not touch the page: a test drives it with its own clock. `wait` and `whileLoading`
   draw it (loading.ts, the half that touches the page); ui.ts hangs them on `u`. This half touches no page, so a
   test can import it under a configuration that has no browser types. */

/** The timers the rules run on: the page's own by default, a test's fake one otherwise. */
export interface Clock {
  now(): number;
  later(fn: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
}
export const realClock: Clock = {
  now: () => Date.now(),
  later: (fn, ms) => setTimeout(fn, ms),
  cancel: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>); },
};

export const WAIT = { delay: 150, least: 300, long: 8000 };
export type WaitTimes = typeof WAIT;

/** What the timing asks of whatever draws the indicator. */
export interface Painter {
  show(): void;
  /** the wait has passed `long`: change the words */
  long(): void;
  hide(): void;
}

/** One wait. `stop()` says the data is here (or failed): it resolves once the indicator is gone and the box may
    be drawn (at once when it was never shown; after the rest of `least` when it was). `drop()` gives the box up
    to a newer wait: the timers stop and nothing more is drawn or removed by this one. */
export interface Tracked {
  stop(): Promise<void>;
  drop(): void;
  /** for tests: is the indicator up? */
  shown(): boolean;
}

export function track(painter: Painter, clock: Clock = realClock, t: WaitTimes = WAIT, already = false): Tracked {
  let shownAt = -1, dropped = false, stopping: Promise<void> | null = null;
  const timers: unknown[] = [];
  const clear = (): void => { timers.forEach((h) => { clock.cancel(h); }); timers.length = 0; };
  /* `already`: the box shows the indicator of an earlier wait (the reader typed again): this one carries it on */
  if (already) {
    shownAt = clock.now();
    timers.push(clock.later(() => { if (!dropped && !stopping) painter.long(); }, t.long));
  } else timers.push(clock.later(() => {
    if (dropped || stopping) return;
    shownAt = clock.now(); painter.show();
    timers.push(clock.later(() => { if (!dropped && !stopping) painter.long(); }, Math.max(0, t.long - t.delay)));
  }, t.delay));
  return {
    shown: () => shownAt >= 0 && !dropped,
    drop: () => { dropped = true; clear(); },
    stop: () => {
      if (stopping) return stopping;
      clear();
      if (shownAt < 0 || dropped) { stopping = Promise.resolve(); return stopping; }
      const rest = t.least - (clock.now() - shownAt);
      stopping = new Promise<void>((resolve) => {
        const go = (): void => { if (!dropped) painter.hide(); resolve(); };
        if (rest > 0) clock.later(go, rest); else go();
      });
      return stopping;
    },
  };
}

/** Hands on the answer of `p` once the indicator is gone: a value as soon as it may be drawn, a failure after the
    indicator was taken away (so the page's own message and its "Try again" stand alone). */
export function deliver<T>(p: Promise<T>, stop: () => Promise<void>): Promise<T> {
  return p.then((x) => stop().then(() => x), (e: unknown) => stop().then(() => { throw e; }));
}

/* ---------------------------------------------------------------- drawing */

/** The shape of what is coming: placeholder rows (People, admin lists), cards (stories, review queues), tiles
    (a photo grid), lines (a list of sources), a profile, a panel (the indicator alone, centred), or a note (one
    short line where a small part of a box is still coming). */
export type WaitShape = 'rows' | 'cards' | 'tiles' | 'lines' | 'profile' | 'panel' | 'note';
export interface WaitOptions {
  shape?: WaitShape;
  /** how many placeholders (default: 6 rows, 4 cards, 12 tiles, 5 lines) */
  count?: number;
  /** the box's height while it waits (a panel's eventual minimum height): px, or any CSS length */
  height?: number | string;
  /** laid over what the box holds (a canvas, a stage) instead of setting it aside */
  over?: boolean;
  /** the words after a long wait (default: the first visit after a quiet spell…) */
  long?: string;
  /** the timings (tests) */
  times?: WaitTimes;
  clock?: Clock;
}

export const LONG_WORDS = 'Still loading. The first visit after a quiet spell takes a few seconds.';

/* the acorn: a cap and a nut, drawn in the page's own colours */
const ACORN = '<svg class="ld-acorn" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">' +
  '<path class="ld-stem" d="M12 2.2c.2 1.3.1 2.3-.3 3.2" fill="none" stroke-width="1.6" stroke-linecap="round"/>' +
  '<path class="ld-cap" d="M4.6 10.4c0-3 3.3-5.1 7.4-5.1s7.4 2.1 7.4 5.1c0 .7-.5 1.1-1.2 1.1H5.8c-.7 0-1.2-.4-1.2-1.1z"/>' +
  '<path class="ld-nut" d="M6.3 12.2h11.4c0 5-2.6 8.8-5.7 9.6-3.1-.8-5.7-4.6-5.7-9.6z"/></svg>';

const COUNT: Record<WaitShape, number> = { rows: 6, cards: 4, tiles: 12, lines: 5, profile: 1, panel: 0, note: 0 };
/* placeholder widths, so the rows do not look stamped out */
const W = [72, 55, 84, 63, 46, 78, 58, 68];

function skeleton(shape: WaitShape, count: number): string {
  const n = Math.max(0, Math.min(40, count));
  let inner = '';
  for (let i = 0; i < n; i++) {
    const w = W[i % W.length], w2 = W[(i + 3) % W.length];
    if (shape === 'rows') inner += '<span class="ld-row"><i class="ld-dot"></i><span class="ld-col"><i class="ld-bar" style="width:' + w + '%"></i><i class="ld-bar ld-thin" style="width:' + Math.round(w2 / 2) + '%"></i></span></span>';
    else if (shape === 'cards') inner += '<span class="ld-card"><i class="ld-bar" style="width:' + w + '%"></i><i class="ld-bar ld-thin" style="width:92%"></i><i class="ld-bar ld-thin" style="width:' + w2 + '%"></i></span>';
    else if (shape === 'tiles') inner += '<i class="ld-tile" style="flex-grow:' + (1 + (i % 3) * .4) + '"></i>';
    else if (shape === 'lines') inner += '<span class="ld-line"><i class="ld-bar ld-num"></i><span class="ld-col"><i class="ld-bar" style="width:' + w + '%"></i><i class="ld-bar ld-thin" style="width:' + w2 + '%"></i></span></span>';
  }
  if (shape === 'profile') {
    inner = '<span class="ld-phead"><i class="ld-dot ld-big"></i><span class="ld-col"><i class="ld-bar ld-thin" style="width:22%"></i><i class="ld-bar ld-title" style="width:58%"></i><i class="ld-bar ld-thin" style="width:40%"></i></span></span>' +
      '<span class="ld-pbody"><span class="ld-col">' + [92, 88, 95, 60, 0, 90, 84, 70].map((x) => (x ? '<i class="ld-bar" style="width:' + x + '%"></i>' : '<i class="ld-gap"></i>')).join('') + '</span>' +
      '<span class="ld-col ld-rail"><i class="ld-bar ld-thin" style="width:40%"></i>' + [0, 1, 2].map(() => '<span class="ld-row"><i class="ld-dot"></i><span class="ld-col"><i class="ld-bar" style="width:70%"></i></span></span>').join('') + '</span></span>';
  }
  return inner ? '<span class="ld-skel ld-' + shape + '-skel" aria-hidden="true">' + inner + '</span>' : '';
}

/** The indicator's own markup: the acorn, the words (`role="status"`, filled in a moment later so they are
    announced once), and the placeholders. `late`: it appears by itself after `delay` (the whole-page `u.loading`,
    which has no answer to wait on). */
export function indicatorHtml(words: string, shape: WaitShape = 'panel', count?: number, late?: boolean, esc: (s: string) => string = escHtml, over?: boolean, inline?: boolean): string {
  return '<div class="ld ld-' + shape + (late ? ' ld-late' : '') + (over ? ' ld-over' : '') + '" data-ld>' +
    '<p class="ld-say">' + ACORN + (inline ? '<span class="ld-words">' + esc(words) + '</span>' : '<span class="ld-words" role="status" data-words="' + esc(words) + '"></span>') + '</p>' +
    skeleton(shape, count ?? COUNT[shape]) + '</div>';
}
export function escHtml(s: string): string { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
