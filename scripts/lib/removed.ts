// What the scripts that upload files ask the database first: which pictures and saved copies an administrator removed
// for good on the site. The workspace still has them, and they do not go back into the bucket.
//
// Which files those are is worked out in services/api/src/db/removed-files.ts from the same audit entries the import
// reads. Tested in scripts/lib/removed.test.ts without AWS or a deployed database.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Removed } from '../../services/api/src/db/hidden';
import { removedForGood } from '../../services/api/src/db/hidden';
import { removedKeys } from '../../services/api/src/db/removed-files';
import type { Db } from '../../services/api/src/db/types';
import { sqlState } from '../../services/api/src/db/types';
import { MEDIA_PREFIX } from './pictures.ts';

/** The upload is not begun: it is not known what was removed. The message is for the operator. */
export class RemovedUnknown extends Error {
  constructor(why: string) {
    super(`the database could not be asked which files were removed for good on the site, so nothing is uploaded (one of them could be among the files): ${why}`);
    this.name = 'RemovedUnknown';
  }
}

/** The database is not there yet (a first deploy, before the migrations): nothing can have been removed. */
const NO_TABLES = new Set(['42P01', '3F000']);

/**
 * Asks the database what was removed. A dry run goes on without an answer (null, and `say` tells the operator that
 * the list may hold files that would be skipped); anything else throws RemovedUnknown.
 */
export async function askRemoved(open: () => Db, dryRun: boolean, say: (line: string) => void): Promise<Removed | null> {
  let db: Db | null = null;
  try {
    db = open();
    return await removedForGood(db);
  } catch (e) {
    if (NO_TABLES.has(sqlState(e) ?? '')) return { people: new Set(), fields: new Map(), media: new Set(), journeys: new Set(), events: new Set(), files: new Set() };
    const why = e instanceof Error ? e.message : String(e);
    if (!dryRun) throw new RemovedUnknown(why);
    say(`warning: the database could not be reached (${why}). What was removed for good on the site is not known, so what follows may name files that a real run would leave out. A real run stops here.`);
    return null;
  } finally {
    await db?.close().catch(() => undefined);
  }
}

export interface RemovedHere {
  /** Names in `<workspace>/site/p`. */
  pictures: Set<string>;
  /** Object keys in the archive bucket, which are paths under `<workspace>/archive` (or `cache/<branch>/<file>`). */
  copies: Set<string>;
}

/** The files of this workspace that were removed. `removed` null: not known, none. Throws RemovedUnknown when something was removed and the workspace does not say which file it was. */
export function removedHere(workspace: string, removed: Pick<Removed, 'media' | 'files'> | null, what: 'pictures' | 'copies'): RemovedHere {
  const none: RemovedHere = { pictures: new Set(), copies: new Set() };
  if (!removed || !(what === 'pictures' ? removed.media : removed.files).size) return none;
  const file = what === 'pictures' ? join(workspace, 'site', 'data', 'media.json') : join(workspace, 'api-data', 'copies.json');
  if (!existsSync(file)) throw new RemovedUnknown(`${file} is missing, which says which file is which. Build the workspace first (npx tsx tools/build.ts).`);
  const keys = removedKeys({ [what === 'pictures' ? 'media' : 'copies']: JSON.parse(readFileSync(file, 'utf8')) as never }, removed);
  return { pictures: new Set([...keys.pictures].map((k) => k.slice(MEDIA_PREFIX.length))), copies: keys.copies };
}

/** A key as a pattern of `aws s3 sync --exclude` that means that key alone. */
const literally = (key: string): string => key.replace(/[[*?]/g, '[$&]');

/** The arguments that keep removed copies out of one `aws s3 sync` to `prefix` of the bucket. They go last: the last one that fits a file decides. */
export function excluding(copies: ReadonlySet<string>, prefix = ''): string[] {
  return [...copies].filter((k) => k.startsWith(prefix)).sort().flatMap((k) => ['--exclude', literally(k.slice(prefix.length))]);
}
