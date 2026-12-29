/**
 * "Help wanted": the recommended next steps that need a person (docs/spec.md, "Help wanted").
 *
 * The list itself is built data (`data/actions.json`, in the snapshot). This service adds what
 * happens to it on the site:
 *  - a status per action (`open | taken | reported | done | set aside`), who took it, a thread of notes;
 *  - reports: a report is an ordinary suggestion made through `deps.suggestions.create`, so sources
 *    are required, the research-scope gate applies with no bypass for anyone, and nothing joins the
 *    record until an admin approves it;
 *  - actions proposed by members, listed only once an admin has approved them;
 *  - an admin's edits to an action's wording, kept as an overlay on the built text.
 *
 * Pages of `fh.document` (kind / id), beside the built list the import wrote there:
 *   `action-state` / <id>              status, counters
 *   `action-taken` / <id>              who has taken it (created only if absent: one taker)
 *   `action-edit` / <id>               edited fields
 *   `action-note` / <id>#<iso>#<r>     one note
 *   `action-proposal` / <pid>          a proposed action and what became of it
 * Reports are suggestions carrying the action's id (`fh.suggestion.action_id`). The daily
 * allowances are counters that expire by themselves, so they stay in the key-value table.
 */
import { randomBytes } from 'node:crypto';
import type { DocStore } from '../db/documents';
import type { KV } from '../ports';
import { authorNameOf } from './author-name';
import { allowToday } from './rate';
import type { Snapshot, TreeService } from './snapshot';
import type { Suggestion, SuggestionService } from './suggestions';
import { SuggestionError, ownerView } from './suggestions';
import type { Action, ActionResource, ActionStatus, SessionUser, VisitPerson } from './types';
import { ACTION_KINDS, ACTION_VALUES } from './types';
import { asHttpUrl, asText, isId, isPlainObject } from './validate';

export const TAKES_PER_DAY = 40;
export const NOTES_PER_DAY = 60;
export const MAX_PENDING_PROPOSALS = 10;
export const MAX_NOTE_CHARS = 2000;
const STATE_CACHE_MS = 10_000;
/** Kinds an assistant can carry out itself; the rest need a person. */
export const AGENT_KINDS: readonly string[] = ['free-online-retry', 'sign-in-and-read'];

export interface ActionState {
  status: ActionStatus;
  takenBy?: { name: string; mine: boolean };
  takenAt?: string;
  notes: number;
  reports: number;
  /** An admin's word on why it is done or set aside. */
  statusNote?: string;
  updated?: string;
}

export interface ActionView extends Action {
  state: ActionState;
  /** An admin has reworded it since the data build. */
  edited?: true;
  /** Proposed by a member (and approved), rather than by research. */
  proposedBy?: string;
}

export interface ActionNote {
  id: string;
  text: string;
  by: string;
  mine: boolean;
  created: string;
}

/** A report as the caller may see it: their own and approved ones in full, for admins all of them. */
export type ActionReportView = Omit<Suggestion, 'patch' | 'decidedBy' | 'by'> & { by: string; mine: boolean };

export interface ActionDetail {
  action: ActionView;
  resource: ActionResource | null;
  notes: ActionNote[];
  reports: ActionReportView[];
}

export interface Proposal {
  id: string;
  status: 'pending' | 'approved' | 'declined';
  action: Action;
  why: string;
  by: { sub: string; name: string; email: string };
  created: string;
  decidedAt?: string;
  decidedBy?: string;
  note?: string;
}

export interface ActionService {
  /** Every listed action (built ones and approved proposals) with its live state, in the built order. */
  list(user: SessionUser): Promise<{ updated: string; resources: ActionResource[]; actions: ActionView[] }>;
  /** Null when there is no such action. */
  get(user: SessionUser, id: string): Promise<ActionDetail | null>;
  /** Open actions that would settle something about one person, for their profile. */
  forPerson(user: SessionUser, personId: string): Promise<ActionView[]>;
  /** Throws SuggestionError: 404 not_found, 409 already_taken / action_closed, 429 too_many. */
  take(user: SessionUser, id: string): Promise<ActionView>;
  release(user: SessionUser, id: string): Promise<ActionView>;
  addNote(user: SessionUser, id: string, body: unknown): Promise<ActionNote>;
  /** Files a report: a pending suggestion carrying `actionId`. Every refusal of the suggestion service applies. */
  report(user: SessionUser, id: string, body: unknown, opts?: { via?: 'web' | 'mcp'; files?: () => Promise<unknown[]>; dryRun?: boolean }): Promise<{ suggestion: Suggestion; action: ActionView }>;
  /** A member proposes a new action: pending until an admin approves it. */
  propose(user: SessionUser, body: unknown): Promise<Proposal>;
  myProposals(user: SessionUser): Promise<Omit<Proposal, 'decidedBy'>[]>;
  /** Admin only (the caller checks). */
  listProposals(status: Proposal['status']): Promise<Proposal[]>;
  decideProposal(admin: SessionUser, id: string, body: unknown): Promise<Proposal>;
  setStatus(admin: SessionUser, id: string, body: unknown): Promise<ActionView>;
  edit(admin: SessionUser, id: string, body: unknown): Promise<ActionView>;
}

interface StateItem {
  status?: 'open' | 'reported' | 'done' | 'set aside';
  notes?: number;
  reports?: number;
  statusNote?: string;
  updated?: string;
}
interface TakenItem {
  sub: string;
  name: string;
  at: string;
}
interface EditItem {
  fields: Partial<Action>;
}
type ProposalItem = Proposal;

const refuse = (status: number, code: string, message: string): never => {
  throw new SuggestionError(status, code, message);
};
const invalid = (message: string): never => refuse(400, 'invalid_action', message);
const notFound = (): never => refuse(404, 'not_found', 'That action is not on the list.');
const nameOf = (u: SessionUser, snap: Snapshot): string => authorNameOf(u, snap) || 'A family member';

function lines(v: unknown, what: string, max = 20): string[] {
  if (v === undefined || v === null) return [];
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : invalid(`${what} must be a list.`);
  const out: string[] = [];
  for (const x of list as unknown[]) {
    if (x === undefined || x === null || (typeof x === 'string' && x.trim() === '')) continue;
    const t = asText(x, { max: 600 });
    if (t === null) return invalid(`Each of the ${what} can be at most 600 characters.`);
    if (t) out.push(t);
  }
  if (out.length > max) invalid(`At most ${max} ${what}.`);
  return out;
}

function optional(v: unknown, what: string, max: number, multiline = false): string {
  if (v === undefined || v === null || v === '') return '';
  const t = asText(v, { max, multiline });
  if (t === null) return invalid(`${what} can be at most ${max} characters.`);
  return t;
}

/** The wording fields an admin may change, and a member may propose. Throws SuggestionError(400). */
function textFields(body: Record<string, unknown>, partial: boolean): Partial<Action> {
  const out: Partial<Action> = {};
  const has = (k: string) => body[k] !== undefined && body[k] !== null;
  if (has('title') || !partial) {
    const title = asText(body.title, { min: 5, max: 200 });
    if (title === null) return invalid('Give it a title (5 to 200 characters).');
    out.title = title;
  }
  if (has('kind') || !partial) {
    if (typeof body.kind !== 'string' || !(ACTION_KINDS as readonly string[]).includes(body.kind)) return invalid(`kind must be one of ${ACTION_KINDS.join(', ')}.`);
    out.kind = body.kind;
  }
  if (has('question') || !partial) {
    const q = asText(body.question, { min: partial ? 0 : 5, max: 600 });
    if (q === null) return invalid('Say what it would settle (5 to 600 characters).');
    out.question = q;
  }
  if (has('value')) {
    if (typeof body.value !== 'string' || !(ACTION_VALUES as readonly string[]).includes(body.value)) return invalid(`value must be one of ${ACTION_VALUES.join(', ')}.`);
    out.value = body.value;
  }
  for (const [k, max] of [['unlocks', 600], ['value_why', 600], ['cost', 200], ['time', 200], ['who', 200], ['checked_note', 600]] as const) {
    if (has(k)) out[k] = optional(body[k], k, max);
  }
  if (has('steps')) out.steps = lines(body.steps, 'steps');
  if (has('bring_back')) out.bring_back = lines(body.bring_back, 'things to bring back');
  if (has('where')) {
    if (!isPlainObject(body.where)) return invalid('where must be an object.');
    const w = body.where;
    let url = '';
    if (w.url !== undefined && w.url !== null && w.url !== '') url = asHttpUrl(w.url) ?? invalid('The link must be an http(s) address.');
    const where = { institution: optional(w.institution, 'The institution', 200), url, address: optional(w.address, 'The address', 300), phone: optional(w.phone, 'The phone number', 60) };
    out.where = Object.values(where).some(Boolean) ? where : null;
  }
  return out;
}

export function createActionService(deps: {
  kv: KV;
  docs: DocStore;
  tree: TreeService;
  suggestions: SuggestionService;
  now: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}): ActionService {
  const { kv, docs, tree, suggestions, now } = deps;
  let cache: { at: number; states: Map<string, StateItem>; taken: Map<string, TakenItem>; edits: Map<string, EditItem>; approved: ProposalItem[] } | null = null;

  async function live(fresh = false): Promise<NonNullable<typeof cache>> {
    if (cache && !fresh && now() - cache.at < STATE_CACHE_MS) return cache;
    const [states, taken, edits, proposals] = await Promise.all([
      docs.list<StateItem>('action-state', { limit: 1000 }),
      docs.list<TakenItem>('action-taken', { limit: 1000 }),
      docs.list<EditItem>('action-edit', { limit: 1000 }),
      docs.list<ProposalItem>('action-proposal', { limit: 1000 }),
    ]);
    const next = {
      at: now(),
      states: new Map(states.map((d) => [d.id, d.body])),
      taken: new Map(taken.map((d) => [d.id, d.body])),
      edits: new Map(edits.map((d) => [d.id, d.body])),
      // oldest first, as they were approved into the list
      approved: proposals.map((d) => d.body).filter((p) => p.status === 'approved').sort((a, b) => (a.created < b.created ? -1 : 1)),
    };
    cache = next;
    return next;
  }
  const changed = (): void => {
    cache = null;
  };

  function view(user: SessionUser, base: Action, l: NonNullable<typeof cache>, proposedBy?: string): ActionView {
    const st = l.states.get(base.id);
    const lock = l.taken.get(base.id);
    const edit = l.edits.get(base.id);
    const stored = st?.status ?? 'open';
    const state: ActionState = { status: stored === 'open' && lock ? 'taken' : stored, notes: st?.notes ?? 0, reports: st?.reports ?? 0 };
    if (lock) {
      state.takenBy = { name: lock.name, mine: lock.sub === user.sub };
      state.takenAt = lock.at;
    }
    if (st?.statusNote) state.statusNote = st.statusNote;
    if (st?.updated) state.updated = st.updated;
    const out: ActionView = { ...base, ...(edit?.fields ?? {}), id: base.id, settles: base.settles, state };
    if (edit) out.edited = true;
    if (proposedBy) out.proposedBy = proposedBy;
    return out;
  }

  /** Built actions in their built order (value, then cost), with approved proposals placed by their value. */
  async function all(user: SessionUser, fresh = false): Promise<{ snap: Snapshot; actions: ActionView[] }> {
    const [snap, l] = await Promise.all([tree.get(), live(fresh)]);
    const known = (list: VisitPerson[]): VisitPerson[] =>
      list.filter((p) => snap.index.pos.has(p.id)).map((p) => {
        const q = snap.index.light[snap.index.pos.get(p.id) as number];
        return { id: p.id, name: q.name, years: q.years ?? '', rel: q.rel ?? '' };
      });
    const actions = (snap.actions?.actions ?? []).map((a) => view(user, a, l));
    for (const p of l.approved) {
      if (snap.actionById.has(p.action.id)) continue;
      actions.push(view(user, { ...p.action, settles: known(p.action.settles ?? []) }, l, p.by.name));
    }
    // by value, like the built list (the sort is stable: built order, then proposals, within each value)
    const rank = (a: ActionView): number => {
      const i = (ACTION_VALUES as readonly string[]).indexOf(a.value);
      return i < 0 ? ACTION_VALUES.length : i;
    };
    actions.sort((a, b) => rank(a) - rank(b));
    return { snap, actions };
  }

  async function one(user: SessionUser, id: string, fresh = false): Promise<{ snap: Snapshot; action: ActionView }> {
    if (!isId(id)) return notFound();
    const { snap, actions } = await all(user, fresh);
    const action = actions.find((a) => a.id === id);
    if (!action) return notFound();
    return { snap, action };
  }

  /** Read-modify-write of the state page, in one transaction. */
  async function setState(id: string, change: (s: StateItem) => void): Promise<void> {
    await docs.change<StateItem>('action-state', id, (current) => {
      const cur: StateItem = current ?? { status: 'open', notes: 0, reports: 0 };
      change(cur);
      cur.updated = new Date(now()).toISOString();
      return cur;
    });
    changed();
  }

  const toProposal = (i: ProposalItem): Proposal => i;
  const proposalsOf = async (sub: string): Promise<ProposalItem[]> => (await docs.list<ProposalItem>('action-proposal', { limit: 1000, reverse: true })).map((d) => d.body).filter((p) => p.by?.sub === sub);

  return {
    async list(user) {
      const { snap, actions } = await all(user);
      return { updated: snap.actions?.updated ?? '', resources: snap.actions?.resources ?? [], actions };
    },

    async get(user, id) {
      if (!isId(id)) return null;
      const { snap, actions } = await all(user);
      const action = actions.find((a) => a.id === id);
      if (!action) return null;
      const [noteItems, filed] = await Promise.all([docs.list<{ text?: string; by?: { sub?: string; name?: string }; created?: string }>('action-note', { prefix: `${id}#`, limit: 200 }), suggestions.listFor({ actionId: id }, 50)]);
      const notes: ActionNote[] = noteItems.map((n) => ({
        id: n.id.slice(id.length + 1),
        text: String(n.body.text ?? ''),
        by: String(n.body.by?.name ?? 'A family member'),
        mine: n.body.by?.sub === user.sub,
        created: String(n.body.created ?? ''),
      }));
      const reports: ActionReportView[] = [];
      for (const s of filed) {
        const mine = s.by.sub === user.sub;
        if (!mine && !user.isAdmin && s.status !== 'approved') continue;
        const { by, ...rest } = ownerView(s);
        // what an administrator wrote when deciding it is for the one who sent it
        if (!mine && !user.isAdmin) delete rest.note;
        reports.push({ ...rest, by: by.name, mine });
      }
      const resource = action.resource ? (snap.actions?.resources.find((r) => r.id === action.resource) ?? null) : null;
      return { action, resource, notes, reports };
    },

    async forPerson(user, personId) {
      const { actions } = await all(user);
      return actions.filter((a) => a.state.status !== 'done' && a.state.status !== 'set aside' && a.settles.some((p) => p.id === personId));
    },

    async take(user, id) {
      const { snap, action } = await one(user, id, true);
      if (action.state.status === 'done' || action.state.status === 'set aside') refuse(409, 'action_closed', 'That action is no longer open.');
      if (action.state.takenBy && !action.state.takenBy.mine) refuse(409, 'already_taken', `${action.state.takenBy.name} has already taken this. Leave a note for them, or choose another.`);
      if (action.state.takenBy?.mine) return action;
      if (!(await allowToday(kv, user.sub, 'take', TAKES_PER_DAY, now()))) refuse(429, 'too_many', 'That is a lot of actions for one day. Try again tomorrow.');
      const at = new Date(now()).toISOString();
      const mine = await docs.create('action-taken', id, { sub: user.sub, name: nameOf(user, snap), at });
      changed();
      if (!mine) {
        const lock = await docs.get<TakenItem>('action-taken', id);
        if (lock && lock.sub !== user.sub) refuse(409, 'already_taken', `${lock.name} has already taken this. Leave a note for them, or choose another.`);
      }
      deps.log?.('action_taken', { id });
      return (await one(user, id, true)).action;
    },

    async release(user, id) {
      const { action } = await one(user, id, true);
      if (!action.state.takenBy) return action;
      if (!action.state.takenBy.mine && !user.isAdmin) refuse(403, 'forbidden', 'Only the person who took it, or an admin, can hand it back.');
      await docs.remove('action-taken', id);
      changed();
      deps.log?.('action_released', { id });
      return (await one(user, id, true)).action;
    },

    async addNote(user, id, body) {
      const { snap } = await one(user, id);
      const text = isPlainObject(body) ? asText(body.text, { min: 1, max: MAX_NOTE_CHARS, multiline: true }) : null;
      if (text === null) return invalid(`Write the note (at most ${MAX_NOTE_CHARS} characters).`);
      if (!(await allowToday(kv, user.sub, 'note', NOTES_PER_DAY, now()))) refuse(429, 'too_many', 'That is a lot of notes for one day. Try again tomorrow.');
      const created = new Date(now()).toISOString();
      const noteId = `${created}#${randomBytes(4).toString('hex')}`;
      await docs.put('action-note', `${id}#${noteId}`, { text, by: { sub: user.sub, name: nameOf(user, snap) }, created });
      await setState(id, (s) => {
        s.notes = (s.notes ?? 0) + 1;
      });
      return { id: noteId, text, by: nameOf(user, snap), mine: true, created };
    },

    async report(user, id, body, opts) {
      const { action } = await one(user, id, true);
      if (action.state.status === 'done' || action.state.status === 'set aside') refuse(409, 'action_closed', 'That action is closed: it has been done or set aside. Send what you found as an ordinary suggestion instead.');
      if (!isPlainObject(body)) return refuse(400, 'invalid_report', 'The report must be a JSON object.');
      const ask = action.bring_back ?? [];
      // answers: a list in the order of bring_back (strings, or {item, answer}), or {"<n>": "answer"}
      const answers: { item: string; answer: string }[] = [];
      const raw: unknown[] = Array.isArray(body.answers) ? body.answers : [];
      if (body.answers !== undefined && body.answers !== null && !Array.isArray(body.answers)) refuse(400, 'invalid_report', 'answers must be a list, in the order of the things to bring back.');
      if (raw.length > Math.max(ask.length, 20)) refuse(400, 'invalid_report', 'There are more answers than things to bring back.');
      raw.forEach((r, i) => {
        const value = isPlainObject(r) ? r.answer : r;
        if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return;
        const answer = asText(value, { max: 3000, multiline: true });
        if (answer === null) return refuse(400, 'invalid_report', 'An answer can be at most 3000 characters.');
        let item = ask[i] ?? `Answer ${i + 1}`;
        if (isPlainObject(r) && typeof r.item === 'number' && Number.isInteger(r.item) && ask[r.item - 1]) item = ask[r.item - 1];
        else if (isPlainObject(r) && typeof r.item === 'string') item = ask.find((a) => a === (r.item as string).trim()) ?? asText(r.item, { min: 1, max: 600 }) ?? item;
        answers.push({ item, answer });
      });
      const extra = optional(body.details, 'The details', 6000, true);
      if (!answers.length && !extra) refuse(400, 'invalid_report', 'Say what you found: answer at least one of the things to bring back, or write it under details.');
      let personId: string | null = action.settles[0]?.id ?? null;
      if (body.personId !== undefined && body.personId !== null && body.personId !== '') {
        if (!action.settles.some((p) => p.id === body.personId)) refuse(400, 'invalid_report', 'personId must be one of the people this action is about.');
        personId = body.personId as string;
      }
      const details = [...answers.map((a) => `${a.item}\n→ ${a.answer}`), extra].filter(Boolean).join('\n\n').slice(0, 10000);
      const made = await suggestions.create(
        user,
        { personId, kind: personId ? 'addition' : 'other', summary: `Report: ${action.title}`.slice(0, 300), details, sources: body.sources, attachments: body.attachments },
        { via: opts?.via ?? 'web', ...(opts?.files ? { files: opts.files } : {}), ...(opts?.dryRun ? { dryRun: true } : {}), action: { id, title: action.title, answers, notes: extra } },
      );
      if (opts?.dryRun) return { suggestion: made, action: (await one(user, id, true)).action };
      await setState(id, (s) => {
        s.reports = (s.reports ?? 0) + 1;
        if (s.status === undefined || s.status === 'open') s.status = 'reported';
      });
      deps.log?.('action_reported', { id, via: made.via });
      return { suggestion: made, action: (await one(user, id, true)).action };
    },

    async propose(user, body) {
      if (!isPlainObject(body)) return invalid('The proposal must be a JSON object.');
      const fields = textFields(body, false);
      const snap = await tree.get();
      const settles: VisitPerson[] = [];
      if (body.settles !== undefined && body.settles !== null) {
        if (!Array.isArray(body.settles) || body.settles.length > 12) return invalid('settles must be a list of at most 12 person ids.');
        for (const pid of body.settles) {
          const i = isId(pid) ? snap.index.pos.get(pid) : undefined;
          if (i === undefined) return refuse(404, 'unknown_person', 'One of the people this is about is not in the record.');
          const p = snap.index.light[i];
          if (!settles.some((x) => x.id === p.id)) settles.push({ id: p.id, name: p.name, years: p.years ?? '', rel: p.rel ?? '' });
        }
      }
      const why = optional(body.why, 'The reason', 2000, true);
      const pending = (await proposalsOf(user.sub)).filter((p) => p.status === 'pending').length;
      if (pending >= MAX_PENDING_PROPOSALS) refuse(429, 'too_many_pending', 'You have several proposals waiting for an admin. Please wait for some to be decided.');
      const nowMs = now();
      const pid = `${nowMs.toString(36).padStart(9, '0')}${randomBytes(5).toString('hex')}`;
      const created = new Date(nowMs).toISOString();
      const action: Action = {
        id: `act-m-${pid}`,
        title: fields.title as string,
        kind: fields.kind as string,
        question: fields.question ?? '',
        settles,
        branches: [...new Set(settles.map((p) => snap.index.light[snap.index.pos.get(p.id) as number].group).filter((g): g is string => typeof g === 'string' && g !== ''))],
        unlocks: fields.unlocks ?? '',
        value: fields.value ?? 'medium',
        value_why: fields.value_why ?? '',
        resource: null,
        cost: fields.cost ?? '',
        time: fields.time ?? '',
        who: fields.who || 'anyone',
        steps: fields.steps ?? [],
        bring_back: fields.bring_back ?? [],
        where: fields.where ?? null,
        checked: created.slice(0, 10),
        checked_note: 'Proposed by a family member; not checked by research.',
        src: [],
      };
      const proposal: Proposal = { id: pid, status: 'pending', action, why, by: { sub: user.sub, name: nameOf(user, snap), email: user.email }, created };
      await docs.put('action-proposal', pid, proposal);
      deps.log?.('action_proposed', { kind: action.kind });
      return proposal;
    },

    async myProposals(user) {
      return (await proposalsOf(user.sub))
        .slice(0, 100)
        .map((i) => {
          const { decidedBy: _decidedBy, ...rest } = toProposal(i);
          return rest;
        });
    },

    async listProposals(status) {
      // ids begin with the time they were made: oldest first while pending, newest first once decided
      const items = await docs.list<ProposalItem>('action-proposal', { reverse: status !== 'pending', limit: 1000 });
      return items.map((d) => d.body).filter((i) => i.status === status).slice(0, 300).map(toProposal);
    },

    async decideProposal(admin, id, body) {
      if (!isPlainObject(body) || (body.decision !== 'approve' && body.decision !== 'decline')) return refuse(400, 'invalid_decision', 'decision must be "approve" or "decline".');
      const note = optional(body.note, 'The note', 2000, true);
      const item = isId(id) ? await docs.get<ProposalItem>('action-proposal', id) : null;
      if (!item) return refuse(404, 'not_found', 'That proposal does not exist.');
      if (item.status !== 'pending') refuse(409, 'already_decided', 'That proposal has already been decided.');
      // an admin may tidy the wording while approving
      const edits = body.decision === 'approve' && isPlainObject(body.action) ? textFields(body.action, true) : {};
      const decidedAt = new Date(now()).toISOString();
      const status: Proposal['status'] = body.decision === 'approve' ? 'approved' : 'declined';
      // read and written in one transaction: of two admins deciding at once, one finds it decided
      const decided = await docs.change<ProposalItem>('action-proposal', id, (current) => {
        if (!current || current.status !== 'pending') return null;
        const next: ProposalItem = { ...current, status, decidedAt, decidedBy: admin.sub };
        if (note) next.note = note;
        if (Object.keys(edits).length) next.action = { ...current.action, ...edits, id: current.action.id, settles: current.action.settles };
        return next;
      });
      if (!decided) return refuse(409, 'already_decided', 'That proposal has already been decided.');
      changed();
      deps.log?.('action_proposal_decided', { status });
      return toProposal(decided);
    },

    async setStatus(admin, id, body) {
      await one(admin, id, true);
      const status = isPlainObject(body) ? body.status : undefined;
      if (status !== 'done' && status !== 'set aside' && status !== 'open') return refuse(400, 'invalid_status', 'status must be "done", "set aside" or "open" (to reopen).');
      const note = optional((body as Record<string, unknown>).note, 'The note', 1000, true);
      await setState(id, (s) => {
        // reopening an action that has reports puts it back to "reported"
        s.status = status === 'open' && (s.reports ?? 0) > 0 ? 'reported' : status;
        if (note) s.statusNote = note;
        else delete s.statusNote;
      });
      if (status !== 'open') await docs.remove('action-taken', id);
      changed();
      deps.log?.('action_status', { id, status });
      return (await one(admin, id, true)).action;
    },

    async edit(admin, id, body) {
      await one(admin, id, true);
      if (!isPlainObject(body)) return invalid('The edit must be a JSON object.');
      if (body.fields === null) {
        await docs.remove('action-edit', id);
      } else {
        if (!isPlainObject(body.fields)) return invalid('fields must be an object of the fields to change, or null to go back to the built text.');
        const fields = textFields(body.fields, true);
        if (!Object.keys(fields).length) return invalid('Nothing to change.');
        const prev = await docs.get<EditItem>('action-edit', id);
        await docs.put('action-edit', id, { fields: { ...(prev?.fields ?? {}), ...fields }, editedAt: new Date(now()).toISOString(), editedBy: admin.sub });
      }
      changed();
      deps.log?.('action_edited', { id });
      return (await one(admin, id, true)).action;
    },
  };
}
