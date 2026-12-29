/**
 * Arguments as assistants really send them. The read tools are forgiving where that cannot change what is
 * asked: a number sent as text, an empty string or "null" for "not given", a different word for the same
 * argument, a paging key a tool does not have, a person named by their page's address or their full name
 * instead of their id. What was read differently from how it was sent is said in the answer
 * (`argumentNotes`). Anything else is refused with what to send. The tools that write stay strict.
 *
 * Then every tool's arguments, read or write, are held to the schema it declares (`fitting`), before the tool
 * sees them: the schema is the one place that says how long a text and how many a list may be, and nothing that
 * takes longer the longer a text is runs before it.
 */
import { slugsOf } from '../core/slugs';
import type { Snapshot } from '../core/snapshot';
import type { TreeIndex } from '../core/tree';
import { fold, queryWords, squash, textMatches } from '../core/tree';
import { isId } from '../core/validate';
import type { ToolContext, ToolDefinition } from './shared';
import { REQUEST_ID, once } from './once';
import { ToolError, only } from './shared';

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

/** The part of JSON Schema the tools' `inputSchema` is written in. */
export interface Property {
  type?: string;
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  maxItems?: number;
  items?: Property;
  properties?: Record<string, Property>;
  required?: readonly string[];
  additionalProperties?: boolean | Property;
  description?: string;
}

const blank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && /^(null|undefined)?$/i.test(v.trim()));
const key40 = (k: string): string => k.slice(0, 40);

/** One value into the shape the schema asks for, when there is only one thing it can mean. */
function coerce(v: unknown, p: Property): unknown {
  if (p.type === 'integer' && typeof v === 'string' && /^\s*-?\d{1,9}\s*$/.test(v)) return coerce(Number(v), p);
  if (p.type === 'boolean' && typeof v === 'string' && /^\s*(true|false)\s*$/i.test(v)) return v.trim().toLowerCase() === 'true';
  if (p.type === 'integer' && typeof v === 'number' && Number.isInteger(v)) return Math.min(p.maximum ?? v, Math.max(p.minimum ?? v, v));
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

/**
 * What was sent → what the tool reads. Unknown keys that may carry a meaning are left to be refused. A number past
 * the end of its range is the end of it: more than the most a tool returns is all it returns.
 */
export function normalizeArgs(sent: Record<string, unknown>, tool: Pick<ToolDefinition, 'inputSchema' | 'otherNames' | 'otherWords'>): ReadArguments {
  const props = (tool.inputSchema.properties ?? {}) as Record<string, Property>;
  const words = tool.otherWords ?? {};
  const inWords = (k: string, v: unknown): unknown => (Array.isArray(v) && words[k] ? v.map((x) => (typeof x === 'string' ? words[k]!(x) : x)) : v);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(props, k);
  // a list sent under the name for one ("personId": […]) is the list
  const many = (k: string, v: unknown): string => (Array.isArray(v) && props[k]!.type === 'string' && has(`${k}s`) ? `${k}s` : k);
  const args: Record<string, unknown> = {};
  const notes: string[] = [];
  const later: [string, unknown][] = [];
  for (const [k, v] of Object.entries(sent)) {
    if (has(k)) {
      const as = many(k, v);
      if (!blank(v) && args[as] === undefined) args[as] = inWords(as, coerce(v, props[as]!));
    } else if (!blank(v)) later.push([k, v]);
  }
  // "page": 2 with a limit is an offset, where the tool pages at all
  let page: number | null = null;
  for (const [k, v] of later) {
    const own = tool.otherNames && Object.prototype.hasOwnProperty.call(tool.otherNames, k) ? tool.otherNames[k] : undefined;
    const alias = Object.prototype.hasOwnProperty.call(ALIASES, k) ? ALIASES[k] : undefined;
    const one = own ?? alias?.find((a) => has(a));
    const as = one && many(one, v);
    if (as && args[as] === undefined) {
      args[as] = inWords(as, coerce(v, props[as]!));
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

/** How deep lists and objects may stand in one another: nothing a tool takes comes near it. */
const DEEPEST = 12;
/** What a list inside a change or a record may hold where the schema does not say. */
const OPEN_LIST_MAX = 200;

/**
 * Refuses arguments that do not fit the schema their tool declares, saying which and what fits. `null` and an empty
 * text are "not given", as everywhere. An object whose keys the schema leaves open (a change, a record, a journey) is
 * read by its tool, which says all that is wrong with it at once: here only its sizes are held, each of its texts to
 * the `maxLength` of its `additionalProperties`.
 */
export function fitting(args: Record<string, unknown>, schema: Property): void {
  const refuse = (why: string): never => {
    const argument = /"([^"]{1,60})"/.exec(why)?.[1];
    throw new ToolError(why, { code: why.startsWith('(source_required)') ? 'source_required' : 'invalid_argument', ...(argument ? { argument } : {}) });
  };
  const hint = (p: Property): string => (p.description ? ` ${p.description}` : '');
  /** `limit` → `"limit"`, `sources[0].url` → `sources[0]: "url"`. */
  const named = (at: string): string => {
    const dot = at.lastIndexOf('.');
    return dot < 0 ? `"${at}"` : `${at.slice(0, dot)}: "${at.slice(dot + 1)}"`;
  };
  const sizes = (v: unknown, at: string, max: number, depth: number): void => {
    if (depth > DEEPEST) refuse(`${named(at.slice(0, 60))} holds more in one another than anything here does.`);
    if (typeof v === 'string' && v.length > max) refuse(`${named(at)} is too long (at most ${max} characters).`);
    if (Array.isArray(v)) {
      if (v.length > OPEN_LIST_MAX) refuse(`${named(at)} must be a list of at most ${OPEN_LIST_MAX}.`);
      v.forEach((x, i) => sizes(x, `${at}[${i}]`, max, depth + 1));
    } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) sizes(x, `${at}.${key40(k)}`, max, depth + 1);
  };
  const fits = (v: unknown, p: Property, at: string, depth: number): void => {
    const say = (must: string): never => refuse(`${named(at)} must be ${must}.${hint(p)}`);
    if (p.type === 'string') {
      if (typeof v !== 'string') return say(p.enum ? `one of: ${p.enum.join(', ')}` : 'a string');
      if (p.maxLength !== undefined && v.length > p.maxLength) refuse(`${named(at)} is too long (at most ${p.maxLength} characters).${hint(p)}`);
      if (p.enum && !p.enum.includes(v) && v.trim()) say(`one of: ${p.enum.join(', ')}`);
    } else if (p.type === 'integer') {
      const [min, max] = [p.minimum ?? -Infinity, p.maximum ?? Infinity];
      if (typeof v !== 'number' || !Number.isInteger(v)) refuse(`${named(at)} must be a whole number, for example {${named(at).split(': ').at(-1)}: ${Math.min(max, Math.max(min, 20))}}.`);
      else if (v < min || v > max) say(max === Infinity ? `at least ${min}` : `from ${min} to ${max}`);
    } else if (p.type === 'boolean') {
      if (typeof v !== 'boolean') refuse(`${named(at)} must be true or false.`);
    } else if (p.type === 'array') {
      if (!Array.isArray(v)) return say('a list');
      if (p.maxItems !== undefined && v.length > p.maxItems) refuse(`${named(at)} must be a list of at most ${p.maxItems}. Send the rest as another call.`);
      const words = p.items?.enum;
      if (words && v.some((x) => !words.includes(x as string))) say(`a list from: ${words.join(', ')}`);
      v.forEach((x, i) => fits(x, p.items ?? {}, `${at}[${i}]`, depth + 1));
    } else if (p.type === 'object') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return say('an object');
      object(v as Record<string, unknown>, p, at, depth);
    } else sizes(v, at, p.maxLength ?? Infinity, depth);
  };
  const object = (o: Record<string, unknown>, p: Property, at: string, depth: number): void => {
    const props = p.properties ?? {};
    const inside = (k: string): string => (at ? `${at}.${k}` : k);
    if (p.additionalProperties !== false) {
      const max = (typeof p.additionalProperties === 'object' && p.additionalProperties.maxLength) || Infinity;
      return sizes(o, at, max, depth);
    }
    if (at) for (const k of Object.keys(o)) if (!Object.prototype.hasOwnProperty.call(props, k)) refuse(`${named(at)} has an unknown field "${key40(k)}". It takes: ${Object.keys(props).join(', ')}.`);
    if (!at) only(o, Object.keys(props));
    for (const [k, own] of Object.entries(props)) {
      if (o[k] === undefined || o[k] === null) {
        if (p.required?.includes(k)) refuse(`${k === 'sources' ? '(source_required) ' : ''}${named(inside(k))} is required.${hint(own)}`);
      } else fits(o[k], own, inside(k), depth + 1);
    }
  };
  object(args, schema, '', 0);
}

/** Refusals that no help would put right: the call was well written, and something else stands in its way. Every other names the topic. */
export const NOT_THE_CALL = new Set(['branch_closed', 'too_many_sets', 'too_many_changes', 'too_many_pending', 'too_many_uploads', 'too_many_searches', 'being_updated', 'already_pending', 'nothing_changes', 'changed_since', 'set_changed', 'in_progress', 'request_id_used', 'outcome_unknown', 'set_closed']);
/** What is wrong with a source has a topic of its own beside the tool's. */
const ABOUT_SOURCES = new Set(['source_required', 'invalid_source', 'told_before_their_time']);

/** The same refusal with the topic of `get_help` that says how the call is written: a client that never read it learns of it here. */
function pointing(tool: ToolDefinition, e: ToolError): ToolError {
  const { help } = tool;
  if (!help) return e;
  const faults = (e.faults ?? [{ code: e.code, at: e.argument }]).filter((f) => !NOT_THE_CALL.has(f.code));
  const topics = [...new Set(faults.flatMap((f) => [f.topic ?? (typeof help === 'string' ? help : help(f)), ...(ABOUT_SOURCES.has(f.code) ? ['sources'] : [])]))];
  if (!topics.length) return e;
  return new ToolError(`${e.message}\nHow this is written: get_help ${topics.map((t) => `{"topic": "${t}"}`).join(' and ')}.`, { code: e.code, argument: e.argument, faults: e.faults });
}

/**
 * The tool as it is called. A read tool's arguments are read leniently, and what was read differently is said in the
 * answer; then whatever the tool, they have to fit its schema before it runs.
 */
export function asCalled(tool: ToolDefinition): ToolDefinition {
  const inputSchema = tool.once ? { ...tool.inputSchema, properties: { ...(tool.inputSchema.properties as Record<string, unknown>), request_id: REQUEST_ID } } : tool.inputSchema;
  return {
    ...tool,
    inputSchema,
    async run(sent, ctx) {
      try {
        return await called(sent, ctx);
      } catch (e) {
        throw e instanceof ToolError ? pointing(tool, e) : e;
      }
    },
  };
  async function called(sent: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown>> {
    const { args, notes } = tool.readOnly ? normalizeArgs(sent, tool) : { args: sent, notes: [] };
    fitting(args, inputSchema as Property);
    if (!tool.readOnly) return tool.once ? once(ctx, tool.name, args, (rest) => tool.run(rest, ctx)) : tool.run(args, ctx);
    const said: string[] = [];
    const out = await tool.run(args, { ...ctx, note: (s: string) => said.push(s) } as typeof ctx);
    const all = [...notes, ...said];
    return all.length ? { ...out, argumentNotes: all } : out;
  }
}

/** Says, in the answer, how an argument was understood (only inside a read tool wrapped by `asCalled`). */
export function note(ctx: object, text: string): void {
  (ctx as { note?: (s: string) => void }).note?.(text);
}

// ---------------------------------------------------------------------------------------------
// a person, however they were named
// ---------------------------------------------------------------------------------------------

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

/** "Ada Rowan (1850 – 1920)" → "Ada Rowan": a last remark in brackets with a figure in it is not part of the name. */
function withoutYears(v: string): string {
  const s = v.trimEnd();
  if (!s.endsWith(')')) return s;
  const open = s.indexOf('(', s.lastIndexOf(')', s.length - 2) + 1);
  return open >= 0 && /\d/.test(s.slice(open)) ? s.slice(0, open) : s;
}

const named = new WeakMap<TreeIndex, Map<string, number[]>>();

/** Everyone by each of their names, folded: worked out once per record, since one call may name fifty people. */
function positionsNamed(idx: TreeIndex): ReadonlyMap<string, number[]> {
  let by = named.get(idx);
  if (by) return by;
  named.set(idx, (by = new Map()));
  for (let i = 0; i < idx.people.length; i++) {
    const p = idx.people[i] as TreeIndex['people'][number];
    for (const name of new Set([p.name, ...(p.aka ?? [])].flatMap((n) => (typeof n === 'string' ? [squash(fold(n))] : [])))) {
      const list = by.get(name);
      if (list) list.push(i);
      else if (name) by.set(name, [i]);
    }
  }
  return by;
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
  const same = positionsNamed(idx).get(squash(fold(withoutYears(raw)))) ?? [];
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
