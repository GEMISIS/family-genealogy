/* What the two passes of the source archive share (tools/archive.ts, tools/archive-fallback.ts):
   the shape of archive/index.json and the few helpers both use. */
import fs from 'node:fs';
import path from 'node:path';

/** Where the saved copies go, relative to the workspace (the paths in archive/index.json are relative to it too). */
export const OUT = 'archive/sources';

/** A cited source in site/data/sources.json: the fields the archive reads. */
export interface CitedSource {
  n: number;
  title: string;
  url?: string;
}

/** archive/index.json: { url: ArchiveRecord }. */
export interface ArchiveRecord {
  n?: number;
  /** The page / PDF / image as served. */
  file?: string;
  /** Readable text of an HTML page. */
  text?: string;
  /** HTTP status of the download; 0 when the server did not answer. */
  status?: number | null;
  type?: string;
  bytes?: number;
  /** YYYY-MM-DD */
  fetched?: string;
  /** The Internet Archive's snapshot address, '' when it has none. */
  wayback?: string | null;
  /** The saved page is a "prove you are human" wall, not the source. */
  blocked?: boolean;
  // second pass (tools/archive-fallback.ts)
  wayback_file?: string;
  wayback_bytes?: number;
  browser_file?: string;
  browser_pdf?: string;
  browser_bytes?: number;
  fallback_tried?: string;
}

export type ArchiveIndex = Record<string, ArchiveRecord>;

/** One line of archive/browser-todo.json and archive/link-only.json. */
export interface TodoItem {
  n: number;
  title: string;
  url: string;
  status: number | null;
}

/** "The 1850 census: Rowan household" -> "the-1850-census-rowan-household" (60 characters at most). */
export const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** "0042-<slug>": the name every file saved for source 42 begins with. */
export const baseName = (n: number, titleSlug: string): string => `${OUT}/${String(n).padStart(4, '0')}-${titleSlug}`;

export const sizeOf = (file: string): number => (fs.existsSync(file) ? fs.statSync(file).size : 0);

/** Bytes in the archive folder. */
export const folderSize = (): number => fs.readdirSync(OUT).reduce((sum, f) => sum + fs.statSync(path.join(OUT, f)).size, 0);

/** A saved file as text: UTF-8, with anything that is not valid UTF-8 shown as U+FFFD (and a byte-order mark kept). */
export const readText = (file: string): string => new TextDecoder('utf-8', { ignoreBOM: true }).decode(fs.readFileSync(file));
