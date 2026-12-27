/**
 * Saved copies of sources (the archive bucket). The snapshot says which copies exist for each source
 * number (`data/copies.json`, written by the data build); a browser only ever names a source number
 * and a kind, never a path. The pages cited by sources that were added on the site are fetched by the site
 * itself (core/web-copies.ts) and listed with the others.
 *
 * The archive holds pages downloaded from other sites. None of it may ever run as a page of this
 * site, so how a copy is delivered is decided here from the stored file's extension: text opens as
 * plain text, PDFs and images open as what they are, and everything else (HTML above all) is
 * handed over as a download.
 */
import type { CopyKind, SourceCopies } from './types';
import { COPY_KINDS } from './types';

/**
 * An archive object key as the API accepts it from the snapshot: one file directly under `sources/`
 * (the archive folder), one text file under `cache/<branch>/` (page text a researcher saved by hand), or
 * one file under `web/` (fetched by the site: the page's host, a part of its hash, one of a few extensions).
 */
export const COPY_PATH_RE = /^(?:sources\/[A-Za-z0-9][A-Za-z0-9._-]{0,180}|cache\/[a-z0-9][a-z0-9-]{0,60}\/[A-Za-z0-9][A-Za-z0-9._-]{0,176}\.txt|web\/[a-z0-9][a-z0-9.-]{0,80}-[0-9a-f]{16}\.(?:html|txt|pdf|jpg|png|gif|webp|tif))$/;

export function isCopyKind(v: unknown): v is CopyKind {
  return typeof v === 'string' && (COPY_KINDS as readonly string[]).includes(v);
}

/** A path from the snapshot, or null when it is not a plain file under `sources/`, `cache/<branch>/` or `web/`. */
export function copyPath(v: unknown): string | null {
  return typeof v === 'string' && COPY_PATH_RE.test(v) && !v.includes('..') ? v : null;
}

/** `data/copies.json` → source number → the copies that pass `copyPath`. Anything else is dropped. */
export function readCopies(raw: unknown): Map<number, Partial<Record<CopyKind, string>>> {
  const out = new Map<number, Partial<Record<CopyKind, string>>>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as SourceCopies)) {
    if (!/^\d{1,7}$/.test(key) || !value || typeof value !== 'object') continue;
    const kept: Partial<Record<CopyKind, string>> = {};
    for (const kind of COPY_KINDS) {
      const path = copyPath((value as Record<string, unknown>)[kind]);
      if (path) kept[kind] = path;
    }
    if (Object.keys(kept).length) out.set(Number(key), kept);
  }
  return out;
}

export interface CopyDelivery {
  contentType: string;
  /** The whole `Content-Disposition` value. */
  disposition: string;
}

const INLINE: Record<string, string> = {
  txt: 'text/plain; charset=utf-8',
  json: 'text/plain; charset=utf-8',
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * How one stored copy is delivered. HTML (and anything not on the short list above) is always
 * `attachment` with a neutral type, so it downloads instead of rendering.
 */
export function copyDelivery(path: string): CopyDelivery {
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/[^A-Za-z0-9._-]/g, '_') || 'copy';
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const type = INLINE[ext];
  return type
    ? { contentType: type, disposition: `inline; filename="${name}"` }
    : { contentType: 'application/octet-stream', disposition: `attachment; filename="${name}"` };
}
