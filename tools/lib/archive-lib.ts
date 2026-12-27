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

/** A source number is a whole number from 1 up: it becomes part of a file's name, and what a workspace file holds
    need not be what its type says. */
const isSourceNumber = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) > 0;

/** An address as it may be handed to a fetch or a browser: written out as http(s), and one that parses. Or null. */
export function webUrl(address: unknown): string | null {
  if (typeof address !== 'string' || !/^https?:\/\//i.test(address)) return null;
  try {
    return new URL(address).href;
  } catch {
    return null;
  }
}

/** The entries of a list a tool may work on: a whole-number `n` and an http(s) `url`. One with an address that is
    otherwise is named and left out; one with no web address at all is only left out. */
export function fetchable<T extends { n: number; url?: string }>(list: readonly T[]): (T & { url: string })[] {
  return list.filter((s): s is T & { url: string } => {
    if (isSourceNumber(s.n) && webUrl(s.url)) return true;
    if (typeof s.url === 'string' && /^(http|-)/i.test(s.url)) console.log('left out (not a source number and a web address):', JSON.stringify([s.n, s.url]).slice(0, 200));
    return false;
  });
}

/** What Chrome is started with to load a page: the switches, then "--" (no more switches), then the address. */
export function browserArgs(switches: readonly string[], url: string): string[] {
  const page = webUrl(url);
  if (!page) throw new Error('not a web address');
  return [...switches, '--', page];
}

/** "0042-<slug>": the name every file saved for source 42 begins with. */
export function baseName(n: number, titleSlug: string): string {
  if (!isSourceNumber(n)) throw new Error('not a source number');
  return `${OUT}/${String(n).padStart(4, '0')}-${titleSlug}`;
}

export const sizeOf = (file: string): number => (fs.existsSync(file) ? fs.statSync(file).size : 0);

/** Bytes in the archive folder. */
export const folderSize = (): number => fs.readdirSync(OUT).reduce((sum, f) => sum + fs.statSync(path.join(OUT, f)).size, 0);

/** A saved file as text: UTF-8, with anything that is not valid UTF-8 shown as U+FFFD (and a byte-order mark kept). */
export const readText = (file: string): string => new TextDecoder('utf-8', { ignoreBOM: true }).decode(fs.readFileSync(file));
