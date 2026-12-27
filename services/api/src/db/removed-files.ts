/**
 * Which files of a workspace belong to what was removed for good on the site (db/hidden.ts `removedForGood`). The
 * import leaves their records out; the scripts that upload the files (scripts/publish-data.ts, scripts/sync-archive.ts)
 * leave out the files themselves, or the bytes would be back in the bucket with nothing to show them. Pure.
 */
import type { Media, SourceCopies } from '../core/types';
import type { Removed } from './hidden';
import { copyRows, mediaKeyOf } from './records';

/**
 * The pictures under the ids they are stored by. A picture id must be unique: when the workspace lists one twice, the
 * later record is `<id>--2` (nothing is lost). `again`: each that was given a number.
 */
export function numberedMedia(list: unknown): { media: Media[]; again: { id: string; n: number }[] } {
  const seen = new Map<string, number>();
  const again: { id: string; n: number }[] = [];
  const media = (Array.isArray(list) ? (list as Media[]) : [])
    .filter((m) => m && typeof m.id === 'string' && typeof m.file === 'string')
    .map((m) => {
      const n = (seen.get(m.id) ?? 0) + 1;
      seen.set(m.id, n);
      if (n === 1) return m;
      again.push({ id: m.id, n });
      return { ...m, id: `${m.id}--${n}` };
    });
  return { media, again };
}

/** The object keys of the workspace's pictures (data bucket) and saved copies (archive bucket) that were removed, but for a file that something else still uses. */
export function removedKeys(ws: { media?: unknown; copies?: SourceCopies | null }, removed: Pick<Removed, 'media' | 'files'>): { pictures: Set<string>; copies: Set<string> } {
  const split = (files: readonly { gone: boolean; keys: (string | null)[] }[]): Set<string> => {
    const used = new Set(files.filter((f) => !f.gone).flatMap((f) => f.keys));
    return new Set(files.filter((f) => f.gone).flatMap((f) => f.keys).filter((k): k is string => !!k && !used.has(k)));
  };
  const copies = Object.entries(ws.copies && typeof ws.copies === 'object' ? ws.copies : {}).flatMap(([n, c]) => copyRows(Number(n), c));
  return {
    pictures: split(numberedMedia(ws.media).media.map((m) => ({ gone: removed.media.has(m.id), keys: [mediaKeyOf(m.file), mediaKeyOf(m.avatar)] }))),
    copies: split(copies.map((f) => ({ gone: removed.files.has(f.id), keys: [f.s3_key] }))),
  };
}
