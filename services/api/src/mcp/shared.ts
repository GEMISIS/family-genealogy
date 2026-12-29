/**
 * What every MCP tool file uses: the context and error types, and how a person, an address, a source
 * and a piece of text are shaped for an assistant.
 */
import { routeToPath } from '../../../../web/src/nav-core.ts';
import type { Viewer } from '../core/relative';
import { viewerOf } from '../core/relative';
import type { Snapshot } from '../core/snapshot';
import type { LightPerson, SessionUser } from '../core/types';
import type { AppDeps } from '../deps';

export interface ToolContext {
  deps: AppDeps;
  /**
   * The account behind the bearer token. `isAdmin` is always false here. `assistantAdmin` says that it is an
   * administrator's who lets this very connection act with their rights: the only sign of it a tool may go by.
   */
  user: SessionUser;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  /** What it takes, and how much of it: held to before `run` is called (args.ts `asCalled`), which need not look again. Every text has a `maxLength`. */
  inputSchema: Record<string, unknown>;
  /** For a read tool: other names one of its arguments may come by, beside those every tool knows (args.ts ALIASES). */
  otherNames?: Record<string, string>;
  /** For a read tool: how an entry of a list may be said in other words, by argument. */
  otherWords?: Record<string, (word: string) => string>;
  /** False for the tools that send, take or change something. */
  readOnly: boolean;
  /** For every tool that is not `readOnly`: what stands behind what it sends. */
  sourced?: Sourced;
  /** It sends something that should not be there twice: it takes a `request_id` (once.ts). */
  once?: true;
  /** Listed for, and answered to, an administrator's assistant only (`user.assistantAdmin`): mcp/admin.ts. */
  adminOnly?: true;
  /** It can take away access or turn something down: the client is told (`destructiveHint`), so that it can ask first. */
  destructive?: true;
  /** The topic of `get_help` (help.ts) that says how it is called, named when a call is refused; by the entry of the call at fault, where that differs. */
  help?: string | ((fault: Fault) => string);
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown>>;
}

/**
 * How what a writing tool sends says where it comes from (core/cited.ts holds it to that; test/mcp-sourced.test.ts
 * fails for a tool that does not say). `piece`: each change of a call has sources of its own. `finding`: the call is one
 * finding, and has them. `text`: the text marks them. `none`: it states nothing about the family, and `why` says so.
 */
export type Sourced = { by: 'piece' | 'finding' | 'text' } | { by: 'none'; why: string };

/** One thing wrong with a call: which argument or entry ("changes[2]"), and the code. */
export interface Fault {
  at?: string;
  code: string;
  /** The topic of `get_help` that says how it is written, when the entry alone does not tell. */
  topic?: string;
}

/** A refusal or a mistake in the arguments, told to the model as a tool result with `isError`: in words, and as a code and the argument it is about. */
export class ToolError extends Error {
  readonly code: string;
  readonly argument?: string;
  /** Everything wrong with the call, where it is more than the one. */
  readonly faults?: readonly Fault[];
  constructor(message: string, told: { code?: string; argument?: string; faults?: readonly Fault[] } = {}) {
    super(message);
    this.name = 'ToolError';
    this.code = told.code ?? /^Refused \(([a-z_]+)\)/.exec(message)?.[1] ?? 'invalid_argument';
    if (told.argument) this.argument = told.argument;
    if (told.faults) this.faults = told.faults;
  }
}

/**
 * The address of a page of the site, from its route word, in the clean form the browser app uses (the one table of
 * addresses is web/src/nav-core.ts, shared so the two cannot drift). People are addressed by id here, not by the
 * readable name-and-year form: an address an assistant has handed out must keep working when a name is corrected,
 * and the app shows the readable address as soon as the page opens.
 */
export function siteUrl(deps: AppDeps, route: string): string {
  return deps.config.siteOrigin + (routeToPath(route) ?? '/');
}

export function profileUrl(deps: AppDeps, id: string): string {
  return siteUrl(deps, `p-${id}`);
}

/** Refuses an argument the tool does not have, saying which it has. */
export function only(args: Record<string, unknown>, allowed: readonly string[]): void {
  for (const k of Object.keys(args)) {
    if (!allowed.includes(k)) throw new ToolError(`Unknown argument "${k.slice(0, 40)}". This tool takes: ${allowed.length ? allowed.join(', ') : 'no arguments'}. Send it again without "${k.slice(0, 40)}".`);
  }
}

/** Takes what is empty out of an object made for an answer, and returns it. */
export function lean<T extends Record<string, unknown>>(o: T): T {
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) delete o[k];
  }
  return o;
}

/** Id, name and profile URL: how a person is named inside another record. Unknown ids keep their id. */
export function ref(ctx: ToolContext, snap: Snapshot, id: string): Record<string, unknown> {
  const i = snap.index.pos.get(id);
  if (i === undefined) return { id };
  return { id, name: snap.index.people[i].name, url: profileUrl(ctx.deps, id) };
}

export function place(v: { d?: string; p?: string } | undefined): Record<string, string> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const out: Record<string, string> = {};
  if (typeof v.d === 'string' && v.d) out.d = v.d;
  if (typeof v.p === 'string' && v.p) out.p = v.p;
  return Object.keys(out).length ? out : undefined;
}

/**
 * `rel`, `gen` and `side` of a person as they are said on this call. `me` is the member behind it
 * (core/relative.ts `viewerOf`): theirs, and nothing for someone not connected to them. Null (no person
 * of theirs in the record): what the record stores, which counts from the children at the root of the tree.
 */
export function asSeenBy(me: Viewer | null, id: string, stored: { rel?: string; gen?: number | null; side?: string }): { rel?: string; gen?: number; side?: string } {
  const r = me?.relative(id);
  const [rel, gen, side] = !me ? [stored.rel, stored.gen, stored.side] : [r && (id === me.id ? 'This family member' : r.label), me.gen(id), r?.side];
  return lean({ rel, gen: typeof gen === 'number' ? gen : undefined, side: side ?? undefined });
}

/** What an assistant is told of somebody nobody has confirmed yet (core/joined.ts). */
export const UNCONFIRMED: Record<NonNullable<LightPerson['unconfirmed']>, string> = {
  self: 'They added themselves to the tree when they joined. No administrator has confirmed who they are, or how they are related.',
  named: 'Named as a parent by somebody who added themselves to the tree when they joined. No administrator has confirmed it.',
};

/** A person as a line in a list: the light record's own fields, with the profile URL. */
export function brief(ctx: ToolContext, snap: Snapshot, p: LightPerson): Record<string, unknown> {
  const out: Record<string, unknown> = { id: p.id, name: p.name, url: profileUrl(ctx.deps, p.id) };
  if (p.years) out.years = p.years;
  if (p.sex) out.sex = p.sex;
  if (p.status) out.status = p.status;
  if (p.unconfirmed) out.unconfirmed = UNCONFIRMED[p.unconfirmed];
  const { rel, gen } = asSeenBy(viewerOf(snap, ctx.user.personId), p.id, p);
  if (rel) out.rel = rel;
  if (gen !== undefined) out.gen = gen;
  if (p.group) out.group = p.group;
  const born = place(p.born);
  if (born) out.born = born;
  const died = place(p.died);
  if (died) out.died = died;
  if (p.living === 1) out.living = true;
  if (p.minor === 1) out.minor = true;
  if (p.parents.length) out.parents = p.parents;
  if (p.spouses.length) out.spouses = p.spouses.map((s) => s.id);
  if (p.nsrc) out.sourceCount = p.nsrc;
  return out;
}

/** The first `max` characters, cut at a word, with an ellipsis. */
export function shorten(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '') + '…';
}

/** `<b>bold</b> &amp; more` → `bold & more`. The record only uses <b>, <i> and <em>. */
export function plain(html: unknown): string {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<[^>]{0,200}>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

export function sourceView(s: { n: number; title: string; says?: string; quote?: string; url?: string; kind?: string; checked?: string; dead?: number; wb?: string }): Record<string, unknown> {
  const out: Record<string, unknown> = { n: s.n, title: s.title };
  if (s.says) out.says = s.says;
  if (s.quote) out.quote = s.quote;
  if (s.url) out.url = s.url;
  if (s.kind) out.kind = s.kind;
  if (s.checked) out.checked = s.checked;
  if (s.dead) out.linkDead = true;
  if (s.wb) out.archivedCopy = s.wb;
  return out;
}

export const object = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', properties, required, additionalProperties: false });

/** An id has at most 80 characters; the address of a person's page, which the read tools take too, has the site's name before it. */
export const PERSON_MAX = 200;
export const PERSON_ID = (what: string): Record<string, unknown> => ({ type: 'string', description: `${what} An id (search_people).`, maxLength: PERSON_MAX });
/** Ids of people, in a list. */
export const PEOPLE_IDS = (max: number, description: string): Record<string, unknown> => ({ type: 'array', maxItems: max, items: { type: 'string', maxLength: PERSON_MAX }, description });
