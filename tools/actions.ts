/* "Help wanted": the recommended next steps that need a person (research/_actions.json → site/data/actions.json).
   Pure functions, called from tools/build.ts. Shapes: docs/spec.md, "Help wanted: recommended next steps that
   need a person". */
import type { Action, ActionsData, ActionsFile, ActionWhereInput, PersonLike, PersonRef } from './lib/types.ts';

export const KINDS = ['sign-in-and-read', 'order-by-post', 'order-online', 'subscription', 'membership', 'dna', 'ask-family', 'visit-in-person', 'phone-or-email', 'free-online-retry'];
export const VALUES = ['decisive', 'high', 'medium', 'low'];
const RESOURCE_KINDS = ['free account', 'subscription', 'membership', 'archive', 'library', 'dna', 'government office'];
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const link = (v: unknown): string => (/^https?:\/\/\S+$/i.test(str(v)) ? str(v) : '');
const day = (v: unknown): string => (/^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : '');

/* What a cost string comes to, for ordering only: "Free" is 0, "$25 by post" is 25, "about $12.50–$20" is 12.5,
   and a cost nobody could state sorts last. */
export function costOf(text: unknown): number {
  const t = str(text).toLowerCase();
  if (!t) return Infinity;
  if (/^(free|no cost|none|nothing|\$0(\.00)?)\b/.test(t)) return 0;
  const m = t.replace(/,/g, '').match(/[$£€]\s*(\d+(?:\.\d+)?)/) || t.match(/(\d+(?:\.\d+)?)\s*(?:dollars|usd|pounds|euros?)/);
  if (m) return +m[1];
  return /\bfree\b/.test(t) ? 0 : Infinity;
}

export interface ActionsContext {
  /** {id: built person record} */
  people: Record<string, PersonLike>;
  /** the branch ids the record knows */
  branches?: string[];
  hasSource?: (n: number) => boolean;
  /** follows merged ids */
  canon?: (id: string) => string;
  /** a line for the merge report */
  log?: (line: string) => void;
}

/* F: research/_actions.json as read (or null when the file is not there yet);
   people: {id: built person record}; branches: the branch ids the record knows; hasSource(n); canon: follows
   merged ids; log: a line for the merge report.  → { v, updated, resources:[…], actions:[…] } */
export function buildActions(F: ActionsFile | null | undefined, { people, branches = [], hasSource = () => true, canon = x => x, log = () => {} }: ActionsContext): ActionsData {
  const out: ActionsData = { v: 1, updated: day(F && F.updated), resources: [], actions: [] };
  if (!F || typeof F !== 'object') return out;
  const resIds = new Set<string>();
  for (const r of Array.isArray(F.resources) ? F.resources : []) {
    const id = str(r && r.id);
    if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(id) || !str(r.name)) { log(`actions: dropped a resource without a usable id or name (${id || str(r && r.name) || '?'})`); continue; }
    if (resIds.has(id)) { log(`actions: resource ${id} is listed twice; the first is kept`); continue; }
    resIds.add(id);
    out.resources.push({ id, name: str(r.name), kind: RESOURCE_KINDS.includes(str(r.kind)) ? str(r.kind) : 'archive', cost: str(r.cost), cost_checked: day(r.cost_checked), url: link(r.url),
      what: str(r.what), free_ways: list(r.free_ways), how_to_start: list(r.how_to_start), notes: str(r.notes) });
  }
  const seen = new Set<string>(), known = new Set(branches);
  (Array.isArray(F.actions) ? F.actions : []).forEach((a, i) => {
    const id = str(a && a.id);
    if (!/^act-[a-z0-9][a-z0-9-]{0,70}$/.test(id) || !str(a.title)) { log(`actions: dropped action ${i + 1}: it needs an id like "act-short-slug" and a title (${id || '?'})`); return; }
    if (seen.has(id)) { log(`actions: ${id} is listed twice; the first is kept`); return; }
    seen.add(id);
    const settles: PersonRef[] = [];
    for (const raw of list(a.settles)) {
      const pid = canon(raw), p = people[pid];
      if (!p) { log(`actions: ${id}: person ${raw} is no longer in the record`); continue; }
      if (!settles.some(x => x.id === pid)) settles.push({ id: pid, name: p.name, years: p.years || '', rel: p.rel || '' });
    }
    /* "all" is not a branch: the action is for the whole family (`whole: 1`) and belongs under every branch */
    const br: string[] = []; let whole = false;
    for (const b of list(a.branches)) { if (/^(all|every|whole family)$/i.test(b)) whole = true; else if (known.has(b)) { if (!br.includes(b)) br.push(b); } else log(`actions: ${id}: unknown branch ${b}`); }
    let resource: string | null = str(a.resource) || null;
    if (resource && !resIds.has(resource)) { log(`actions: ${id}: unknown resource ${resource}`); resource = null; }
    if (str(a.kind) && !KINDS.includes(str(a.kind))) log(`actions: ${id}: unknown kind "${a.kind}", filed as phone-or-email`);
    if (str(a.value) && !VALUES.includes(str(a.value))) log(`actions: ${id}: unknown value "${a.value}", filed as medium`);
    /* `src` holds two things: source keys (a built source number, or "old:N"), and provenance references that
       say where in the research the action was noted ("rowan-pike/pass5.json open_questions[0]",
       "linden-voss open_questions"). A reference names a research file or a branch; it is kept as `from` and
       is not a source. Anything else that is not a known source is logged. */
    const src: number[] = [], from: string[] = [];
    for (const k of Array.isArray(a.src) ? a.src : []) {
      const text = typeof k === 'string' ? k.trim() : '';
      if (text && (text.includes('.json') || [...known].some(b => new RegExp(`(^|[^a-z0-9-])${b}($|[^a-z0-9-])`).test(text)))) { if (!from.includes(text)) from.push(text); continue; }
      const m = typeof k === 'number' ? k : (String(k).match(/^old:(\d+)$/) || [])[1];
      const n = +m;
      if (n && hasSource(n)) { if (!src.includes(n)) src.push(n); } else log(`actions: ${id}: unknown source ${k}`);
    }
    const w: ActionWhereInput = a.where && typeof a.where === 'object' ? a.where : {};
    const where = { institution: str(w.institution), url: link(w.url), address: str(w.address), phone: str(w.phone) };
    const whole1: { whole?: 1 } = whole ? { whole: 1 } : {};
    out.actions.push({ id, ...whole1, title: str(a.title), kind: KINDS.includes(str(a.kind)) ? str(a.kind) : 'phone-or-email', question: str(a.question), settles, branches: br, unlocks: str(a.unlocks),
      value: VALUES.includes(str(a.value)) ? str(a.value) : 'medium', value_why: str(a.value_why), resource, cost: str(a.cost), time: str(a.time), who: str(a.who) || 'anyone',
      steps: list(a.steps), bring_back: list(a.bring_back), where: Object.values(where).some(Boolean) ? where : null, checked: day(a.checked), checked_note: str(a.checked_note), src, from });
  });
  /* by value, then by cost (free first, unknown last); what the file had first stays first among equals */
  out.actions = out.actions.map((a, i): [Action, number] => [a, i]).sort((x, y) => VALUES.indexOf(x[0].value) - VALUES.indexOf(y[0].value) || costOf(x[0].cost) - costOf(y[0].cost) || x[1] - y[1]).map(x => x[0]);
  return out;
}
