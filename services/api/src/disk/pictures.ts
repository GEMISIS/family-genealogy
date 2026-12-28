/**
 * Pictures in this process, one after another. Each may be 80 million pixels, which a file of a few hundred kilobytes can be, and takes
 * a few hundred megabytes while it is open: a function of its own does that on AWS, here it is the site's own memory. So one
 * is open at a time, a few wait, and whoever comes after them is told to try again; nothing of theirs is lost by that.
 */
import sharp from 'sharp';
import { localImageProcessor } from '../core/images';
import { HttpError } from '../http';
import type { BlobStore, ImageProcessor } from '../ports';

const WAITING = 8;
/** The card of a share link is asked for by whoever has the link, without a sign-in: they do not take the places of the family's own pictures. */
const PREVIEWS_WAITING = 2;

export class PicturesBusyError extends HttpError {
  constructor() {
    super(503, 'pictures_busy', 'Several pictures are being prepared. Yours has arrived: try again in a moment.');
    this.name = 'PicturesBusy';
  }
}

/** Runs what it is given one at a time. */
export class OneAtATime {
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private running = 0;

  constructor(private readonly most: number) {}

  /** How many are being worked on now: none or one. */
  busy(): number {
    return this.running;
  }

  run<T>(work: () => Promise<T>, most = this.most): Promise<T> {
    if (this.waiting >= most) return Promise.reject(new PicturesBusyError());
    this.waiting++;
    const mine = this.tail.then(async () => {
      this.waiting--;
      this.running++;
      try {
        return await work();
      } finally {
        this.running--;
      }
    });
    this.tail = mine.catch(() => undefined);
    return mine;
  }
}

export function pictureQueue(store: BlobStore): ImageProcessor & { busy(): number } {
  // (what it has decoded is not kept for the next one, which is another picture, and one picture has one thread)
  sharp.cache(false);
  sharp.concurrency(1);
  const queue = new OneAtATime(WAITING), work = localImageProcessor(store);
  return { process: (job) => queue.run(() => work.process(job)), strip: (job) => queue.run(() => work.strip(job)), preview: (job) => queue.run(() => work.preview(job), PREVIEWS_WAITING), busy: () => queue.busy() };
}
