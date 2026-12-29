/**
 * Reviewing what was sent together (docs/spec.md, "Change sets"): the sets, and beside them everything that
 * waits on its own, as one list; one set as a diff; and deciding its pieces, some by name and the rest at
 * once. Sending a set is core/profile-changes.ts (`submitSet`, `openSet`); storing and deciding one piece is
 * core/suggestions.ts, as for any suggestion.
 *
 * What waits outside a set is shown as a "pseudo-set" (`id: null`), one per page it touches (a link or a
 * shared change is on each of its pages, as in the page's own review), one per proposal that has no page.
 * `ref` names either kind for `one`.
 */
import { followStoryMoves } from '../db/story-moves';
import { selectIn } from '../db/sync';
import type { Db, Row } from '../db/types';
import { recordSaysDied } from './deaths';
import type { MemberChanges } from './hand';
import { shownChanges } from './hidden-changes';
import { candidatesFor, linkedPeople } from './tag-people';
import type { DecidedRow, DecisionOutcome, ProfileChangeItem, ProfileOp, ProfileEditService, SetTargetKind } from './profile-changes';
import { ProfileError, decideInOrder, describeProfileChanges, inSentOrder, newPersonIn, pagesOf, checkReading, readDecisions, readingOf, stateOf } from './profile-changes';
import { iso } from './profile';
import { isRemoval } from './removals';
import type { PersonBrief, Snapshot, TreeService } from './snapshot';
import { briefById } from './snapshot';
import type { SuggestionService, SuggestionSource } from './suggestions';
import { OF_OTHERS, ownPiece, replacedBy } from './suggestions';
import type { SessionUser } from './types';
import { isId, isPlainObject } from './validate';

export { isRemoval };

export interface SetCounts {
  waiting: number;
  applied: number;
  declined: number;
  withdrawn: number;
}

export interface ReviewSet {
  /** null: not a set, but what waits on its own (about one page, or one proposal without a page). */
  id: string | null;
  /** What `GET /api/review/sets/{ref}` takes: the id, or `page:<personId>` / `new-person:<id>` / `one:<id>` for a pseudo-set (administrators). */
  ref: string;
  summary: string;
  via: 'web' | 'mcp';
  /** Who sent it (of a pseudo-set with several senders: who sent the newest). Names, never an address. */
  author: { name: string; person: PersonBrief | null };
  /** `url`: the address of the page on the site, without the origin; null when there is no page yet. */
  target: { kind: SetTargetKind | 'other'; id: string | null; name: string | null; url: string | null };
  created: string;
  counts: SetCounts;
  /** Asked for an administrator's assistant only: how many of the waiting pieces it may decide (`ownPiece`). */
  own?: number;
}

/** A piece that is not a change to a page: a record, a journey, a chapter, a correction… */
export interface OtherItem {
  id: string;
  kind: string;
  summary: string;
  details: string;
  /** A record or a journey that names one already there: that one as it is (once decided, as it was then). Null for anything else. */
  before: Record<string, unknown> | null;
  /** `proposed` as `GET /api/admin/suggestions` shows it: `{fact}`, `{journey, places}`, `{story}`, `{tag}`, or the fields named. */
  after: Record<string, unknown> | null;
  sources: SuggestionSource[];
  created: string;
  by: { name: string; person: PersonBrief | null; mine: boolean };
  state: ProfileChangeItem['state'];
  removal: boolean;
  setId: string | null;
  via: 'web' | 'mcp';
  decidedVia?: 'web' | 'mcp';
  note?: string;
}
export type ReviewItem = (ProfileChangeItem & { kind: 'profile' }) | OtherItem;

export interface ReviewService {
  /** A member's own assistants' work that waits for a decision, newest first: the sets, and what they sent on its own. */
  ofAssistants(user: SessionUser): Promise<ReviewSet[]>;
  /**
   * Decisions of a member on the site (`readDecisions`): what waits for their own answer (core/profile-changes.ts
   * `answerMany`), and what their own assistants sent, which they keep or decline as an administrator would. What they
   * keep is their own change from then on; `waiting`: it goes on to somebody with an account, whose picture it is.
   */
  answer(user: SessionUser, body: unknown): Promise<DecisionOutcome[]>;
  /** Administrator (the caller checks): newest first. `waiting`: anything still to decide, pseudo-sets included; `done`: the last 100 sets with nothing left to decide. `forAssistantOf`: with `own`, for that administrator's assistant. */
  list(state: 'waiting' | 'done', opts?: { forAssistantOf?: SessionUser }): Promise<ReviewSet[]>;
  /**
   * One set and its pieces, in the order the page shows things. An administrator sees all of it (`asAdmin`: an
   * administrator's assistant says it asks as one); a member only the pieces that wait for their own answer, or that
   * an assistant of theirs sent and are still to be decided.
   * Null: no such set, or nothing in it for them. `reading`, of a set: the mark of exactly these pieces, which
   * deciding `rest` of them asks for.
   */
  one(user: SessionUser, ref: string, opts?: { asAdmin?: boolean }): Promise<{ set: ReviewSet; items: ReviewItem[]; reading?: string } | null>;
  /**
   * Administrator (the caller checks; `via: 'mcp'` is checked by `SuggestionService.decide`): decides the pieces
   * named, then with `rest` whatever of that set still waits. Each on its own, all or nothing. The sender of a
   * set gets one message for it. Body: `{decisions?: [{id, decision: 'keep'|'decline', note?, acceptCurrent?,
   * allowDuplicate?, existingPersonId?}],
   * rest?: {setId, reading, decision, note?}}`. `profileOnly`: refuse anything that is not a change to a page.
   * Throws ProfileError 400 invalid_decision, 404 not_found (no such set).
   *
   * `rest` is for what was read: `rest.reading` is the mark `one` gave the set (`readingOf`),
   * and a set that has gained a piece since is refused whole (400 reading_required, 409 set_changed). A piece that
   * wants an answer of its own (`ownAnswer`) is not kept with the others, as on the site, and comes back as
   * `needs_own_answer`. Through an assistant `rest` covers only what the administrator's own account sent: a piece of
   * anybody else stays waiting and comes back as `sent_by_others`, whatever was asked. (The site's own review never sends `rest`: it names every piece that was on the screen.)
   */
  decide(admin: SessionUser, body: unknown, opts?: { via?: 'web' | 'mcp'; profileOnly?: boolean }): Promise<{ results: DecisionOutcome[]; set: { id: string; counts: SetCounts } | null }>;
}

const DONE_SHOWN = 100;

export { readingOf };

/** Why a piece is not kept along with others: it says that someone has died (or came with such a report), or adds someone who may be in the tree already (the site's rule: web/src/review-core.ts `needsOwnAnswer`). */
function ownAnswer(i: ReviewItem): string | null {
  if (i.kind !== 'profile') return null;
  const x = i as Extract<ReviewItem, { kind: 'profile' }>;
  if (x.deathReport) return 'It says that someone has died, or was sent with a report that they have, so it is not kept with the others. Check its source, and decide it by its id.';
  return x.candidates?.length ? 'It adds someone who may be in the tree already, so it is not kept with the others. Look at who that may be, and decide it by its id.' : null;
}

/** Where a fact stands on a page, top to bottom: the header, the life story and its texts, the names, the life, the family. */
const FIELD_ORDER = ['name', 'given', 'middle', 'surname', 'suffix', 'nickname', 'birthMiddle', 'birthSurname', 'sex', 'about', 'born', 'died', 'living', 'buried', 'narrative', 'summary', 'evidence', 'wall', 'changes', 'status', 'group'];
const KEY_ORDER = ['person', 'field', 'portrait', 'paragraph', 'name', 'life', 'journey', 'service', 'battle', 'picture', 'connection'];
const KIND_ORDER = ['profile', 'fact', 'journey', 'photo', 'tag', 'story'];
function placeOnPage(r: Row, key: string | undefined): number {
  if (key === undefined) return 10_000 + (KIND_ORDER.indexOf(String(r.kind)) + 1 || 99);
  const [word, what] = key.split(':');
  const at = KEY_ORDER.indexOf(word);
  return (at < 0 ? 99 : at) * 100 + (word === 'field' ? FIELD_ORDER.indexOf(what) + 1 : 0);
}

const none = (): SetCounts => ({ waiting: 0, applied: 0, declined: 0, withdrawn: 0 });
const viaOf = (v: unknown): 'web' | 'mcp' => (v === 'mcp' ? 'mcp' : 'web');
const urlOf = (kind: ReviewSet['target']['kind'], id: string | null): string | null =>
  id === null ? null : kind === 'person' ? `/people/${encodeURIComponent(id)}` : kind === 'journey' ? `/journeys/${encodeURIComponent(id)}` : kind === 'story' ? `/stories/${encodeURIComponent(id)}` : null;

export function createReviewService(deps: { memberChanges?: MemberChanges; db: Db; tree: TreeService; suggestions: SuggestionService; profileEdits: ProfileEditService; log?: (event: string, fields?: Record<string, unknown>) => void }): ReviewService {
  const { db, tree, suggestions, profileEdits } = deps;

  const personsOf = async (accounts: unknown[]): Promise<Map<string, string>> => {
    const ids = [...new Set(accounts.map(String))];
    if (!ids.length) return new Map();
    return new Map((await selectIn<Row>(db, 'SELECT id, person_id FROM fh.account', 'id', ids)).filter((r) => r.person_id).map((r) => [String(r.id), String(r.person_id)]));
  };
  const authorOf = (snap: Snapshot, persons: Map<string, string>, id: unknown, name: unknown): ReviewSet['author'] => {
    const person = briefById(snap, persons.get(String(id)) ?? '');
    return { name: person?.name || (typeof name === 'string' && name) || 'A member', person };
  };
  const count = (rows: readonly Row[]): SetCounts => {
    const counts = none();
    for (const r of rows) counts[stateOf(r)]++;
    return counts;
  };
  const ownWaiting = (user: SessionUser, rows: readonly Row[]): number => rows.filter((r) => stateOf(r) === 'waiting' && ownPiece(user, r)).length;
  const LIGHT = 'SELECT id, kind, status, batch_id, author_id, decided_by, decided_role, note FROM fh.suggestion';

  /** Sets as the list shows them, with what became of their pieces (one that holds nothing is left out). */
  async function describe(snap: Snapshot, sets: readonly Row[], helped?: SessionUser): Promise<ReviewSet[]> {
    if (!sets.length) return [];
    const pieces = new Map<string, Row[]>();
    for (const r of await selectIn<Row>(db, LIGHT, 'batch_id', sets.map((s) => String(s.id)), 'AND hidden_at IS NULL')) pieces.set(String(r.batch_id), [...(pieces.get(String(r.batch_id)) ?? []), r]);
    const persons = await personsOf(sets.map((s) => s.author_id));
    return sets
      .filter((s) => pieces.has(String(s.id)))
      .map((s) => {
        const kind = s.target_kind as SetTargetKind;
        const named = typeof s.target_id === 'string' ? s.target_id : null;
        const id = named !== null && kind === 'story' ? (snap.storyBySlug.get(named)?.slug ?? named) : named;
        const name = (kind === 'person' && id ? briefById(snap, id)?.name : undefined) ?? (typeof s.target_name === 'string' ? s.target_name : null);
        return { id: String(s.id), ref: String(s.id), summary: String(s.summary), via: viaOf(s.via), author: authorOf(snap, persons, s.author_id, s.author_name), target: { kind, id, name, url: urlOf(kind, id) }, created: iso(s.created_at as Date) ?? '', counts: count(pieces.get(String(s.id)) as Row[]), ...(helped ? { own: ownWaiting(helped, pieces.get(String(s.id)) as Row[]) } : {}) };
      });
  }

  /** The pseudo-sets a waiting row outside any set is in: one for each page it touches, or its own. */
  function placesOf(snap: Snapshot, r: Row): { ref: string; target: ReviewSet['target'] }[] {
    const proposed = isPlainObject(r.proposed) ? r.proposed : {};
    const fact = isPlainObject(proposed.fact) && typeof proposed.fact.person === 'string' ? [proposed.fact.person] : [];
    const pages = pagesOf(r).concat(fact).filter((id, i, all) => all.indexOf(id) === i);
    if (pages.length) return pages.map((id) => ({ ref: `page:${id}`, target: { kind: 'person' as const, id, name: briefById(snap, id)?.name ?? (id === r.person_id && typeof r.person_name === 'string' ? r.person_name : null), url: snap.index.pos.has(id) ? urlOf('person', id) : null } }));
    const change = isPlainObject(proposed.change) && isPlainObject(proposed.change.op) ? proposed.change.op : null;
    if (change?.op === 'person-add') return [{ ref: `new-person:${String(r.id)}`, target: { kind: 'new-person', id: null, name: isPlainObject(change.person) && typeof change.person.name === 'string' ? change.person.name : null, url: null } }];
    const about = r.kind === 'journey' && isPlainObject(proposed.journey) ? proposed.journey : r.kind === 'story' && isPlainObject(proposed.story) ? proposed.story : null;
    const kind = about ? (r.kind as 'journey' | 'story') : 'other';
    const id = about && typeof (kind === 'journey' ? about.id : about.slug) === 'string' ? String(kind === 'journey' ? about.id : about.slug) : null;
    // the address of one that is there already; a new one has none yet
    const there = id !== null && id !== '' && (kind === 'journey' ? snap.journeyById.has(id) : snap.storyBySlug.has(id));
    return [{ ref: `one:${String(r.id)}`, target: { kind, id: id || null, name: about && typeof about.title === 'string' ? about.title : null, url: there ? urlOf(kind, id) : null } }];
  }

  const FROM_ASSISTANTS = "author_id = $1 AND via = 'mcp' AND status = 'pending' AND hidden_at IS NULL";
  /** What the member's own assistants sent and nobody has decided, without what names somebody hidden since (nothing, where an administrator approves first). */
  const theirs = async (user: SessionUser, more = '', params: unknown[] = []): Promise<Row[]> => (deps.memberChanges === 'approve-first' ? [] : shownChanges(db, await db.query<Row>(`SELECT * FROM fh.suggestion WHERE ${FROM_ASSISTANTS} ${more} ORDER BY created_at DESC, id DESC LIMIT 500`, [user.sub, ...params])));

  async function singles(snap: Snapshot, of?: readonly Row[]): Promise<{ set: ReviewSet; rows: Row[] }[]> {
    const rows = await followStoryMoves(db, of ? [...of] : await db.query<Row>("SELECT * FROM fh.suggestion WHERE status = 'pending' AND batch_id IS NULL AND hidden_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 2000"));
    const persons = await personsOf(rows.map((r) => r.author_id));
    const out = new Map<string, { set: ReviewSet; rows: Row[] }>();
    for (const r of rows) {
      for (const { ref, target } of placesOf(snap, r)) {
        const have = out.get(ref);
        if (!have) {
          out.set(ref, { rows: [r], set: { id: null, ref, summary: String(r.summary), via: viaOf(r.via), author: authorOf(snap, persons, r.author_id, r.author_name), target, created: iso(r.created_at as Date) ?? '', counts: { ...none(), waiting: 1 } } });
          continue;
        }
        have.rows.push(r);
        have.set.counts.waiting++;
        have.set.summary = `${have.rows.length} suggestions`;
        // an assistant's only when all of it is
        if (viaOf(r.via) === 'web') have.set.via = 'web';
      }
    }
    return [...out.values()];
  }

  /** `own`: what the reader's own assistant sent, for them to keep: with whom someone new may be, as an administrator is shown. */
  async function itemsOf(user: SessionUser, snap: Snapshot, given: readonly Row[], admin: boolean, own = false): Promise<ReviewItem[]> {
    const rows = inSentOrder(await followStoryMoves(db, [...given]));
    const described = new Map((await describeProfileChanges(db, snap, rows, user.sub, { admin, candidates: admin })).map((i) => [i.id, i]));
    if (own) for (const r of rows) {
      const change = isPlainObject(r.proposed) && isPlainObject(r.proposed.change) && isPlainObject(r.proposed.change.op) ? newPersonIn(r.proposed.change.op as unknown as ProfileOp) : null, item = described.get(String(r.id));
      if (change && item) item.candidates = candidatesFor(snap, change, await linkedPeople(db)).candidates;
    }
    const persons = await personsOf(rows.map((r) => r.author_id));
    // a record or a journey that names one already there: that one as it is, which keeping it would write over
    const replaced = new Map<string, Record<string, unknown> | null>();
    for (const r of rows) if (r.kind === 'fact' || r.kind === 'journey') replaced.set(String(r.id), await replacedBy(db, { kind: String(r.kind), status: String(r.status), proposed: r.proposed }));
    const items = rows.map((r, sent): { at: number; sent: number; item: ReviewItem } => {
      const change = described.get(String(r.id));
      if (change) return { at: placeOnPage(r, change.key), sent, item: { ...change, kind: 'profile' } };
      const author = authorOf(snap, persons, r.author_id, r.author_name);
      const item: OtherItem = {
        id: String(r.id), kind: String(r.kind), summary: String(r.summary), details: typeof r.details === 'string' ? r.details : '', before: replaced.get(String(r.id)) ?? null, after: isPlainObject(r.proposed) ? r.proposed : null,
        sources: Array.isArray(r.sources) ? (r.sources as SuggestionSource[]) : [], created: iso(r.created_at as Date) ?? '', by: { ...author, mine: r.author_id === user.sub }, state: stateOf(r),
        removal: isRemoval({ kind: String(r.kind), proposed: r.proposed }), setId: typeof r.batch_id === 'string' ? r.batch_id : null, via: viaOf(r.via),
        ...(typeof r.decided_via === 'string' ? { decidedVia: viaOf(r.decided_via) } : {}), ...(typeof r.note === 'string' && r.note ? { note: r.note } : {}),
      };
      return { at: placeOnPage(r, undefined), sent, item };
    });
    return items.sort((a, b) => a.at - b.at || a.sent - b.sent).map((x) => x.item);
  }

  const headerOf = async (id: string): Promise<Row | undefined> => (isId(id) ? (await db.query<Row>('SELECT * FROM fh.change_set WHERE id = $1', [id]))[0] : undefined);

  return {
    async ofAssistants(user) {
      const snap = await tree.get();
      const rows = await theirs(user);
      const open = [...new Set(rows.flatMap((r) => (typeof r.batch_id === 'string' ? [r.batch_id] : [])))];
      const sets = open.length ? await describe(snap, await selectIn<Row>(db, 'SELECT * FROM fh.change_set', 'id', open)) : [];
      const alone = await singles(snap, rows.filter((r) => typeof r.batch_id !== 'string'));
      return [...sets.map((s) => ({ ...s, counts: { ...s.counts, waiting: rows.filter((r) => r.batch_id === s.id).length } })), ...alone.map((s) => s.set)].sort((a, b) => b.created.localeCompare(a.created) || b.ref.localeCompare(a.ref));
    },

    async answer(user, body) {
      const { list, rest } = readDecisions(body);
      const ids = [...new Set(list.map((d) => d.id).filter(isId))];
      const own = new Set((ids.length ? await selectIn<Row>(db, 'SELECT id, author_id, via FROM fh.suggestion', 'id', ids) : []).filter((r) => r.via === 'mcp' && r.author_id === user.sub).map((r) => String(r.id)));
      if (!own.size) return profileEdits.answerMany(user, body);
      const others = list.filter((d) => !own.has(d.id));
      const results = await decideInOrder(db, list.filter((d) => own.has(d.id)), async ({ id, raw }) => {
            const decision = raw.decision === 'keep' || raw.decision === 'approve' ? 'approve' : raw.decision === 'decline' || raw.decision === 'reject' ? 'reject' : null;
            if (!decision) return { id, outcome: 'refused', code: 'invalid_decision', message: 'decision must be "keep" or "decline".' };
            const done = await suggestions.decide(user, id, { ...raw, decision }, { as: 'own', quiet: true });
            return { id, outcome: done.status === 'approved' ? 'applied' : done.status === 'rejected' ? 'declined' : 'waiting' };
          });
      const answered = others.length || rest ? await profileEdits.answerMany(user, { ...(others.length ? { decisions: others.map((d) => d.raw) } : {}), ...(rest ? { rest: (body as Record<string, unknown>).rest } : {}) }) : [];
      deps.log?.('own_assistant_decided', { applied: results.filter((r) => r.outcome === 'applied').length, declined: results.filter((r) => r.outcome === 'declined').length, others: results.filter((r) => r.outcome !== 'applied' && r.outcome !== 'declined').length });
      // (in the order they were asked, then what else of a set was answered)
      const [mine, rested] = [[...results], [...answered]];
      return [...list.map((d) => (own.has(d.id) ? mine : rested).shift() as DecisionOutcome), ...rested];
    },

    async list(state, opts) {
      const helped = opts?.forAssistantOf;
      const snap = await tree.get();
      const newest = (a: { created: string; ref: string }, b: { created: string; ref: string }) => b.created.localeCompare(a.created) || b.ref.localeCompare(a.ref);
      if (state === 'done') {
        const sets = await db.query<Row>("SELECT c.* FROM fh.change_set c WHERE EXISTS (SELECT 1 FROM fh.suggestion s WHERE s.batch_id = c.id AND s.hidden_at IS NULL) AND NOT EXISTS (SELECT 1 FROM fh.suggestion s WHERE s.batch_id = c.id AND s.status = 'pending' AND s.hidden_at IS NULL) ORDER BY c.created_at DESC, c.id DESC LIMIT $1", [DONE_SHOWN]);
        return (await describe(snap, sets, helped)).sort(newest);
      }
      const open = (await db.query<{ batch_id: string }>("SELECT DISTINCT batch_id FROM fh.suggestion WHERE status = 'pending' AND batch_id IS NOT NULL AND hidden_at IS NULL")).map((r) => r.batch_id);
      const sets = open.length ? await describe(snap, await selectIn<Row>(db, 'SELECT * FROM fh.change_set', 'id', open), helped) : [];
      return [...sets, ...(await singles(snap)).map((s) => (helped ? { ...s.set, own: ownWaiting(helped, s.rows) } : s.set))].sort(newest);
    },

    async one(user, ref, opts) {
      const admin = user.isAdmin || (opts?.asAdmin === true && user.assistantAdmin === true);
      const snap = await tree.get();
      if (admin && ref.includes(':')) {
        const found = (await singles(snap)).find((s) => s.set.ref === ref);
        return found ? { set: found.set, items: await itemsOf(user, snap, found.rows, true) } : null;
      }
      if (!admin && ref.includes(':')) {
        const found = (await singles(snap, await theirs(user, 'AND batch_id IS NULL'))).find((s) => s.set.ref === ref);
        return found ? { set: found.set, items: await itemsOf(user, snap, found.rows, false, true) } : null;
      }
      const header = await headerOf(ref);
      if (!header) return null;
      const [set] = await describe(snap, [header]);
      if (!set) return null;
      const rows = await db.query<Row>('SELECT * FROM fh.suggestion WHERE batch_id = $1 AND hidden_at IS NULL', [ref]);
      if (admin) return { set, items: await itemsOf(user, snap, rows, true), reading: readingOf(rows.map((r) => String(r.id))) };
      const sent = await theirs(user, 'AND batch_id = $2', [ref]);
      if (sent.length) return { set: { ...set, counts: count(sent) }, items: await itemsOf(user, snap, sent, false, true), reading: readingOf(sent.map((r) => String(r.id))) };
      const mine = (await profileEdits.waitingFor(user)).filter((r) => r.batch_id === ref);
      if (!mine.length) return null;
      // what is not theirs to answer is not theirs to know of: how much more there is, nor (in the set's own words) that someone is said to have died
      const reported = rows.some((r) => isPlainObject(r.proposed) && (r.proposed.deathReport === true || recordSaysDied(r.proposed.fact)));
      return { set: { ...set, ...(reported ? { summary: mine.length === 1 ? String(mine[0].summary) : `${mine.length} changes` } : {}), counts: count(mine) }, items: await itemsOf(user, snap, mine, false), reading: readingOf(mine.map((r) => String(r.id))) };
    },

    async decide(admin, body, opts) {
      const via = opts?.via ?? 'web';
      const { list, rest } = readDecisions(body);
      const entries = [...list];
      const left: DecisionOutcome[] = [];
      if (rest) {
        if (!(await headerOf(rest.setId))) throw new ProfileError(404, 'not_found', 'There is no such set of changes.');
        const named = new Set(list.map((d) => d.id));
        const more = await db.query<Row>("SELECT id, batch_id, batch_seq, created_at, author_id FROM fh.suggestion WHERE batch_id = $1 AND status = 'pending' AND hidden_at IS NULL", [rest.setId]);
        const others = inSentOrder(more).filter((r) => !named.has(String(r.id)));
        const alone = new Map<string, string>();
        const rows = await db.query<Row>('SELECT * FROM fh.suggestion WHERE batch_id = $1 AND hidden_at IS NULL', [rest.setId]);
        const ids = new Set(rows.map((r) => String(r.id)));
        checkReading(rest.reading, others.every((r) => ids.has(String(r.id))) ? [...ids] : null);
        if (rest.raw.decision === 'keep') for (const i of await itemsOf(admin, await tree.get(), rows, true)) if (ownAnswer(i)) alone.set(i.id, ownAnswer(i) as string);
        for (const r of others) {
          const id = String(r.id);
          // (the store refuses it as well: here it is not even tried)
          if (via === 'mcp' && !ownPiece(admin, r)) left.push({ id, outcome: 'refused', code: 'sent_by_others', message: OF_OTHERS });
          else if (alone.has(id)) left.push({ id, outcome: 'refused', code: 'needs_own_answer', message: alone.get(id) });
          else entries.push({ id, raw: rest.raw });
        }
      }
      const told: DecidedRow[] = [];
      const touched = new Set<string>(rest ? [rest.setId] : []);
      const results = await decideInOrder(db, entries, async ({ id, raw }, row) => {
        // (one that is hidden is to an assistant as an id nobody has)
        if (!row || (via === 'mcp' && row.hidden_at !== null) || (opts?.profileOnly && row.kind !== 'profile')) return { id, outcome: 'refused', code: 'not_found', message: opts?.profileOnly ? 'No such change to a page.' : 'No such suggestion.' };
        const batchId = typeof row.batch_id === 'string' ? row.batch_id : null;
        if (batchId) touched.add(batchId);
        const decision = raw.decision === 'keep' || raw.decision === 'approve' ? 'approve' : raw.decision === 'decline' || raw.decision === 'reject' ? 'reject' : null;
        if (!decision) return { id, outcome: 'refused', code: 'invalid_decision', message: 'decision must be "keep" or "decline".' };
        const note = typeof raw.note === 'string' && raw.note ? raw.note : undefined;
        // someone new whose name is in the tree already: someone else, or that very person (a person on the site says which)
        const who = via !== 'web' ? {} : { ...(raw.allowDuplicate === true ? { allowDuplicate: true } : {}), ...(typeof raw.existingPersonId === 'string' ? { existingPersonId: raw.existingPersonId } : {}) };
        // (the store itself refuses to let an assistant keep a removal or a picture)
        const done = await suggestions.decide(admin, id, { decision, ...(note ? { note } : {}), ...(raw.acceptCurrent === true ? { acceptCurrent: true } : {}), ...who }, { via, quiet: batchId !== null });
        const kept = done.status === 'approved';
        if (batchId) told.push({ batchId, authorId: String(row.author_id), summary: String(row.summary), kept, ...(done.note ? { note: done.note } : {}) });
        return { id, outcome: kept ? 'applied' : 'declined' };
      });
      results.push(...left);
      await profileEdits.tellSets(told, admin.sub, { role: 'admin', via });
      deps.log?.('changes_decided', { via, applied: results.filter((r) => r.outcome === 'applied').length, declined: results.filter((r) => r.outcome === 'declined').length, others: results.filter((r) => r.outcome !== 'applied' && r.outcome !== 'declined').length, sets: touched.size });
      if (touched.size !== 1) return { results, set: null };
      const id = [...touched][0];
      return { results, set: { id, counts: count(await db.query<Row>(`${LIGHT} WHERE batch_id = $1 AND hidden_at IS NULL`, [id])) } };
    },
  };
}
