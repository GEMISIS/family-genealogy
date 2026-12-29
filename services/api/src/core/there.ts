/** Whether a value says something. A module of its own that loads next to nothing: what changes and what cites both ask it (core/removals.ts, core/cited.ts). */
import { isPlainObject } from './validate';

/**
 * How the site, its forms and its data files write that they have nothing: "Not known", "Not recorded", "No date",
 * "none-recorded", "unknown (perhaps Leeds)", "?", a dash. In any case, and with spaces, hyphens or underscores.
 */
const NOTHING = /^(?:[\s.,;:?!…_"'“”‘’–—-]*|[\s"'“‘([]*(?:(?:date|year|place|name|age|details?)[\s_-]+)?(?:(?:is|was)[\s_-]+)?(?:unknown|undated|unrecorded|n\/a|not[\s_-]+(?:known|recorded|given|stated)|none(?:[\s_-]+(?:known|recorded|given))?|no[\s_-]+(?:date|year|place|name)(?:[\s_-]+(?:known|recorded|given))?)[\s"'”’)\]]*(?:[([][^()[\]]{0,300}[)\]])?[\s.?!]*)$/i;
/** Whether a value says something: the one notion of it for everything here. A list or an object does when any part of it does. */
export function there(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === 'string') return v.length > 400 || !NOTHING.test(v);
  return Array.isArray(v) ? v.some(there) : isPlainObject(v) ? Object.values(v).some(there) : true;
}
