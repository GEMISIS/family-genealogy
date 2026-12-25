/* Writing the workspace's JSON files in the layout they have always had.

   photos/manifest.json, stories/_media-*.list, research/_linkcheck.json and archive/index.json were first
   written by tools whose JSON writer escaped everything outside ASCII as \uXXXX, put one item per line with
   a fixed indent, and (for some files) sorted the keys. The files are compared, diffed and synced by size
   and date, so the same data must keep giving the same bytes: JSON.stringify differs in three ways (it
   leaves "é" as it is, it writes nothing but one line for an indent of 0, and it cannot sort keys). */
import fs from 'node:fs';

export interface JsonLayout {
  /** Spaces per level, one item per line. 0 still gives one item per line. null: everything on one line. */
  indent?: number | null;
  /** Object keys in code-point order. */
  sortKeys?: boolean;
}

const SHORT: Record<string, string> = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };

/** A JSON string literal in ASCII only: anything outside space..~ becomes \uXXXX (astral characters as a surrogate pair). */
export function asciiString(s: string): string {
  return '"' + s.replace(/["\\]|[^ -~]/g, (ch) => SHORT[ch] ?? '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')) + '"';
}

/** Order by code point (JavaScript's default order compares UTF-16 units, which differs for astral characters). */
export function byCodePoint(a: string, b: string): number {
  const x = Array.from(a), y = Array.from(b);
  for (let i = 0; i < x.length && i < y.length; i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

export function dumpJson(value: unknown, layout: JsonLayout = {}): string {
  const indent = layout.indent === undefined ? null : layout.indent;
  const comma = indent === null ? ', ' : ',';
  const write = (v: unknown, depth: number): string => {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'string') return asciiString(v);
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'null';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v !== 'object') throw new TypeError(`cannot write a ${typeof v} as JSON`);
    const open = indent === null ? '' : '\n' + ' '.repeat(indent * (depth + 1));
    const close = indent === null ? '' : '\n' + ' '.repeat(indent * depth);
    if (Array.isArray(v)) {
      if (!v.length) return '[]';
      return '[' + open + v.map((item) => write(item, depth + 1)).join(comma + open) + close + ']';
    }
    let entries = Object.entries(v as Record<string, unknown>).filter(([, item]) => item !== undefined);
    if (layout.sortKeys) entries = entries.sort(([a], [b]) => byCodePoint(a, b));
    if (!entries.length) return '{}';
    return '{' + open + entries.map(([k, item]) => asciiString(k) + ': ' + write(item, depth + 1)).join(comma + open) + close + '}';
  };
  return write(value, 0);
}

export function writeJson(file: string, value: unknown, layout: JsonLayout = {}): void {
  fs.writeFileSync(file, dumpJson(value, layout));
}

/** The parsed file, or `fallback` when it does not exist. The caller says what shape it expects. */
export function readJson<T>(file: string, fallback?: T): T {
  if (fallback !== undefined && !fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}
