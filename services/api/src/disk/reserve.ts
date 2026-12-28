/**
 * What happens as the disk fills up. Files stop first, while there is still room for everything else (files.ts `keepFree`). But others write on the same
 * disk, and a sign-in, a sign-out and the record need a little of it: so the site keeps a file of its own that says nothing (`state/reserve`), and
 * lets go of it when next to nothing is left. That is room for a long time of signing in, and the log says that it has come to this.
 */
import { randomBytes } from 'node:crypto';
import { open, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { freeBytes } from './files';
import type { Log } from './jobs';

const MB = 1024 * 1024;
export const RESERVE_BYTES = 96 * MB;
const LETS_GO_BELOW = 48 * MB;
/** It is made again only when there is plenty. */
const MADE_ABOVE = 1024 * MB;

/** One look at the disk. `free` is for tests. */
export async function watchDisk(file: string, log: Log, free: (folder: string) => Promise<number> = freeBytes): Promise<'kept' | 'made' | 'let go' | 'gone'> {
  const left = await free(dirname(file));
  const there = await stat(file).then((s) => s.size >= RESERVE_BYTES, () => false);
  if (left < LETS_GO_BELOW) {
    // (said each time: whoever looks after the site has to do something)
    log('disk_nearly_full', { free: Math.floor(left / MB), reserve: there });
    await rm(file, { force: true });
    return there ? 'let go' : 'gone';
  }
  if (there) return 'kept';
  if (left < MADE_ABOVE) return 'gone';
  const h = await open(file, 'w', 0o600);
  try {
    // (random bytes: some disks keep a run of zeros in no room at all)
    for (let i = 0; i < RESERVE_BYTES / MB; i++) await h.writeFile(randomBytes(MB));
    await h.sync();
  } finally {
    await h.close();
  }
  return 'made';
}
