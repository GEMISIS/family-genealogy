/**
 * What every MCP tool file uses: the context and error types, and how a person, an address, a source
 * and a piece of text are shaped for an assistant.
 */
import { routeToPath } from '../../../../web/src/nav-core.ts';
import type { Snapshot } from '../core/snapshot';
import type { LightPerson, SessionUser } from '../core/types';
import type { AppDeps } from '../deps';

export interface ToolContext {
  deps: AppDeps;
  /** The account behind the bearer token. `isAdmin` is always false here. */
  user: SessionUser;
}

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** False for the tools that write: `suggest_change`, `take_action`, `report_action`, `report_recheck`. */
  readOnly: boolean;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<Record<string, unknown>>;
}

/** A refusal or a mistake in the arguments, told to the model as a tool result with `isError`. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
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

/** A person as a line in a list: the light record's own fields, with the profile URL. */
export function brief(ctx: ToolContext, p: LightPerson): Record<string, unknown> {
  const out: Record<string, unknown> = { id: p.id, name: p.name, url: profileUrl(ctx.deps, p.id) };
  if (p.years) out.years = p.years;
  if (p.sex) out.sex = p.sex;
  if (p.status) out.status = p.status;
  if (p.rel) out.rel = p.rel;
  if (typeof p.gen === 'number') out.gen = p.gen;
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

export const PERSON_ID = (what: string): Record<string, unknown> => ({ type: 'string', description: `${what} Person ids look like "given-surname-1850"; find them with search_people.`, maxLength: 80 });
