/**
 * Arguments as assistants really send them. The read tools are forgiving where that cannot change what is
 * asked: a number sent as text, an empty string or "null" for "not given", a different word for the same
 * argument, a paging key a tool does not have, a person named by their page's address or their full name
 * instead of their id. What was read differently from how it was sent is said in the answer
 * (`argumentNotes`). Anything else is refused with what to send. The tools that write stay strict.
 */
import { namesFor } from '../../../../web/src/nav-core.ts';
import type { PeopleNames } from '../../../../web/src/nav-core.ts';
import type { Snapshot } from '../core/snapshot';
import type { TreeIndex } from '../core/tree';
import { fold, queryWords, squash, textMatches } from '../core/tree';
import { isId } from '../core/validate';
import type { ToolDefinition } from './shared';
import { ToolError } from './shared';

/** Another word an assistant may use → the argument names it can mean; the first the tool has is taken. */
const ALIASES: Record<string, readonly string[]> = {
  max_results: ['limit'], maxResults: ['limit'], max: ['limit'], count: ['limit'], page_size: ['limit'], pageSize: ['limit'], per_page: ['limit'], perPage: ['limit'], top: ['limit'], n: ['numbers', 'limit'],
  skip: ['offset'], start: ['offset'],
  title: ['slug'], story: ['slug'],
  q: ['query'], search: ['query'], name: ['query', 'id', 'personId', 'slug', 'branch'], text: ['query'], keywords: ['query'], term: ['query'],
  id: ['personId', 'person', 'slug'], personId: ['id', 'person', 'within'], person_id: ['personId', 'id', 'person', 'within'], person: ['personId', 'id', 'within'],
  actionId: ['id'], action_id: ['id'], journeyId: ['id'], journey_id: ['id'], type: ['kind'], category: ['kind'],
  ids: ['personIds'], person_ids: ['personIds'], people: ['personIds'],
  person_a: ['a'], person_b: ['b'], personA: ['a'], personB: ['b'], person1: ['a'], person2: ['b'],
  branchId: ['branch'], branch_id: ['branch'], war_id: ['war'], warId: ['war'], conflict: ['war'], served: ['war'],
  born_from: ['bornFrom'], born_after: ['bornFrom'], bornAfter: ['bornFrom'], born_to: ['bornTo'], born_before: ['bornTo'], bornBefore: ['bornTo'],
  died_from: ['diedFrom'], died_after: ['diedFrom'], died_to: ['diedTo'], died_before: ['diedTo'],
  year_from: ['yearFrom', 'from'], fromYear: ['yearFrom', 'from'], year_to: ['yearTo', 'to'], toYear: ['yearTo', 'to'],
  from_country: ['fromCountry'], to_country: ['toCountry'], near_home: ['nearHome'], open_only: ['openOnly'], assistant_can_do_it: ['assistantCanDoIt'],
  has_story: ['hasStory'], has_pictures: ['hasPictures'], section: ['sections'], source: ['numbers'],
};

/** Keys clients add that ask for nothing this server does: dropped, and said. */
const NOISE = new Set(['explanation', 'reason', 'reasoning', 'thought', 'intent', 'context', 'purpose', 'format', 'response_format', 'verbose', 'language', 'cursor', 'sort', 'sort_by', 'order', 'order_by', 'page', 'limit', 'offset', 'max_results', 'maxResults', 'page_size', 'pageSize', 'per_page', 'perPage']);

interface Property {
  type?: string;
  enum?: readonly string[];
  items?: { type?: string };
}

const blank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && /^\s*(null|undefined)?\s*$/i.test(v));
const key40 = (k: string): string => k.slice(0, 40);

/** One value into the shape the schema asks for, when there is only one thing it can mean. */
function coerce(v: unknown, p: Property): unknown {
  if (p.type === 'integer' && typeof v === 'string' && /^\s*-?\d{1,9}\s*$/.test(v)) return Number(v);
  if (p.type === 'boolean' && typeof v === 'string' && /^\s*(true|false)\s*$/i.test(v)) return v.trim().toLowerCase() === 'true';
  if (p.type === 'string' && typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (p.type === 'string' && p.enum && typeof v === 'string') {
    const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, '-');
    return p.enum.find((e) => norm(e) === norm(v)) ?? v;
  }
  if (p.type === 'array') {
    let list: unknown = v;
    if (typeof v === 'string') {
      const s = v.trim();
      if (s.startsWith('[')) {
        try {
          list = JSON.parse(s);
        } catch {
          list = [v];
        }
      } else list = s.split(',').map((x) => x.trim()).filter(Boolean);
    } else if (typeof v === 'number') list = [v];
    if (Array.isArray(list)) return list.map((x) => coerce(x, p.items ?? {}));
  }
  return v;
}

export interface ReadArguments {
  args: Record<string, unknown>;
  notes: string[];
}

/** What was sent → what the tool reads. Unknown keys that may carry a meaning are left for the tool to refuse. */
export function normalizeArgs(sent: Record<string, unknown>, inputSchema: Record<string, unknown>): ReadArguments {
  const props = (inputSchema.properties ?? {}) as Record<string, Property>;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(props, k);
  const args: Record<string, unknown> = {};
  const notes: string[] = [];
  const later: [string, unknown][] = [];
  for (const [k, v] of Object.entries(sent)) {
    if (has(k)) {
      if (!blank(v)) args[k] = coerce(v, props[k]);
    } else if (!blank(v)) later.push([k, v]);
  }
  // "page": 2 with a limit is an offset, where the tool pages at all
  let page: number | null = null;
  for (const [k, v] of later) {
    const alias = Object.prototype.hasOwnProperty.call(ALIASES, k) ? ALIASES[k] : undefined;
    const as = alias?.find((a) => has(a));
    if (as && args[as] === undefined) {
      args[as] = coerce(v, props[as]);
      notes.push(`Read "${key40(k)}" as "${as}".`);
    } else if (k === 'page' && has('offset') && /^\d{1,4}$/.test(String(v))) page = Number(v);
    else if (as) notes.push(`Ignored "${key40(k)}": "${as}" was given too.`);
    else if (NOISE.has(k)) notes.push(`Ignored "${key40(k)}": this tool does not use it.`);
    else args[k] = v;
  }
  if (page !== null) {
    const size = typeof args.limit === 'number' ? args.limit : 20;
    if (page > 1 && args.offset === undefined) {
      args.offset = (page - 1) * size;
      notes.push(`Read "page": ${page} as "offset": ${args.offset as number}.`);
    } else notes.push('Ignored "page".');
  }
  return { args, notes };
}

/** The read tool as it is called: its arguments read leniently, and what was read differently said in the answer. */
export function forgiving(tool: ToolDefinition): ToolDefinition {
  if (!tool.readOnly) return tool;
  return {
    ...tool,
    async run(sent, ctx) {
      const { args, notes } = normalizeArgs(sent, tool.inputSchema);
      const said: string[] = [];
      const out = await tool.run(args, { ...ctx, note: (s: string) => said.push(s) } as typeof ctx);
      const all = [...notes, ...said];
      return all.length ? { ...out, argumentNotes: all } : out;
    },
  };
}

/** Says, in the answer, how an argument was understood (only inside a tool wrapped by `forgiving`). */
export function note(ctx: object, text: string): void {
  (ctx as { note?: (s: string) => void }).note?.(text);
}

// ---------------------------------------------------------------------------------------------
// a person, however they were named
// ---------------------------------------------------------------------------------------------

const slugTables = new WeakMap<TreeIndex, PeopleNames>();
const slugsOf = (idx: TreeIndex): PeopleNames => {
  let t = slugTables.get(idx);
  if (!t) slugTables.set(idx, (t = namesFor(idx.light)));
  return t;
};

/** The word of a page address that names the person, or the text as it is. */
function fromAddress(v: string): string {
  const m = /(?:^|\/)(?:people|trail|tree)\/([^/?#\s]+)/.exec(v);
  if (!m) return v;
  try {
    return decodeURIComponent(m[1] as string);
  } catch {
    return m[1] as string;
  }
}

/** Up to `max` people whose text holds every word: what to offer when a name did not settle one person. */
function lookalikes(idx: TreeIndex, v: string, max: number): string[] {
  const words = queryWords(v.replace(/[-_/]+/g, ' ').replace(/\b\d{4}\b/g, ' '));
  if (!words.length) return [];
  const out: string[] = [];
  for (let i = 0; i < idx.people.length && out.length < max; i++) {
    const p = idx.people[i] as TreeIndex['people'][number];
    if (textMatches(idx.search[i] as string, words)) out.push(`${p.id} (${p.name}${p.years ? `, ${p.years}` : ''})`);
  }
  return out;
}

/**
 * The person a value names: their id; their page's address or the readable word in it; or their full name, when
 * exactly one person has it. Null when nothing does.
 */
export function findPerson(snap: Snapshot, value: string): { id: string; by: 'id' | 'address' | 'name' } | { id: null; same: string[] } {
  const idx = snap.index;
  const raw = value.trim();
  if (isId(raw) && idx.pos.has(raw)) return { id: raw, by: 'id' };
  const word = fromAddress(raw);
  const slugged = slugsOf(idx).id(word);
  if (idx.pos.has(slugged)) return { id: slugged, by: 'address' };
  const want = squash(fold(raw.replace(/\s*\([^)]*\d[^)]*\)\s*$/, '')));
  if (!want) return { id: null, same: [] };
  const same: number[] = [];
  for (let i = 0; i < idx.people.length; i++) {
    const p = idx.people[i] as TreeIndex['people'][number];
    if (squash(fold(p.name)) === want || p.aka?.some((a) => typeof a === 'string' && squash(fold(a)) === want)) same.push(i);
  }
  if (same.length === 1) return { id: (idx.people[same[0] as number] as { id: string }).id, by: 'name' };
  return { id: null, same: same.slice(0, 8).map((i) => { const p = idx.people[i] as TreeIndex['people'][number]; return `${p.id} (${p.name}${p.years ? `, ${p.years}` : ''})`; }) };
}

/** The message for a value that names nobody, or more than one. */
export function noPerson(snap: Snapshot, key: string, value: unknown): string {
  const v = typeof value === 'string' ? value.slice(0, 80) : String(value).slice(0, 20);
  const found = typeof value === 'string' ? findPerson(snap, value) : { id: null, same: [] };
  if (found.id === null && found.same.length > 1) return `More than one person is called "${v}" ("${key}"). Send one of these ids: ${found.same.join('; ')}.`;
  const near = typeof value === 'string' ? lookalikes(snap.index, value, 5) : [];
  return `No person with the id "${v}" ("${key}"). Send a person id, for example {"${key}": "given-surname-1850"}. ${near.length ? `People with those words: ${near.join('; ')}.` : 'Use search_people to find ids.'}`;
}

/** A person argument of a read tool: the id it names, saying how it was read when it was not sent as an id. */
export function resolvePerson(ctx: object, snap: Snapshot, value: unknown, key: string): string {
  if (typeof value === 'string') {
    const found = findPerson(snap, value);
    if (found.id !== null) {
      if (found.by !== 'id') note(ctx, `Read "${key}" (${found.by === 'name' ? 'a name' : 'a page address'}) as the person id "${found.id}".`);
      return found.id;
    }
  }
  throw new ToolError(noPerson(snap, key, value));
}
