/** Small, strict input checks shared by the routes and the core services. */

/** Ids of people, media, stories, suggestions, tokens: short and URL-safe. */
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const SUB_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// deliberately simple: one @, no spaces or control characters, a dot in the domain
const EMAIL_RE = /^[^\s@<>"'\\,;:()\u0000-\u001f\u007f]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
// eslint-disable-next-line no-control-regex
const HAS_CONTROL_RE = /[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;

export function isId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}

/** A Cognito `sub` (UUID). */
export function isSub(v: unknown): v is string {
  return typeof v === 'string' && SUB_RE.test(v);
}

/** Lower-cased, trimmed email address, or null. */
export function asEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  if (e.length < 6 || e.length > 254 || !EMAIL_RE.test(e)) return null;
  return e;
}

export interface TextOptions {
  min?: number;
  max: number;
  /** Keep line breaks (default: collapse all whitespace to single spaces). */
  multiline?: boolean;
  /** Refuse `<` and `>` instead of accepting them (names). */
  noAngles?: boolean;
}

/**
 * Trimmed text without control or invisible direction characters, within the length bounds.
 * Returns null when the value is not a string or breaks a bound.
 */
export function asText(v: unknown, opts: TextOptions): string | null {
  if (typeof v !== 'string') return null;
  if (v.length > opts.max * 4 + 64) return null;
  let s = v.normalize('NFC').replace(CONTROL_RE, '');
  s = opts.multiline ? s.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() : s.replace(/\s+/g, ' ').trim();
  if (s.length < (opts.min ?? 0) || s.length > opts.max) return null;
  if (opts.noAngles && /[<>]/.test(s)) return null;
  return s;
}

/** An absolute http(s) URL (no credentials), or null. */
export function asHttpUrl(v: unknown, max = 2000): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > max || HAS_CONTROL_RE.test(s) || /\s/.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password || !u.hostname) return null;
  return u.toString();
}

/** Parses a query-string integer, clamped to [min, max]; `def` when absent or not a number. */
export function intParam(v: string | undefined, def: number, min: number, max: number): number {
  if (v === undefined || v === '') return def;
  if (!/^-?\d{1,9}$/.test(v)) return def;
  return Math.min(max, Math.max(min, parseInt(v, 10)));
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

/** Password policy of the user pool: at least 10 characters with lower case, upper case and a digit. */
export function passwordOk(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 10 && v.length <= 256 && /[a-z]/.test(v) && /[A-Z]/.test(v) && /[0-9]/.test(v);
}

/** Makes text safe wherever it ends up: angle brackets become look-alike quotes. */
export function neutralizeAngles(s: string): string {
  return s.replace(/</g, '‹').replace(/>/g, '›');
}
